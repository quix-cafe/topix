"""/api/export/obsidian*: preview, vault state, write, and single-level undo."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter

from app.services import obsidian_sync

router = APIRouter(tags=["obsidian"])


@router.post("/export/obsidian/preview")
async def obsidian_preview(body: dict[str, Any]):
    return obsidian_sync.preview(body.get("files"))


@router.get("/export/obsidian/state")
async def obsidian_state():
    return obsidian_sync.state()


@router.post("/export/obsidian")
async def obsidian_write(body: dict[str, Any]):
    return obsidian_sync.write(body.get("files"))


@router.post("/export/obsidian/undo")
async def obsidian_undo():
    return obsidian_sync.undo()
