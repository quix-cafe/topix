"""Fan-out of vault revision bumps to Server-Sent-Event subscribers.

`publish()` is thread-safe (sync routes run in the threadpool); subscribers are asyncio
queues on the server's event loop.
"""

from __future__ import annotations

import asyncio
import threading

_lock = threading.Lock()
_subscribers: set[asyncio.Queue] = set()
_loop: asyncio.AbstractEventLoop | None = None


def bind_loop(loop: asyncio.AbstractEventLoop) -> None:
    global _loop
    _loop = loop


def subscribe() -> asyncio.Queue:
    q: asyncio.Queue = asyncio.Queue(maxsize=100)
    with _lock:
        _subscribers.add(q)
    return q


def unsubscribe(q: asyncio.Queue) -> None:
    with _lock:
        _subscribers.discard(q)


def publish(event: dict) -> None:
    loop = _loop
    if loop is None:
        return
    with _lock:
        targets = list(_subscribers)
    for q in targets:
        def put(q=q):
            if q.full():  # slow consumer: drop the oldest, the newest revision is what matters
                q.get_nowait()
            q.put_nowait(event)
        loop.call_soon_threadsafe(put)
