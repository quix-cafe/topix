"""services/reason_refresh.py: the automatic "why matched" refresh after detection — which
touchstones qualify (first sight without reasons, ≥ 25 % growth, cooldown, failure back-off),
and the drain job writing through llm_edits on a snapshot of the live vault with a fake LLM.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_reason_refresh.py
"""

from __future__ import annotations

import asyncio
import shutil
import sys
import time

from test_llm_edits import snapshot


class FakeJobs:
    def __init__(self):
        self.submitted = []

    def submit(self, kind, params, fn):
        self.submitted.append((kind, params, fn))
        return {"id": f"job{len(self.submitted)}"}

    def get_job(self, job_id):
        return {"status": "completed"}


def summary(tid, count, reasons):
    return {"id": tid, "bitCount": count, "instanceCount": count, "hasReasons": reasons}


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import get_conn
        from app.ml import llm
        from app.services import llm_edits as E
        from app.services.reason_refresh import COOLDOWN_S, ReasonRefresher
        from app.services.vault_model import read_vault

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail) if detail else ''}")

        # ── rules ─────────────────────────────────────────────────────
        r, jobs = ReasonRefresher(), FakeJobs()
        r.consider(jobs, [summary("a", 4, True), summary("b", 4, False), summary("c", 1, False)], "m")
        check("first sight: only the touchstone without reasons is queued", r.queue == ["b"], r.queue)
        r.queue.clear()
        r.consider(jobs, [summary("a", 4, True)], "m")
        check("no growth → not queued", r.queue == [])
        r.consider(jobs, [summary("a", 5, True)], "m")
        check("+25 % growth → queued, baseline moves", r.queue == ["a"] and r.baseline["a"] == 5, r.queue)
        r.queue.clear()
        r.last_time["a"] = time.time()
        r.consider(jobs, [summary("a", 9, True)], "m")
        check("cooldown blocks a refresh", r.queue == [])
        r.last_time["a"] = time.time() - COOLDOWN_S - 1
        r.fails["a"] = 1
        r.consider(jobs, [summary("a", 9, True)], "m")
        check("a failure doubles the cooldown", r.queue == [])
        r.fails.clear()
        r.consider(jobs, [summary("a", 9, True)], "m")
        check("after the cooldown it is queued", r.queue == ["a"])
        r.queue.clear()
        r = ReasonRefresher()  # a restart: sizes stored on the touchstone still count
        r.consider(jobs, [{**summary("big", 12, True), "reasonsBitCount": 11}], "m", first_seen_refresh=True)
        check("after a restart, one bit added to a big touchstone doesn't refresh it", r.queue == [], r.queue)
        r.consider(jobs, [{**summary("big2", 15, True), "reasonsBitCount": 11}], "m", first_seen_refresh=True)
        check("…but ≥ 25 % more bits than at its last refresh does", r.queue == ["big2"], r.queue)
        r.queue.clear()
        r.consider(jobs, [{**summary("ext", 9, False), "externalCenter": True, "unjudged": 0}], "m")
        check("an externally settled touchstone isn't refreshed locally", r.queue == [])
        r.consider(jobs, [{**summary("ext1", 11, True), "externalCenter": True, "unjudged": 1}], "m")
        check("…one new bit in a big one isn't enough", r.queue == [], r.queue)
        r.consider(jobs, [{**summary("quick", 24, True), "externalCenter": True, "unjudged": 24}], "m")
        check("…a quick premise alone (no bit judged) doesn't make every bit 'new'", r.queue == [], r.queue)
        r.consider(jobs, [{**summary("ext2", 9, False), "externalCenter": True, "unjudged": 3}], "m")
        check("…≥ 25 % new, unjudged bits are", r.queue == ["ext2"])

        # ── drain job on the snapshot ─────────────────────────────────
        async def fake(system, user, schema, model=None, **kw):
            assert schema.__name__ == "VerifyResult"
            k = user.count("CANDIDATE ")
            return schema(candidates=[{"candidate": i, "accepted": True, "relationship": "same_bit", "confidence": 0.9}
                                      for i in range(1, k + 1)], group_reasoning=["Auto reason"])
        llm.ollama_client.chat_structured = fake

        with get_conn() as conn:
            v = read_vault(conn)
        targets = [t for t in v["touchstones"]["confirmed"] if len(t.get("instances") or []) >= 2
                   and (t.get("center") or {}).get("by") in (None, "local")][:2]
        r, jobs = ReasonRefresher(), FakeJobs()
        sums = [summary(t["id"], len(t["bitIds"]), False) for t in targets] + [summary("gone", 3, False)]
        job = r.consider(jobs, sums, "m")
        check("one drain job submitted", job and len(jobs.submitted) == 1 and jobs.submitted[0][0] == "auto_refresh_reasons")
        res = await jobs.submitted[0][2](lambda *a, **k: None)
        with get_conn() as conn:
            g = E._read_touchstones(conn)
        reasons = [E._find_ts(g, t["id"])[1]["matchInfo"]["reasons"] for t in targets]
        check("drain refreshes each, skips a vanished one", res["refreshed"] == 2 and res["failed"] == 0
              and all(x == ["Auto reason"] for x in reasons), res["status"])
        with get_conn() as conn:
            g2 = E._read_touchstones(conn)
        stored = [E._find_ts(g2, t["id"])[1] for t in targets]
        check("the refresh stores its size and marks every bit it looked at", all(
            x.get("reasonsBitCount") == len(x["bitIds"]) and all(i.get("localChecked") or i.get("externalVerdict") for i in x["instances"])
            for x in stored))
        check("drain records cooldown and baseline", all(t["id"] in r.last_time and r.baseline[t["id"]] == len(t["bitIds"])
                                                         for t in targets) and not r.queue)
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
