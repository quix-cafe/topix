"""Per-entity vault commands (P2 of docs/architecture/backend-ownership.md).

PUT/DELETE one entity, or POST a batch. Each request is its own transaction, bumps the vault
revision, notifies /vault/events subscribers and returns the patch envelope
{revision, changed, upserted: {entity: [...]}, deleted: {entity: [ids]}}.
"""

from __future__ import annotations

import time
from typing import Any

from fastapi import APIRouter, Body
from pydantic import BaseModel

from app.db.connection import get_conn
from app.services import vault_events
from app.services.errors import BadRequest
from app.services.vault_model import COMMAND_ENTITIES, apply_commands, apply_vault_batch, put_side_value

router = APIRouter(tags=["vault-commands"])


class Batch(BaseModel):
    upsert: list[dict[str, Any]] = []
    delete: list[str] = []


def _run(entity: str, upsert: list[dict], delete: list[str]) -> dict:
    if entity not in COMMAND_ENTITIES:
        raise BadRequest(f"Unknown or non-command collection: {entity}")
    try:
        with get_conn() as conn:
            patch = apply_commands(conn, entity, upsert, delete, int(time.time() * 1000))
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc
    if patch["changed"]:
        vault_events.publish({"revision": patch["revision"]})
    return patch


class Changes(BaseModel):
    upsert: list[dict[str, Any]] = []
    delete: list[str] = []


class VaultBatch(BaseModel):
    transcripts: Changes | None = None
    topics: Changes | None = None
    touchstones: Changes | None = None  # upsert items: {"category": ..., "touchstone": {...}}
    matches: Changes | None = None
    notes: Changes | None = None
    sets: Changes | None = None
    side: dict[str, Any] | None = None


@router.post("/vault/batch")
def vault_batch(batch: VaultBatch) -> dict:
    """Entity-level upserts/deletes across collections in one transaction (FK-ordered)."""
    try:
        with get_conn() as conn:
            result = apply_vault_batch(conn, batch.model_dump(exclude_none=True), int(time.time() * 1000))
    except (ValueError, KeyError) as exc:
        raise BadRequest(str(exc)) from exc
    if result["changed"]:
        vault_events.publish({"revision": result["revision"]})
    return result


@router.put("/vault/meta/{key}")
def put_side(key: str, value: Any = Body(...)) -> dict:
    """Replace a whole-value side key (noteListMeta, removedJournals)."""
    try:
        with get_conn() as conn:
            patch = put_side_value(conn, key, value, int(time.time() * 1000))
    except ValueError as exc:
        raise BadRequest(str(exc)) from exc
    if patch["changed"]:
        vault_events.publish({"revision": patch["revision"]})
    return patch


@router.put("/vault/{entity}/{item_id}")
def put_entity(entity: str, item_id: str, item: dict[str, Any]) -> dict:
    return _run(entity, [{**item, "id": item_id}], [])


@router.delete("/vault/{entity}/{item_id}")
def delete_entity(entity: str, item_id: str) -> dict:
    return _run(entity, [], [item_id])


@router.post("/vault/{entity}/batch")
def batch_entities(entity: str, batch: Batch) -> dict:
    return _run(entity, batch.upsert, batch.delete)
