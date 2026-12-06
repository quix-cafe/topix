"""Notes: kinds (Fragment / Premise / One-Liner / Bit / List / null) and genres, with fake models on
a snapshot of the live vault.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_note_kinds.py
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import sys
import time

from test_llm_edits import snapshot


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.ml import llm
        from app.services import joke_genres as G
        from app.services import llm_proxy
        from app.services import note_kinds as K
        from app.services.vault_model import ChangeLog, _read_simple, _record_changes, _upsert_simple

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail) if detail else ''}")

        def notes(ids=None):
            with get_conn() as conn:
                ids = ids or [r[0] for r in conn.execute("SELECT id FROM notes")]
                return {n["id"]: n for n in _read_simple(conn, "notes", ids)}

        all_notes = notes()
        some = [n for n in all_notes.values() if (n.get("text") or "").strip()][:12]
        ids = [n["id"] for n in some]
        # one of them: you already said what it is
        mine = dict(some[0], kind="Bit", kindBy="you")
        change = ChangeLog()
        with get_conn() as conn:
            _upsert_simple(conn, "notes", mine, int(time.time() * 1000), change)
            _record_changes(conn, change, int(time.time() * 1000))
            conn.commit()

        cycle = ["Fragment", "Premise", "one liner", "Bit", "tag", "List", None]
        calls = []

        async def fake_local(system, user, schema, model=None, **kw):
            calls.append(user)
            nums = [int(x) for x in re.findall(r"^NOTE (\d+)", user, re.M)]
            return schema(notes=[{"n": n, "kind": str(cycle[(n - 1) % len(cycle)]), "confidence": 0.7, "why": "w"} for n in nums])
        llm.ollama_client.chat_structured = fake_local
        r = await K.run_classify(lambda *a, **k: None, ids, True, "local")
        got = notes(ids)
        check("kinds written for every note but the one you set", r["classified"] == len(ids) - 1, r["status"])
        check("…your own kind is untouched", got[ids[0]]["kind"] == "Bit" and got[ids[0]]["kindBy"] == "you")
        kinds = {got[i]["kind"] for i in ids[1:]}
        check("…labels normalised ('one liner' → One-Liner, None → null)", kinds <= set(K.KINDS) and "One-Liner" in kinds and "null" in kinds, kinds)
        check("batches are cut by length", all(len(c) <= K.BATCH_CHARS["local"] + K.NOTE_CHARS + 200 or c.count("NOTE ") == 1 for c in calls), len(calls))
        longs = [dict(n, text="joke " * 3000) for n in some[1:6]]
        sizes = [sum(min(len(n["text"]), K.NOTE_CHARS) + K.ANSWER_CHARS for n in b) for b in K._batches([*longs, *some[6:]], external=False)]
        check("…very long notes: every batch stays within the length budget", all(x <= K.BATCH_CHARS["local"] for x in sizes), sizes)
        r = await K.run_classify(lambda *a, **k: None, ids, True, "local")
        check("only-missing: nothing left to do", r["classified"] == 0, r["status"])

        # genres for notes: null ones are skipped; gemini keeps one chat and sends the list once
        msgs = []

        async def fake_call(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            msgs.append((user, session))
            nums = [int(x) for x in re.findall(r"^NOTE (\d+)", user, re.M)]
            return json.dumps({"notes": [{"n": n, "genres": [{"id": "I.1", "weight": 0.9}, {"id": "IX.9"}], "why": "x"} for n in nums]})
        llm_proxy.call = fake_call
        G.NOTE_BATCH_CHARS["external"] = 900  # force several messages
        r = await G.run_classify_notes(lambda *a, **k: None, ids, False, "gemini")
        got = notes(ids)
        nulls = [i for i in ids if got[i].get("kind") == "null"]
        check("note genres: every non-null note classified", r["classified"] == len(ids) - len(nulls) and nulls, r["status"])
        check("…null notes skipped", all(not got[i].get("genres") for i in nulls))
        check("…unknown genre ids dropped, version recorded",
              all(len(got[i]["genres"]) == 1 and got[i]["genresVersion"] == G.version() for i in ids if i not in nulls))
        check("…one chat, the genre list sent once", len({s for _, s in msgs}) == 1 and "GENRES:" in msgs[0][0]
              and all("GENRES:" not in u for u, _ in msgs[1:]), len(msgs))
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
