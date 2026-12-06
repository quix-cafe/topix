"""services/joke_genres.py on a snapshot: the list parses, classification (local or external,
scripted) writes genres with the list version, only-missing skips done ones, Gemini gets the list
once per chat.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_joke_genres.py
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import sys

from test_llm_edits import snapshot


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.ml import llm
        from app.services import joke_genres as G, llm_proxy
        from app.services.llm_edits import _read_touchstones, _write_ts

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail)[:160] if detail else ''}")

        cats = G.catalog()
        check("the list parses into sections of genres", len(cats) >= 3 and all(c["genres"] for c in cats),
              [(c["id"], c["name"], len(c["genres"])) for c in cats])
        ids = [g["id"] for c in cats for g in c["genres"]]
        check("…with stable ids", ids[0] == "I.1" and len(set(ids)) == len(ids))

        with get_conn() as conn:
            g = _read_touchstones(conn)
        some = [t for t in g["confirmed"]][:7]
        for t in some:
            _write_ts(t["id"], lambda x: {**x, "center": {"premise": f"P {x['name']}", "punchline": "Q", "by": "gemini"}, "genres": [], "genresVersion": None})
        target_ids = [t["id"] for t in some]

        calls = []
        long_ideal = "word " * 900  # ~4500 chars: more than a batch would carry
        _write_ts(target_ids[0], lambda x: {**x, "idealText": long_ideal})

        async def fake_local(system, user, schema, model=None, **kw):
            calls.append(user)
            nums = [int(x) for x in re.findall(r"^TOUCHSTONE (\d+):", user, re.M)]
            k = len(calls)  # a selection goes one touchstone per call
            return schema(touchstones=[{"n": n, "genres": [{"id": ids[k], "weight": 0.8}, {"id": "IX.99", "weight": 0.2}], "why": "w"} for n in nums])
        llm.ollama_client.chat_structured = fake_local
        r = await G.run_classify(lambda *a, **k: None, target_ids[:5], True, "local")
        with get_conn() as conn:
            got = {t["id"]: t for c in ("confirmed", "possible") for t in _read_touchstones(conn).get(c) or []}
        check("local: genres written with the list version", r["classified"] == 5 and all(
            got[i]["genres"][0]["id"] == ids[n] and got[i]["genresVersion"] == G.version() for n, i in enumerate(target_ids[:5], start=1)), r["status"])
        check("…unknown genre ids are dropped", all(len(got[i]["genres"]) == 1 for i in target_ids[:5]))
        check("a selection is sent one touchstone per message", len(calls) == 5 and all(c.count("TOUCHSTONE ") == 1 for c in calls), len(calls))
        check("…with its whole ideal text", long_ideal.strip().replace("\n", " ") in calls[0])
        r = await G.run_classify(lambda *a, **k: None, target_ids[:5], True, "local")
        check("only-missing skips touchstones already classified", r["classified"] == 0, r["status"])

        msgs = []

        async def fake_call(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            msgs.append((user, session))
            nums = [int(x) for x in re.findall(r"^TOUCHSTONE (\d+):", user, re.M)]
            return "```json\n" + json.dumps({"touchstones": [{"n": n, "genres": [{"id": "IV.5", "weight": 0.9}], "why": "x"} for n in nums]}) + "\n```"
        llm_proxy.call = fake_call
        G.BATCH = 1
        from app.services import genre_history
        with get_conn() as conn:
            runs_before = {r["run"] for r in genre_history.history(conn)["rows"]}
        r = await G.run_classify(lambda *a, **k: None, target_ids, False, "gemini")
        check("gemini: every touchstone classified, one chat", r["classified"] == len(target_ids) and len({s for _, s in msgs}) == 1, r["status"])
        check("…the genre list is sent once, not with every batch", "GENRES:" in msgs[0][0] and all("GENRES:" not in u for u, _ in msgs[1:]))

        # history: the local verdicts survive the gemini run that overwrote them
        with get_conn() as conn:
            h = genre_history.history(conn)
        first = target_ids[0]
        mine = [r for r in h["rows"] if r["type"] == "touchstone" and r["target"] == first]
        check("history keeps every run's verdict (local, then gemini)", [r["provider"] for r in mine][-2:] == ["local", "gemini"]
              and mine[-1]["genres"][0]["id"] == "IV.5" and mine[-2]["genres"][0]["id"] != "IV.5", [(r["provider"], r["genres"]) for r in mine])
        check("…one run id per run", len({r["run"] for r in h["rows"] if r["provider"] == "gemini" and r["run"] not in runs_before}) == 1)
        check("…targets are labelled", h["labels"].get(f"touchstone:{first}"))
        with get_conn() as conn:
            check("…seeding is idempotent", genre_history.seed_missing(conn) == 0)
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
