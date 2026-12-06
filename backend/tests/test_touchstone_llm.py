"""services/touchstone_llm.py on a snapshot of the live vault: lenient parsing of external
replies, pasted Commune / Why Matched / Autofix replies applied with a report, and the local
autofix pipeline with a scripted fake model.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_touchstone_llm.py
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
        from app.config import settings
        from app.db.connection import get_conn
        from app.ml import llm
        from app.services import touchstone_llm as T
        from app.services.llm_edits import _find_ts, _read_touchstones
        from app.services.vault_model import read_vault
        T.REPLY_LOG = tmp / "replies.log"
        settings.passthru_log = tmp / "passthru.log"

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail)[:160] if detail else ''}")

        def ts_now(tid):
            with get_conn() as conn:
                f = _find_ts(_read_touchstones(conn), tid)
            return f and f[1]

        # ── parsing ─────────────────────────────────────────────
        scraped = 'JSON\n\n{\n  "bits": [\n    {"bit": "1", "user_criteria_score": "85", "generated_criteria_score": 70, "reasoning": "It’s the bit."},\n  ]\n}\n\nUse code with caution.'
        p = T.parse_json(scraped)
        check("parses a scraped Gemini code block (label, trailing comma, footer)", p and p["bits"][0]["bit"] == "1", p)
        p = T.parse_json('{"premise": "x", "punchline": "She insists "I assure you" it is real", "reasons": ["He said "no", then left"], "anchors": [7]}')
        check("repairs unescaped quotes inside strings", p and p["punchline"] == 'She insists "I assure you" it is real'
              and p["reasons"] == ['He said "no", then left'] and p["anchors"] == [7], p)
        p = T.parse_json('Here you go: [{"bit": 1, "score": 40}] hope that helps {not json}')
        check("finds a bare array amid prose", isinstance(p, list) and p[0]["score"] == 40, p)

        with get_conn() as conn:
            v = read_vault(conn)
        pool = [t for t in v["touchstones"]["confirmed"] if 6 <= len(t.get("instances") or []) <= 30]

        # ── commune reply (pasted) ──────────────────────────────
        ts = pool[0]
        pr = T.build_prompt("commune", ts["id"])
        n = len(pr["layout"]["bits"])
        reply = "```json\n" + json.dumps({"bits": [{"bit": i, "user_criteria_score": None, "generated_criteria_score": 90 if i % 3 else 20,
                                                   "reasoning": f"r{i}"} for i in range(1, n + 1)]}) + "\n```"
        r = T.apply_pasted("commune", ts["id"], reply, pr["layout"])
        check("commune reply applied with a per-bit report", r["judged"] == n and len(r["bits"]) == n and r["status"], r["status"])
        after = ts_now(ts["id"])
        check("…low scores marked damned (only bits confirmed elsewhere leave now)",
              r["damned"] + r["protected"] + r["removed"] >= n // 3 and len(after["instances"]) == n - r["removed"]
              and all(b.get("elsewhere") for b in r["bits"] if b["action"].startswith("removed")))
        check("raw reply logged", T.REPLY_LOG.exists() and "commune" in T.REPLY_LOG.read_text())

        # ── verify reply ────────────────────────────────────────
        ts = pool[1]
        pr = T.build_prompt("verify", ts["id"])
        n = len(pr["layout"]["bits"])
        reply = json.dumps({"candidates": [{"candidate": i, "accepted": i != 2, "relationship": "same_bit", "confidence": 0.9}
                                           for i in range(1, n + 1)], "group_reasoning": ["G1", "G2"]})
        r = T.apply_pasted("verify", ts["id"], reply, pr["layout"])
        check("why-matched reply: reasons replaced, candidate 2 handled", ts_now(ts["id"])["matchInfo"]["reasons"][:2] == ["G1", "G2"]
              and any(b["action"] in ("removed", "kept (core/sainted)") for b in r["bits"]), r["status"])

        # ── autofix via Gemini: one chat, step by step ──────────
        from app.services import autofix as A, llm_proxy
        ts = pool[2]
        n = len(ts["instances"])
        calls = []

        async def fake_call(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            if user.startswith("Quick check"):
                return '{"same": false, "reasoning": "different joke"}'
            calls.append({"session": session, "user": user})
            step = ("name" if "— NAME" in user else "center" if "STEP 1" in user else "judge" if "STEP 2" in user
                    else "ideal" if "STEP 3" in user else "overlap")
            if step == "name":
                return '{"title": "Fresh Title", "keyword": "Fresh Key!", "themeTags": ["Dating", "absurdity", "x", "y"]}'
            if step == "center":
                return 'JSON\n{"premise": "P", "punchline": "Q", "anchors": [1], "reasons": ["Center reason"]}'
            if step == "judge":
                return json.dumps({"bits": [{"bit": i, "verdict": "unrelated" if i == n else "related" if i == n - 1 else "same_bit",
                                             "confidence": 20 if i == n else 55 if i == n - 1 else 91, "reasoning": f"b{i}"} for i in range(1, n + 1)]})
            if step == "ideal":
                return '{"idealText": "AUTOFIX IDEAL", "notes": "n"}'
            return '{"overlaps": [{"touchstone": 1, "verdict": "related", "bits": [], "reasoning": "linked"}]}'
        llm_proxy.call = fake_call
        r = await A.run_external(lambda *a, **k: None, ts["id"], "gemini")
        after = ts_now(ts["id"])
        steps = [c["user"].split("\n")[0][:30] for c in calls]
        check("gemini autofix: steps in order (center → judge → ideal → overlap), one chat session",
              [s_.split(" — ")[0] for s_ in [c["user"][c["user"].find("STEP"):c["user"].find("STEP") + 6] for c in calls]] ==
              ["STEP 1", "STEP 2", "STEP 3", "STEP 4", "STEP 5"][:len(calls)] and len({c["session"] for c in calls}) == 1 and calls[0]["session"], steps)
        check("…follow-ups don't resend the performances", all("--- PERFORMANCES" not in c["user"] for c in calls[1:]))
        check("…center stored, reasons set, generated reasons not sent", after["center"]["premise"] == "P"
              and after["matchInfo"]["reasons"][0] == "Center reason" and "GENERATED REASONS" not in calls[0]["user"], r["status"])
        ids = [i["bitId"] for i in ts["instances"]]
        prot = set(ts.get("coreBitIds") or []) | {i["bitId"] for i in ts["instances"] if i.get("communionStatus") == "sainted"}
        check("…no-matches marked damned, then removed by the prune step", all(b in prot or b in after["removedBitIds"] for b in ids[-2:]),
              r.get("prune"))
        check("…ideal before prune, overlap then naming last", [s_["step"] for s_ in r["steps"]] == ["center", "judge", "ideal", "prune", "overlap", "name"],
              [s_["step"] for s_ in r["steps"]])
        check("…named: title (unless hand-edited), normalised keyword, ≤ 3 tags", after["themeTags"] == ["dating", "absurdity", "x"]
              and (ts.get("manualName") or (after["name"] == "Fresh Title" and after["keyword"] == "fresh-key")), (after["name"], after.get("keyword")))

        # ── duplicates merge automatically; bits confirmed elsewhere just leave ──
        with get_conn() as conn:
            g = _read_touchstones(conn)
        conf = g["confirmed"]
        owner = {}
        for t in conf:
            for b in t["bitIds"]:
                owner.setdefault(b, []).append(t["id"])
        ts = next(t for t in conf if 5 <= len(t["instances"]) <= 30 and any(len(owner[b]) > 1 for b in t["bitIds"])
                  and t["id"] not in {pool[2]["id"]})
        shared_bit = next(b for b in ts["bitIds"] if len(owner[b]) > 1 and b not in set(ts.get("coreBitIds") or [])
                          and not any(i["bitId"] == b and i.get("communionStatus") == "sainted" for i in ts["instances"]))
        ids = [i["bitId"] for i in ts["instances"]]
        calls.clear()

        async def fake_call2(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            if user.startswith("Quick check"):
                return '{"same": false, "reasoning": "different joke"}'
            calls.append(user)
            if "STEP 1" in user:
                return '{"premise": "P2", "punchline": "Q2", "anchors": [1]}'
            if "STEP 2" in user:
                return json.dumps({"bits": [{"bit": i, "verdict": "unrelated" if ids[i - 1] == shared_bit else "same_bit", "confidence": 90}
                                            for i in range(1, len(ids) + 1)]})
            if "STEP 3" in user:
                return '{"idealText": "I2"}'
            if "— NAME" in user:
                return '{"title": "T2", "keyword": "k2", "themeTags": ["dating"]}'
            return '{"overlaps": [{"touchstone": 1, "verdict": "same", "reasoning": "dup"}]}'
        llm_proxy.call = fake_call2
        r = await A.run_external(lambda *a, **k: None, ts["id"], "gemini")
        line = next(b for b in r["bits"] if b["bitId"] == shared_bit)
        check("a no-match bit that's confirmed in another touchstone leaves directly (not marked for review)",
              line["action"].startswith("removed — already in"), line["action"])
        check("…and the judge prompt said where else it lives", "[ALSO IN:" in calls[0])
        merged = r.get("merged") or []
        if merged:
            with get_conn() as conn:
                g2 = _read_touchstones(conn)
            gone = merged[0]["other"] if not r.get("mergedInto") else ts["id"]
            check("external 'same joke' merged automatically, no local check", _find_ts(g2, gone) is None and r["status"].find("merged 1 duplicate") >= 0, r["status"])
        else:
            check("(no overlap candidate for this touchstone — auto-merge not exercised)", True)

        # ── erosion: a bum possible touchstone dies; core provenance; overlap moves/links ──
        from app.services.llm_edits import _write_ts
        with get_conn() as conn:
            g = _read_touchstones(conn)
        def no_user_calls(t):  # nothing of yours that would keep it alive
            return (not t.get("manual") and not t.get("userCoreBitIds")
                    and not any(i.get("communionStatus") == "sainted" or i.get("userGraded") for i in t["instances"]))
        cands = sorted(g["possible"], key=lambda t: (not no_user_calls(t), -len(t["instances"])))
        poss = next(t for t in cands if len(t["instances"]) >= 3)
        pids = [i["bitId"] for i in poss["instances"]]
        def clean(i):  # start from no verdicts or grades (earlier steps in this test may have left some)
            return {k: v for k, v in i.items() if k not in ("externalVerdict", "communionStatus", "userGraded", "localChecked")}
        _write_ts(poss["id"], lambda t: {**t, "manual": False, "coreBitIds": [pids[1], pids[2]], "userCoreBitIds": [pids[2]],
                                         "instances": [clean(i) for i in t["instances"]]})

        async def fake_call3(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            if user.startswith("Quick check"):
                return '{"same": false, "reasoning": "different joke"}'
            if "STEP 1" in user:
                return '{"premise": "P3", "punchline": "Q3", "anchors": [1]}'
            if "STEP 2" in user:
                return json.dumps({"bits": [{"bit": i, "verdict": "same_bit" if i == 1 else "unrelated", "confidence": 100}
                                            for i in range(1, len(pids) + 1)]})
            raise AssertionError("a dead touchstone shouldn't get ideal / overlap / naming steps: " + user[:40])
        llm_proxy.call = fake_call3
        r = await A.run_external(lambda *a, **k: None, poss["id"], "gemini")
        with get_conn() as conn:
            g = _read_touchstones(conn)
        found = _find_ts(g, poss["id"])
        by_id = {b["bitId"]: b for b in r["bits"]}
        check("a confident 'unrelated' overrides an automatic core mark",
              "damned" in by_id[pids[1]]["action"] or by_id[pids[1]]["action"].startswith("removed"), by_id[pids[1]]["action"])
        check("…but a core bit you starred yourself is kept", by_id[pids[2]]["action"] == "kept (core/sainted)")
        check("…an unrelated verdict shows a low match %, not the model's certainty", by_id[pids[1]]["score"] == 0, by_id[pids[1]].get("score"))
        check("a possible touchstone with < 2 survivors is rejected, no naming", found and found[0] == "rejected" and r.get("rejected"), r["status"])

        # a possible touchstone with one bit you blessed yourself survives the same bum run
        with get_conn() as conn:
            g = _read_touchstones(conn)
        poss2 = next((t for t in g["possible"] if len(t["instances"]) >= 3 and t["id"] != poss["id"]), None)
        if poss2 is None:  # (the snapshot may hold only one): make one from a confirmed touchstone
            from app.services.llm_edits import set_category
            donor = next(t for t in g["confirmed"] if len(t["instances"]) >= 4)
            set_category(donor["id"], "possible")
            with get_conn() as conn:
                poss2 = _find_ts(_read_touchstones(conn), donor["id"])[1]
        p2 = [i["bitId"] for i in poss2["instances"]]
        _write_ts(poss2["id"], lambda t: {**t, "manual": False, "coreBitIds": [], "userCoreBitIds": [], "instances": [
            {**clean(i), "communionStatus": "blessed", "userGraded": True} if i["bitId"] == p2[-1] else clean(i) for i in t["instances"]]})
        async def fake_call4(provider, system, user, gemini_model=None, thinking_level=None, session=None):
            if user.startswith("Quick check"):
                return '{"same": false, "reasoning": "different joke"}'
            if "STEP 1" in user:
                return '{"premise": "P4", "punchline": "Q4", "anchors": [1]}'
            if "STEP 2" in user:
                return json.dumps({"bits": [{"bit": i, "verdict": "unrelated", "confidence": 100} for i in range(1, len(p2) + 1)]})
            if "IDEAL" in user:
                return '{"idealText": "I4"}'
            if "NAME" in user:
                return '{"title": "T4", "keyword": "k4", "themeTags": []}'
            return '{"overlaps": []}'
        llm_proxy.call = fake_call4
        r = await A.run_external(lambda *a, **k: None, poss2["id"], "gemini")
        with get_conn() as conn:
            found2 = _find_ts(_read_touchstones(conn), poss2["id"])
        check("…unless a bit you graded blessed yourself is in it", found2 and found2[0] == "possible" and not r.get("rejected"), r["status"])
        check("…and your grade isn't overruled", next(b for b in r["bits"] if b["bitId"] == p2[-1])["action"] == "kept (core/sainted)")

        from app.services.llm_edits import link_related, move_bits
        with get_conn() as conn:
            g = _read_touchstones(conn)
        a_ts, b_ts = [t for t in g["confirmed"] if len(t["instances"]) >= 4][:2]
        bit = next(b for b in a_ts["bitIds"] if b not in b_ts["bitIds"])
        n = move_bits(a_ts["id"], b_ts["id"], [bit])
        link_related(a_ts["id"], b_ts["id"])
        back = move_bits(b_ts["id"], a_ts["id"], [bit])  # a second model wanting it back
        with get_conn() as conn:
            g = _read_touchstones(conn)
        a2, b2 = _find_ts(g, a_ts["id"])[1], _find_ts(g, b_ts["id"])[1]
        check("overlap: bits move to the other touchstone (and stay out of this one)", n == 1 and bit in b2["bitIds"]
              and bit not in a2["bitIds"] and bit in a2["removedBitIds"])
        check("…and it can't be moved back into the touchstone that rejected it (no ping-pong)", back == 0)
        check("related: linked both ways", b_ts["id"] in a2["relatedTouchstoneIds"] and a_ts["id"] in b2["relatedTouchstoneIds"])

        # ── autofix by copy & paste ─────────────────────────────
        ts = pool[4]
        n = len(ts["instances"])
        first = A.manual_start(ts["id"])
        res = A.manual_reply(first["layout"], '{"premise": "MP", "punchline": "MQ", "anchors": [2], "reasons": ["M"]}')
        check("manual autofix: center applied, next prompt is the judge step", res.get("step") == "judge" and "STEP 2" in res["text"], res.get("status"))
        res = A.manual_reply(res["layout"], json.dumps({"bits": [{"bit": i, "verdict": "same_bit", "confidence": 90} for i in range(1, n + 1)]}))
        res = A.manual_reply(res["layout"], '{"idealText": "MANUAL IDEAL"}') if res.get("step") == "ideal" else res
        if res.get("step") == "overlap":
            res = A.manual_reply(res["layout"], '{"overlaps": []}')
        if res.get("step") == "name":
            res = A.manual_reply(res["layout"], '{"title": "Manual Title", "keyword": "manual", "themeTags": ["dating"]}')
        check("manual autofix: finishes with a report", not res.get("partial") and res["task"] == "autofix" and res["status"].startswith("Autofix"), res.get("status"))

        # ── prune removes damned performances ───────────────────
        ts = pool[5]
        pr = T.build_prompt("commune", ts["id"])
        k = len(pr["layout"]["bits"])
        T.apply_pasted("commune", ts["id"], json.dumps({"bits": [{"bit": i, "generated_criteria_score": 50 if i == k else 90} for i in range(1, k + 1)]}), pr["layout"])
        mid = ts_now(ts["id"])
        last = next(i for i in mid["instances"] if i["bitId"] == pr["layout"]["bits"][-1]) if pr["layout"]["bits"][-1] in mid["bitIds"] else None
        check("external no-match (50) → damned, relationship 'related', 50 %", last is None or (
            last["communionStatus"] in ("damned", "sainted") and (last.get("communionStatus") == "sainted" or (last["relationship"] == "related" and last["matchPercentage"] == 50))))
        from app.services import maintenance
        p = maintenance.prune(ts["id"])
        after = ts_now(ts["id"])
        check("Prune removes damned performances (not core)", all(i.get("communionStatus") != "damned" or i["bitId"] in set(after.get("coreBitIds") or [])
                                                                for i in after["instances"]), p["status"])

        # ── local autofix with a fake model ─────────────────────
        ts = pool[3]

        async def fake(system, user, schema, model=None, **kw):
            name = schema.__name__
            if name == "CenterResult":
                return schema(premise="LP", punchline="LQ", anchors=[1], reasons=["Local center"])
            if name == "BitVerdicts":
                import re
                nums = [int(x) for x in re.findall(r"^BIT (\d+)", user, re.M)]
                return schema(bits=[{"bit": k, "verdict": "unrelated" if k == nums[-1] else "related" if k == nums[0] else "same_bit",
                                     "confidence": 20 if k == nums[-1] else 60 if k == nums[0] else 88, "reasoning": "x"} for k in nums])
            if name == "OverlapVerdict":
                return schema(verdict="distinct", reasoning="no")
            if name == "Synthesis":
                return schema(idealText="LOCAL IDEAL", notes="")
            raise AssertionError(name)
        llm.ollama_client.chat_structured = fake
        r = await A.run_local(lambda *a, **k: None, ts["id"], None)
        after = ts_now(ts["id"]) or {}
        check("local autofix ran all steps in order", after.get("center", {}).get("premise") == "LP"
              and [s_["step"] for s_ in r["steps"]][:4] == ["center", "judge", "ideal", "prune"], r["status"])
        check("local: borderline 'related' (60) kept for review (purgatory), 'unrelated' damned and pruned",
              any(b["verdict"] == "related" and "purgatory" in b["action"] for b in r["bits"])
              and any(b["verdict"] == "unrelated" and "damned" in b["action"] for b in r["bits"]) and r["prune"]["removedBits"] >= 1,
              [b["action"] for b in r["bits"]][:6])
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
