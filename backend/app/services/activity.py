"""Activity log — everything the backend is doing, for the DEBUG panel.

Entries: jobs (start, progress, end), local LLM calls and external (passthru) calls with their
prompts, replies and timings, vault changes, and API writes. Kept in a ring buffer and streamed
to subscribers (GET /activity, SSE /activity/events). `emit()` is thread-safe.

The current job (a contextvar set by the job runner) tags every entry made while it runs.
"""

from __future__ import annotations

import asyncio
import contextvars
import itertools
import threading
import time
from collections import deque

MAX_ENTRIES = 1500
MAX_TEXT = 24000

current_job: contextvars.ContextVar[dict | None] = contextvars.ContextVar("current_job", default=None)

_lock = threading.Lock()
_entries: deque[dict] = deque(maxlen=MAX_ENTRIES)
_ids = itertools.count(1)
_subscribers: set[asyncio.Queue] = set()
_loop: asyncio.AbstractEventLoop | None = None


def bind_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _loop
    _loop = loop


def clip(text, limit: int = MAX_TEXT) -> str:
    text = "" if text is None else str(text)
    return text if len(text) <= limit else f"{text[:limit]}\n… [{len(text) - limit} more chars]"


def emit(kind: str, title: str, *, level: str = "info", duration_ms: int | None = None, **detail) -> dict:
    """kind: job | llm | external | vault | api | step | prune | error …"""
    job = current_job.get()
    entry = {"id": next(_ids), "ts": int(time.time() * 1000), "kind": kind, "level": level, "title": title}
    if duration_ms is not None:
        entry["duration_ms"] = duration_ms
    if job:
        entry["job"] = job
    if detail:
        entry["detail"] = {k: (clip(v) if isinstance(v, str) else v) for k, v in detail.items() if v is not None}
    with _lock:
        _entries.append(entry)
        targets = list(_subscribers)
    loop = _loop
    if loop is not None:
        for q in targets:
            def put(q=q):
                if q.full():
                    q.get_nowait()
                q.put_nowait(entry)
            try:
                loop.call_soon_threadsafe(put)
            except RuntimeError:  # loop closed
                pass
    return entry


def since(after_id: int = 0, limit: int = 500) -> list[dict]:
    with _lock:
        items = [e for e in _entries if e["id"] > after_id]
    return items[-limit:]


def subscribe() -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue(maxsize=500)
    with _lock:
        _subscribers.add(q)
    return q


def unsubscribe(q: asyncio.Queue) -> None:
    with _lock:
        _subscribers.discard(q)


def clear() -> None:
    with _lock:
        _entries.clear()


class timed:
    """with timed() as t: …  → t.ms"""
    def __enter__(self):
        self.t0 = time.perf_counter()
        self.ms = 0
        return self

    def __exit__(self, *exc):
        self.ms = round((time.perf_counter() - self.t0) * 1000)
        return False
