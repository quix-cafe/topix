"""A rejected touchstone stays rejected when its recording is re-parsed (new bit ids), and Prune
never deletes rejections.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_rejection_memory.py
"""

from __future__ import annotations

import shutil
import sys
import time

from test_llm_edits import snapshot


def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.services import maintenance
        from app.services.llm_edits import _find_ts, _read_touchstones, set_category
        from app.services.touchstone_detection import resolve_rejection
        from app.services.vault_model import ChangeLog, _delete_bit, _record_changes, _ids, _upsert_bit, read_vault

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail) if detail else ''}")

        with get_conn() as conn:
            g = _read_touchstones(conn)
            v = read_vault(conn)
        bits = {b["id"]: b for b in v["topics"]}
        ts = next(t for t in g["possible"] if len(t["bitIds"]) >= 3 and all(bits.get(b, {}).get("fullText") for b in t["bitIds"]))
        set_category(ts["id"], "rejected", "test")
        with get_conn() as conn:
            rej = _find_ts(_read_touchstones(conn), ts["id"])[1]
        check("rejecting remembers each bit's text", len(rej.get("rejectedMemory") or []) == len(ts["bitIds"]))

        # Re-parse one recording: its bit is deleted and comes back with a new id (same joke)
        old = ts["bitIds"][0]
        b = bits[old]
        new = {**b, "id": "reparsed" + old[:6], "title": b["title"] + " (v2)"}
        now = int(time.time() * 1000)
        change = ChangeLog()
        with get_conn() as conn:
            _delete_bit(conn, old, change)
            _upsert_bit(conn, new, now, change, {r[0] for r in conn.execute("SELECT id FROM transcripts")})
            _record_changes(conn, change, now)
            conn.commit()
            v2 = read_vault(conn)
            rej2 = _find_ts(_read_touchstones(conn), ts["id"])[1]
        ids = resolve_rejection(rej2, v2["topics"])
        check("after the re-parse the rejection resolves to the new bit", new["id"] in ids and old not in ids, ids)

        maintenance.prune()
        with get_conn() as conn:
            still = _find_ts(_read_touchstones(conn), ts["id"])
        check("Prune leaves rejected touchstones alone", still and still[0] == "rejected")
        # A "new" possible made of bits already in two confirmed touchstones (left behind by a merge)
        from app.services.touchstone_detection import drop_settled_possibles
        with get_conn() as conn:
            g3 = _read_touchstones(conn)
        a, b = [t for t in g3["confirmed"] if len(t["bitIds"]) >= 3][:2]
        straddle = {"id": "straddle", "name": "S", "bitIds": a["bitIds"][:2] + b["bitIds"][:2], "instances": []}
        worked = {**straddle, "id": "worked", "center": {"premise": "p", "by": "gemini"}}
        fresh = {"id": "fresh", "name": "F", "bitIds": ["x1", "x2", a["bitIds"][0]], "instances": []}
        kept, dropped = drop_settled_possibles({**g3, "possible": [straddle, worked, fresh]})
        check("a possible made of confirmed touchstones' bits isn't proposed again", [t["id"] for t in dropped] == ["straddle"],
              [t["id"] for t in dropped])
        check("…but one you or an external model worked on, or mostly new bits, stays",
              {t["id"] for t in kept["possible"]} == {"worked", "fresh"})
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
