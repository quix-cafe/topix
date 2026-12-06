"""Automatic "why matched" refresh, run on the server after touchstone detection (and when a bit
is added to a touchstone by hand). Same rules the browser queue used:

- a touchstone without reasons is refreshed;
- otherwise only when its content changed significantly: ≥ 25 % more bits than at its last
  refresh (`reasonsBitCount`, stored on the touchstone so restarts don't forget it), or — for
  one an external model settled — ≥ 25 % of its bits are new and not yet judged by anyone.
  One bit joining a big touchstone never triggers a refresh;
- at most once per 2 minutes per touchstone; failures back off (doubling, max 5 minutes).

State lives in this process (like the browser's refs lived in the tab); a restart starts from
fresh baselines. One drain job at a time; ids queued while it runs are picked up by it.
"""

from __future__ import annotations

import logging
import time

from app.db.connection import get_conn
from app.services import llm_edits
from app.services.errors import NotFound

log = logging.getLogger(__name__)

COOLDOWN_S = 120
MAX_BACKOFF_S = 300
GROWTH = 0.25


class ReasonRefresher:
    def __init__(self):
        self.baseline: dict[str, int] = {}
        self.last_time: dict[str, float] = {}
        self.fails: dict[str, int] = {}
        self.queue: list[str] = []
        self.job_id: str | None = None
        self.model: str | None = None

    def reset(self) -> None:
        self.__init__()

    def _cooling(self, tid: str, now: float) -> bool:
        last = self.last_time.get(tid)
        if last is None:
            return False
        wait = COOLDOWN_S
        if self.fails.get(tid):
            wait = min(COOLDOWN_S * 2 ** self.fails[tid], MAX_BACKOFF_S)
        return now - last < wait

    def _wants(self, ts: dict, now: float, first_seen_refresh: bool) -> bool:
        tid, count = ts["id"], ts["bitCount"]
        if ts.get("instanceCount", count) < 2 or tid in self.queue or self._cooling(tid, now):
            return False
        if ts.get("externalCenter") and ts.get("hasReasons") and (ts.get("unjudged") or 0) >= count:
            pass  # only a quick premise, no bit was ever judged: nothing new — the growth rule below decides
        elif ts.get("externalCenter"):
            # An external model settled it: the local model only checks bits that joined since,
            # and only once enough of them have arrived to matter
            unjudged = ts.get("unjudged") or 0
            if unjudged and unjudged >= max(1, GROWTH * count):
                self.baseline[tid] = count
                return True
            return False
        if not ts.get("hasReasons"):
            self.baseline[tid] = count
            return True
        prev = ts.get("reasonsBitCount") or self.baseline.get(tid)
        if prev is None:  # reasons from before sizes were stored: this is the baseline
            self.baseline[tid] = count
            return False
        if prev and abs(count - prev) / prev >= GROWTH:
            self.baseline[tid] = count
            return True
        return False

    def consider(self, job_manager, summaries: list[dict], model: str | None,
                 first_seen_refresh: bool = False) -> str | None:
        """Queue the touchstones that qualify; start (or reuse) the drain job. Returns its id."""
        now = time.time()
        added = [s["id"] for s in summaries if self._wants(s, now, first_seen_refresh)]
        self.queue.extend(added)
        if model:
            self.model = model
        if not self.queue:
            return None
        running = job_manager.get_job(self.job_id) if self.job_id else None
        if running and running["status"] in ("queued", "running"):
            return self.job_id

        async def _drain(on_progress):
            done = removed = failed = 0
            while self.queue:
                tid = self.queue.pop(0)
                try:
                    res = await llm_edits.run_refresh_reasons(on_progress, tid, self.model)
                    removed += res.get("removed") or 0
                    with get_conn() as conn:
                        found = llm_edits._find_ts(llm_edits._read_touchstones(conn), tid)
                    if found:
                        self.baseline[tid] = len(found[1].get("bitIds") or [])
                    self.fails.pop(tid, None)
                    done += 1
                except NotFound:
                    pass  # dissolved or merged away since it was queued
                except Exception as exc:  # noqa: BLE001 — one bad touchstone must not stop the rest
                    log.warning("auto reason refresh failed for %s: %s", tid, exc)
                    self.fails[tid] = self.fails.get(tid, 0) + 1
                    failed += 1
                self.last_time[tid] = time.time()
            status = f"Refreshed reasoning for {done} touchstone(s)." if done else ""
            if removed:
                status += f" Removed {removed} bit(s) that no longer fit."
            if failed:
                status += f" {failed} failed."
            return {"refreshed": done, "removed": removed, "failed": failed, "status": status.strip()}

        self.job_id = job_manager.submit("auto_refresh_reasons", {"count": len(self.queue)}, _drain)["id"]
        return self.job_id

    def consider_ids(self, job_manager, touchstone_ids: list[str], model: str | None) -> str | None:
        """After a manual add: read the touchstones' current size and reasons from the vault."""
        with get_conn() as conn:
            grouped = llm_edits._read_touchstones(conn)
        summaries = []
        for tid in touchstone_ids:
            found = llm_edits._find_ts(grouped, tid)
            if found:
                t = found[1]
                by = (t.get("center") or {}).get("by")
                summaries.append({"id": tid, "bitCount": len(t.get("bitIds") or []), "reasonsBitCount": t.get("reasonsBitCount"),
                                  "instanceCount": len(t.get("instances") or []),
                                  "hasReasons": bool((t.get("matchInfo") or {}).get("reasons")),
                                  "externalCenter": bool(by) and by != "local",
                                  "unjudged": sum(1 for i in t.get("instances") or [] if not i.get("externalVerdict") and not i.get("localChecked"))})
        return self.consider(job_manager, summaries, model, first_seen_refresh=True)


reason_refresher = ReasonRefresher()
