"""services/llm_edits.py on a snapshot of the live vault with a scripted fake LLM: each edit
writes what it should, through the change feed.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_llm_edits.py
"""

from __future__ import annotations

import asyncio
import shutil
import sqlite3
import sys
import tempfile
from pathlib import Path


def snapshot() -> Path:
    from app.config import settings
    tmp = Path(tempfile.mkdtemp())
    src = sqlite3.connect(f"file:{settings.db_path}?mode=ro", uri=True)
    dst = sqlite3.connect(tmp / "snap.db")
    src.backup(dst)
    src.close()
    dst.close()
    settings.db_path = tmp / "snap.db"
    return tmp


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.ml import llm
        from app.services import llm_edits as E
        from app.services.vault_model import changes_since, current_revision, read_vault

        async def fake(system, user, schema, model=None, **kw):
            n = schema.__name__
            if n == "BitMeta":
                return schema(title="E2E Title", summary="E2E summary", tags=["e2e-tag"], keywords=["e2e"])
            if n == "TagList":
                return schema(tags=["Dark Humor", "family"])
            if n == "VerifyResult":
                k = user.count("CANDIDATE ")
                return schema(candidates=[{"candidate": i, "accepted": i != 1, "relationship": "evolved", "confidence": 0.81}
                                          for i in range(1, k + 1)], group_reasoning=["E2E reason one", "E2E reason two"])
            raise AssertionError(n)

        async def fake_text(system, user, model=None, **kw):
            return '"E2E Modern Title"\nsome trailing line'
        llm.ollama_client.chat_structured = fake
        llm.ollama_client.chat_text = fake_text
        noop = lambda *a, **k: None  # noqa: E731
        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail) if detail else ''}")

        with get_conn() as conn:
            v = read_vault(conn)
            rev0 = current_revision(conn)
        bit = next(b for b in v["topics"] if len((b.get("fullText") or "").split()) > 40 and b.get("tags"))

        r = await E.run_bit_metadata(noop, [bit["id"]], "m", "baptize")
        with get_conn() as conn:
            nb = E._bit(conn, bit["id"])
        check("baptize writes title/summary/tags/keywords + history", nb["title"] == "E2E Title" and nb["tags"] == ["e2e-tag"]
              and nb["editHistory"][-1]["action"] == "baptize", r["status"])

        other = next(x for x in v["topics"] if x["id"] != bit["id"] and x.get("tags"))
        await E.run_bit_metadata(noop, [other["id"]], "m", "retag")
        with get_conn() as conn:
            no = E._bit(conn, other["id"])
        check("retag changes only tags/keywords", no["tags"] == ["e2e-tag"] and no["title"] == other["title"])

        r = await E.run_reparse_tags(noop, other["id"], "m")
        with get_conn() as conn:
            no = E._bit(conn, other["id"])
        check("reparse tags normalises (dark-humor)", no["tags"] == ["dark-humor", "family"], r["status"])

        ts = next(t for t in v["touchstones"]["confirmed"]
                  if len(t.get("instances") or []) >= 4 and not t.get("coreBitIds") and not any(
                      i.get("communionStatus") == "sainted" for i in t["instances"]))
        r = await E.run_refresh_reasons(noop, ts["id"], "m")
        with get_conn() as conn:
            t2 = E._find_ts(E._read_touchstones(conn), ts["id"])[1]
        check("refresh reasons: candidate 1 rejected → removed, reasons replaced",
              len(t2["instances"]) == len(ts["instances"]) - 1 and t2["matchInfo"]["reasons"][0] == "E2E reason one"
              and ts["instances"][1]["bitId"] in t2["removedBitIds"], r["status"])

        r = await E.run_theme_tags(noop, [ts["id"]], "m")
        with get_conn() as conn:
            t3 = E._find_ts(E._read_touchstones(conn), ts["id"])[1]
        check("theme tags (≤ 3, lowercase)", t3.get("themeTags") == ["dark humor", "family"], r["status"])

        poss = [t for t in v["touchstones"]["possible"] if t.get("instances")]
        src_ts, tgt_ts = poss[0], poss[1]
        r = await E.run_merge(noop, src_ts["id"], tgt_ts["id"], "m")
        with get_conn() as conn:
            g = E._read_touchstones(conn)
        merged = E._find_ts(g, tgt_ts["id"])
        check("merge into a *possible* target keeps accepted bits and deletes the source",
              E._find_ts(g, src_ts["id"]) is None and merged and len(merged[1]["bitIds"]) == len(set(tgt_ts["bitIds"]) | {i["bitId"] for i in src_ts["instances"]} ) - (len([i for i in src_ts["instances"] if i["bitId"] not in set(tgt_ts["bitIds"])]) - r["accepted"])
              , r["status"])

        r = await E.run_modernize_titles(noop, "m")
        with get_conn() as conn:
            g = E._read_touchstones(conn)
        names = {t["name"] for c in ("confirmed", "possible", "rejected") for t in g.get(c) or [] if not t.get("manualName")}
        check("modernize titles cleans quotes/extra lines", names == {"E2E Modern Title"}, r["status"])

        with get_conn() as conn:
            feed = changes_since(conn, rev0)
        check("every edit went through the change feed", feed["upserted"].get("topics") and feed["upserted"].get("touchstones")
              and src_ts["id"] in feed["deleted"].get("touchstones", []), f"revision {rev0} → {feed['revision']}")
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
