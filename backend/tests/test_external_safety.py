"""External runs and explicit notes (services/external_safety.py) on a snapshot: explicit notes are
held back from external providers, a refused batch is asked again as four parts and a refused part
once more as four parts (no note sent more than three times), what is still refused is skipped for
that run only, and kind verdicts land in the classification history.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_external_safety.py
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import sys

from test_llm_edits import snapshot

REFUSAL = "I can help with many kinds of requests, but it appears this one would go against my guidelines. Is there something else I can try for you?"


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.services import external_safety as S, genre_history, llm_proxy
        from app.services import note_kinds as K
        from app.services.vault_model import _read_simple

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail)[:200] if detail else ''}")

        check("refusals are recognised", S.is_refusal(REFUSAL) and S.is_refusal("Your request may go against my guidelines. Would you like to try something else?"))
        check("…a JSON answer is not a refusal", not S.is_refusal('{"notes": []}'))
        check("explicit words are caught", S.EXPLICIT.search("he raped") and S.EXPLICIT.search("Rape joke") and not S.EXPLICIT.search("grape drape"))

        with get_conn() as conn:
            notes = [n for n in _read_simple(conn, "notes", [r[0] for r in conn.execute("SELECT id FROM notes")])
                     if (n.get("text") or "").strip() and n.get("kindBy") not in ("you", "link")]
        notes = [n for n in notes if not S.EXPLICIT.search(f"{n.get('title') or ''} {n.get('text') or ''}")
                 and len(n.get("text") or "") < 400][:21]  # short: one batch
        ids = [n["id"] for n in notes]
        bad = notes[6]  # the provider refuses any message containing this note
        marker = (bad["text"] or "").strip()[:40]
        explicit = notes[15]
        S.EXPLICIT = re.compile(re.escape((explicit["text"] or "").strip()[:30]))  # stand-in for an explicit word

        sent = []

        async def fake_call(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            n_notes = len(re.findall(r"^NOTE \d+", user, re.M))
            sent.append((n_notes, user))
            if marker in user:
                return REFUSAL
            nums = [int(x) for x in re.findall(r"^NOTE (\d+)", user, re.M)]
            return json.dumps({"notes": [{"n": n, "kind": "Premise", "confidence": 0.6, "why": "g"} for n in nums]})
        llm_proxy.call = fake_call
        K._log_reply = lambda *a, **k: None  # keep fake replies out of the real reply log

        with get_conn() as conn:
            runs_before = {x["run"] for x in genre_history.history(conn)["rows"]}
        r = await K.run_classify(lambda *a, **k: None, ids, False, "gemini")
        ids_sent = [i for i in ids if i != explicit["id"]]
        check("the explicit note is never sent", all((explicit["text"] or "").strip()[:30] not in u for _, u in sent), r["status"])
        calls = [n for n, _ in sent]
        per_note = sum(1 for _, u in sent if marker in u)
        check("one batch, then quarters, then quarters of the refused quarter", calls[0] == len(ids_sent) and len(calls) == 1 + 4 + 3, calls)
        check("…the refusing note is sent no more than three times", per_note == S.MAX_TRIES, per_note)
        dropped_n = r["refused"]
        check("…only its last small part is skipped; the rest get kinds",
              0 < dropped_n <= 2 and r["classified"] == len(ids_sent) - dropped_n and r["held_back"] == 1, r)
        check("…the status says so", "not sent" in r["status"] and "skipped this run" in r["status"], r["status"])
        check("…the parts resend the instructions", all("Respond with JSON" in u for n, u in sent[1:]))

        with get_conn() as conn:
            h = genre_history.history(conn)
        kinds = [x for x in h["rows"] if x["facet"] == "kind" and not x["seeded"] and x["provider"] == "gemini" and x["run"] not in runs_before]
        check("kind verdicts are recorded in the history", len(kinds) == r["classified"] and bad["id"] not in {x["target"] for x in kinds}
              and all(x["genres"][0]["id"] == "Premise" for x in kinds), len(kinds))
        check("…the earlier kinds are there to compare against",
              all(any(x["facet"] == "kind" and x["target"] == i and x["seeded"] for x in h["rows"]) for i in ids if i != explicit["id"]))

        # nothing is remembered: the next run sends the refused note again
        sent.clear()
        r = await K.run_classify(lambda *a, **k: None, [bad["id"]], False, "gemini")
        check("a later run sends a once-refused note again (once, alone)", len(sent) == 1 and marker in sent[0][1] and r["refused"] == 1, r["status"])
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
