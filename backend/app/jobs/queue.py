"""SQLite-persisted background job runner with live SSE progress fan-out."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from collections import defaultdict
from collections.abc import AsyncIterator, Awaitable, Callable
from typing import Any

from app.db.connection import get_conn
from app.services import activity

# The runner gets on_progress(current, total, message, detail=None); `detail` (a dict) is
# merged into the live event — e.g. the hunt's last prompt/response — and kept in memory so
# a reconnecting watcher sees the latest one.
JobRunner = Callable[[Callable[..., None]], Awaitable[dict[str, Any]]]
STREAM_LIFETIME_S = 25.0  # bounded SSE (EventSource reconnects) so open tabs never block a reload
TERMINAL = ("completed", "failed", "cancelled", "interrupted")


class JobManager:
    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task] = {}
        self._subscribers: dict[str, list[asyncio.Queue[dict]]] = defaultdict(list)
        self._detail: dict[str, dict] = {}

    def mark_interrupted(self) -> int:
        """At startup: jobs left queued/running by a previous process will never finish."""
        with get_conn() as conn:
            return conn.execute(
                "UPDATE jobs SET status = 'interrupted', message = 'Interrupted by a server restart', "
                "updated_at = ? WHERE status IN ('queued', 'running')",
                (int(time.time() * 1000),),
            ).rowcount

    def active(self, job_type: str) -> dict | None:
        """The running job of this type in this process, if any."""
        for job_id, task in self._tasks.items():
            if not task.done():
                job = self.get_job(job_id)
                if job and job["type"] == job_type:
                    return {**job, **self._detail.get(job_id, {})}
        return None

    def _emit(self, job_id: str, snapshot: dict) -> None:
        for q in list(self._subscribers.get(job_id, [])):
            try:
                q.put_nowait(snapshot)
            except asyncio.QueueFull:
                pass

    def get_job(self, job_id: str) -> dict | None:
        with get_conn() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
            return self._row_to_dict(row) if row else None

    def list_jobs(self, limit: int = 30) -> list[dict]:
        with get_conn() as conn:
            rows = conn.execute(
                "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,)
            ).fetchall()
            return [self._row_to_dict(r) for r in rows]

    def list_active(self) -> list[dict]:
        """Running and queued jobs, without payloads or results: cheap enough to poll."""
        with get_conn() as conn:
            rows = conn.execute(
                "SELECT id, type, status, progress_current, progress_total, message, created_at, updated_at"
                " FROM jobs WHERE status IN ('queued', 'running') ORDER BY created_at DESC"
            ).fetchall()
            return [dict(r) for r in rows]

    @staticmethod
    def _row_to_dict(row) -> dict:
        d = dict(row)
        d["payload"] = json.loads(d.pop("payload_json") or "{}")
        res = d.pop("result_json", None)
        d["result"] = json.loads(res) if res else None
        return d

    def submit(self, job_type: str, payload: dict, runner: JobRunner) -> dict:
        job_id = uuid.uuid4().hex[:12]
        now_ms = int(time.time() * 1000)

        with get_conn() as conn:
            conn.execute(
                """
                INSERT INTO jobs
                    (id, type, status, progress_current, progress_total, message,
                     payload_json, created_at, updated_at)
                VALUES (?, ?, 'queued', 0, 0, 'Queued', ?, ?, ?)
                """,
                (job_id, job_type, json.dumps(payload), now_ms, now_ms),
            )
            conn.commit()

        async def _execute() -> None:
            activity.current_job.set({"id": job_id, "type": job_type})
            started = time.perf_counter()
            last_msg = {"m": None}
            activity.emit("job", f"{job_type} started", payload=payload)

            def _update_progress(current: int, total: int, message: str, detail: dict | None = None) -> None:
                ts = int(time.time() * 1000)
                if message and message != last_msg["m"] and message != "Starting...":
                    last_msg["m"] = message
                    activity.emit("step", message + (f"  [{current}/{total}]" if total else ""))
                with get_conn() as conn:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET status = 'running', progress_current = ?, progress_total = ?,
                            message = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (current, total, message, ts, job_id),
                    )
                    conn.commit()
                if detail:
                    self._detail[job_id] = {**self._detail.get(job_id, {}), **detail}
                self._emit(
                    job_id,
                    {
                        "id": job_id,
                        "type": job_type,
                        "status": "running",
                        "progress_current": current,
                        "progress_total": total,
                        "message": message,
                        "updated_at": ts,
                        **(detail or {}),
                    },
                )

            _update_progress(0, 0, "Starting...")
            try:
                result = await runner(_update_progress)
                ts = int(time.time() * 1000)
                with get_conn() as conn:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET status = 'completed', message = 'Completed',
                            result_json = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (json.dumps(result, ensure_ascii=False), ts, job_id),
                    )
                    conn.commit()
                activity.emit("job", f"{job_type} done" + (f": {result.get('status')}" if isinstance(result, dict) and result.get("status") else ""),
                              duration_ms=round((time.perf_counter() - started) * 1000),
                              result={k: v for k, v in result.items() if k != "raw"} if isinstance(result, dict) else result)
                self._emit(
                    job_id,
                    {
                        "id": job_id,
                        "type": job_type,
                        "status": "completed",
                        "message": "Completed",
                        "result": result,
                        "updated_at": ts,
                    },
                )
            except asyncio.CancelledError:
                ts = int(time.time() * 1000)
                with get_conn() as conn:
                    conn.execute(
                        "UPDATE jobs SET status = 'cancelled', message = 'Cancelled', updated_at = ? WHERE id = ?",
                        (ts, job_id),
                    )
                    conn.commit()
                activity.emit("job", f"{job_type} cancelled", level="warn", duration_ms=round((time.perf_counter() - started) * 1000))
                self._emit(job_id, {"id": job_id, "type": job_type, "status": "cancelled", "updated_at": ts})
            except Exception as exc:
                ts = int(time.time() * 1000)
                with get_conn() as conn:
                    conn.execute(
                        """
                        UPDATE jobs
                        SET status = 'failed', message = ?, error = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (f"Failed: {exc}", str(exc), ts, job_id),
                    )
                    conn.commit()
                activity.emit("job", f"{job_type} failed: {exc}", level="error", duration_ms=round((time.perf_counter() - started) * 1000))
                self._emit(
                    job_id,
                    {
                        "id": job_id,
                        "type": job_type,
                        "status": "failed",
                        "error": str(exc),
                        "updated_at": ts,
                    },
                )
            finally:
                self._tasks.pop(job_id, None)
                self._detail.pop(job_id, None)

        task = asyncio.create_task(_execute())
        self._tasks[job_id] = task
        return self.get_job(job_id) or {"id": job_id, "status": "queued"}

    def cancel(self, job_id: str) -> bool:
        task = self._tasks.get(job_id)
        if task and not task.done():
            task.cancel()
            return True
        return False

    async def stream_events(self, job_id: str) -> AsyncIterator[str]:
        """Yield SSE-formatted data frames until the job reaches a terminal state."""
        current = self.get_job(job_id)
        if current is None:
            yield f"data: {json.dumps({'error': 'Job not found'})}\n\n"
            return

        yield "retry: 1000\n"
        yield f"data: {json.dumps({**current, **self._detail.get(job_id, {})})}\n\n"
        if current["status"] in TERMINAL:
            return

        queue: asyncio.Queue[dict] = asyncio.Queue(maxsize=100)
        self._subscribers[job_id].append(queue)
        loop = asyncio.get_running_loop()
        deadline = loop.time() + STREAM_LIFETIME_S
        try:
            while (left := deadline - loop.time()) > 0:
                try:
                    event = await asyncio.wait_for(queue.get(), timeout=min(15.0, left))
                    yield f"data: {json.dumps(event)}\n\n"
                    if event.get("status") in TERMINAL:
                        break
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            if queue in self._subscribers[job_id]:
                self._subscribers[job_id].remove(queue)


job_manager = JobManager()
