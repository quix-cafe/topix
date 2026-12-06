"""services/external_verdicts.py on a snapshot of the live vault: an external LLM's Commune /
Why Matched reply is applied as ground truth (grades, confidences, removals, reasons), the
user's core/sainted calls are kept, and later local passes leave externally judged bits alone.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_external_verdicts.py
"""

from __future__ import annotations

import asyncio
import shutil
import sys

from test_llm_edits import snapshot


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.ml import llm
        from app.services import communion, external_verdicts as X, llm_edits as E
        from app.services.vault_model import read_vault

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail) if detail else ''}")

        def ts_now(tid):
            with get_conn() as conn:
                f = E._find_ts(E._read_touchstones(conn), tid)
            return f and f[1]

        with get_conn() as conn:
            v = read_vault(conn)
        pool = [t for t in v["touchstones"]["confirmed"] if len(t.get("instances") or []) >= 6]

        # ── Commune ─────────────────────────────────────────────
        ts = pool[0]
        core = set(ts.get("coreBitIds") or []) | {i["bitId"] for i in ts["instances"] if i.get("communionStatus") == "sainted"}
        free = [i["bitId"] for i in ts["instances"] if i["bitId"] not in core]
        protected = next(iter(core), None)
        results = [{"bitId": free[0], "userScore": 90, "generatedScore": 80, "reasoning": "same bit"},
                   {"bitId": free[1], "generatedScore": 55, "reasoning": "weak"},
                   {"bitId": free[2], "generatedScore": 10, "reasoning": "different joke"}]
        if protected:
            results.append({"bitId": protected, "generatedScore": 5, "reasoning": "says no"})
        r = X.apply(ts["id"], "commune", "gemini", {"results": results})
        t = ts_now(ts["id"])
        by = {i["bitId"]: i for i in t["instances"]}
        check("commune: ≥ 70 → blessed with the external score", by[free[0]]["communionStatus"] == "blessed"
              and by[free[0]]["communionScore"] == round(90 * .51 + 80 * .49), r["status"])
        check("commune: 40-69 → damned", by[free[1]]["communionStatus"] == "damned")
        check("commune: < 40 → damned (marked for pruning), relationship/match % follow the verdict",
              by[free[2]]["communionStatus"] == "damned" and by[free[2]]["relationship"] == "related" and by[free[2]]["matchPercentage"] == 10)
        from app.services import maintenance
        maintenance.prune(ts["id"])
        t = ts_now(ts["id"])
        by = {i["bitId"]: i for i in t["instances"]}
        check("…and Prune removes it", free[2] not in by and free[2] in t["removedBitIds"])
        if protected:
            check("commune: a core/sainted bit is kept, verdict only recorded",
                  protected in by and by[protected]["externalVerdict"]["score"] == 5)
        check("history recorded", (t.get("highEndCommunionResults") or [])[-1]["provider"] == "gemini")

        # A later local commune doesn't touch externally judged bits
        async def fake_commune(system, user, schema, model=None, **kw):
            return schema(user_criteria_score=0, generated_criteria_score=0, reasoning="local says no")
        llm.ollama_client.chat_structured = fake_commune
        await communion.run_commune_touchstones(lambda *a, **k: None, None, ts["id"])
        t = ts_now(ts["id"]) or {"instances": []}
        by = {i["bitId"]: i for i in t["instances"]}
        check("local Score Bit Fits leaves externally judged bits alone",
              by.get(free[0], {}).get("communionStatus") == "blessed" and free[1] not in by)  # damned → pruned above

        # ── Why matched ─────────────────────────────────────────
        ts = pool[1]
        core = set(ts.get("coreBitIds") or []) | {i["bitId"] for i in ts["instances"] if i.get("communionStatus") == "sainted"}
        free = [i["bitId"] for i in ts["instances"] if i["bitId"] not in core]
        r = X.apply(ts["id"], "verify", "claude", {
            "reasons": ["External reason A", "External reason B"],
            "candidates": [{"bitId": free[0], "accepted": True, "relationship": "evolved", "confidence": 0.83},
                           {"bitId": free[1], "accepted": False, "relationship": "related", "confidence": 0.3}]})
        t = ts_now(ts["id"])
        by = {i["bitId"]: i for i in t["instances"]}
        check("verify: accepted → external confidence/relationship, blessed (prune-proof)",
              by[free[0]]["confidence"] == 0.83 and by[free[0]]["relationship"] == "evolved"
              and by[free[0]]["communionStatus"] == "blessed", r["status"])
        check("verify: rejected → damned, 'related', 30 %", by[free[1]]["communionStatus"] == "damned"
              and by[free[1]]["relationship"] == "related" and by[free[1]]["matchPercentage"] == 30)
        check("verify: reasons replaced", t["matchInfo"]["reasons"][:2] == ["External reason A", "External reason B"])

        # A later local Refresh can't drop or rescore the externally accepted bit
        async def fake_verify(system, user, schema, model=None, **kw):
            k = user.count("CANDIDATE ")
            return schema(candidates=[{"candidate": i, "accepted": False, "relationship": "related", "confidence": 0.1}
                                      for i in range(1, k + 1)], group_reasoning=["Local reason"])
        llm.ollama_client.chat_structured = fake_verify
        await E.run_refresh_reasons(lambda *a, **k: None, ts["id"], None)
        t = ts_now(ts["id"])
        by = {i["bitId"]: i for i in t["instances"]}
        check("local Refresh keeps the externally accepted bit and its confidence",
              free[0] in by and by[free[0]]["confidence"] == 0.83)
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
