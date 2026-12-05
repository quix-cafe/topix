"""Vault state API. The relational tables are the source of truth (see
docs/architecture/backend-ownership.md); these endpoints bridge the client's whole-collection
saves onto them until per-collection commands replace /state/sync (P2).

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
from pydantic import BaseModel, ConfigDict

from app.db.connection import get_conn
from app.services import backups, vault_events
from app.services.vault_migration import is_authoritative, mark_authoritative
from app.services.vault_model import COMMAND_ENTITIES, COMMAND_SIDE_KEYS, changes_since, current_revision, import_vault, read_vault

router = APIRouter(tags=["state"])
log = logging.getLogger(__name__)

STREAM_LIFETIME_S = 25
SHRINK_RATIO = 0.8  # back up first when a sync drops a collection below 80% of its size


class VaultSyncPayload(BaseModel):
    # Other client-owned keys (noteListMeta, removedJournals, …) are accepted as-is.
    model_config = ConfigDict(extra="allow")

    transcripts: list[dict] | None = None
    topics: list[dict] | None = None
    matches: list[dict] | None = None
    touchstones: dict | None = None
    notes: list[dict] | None = None
    sets: list[dict] | None = None
    universalCorrections: list[dict] | None = None


COUNT_SQL = {
    "transcripts": "SELECT COUNT(*) FROM transcripts",
    "topics": "SELECT COUNT(*) FROM bits",
    "matches": "SELECT COUNT(*) FROM matches",
    "notes": "SELECT COUNT(*) FROM notes",
    "sets": "SELECT COUNT(*) FROM sets",
    "touchstones": "SELECT COUNT(*) FROM touchstones",
}


def _incoming_size(key: str, value) -> int:
    if key == "touchstones":
        return sum(len(value.get(c) or []) for c in ("confirmed", "possible", "rejected"))
    return len(value)


def _shrinks(conn, payload: dict) -> list[str]:
    out = []
    for key, sql in COUNT_SQL.items():
        if payload.get(key) is None:
            continue
        before, after = conn.execute(sql).fetchone()[0], _incoming_size(key, payload[key])
        if before > 0 and after < before * SHRINK_RATIO:
            out.append(f"{key} {before}→{after}")
    return out


@router.post("/state/sync")
def v2_state_sync(req: VaultSyncPayload) -> dict:
    """Write the client's collections to the tables (exact per collection; unchanged rows are
    skipped). Takes a DB backup first if a collection shrinks sharply, else at most hourly."""
    now_ms = int(time.time() * 1000)
    payload = req.model_dump(exclude_none=True)
    # Collections written by per-entity commands are no longer accepted whole (a stale tab
    # re-sending them would revert command writes).
    ignored = sorted(k for k in COMMAND_ENTITIES | COMMAND_SIDE_KEYS if k in payload)
    for k in ignored:
        payload.pop(k)
    with get_conn() as conn:
        shrunk = _shrinks(conn, payload)
    if shrunk:
        name = backups.make_backup("before-shrink")
        log.warning("state/sync shrinks %s — backed up to %s", ", ".join(shrunk), name)
    else:
        backups.backup_if_due()
    with get_conn() as conn:
        counts = import_vault(conn, payload, now_ms)
        mark_authoritative(conn)
    if counts["changed"]:
        vault_events.publish({"revision": counts["revision"]})
    return {"ok": True, "syncedAt": now_ms, **counts, **({"ignored": ignored} if ignored else {})}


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
