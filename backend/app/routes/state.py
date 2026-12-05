"""Vault state API: whole-vault read (/state/load), change feed (/vault/changes, SSE
/vault/events) and DB backups. Writes go through routes/vault_commands.py (entity commands,
/vault/batch, /vault/import).

Handlers are plain `def` (run in the threadpool): their blocking SQLite work would otherwise
stall the event loop and every other request (e.g. /health). Only the SSE stream is async.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from app.db.connection import get_conn
from app.services import backups, vault_events
from app.services.vault_migration import is_authoritative
from app.services.vault_model import changes_since, current_revision, read_vault

router = APIRouter(tags=["state"])
log = logging.getLogger(__name__)

STREAM_LIFETIME_S = 25


@router.get("/state/load")
def v2_state_load() -> dict:
    """The whole vault in client shape, built from the tables. `hasSnapshot` is false until a
    client has pushed its vault (the tables may then hold an older import — not authoritative)."""
    with get_conn() as conn:
        return {**read_vault(conn), "hasSnapshot": is_authoritative(conn), "revision": current_revision(conn)}


@router.get("/vault/changes")
def v2_vault_changes(since: int = 0) -> dict:
    """Entities changed after revision `since` (see vault_model.changes_since)."""
    with get_conn() as conn:
        return changes_since(conn, since)


@router.get("/vault/events")
async def v2_vault_events(request: Request):
    """SSE stream of `{"revision": n}` (or `{"reset": true}` after a restore)."""
    q = vault_events.subscribe()

    async def stream():
        # Each stream ends after STREAM_LIFETIME_S; EventSource reconnects (retry: 1s) and
        # resumes from its known revision. An endless stream would block uvicorn's graceful
        # shutdown — and with it every --reload — for as long as a tab stays open.
        deadline = time.monotonic() + STREAM_LIFETIME_S
        try:
            with get_conn() as conn:
                yield f"retry: 1000\ndata: {json.dumps({'revision': current_revision(conn)})}\n\n"
            while time.monotonic() < deadline and not await request.is_disconnected():
                try:
                    event = await asyncio.wait_for(q.get(), timeout=min(10.0, max(0.1, deadline - time.monotonic())))
                    yield f"data: {json.dumps(event)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            vault_events.unsubscribe(q)

    return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


@router.get("/state/backups")
def v2_list_backups() -> dict:
    return {"backups": backups.list_backups()}


@router.post("/state/backups")
def v2_make_backup() -> dict:
    return {"ok": True, "name": backups.make_backup("manual")}


@router.post("/state/backups/{name}/restore")
def v2_restore_backup(name: str) -> dict:
    """Restore a DB backup over the live database; clients reload the vault."""
    safety = backups.restore_backup(name)
    vault_events.publish({"reset": True})
    return {"ok": True, "restored": name, "safetyBackup": safety}
