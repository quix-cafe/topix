"""Round-trip invariant for the relational vault model:

    read_vault(import_vault(v)) == v   (modulo dangling references and empty-vs-absent)

Runs against the live vault snapshot (read-only) in a throwaway database.
Usage:  PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_vault_model.py [snapshot.json]
"""

from __future__ import annotations

import json
import sqlite3
import sys
import tempfile
import time
from pathlib import Path

from app.config import settings
from app.db.connection import init_db
from app.services.vault_model import import_vault, read_vault

EMPTY = ([], {}, "", None)


def load_live_snapshot() -> dict:
    src = sqlite3.connect(f"file:{settings.db_path}?mode=ro", uri=True)
    row = src.execute("SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'").fetchone()
    if not row:
        raise SystemExit("no ui_vault_snapshot in the live DB — nothing to compare against")
    return json.loads(row[0])


def prune_dangling(v: dict) -> dict:
    """What the import is allowed to drop: references to bits that don't exist."""
    ids = {b["id"] for b in v.get("topics") or []}
    v = dict(v)
    v["matches"] = [m for m in v.get("matches") or [] if m.get("sourceId") in ids and m.get("targetId") in ids]
    ts = dict(v.get("touchstones") or {})
    for cat in ("confirmed", "possible", "rejected"):
        out = []
        for t in ts.get(cat) or []:
            t = dict(t)
            for k in ("bitIds", "coreBitIds", "removedBitIds"):
                if k in t:
                    t[k] = [b for b in t[k] or [] if b in ids]
            if "instances" in t:
                t["instances"] = [i for i in t["instances"] or [] if i.get("bitId") in ids]
            out.append(t)
        ts[cat] = out
    v["touchstones"] = ts
    return v


def diff(a, b, path="$", out=None, limit=25):
    """Semantic diff: empty values == absent keys; ints == floats."""
    out = [] if out is None else out
    if len(out) >= limit:
        return out
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            av, bv = a.get(k), b.get(k)
            if av in EMPTY and bv in EMPTY:
                continue
            diff(av, bv, f"{path}.{k}", out, limit)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: length {len(a)} != {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", out, limit)
    elif isinstance(a, bool) or isinstance(b, bool):
        if bool(a) != bool(b):
            out.append(f"{path}: {a!r} != {b!r}")
    elif a != b:
        out.append(f"{path}: {str(a)[:60]!r} != {str(b)[:60]!r}")
    return out


def by_id(items):
    return sorted(items or [], key=lambda x: str(x.get("id")))


def main() -> None:
    snap = json.loads(Path(sys.argv[1]).read_text()) if len(sys.argv) > 1 else load_live_snapshot()
    snap = {k: v for k, v in snap.items() if not k.startswith("_") and k != "hasSnapshot"}
    with tempfile.TemporaryDirectory() as tmp:
        db = Path(tmp) / "roundtrip.db"
        conn = init_db(db)
        t0 = time.time()
        counts = import_vault(conn, snap, int(time.time() * 1000))
        conn.commit()
        t1 = time.time()
        back = read_vault(conn)
        t2 = time.time()
        conn.close()
    print(f"import {t1 - t0:.1f}s ({counts}), read {t2 - t1:.2f}s")

    expected = prune_dangling(snap)
    problems = []
    for key in ("transcripts", "topics", "matches", "notes", "sets"):
        problems += diff(by_id(expected.get(key)), by_id(back.get(key)), f"$.{key}")
    for cat in ("confirmed", "possible", "rejected"):
        problems += diff(by_id(expected["touchstones"].get(cat)), by_id(back["touchstones"].get(cat)), f"$.touchstones.{cat}")
    problems += diff(expected["touchstones"].get("_unlinkedPairs"), back["touchstones"].get("_unlinkedPairs"), "$.touchstones._unlinkedPairs")
    for key in ("universalCorrections", "noteListMeta", "removedJournals"):
        problems += diff(expected.get(key), back.get(key), f"$.{key}")
    if problems:
        print("ROUND-TRIP MISMATCHES:")
        for p in problems[:40]:
            print("  ", p)
        raise SystemExit(1)
    print("ROUND-TRIP: lossless")


if __name__ == "__main__":
    main()
