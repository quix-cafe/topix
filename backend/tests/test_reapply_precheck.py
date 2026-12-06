"""Re-applying touchstones after a re-transcription, quick premises, the free overlap pre-check
before an Autofix, and your "why matched" reasons as ideal-text material — on a snapshot.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_reapply_precheck.py
"""

from __future__ import annotations

import asyncio
import json
import shutil
import sys

from test_llm_edits import snapshot


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.ml import llm
        from app.services import autofix as A, llm_proxy, reapply as R
        from app.services.llm_edits import _find_ts, _read_touchstones, _write_ts
        from app.services.notes_match import material_block
        from app.services.vault_model import ChangeLog, _read_simple, _record_changes, _upsert_simple, read_vault

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail)[:160] if detail else ''}")

        with get_conn() as conn:
            v = read_vault(conn)
        bits = {b["id"]: b for b in v["topics"]}
        member_of = {}
        for t in v["touchstones"]["confirmed"]:
            for b in t["bitIds"]:
                member_of.setdefault(b, t)
        # a transcript with ≥ 2 bits in touchstones
        tr = next(tr for tr in v["transcripts"]
                  if sum(1 for b in v["topics"] if (b.get("transcriptId") == tr["id"] or b.get("sourceFile") == tr["name"]) and b["id"] in member_of) >= 2)
        linked = [b for b in v["topics"] if (b.get("transcriptId") == tr["id"] or b.get("sourceFile") == tr["name"]) and b["id"] in member_of][:3]
        prior = [{"touchstoneId": member_of[b["id"]]["id"], "touchstoneName": member_of[b["id"]]["name"], "bitTitle": b["title"],
                  "text": b["fullText"][:2000], "startChar": (b.get("textPosition") or {}).get("startChar"), "relationship": "same_bit"} for b in linked]
        # simulate the re-transcription: those bits fall out of their touchstones; the record remains
        for b in linked:
            _write_ts(member_of[b["id"]]["id"], lambda t, bid=b["id"]: {**t, "bitIds": [x for x in t["bitIds"] if x != bid],
                                                                        "instances": [i for i in t["instances"] if i["bitId"] != bid],
                                                                        "removedBitIds": [x for x in t.get("removedBitIds") or [] if x != bid]})
        # …and one of them was removed from its touchstone on purpose: it must not come back
        _write_ts(member_of[linked[-1]["id"]]["id"], lambda t: {**t, "removedBitIds": [*(t.get("removedBitIds") or []), linked[-1]["id"]]})
        with get_conn() as conn:
            row = _read_simple(conn, "transcripts", [tr["id"]])[0]
            _upsert_simple(conn, "transcripts", {**row, "priorTouchstones": prior}, 1, ChangeLog())
            _record_changes(conn, ChangeLog(), 1)
            conn.commit()
        r = R.reapply(tr["id"])
        with get_conn() as conn:
            g = _read_touchstones(conn)
        back = [b for b in linked[:-1] if b["id"] in _find_ts(g, member_of[b["id"]]["id"])[1]["bitIds"]]
        check("re-applied links put the new bits back in their touchstones", len(back) == len(linked) - 1, r["status"])
        check("…but not into a touchstone that removed the bit", linked[-1]["id"] not in _find_ts(g, member_of[linked[-1]["id"]]["id"])[1]["bitIds"])
        with get_conn() as conn:
            left = _read_simple(conn, "transcripts", [tr["id"]])[0].get("priorTouchstones") or []
        check("…and the applied records leave the transcript", len(left) == 0, left)

        # your reasons are ideal-text material
        ts = v["touchstones"]["confirmed"][0]
        _write_ts(ts["id"], lambda t: {**t, "userReasons": ["MY OWN BEAT"]})
        with get_conn() as conn:
            block = material_block(conn, ts["id"])
        check("your 'why matched' reasons go into the ideal-text material", "MY OWN BEAT" in block and "make sure the ideal version contains them" in block)

        # quick centers (local, scripted)
        targets = [t["id"] for t in v["touchstones"]["confirmed"] if not (t.get("center") or {}).get("premise")][:2]

        async def fake(system, user, schema, model=None, **kw):
            return schema(premise="QP", punchline="QQ", anchors=[1], reasons=["r"])
        llm.ollama_client.chat_structured = fake
        r = await A.run_quick_centers(lambda *a, **k: None, targets, "local")
        with get_conn() as conn:
            g = _read_touchstones(conn)
        check("quick premises: center written, nothing else touched", r["written"] == len(targets) and all(
            _find_ts(g, i)[1]["center"]["premise"] == "QP" and _find_ts(g, i)[1]["center"]["quick"] for i in targets), r["status"])

        # pre-check: a possible touchstone made mostly of a confirmed one's bits
        conf = next(t for t in g["confirmed"] if len(t["bitIds"]) >= 6)
        poss = next(t for t in g["possible"] if t["bitIds"])
        stolen = conf["bitIds"][:4]
        _write_ts(poss["id"], lambda t: {**t, "bitIds": stolen + t["bitIds"][:1], "instances": [
            {"bitId": b, "instanceNumber": n + 1, "relationship": "same_bit", "confidence": 0.9} for n, b in enumerate(stolen + t["bitIds"][:1])]})
        pre = A.overlap_precheck(poss["id"])
        check("pre-check spots a possible that's mostly a confirmed touchstone's bits", pre and pre["other"]["id"] == conf["id"], pre and pre["n"])
        calls = []

        async def fake_call(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            calls.append(user)
            if len(calls) == 1:
                return "Sorry, something went wrong. Please try your request again."
            return '{"same": true, "reasoning": "same bit"}'
        llm_proxy.call = fake_call
        r = await A.run_external(lambda *a, **k: None, poss["id"], "gemini")
        with get_conn() as conn:
            g = _read_touchstones(conn)
        check("…a Gemini error reply is retried", len(calls) == 2 and "didn't come through" in calls[1])
        check("…'same joke' → merged without a full Autofix", _find_ts(g, poss["id"]) is None and r.get("mergedInto", {}).get("id") == conf["id"], r["status"])
        # ── an interrupted external Autofix resumes from its checkpoint ──
        with get_conn() as conn:
            g = _read_touchstones(conn)
        ts = next(t for t in g["confirmed"] if 5 <= len(t["instances"]) <= 20 and not t.get("autofixResume"))
        n = len(ts["instances"])
        seen = []

        async def flaky(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            seen.append(user)
            if "STEP 1" in user:
                return '{"premise": "RP", "punchline": "RQ", "anchors": [1]}'
            if "STEP 2" in user:
                return json.dumps({"bits": [{"bit": i, "verdict": "same_bit", "confidence": 90} for i in range(1, n + 1)]})
            raise RuntimeError("server restarted")  # dies at the ideal-text step
        llm_proxy.call = flaky
        try:
            await A.run_external(lambda *a, **k: None, ts["id"], "gemini")
        except RuntimeError:
            pass
        with get_conn() as conn:
            cp = _find_ts(_read_touchstones(conn), ts["id"])[1].get("autofixResume")
        check("an interrupted Autofix leaves a checkpoint at the step it died on", cp and cp["step"] == "ideal", cp and cp["step"])
        seen.clear()

        async def good(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            seen.append(user)
            if "IDEAL" in user:
                return '{"idealText": "RESUMED IDEAL"}'
            if "NAME" in user:
                return '{"title": "Resumed", "keyword": "res", "themeTags": []}'
            return '{"overlaps": []}'
        llm_proxy.call = good
        r = await A.run_external(lambda *a, **k: None, ts["id"], "gemini", resume=True)
        with get_conn() as conn:
            after = _find_ts(_read_touchstones(conn), ts["id"])[1]
        check("…resume picks up at that step, in a new chat that gets its context", "THE BITS THAT STAYED" in seen[0] and "STEP 1" not in "".join(seen),
              [x[:30] for x in seen])
        check("…finishes the run and clears the checkpoint", after["idealText"] == "RESUMED IDEAL" and not after.get("autofixResume")
              and after["center"]["premise"] == "RP", r["status"])
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
