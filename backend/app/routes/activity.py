"""Activity log for the DEBUG panel (services/activity.py): recent entries and a live stream."""

from __future__ import annotations

import asyncio
import json
import time

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from app.services import activity

router = APIRouter(tags=["activity"])
STREAM_LIFETIME_S = 25


@router.get("/activity")
def recent(after: int = 0, limit: int = 500) -> dict:
    return {"entries": activity.since(after, limit)}


@router.delete("/activity")
def clear() -> dict:
    activity.clear()
    return {"cleared": True}


@router.get("/activity/events")
async def events(request: Request, after: int = 0):
    """SSE: missed entries first (after `after`, or the Last-Event-ID on reconnect), then live ones.
    Each stream ends after STREAM_LIFETIME_S and EventSource reconnects (keeps --reload snappy)."""
    try:
        after = max(after, int(request.headers.get("last-event-id") or 0))
    except ValueError:
        pass
    q = activity.subscribe()

    async def stream():
        deadline = time.monotonic() + STREAM_LIFETIME_S
        sent = after
        try:
            yield "retry: 1000\n\n"
            for e in activity.since(after, 500):
                sent = e["id"]
                yield f"id: {e['id']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n"
            while time.monotonic() < deadline and not await request.is_disconnected():
                try:
                    e = await asyncio.wait_for(q.get(), timeout=min(10.0, max(0.1, deadline - time.monotonic())))
                except TimeoutError:
                    yield ": keep-alive\n\n"
                    continue
                if e["id"] <= sent:
                    continue
                sent = e["id"]
                yield f"id: {e['id']}\ndata: {json.dumps(e, ensure_ascii=False)}\n\n"
        finally:
            activity.unsubscribe(q)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})
