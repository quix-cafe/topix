"""/api/notes/*: raw notes from ClickUp, Google Keep and journals for the Notes tab."""

from __future__ import annotations

from fastapi import APIRouter

from app.services import notes_import

router = APIRouter(tags=["notes-import"])


@router.get("/notes/clickup")
async def get_clickup_notes():
    return {"notes": notes_import.clickup_notes()}


@router.get("/notes/keep")
async def get_keep_notes():
    return {"notes": notes_import.keep_notes()}


@router.get("/notes/journals")
async def get_journal_notes():
    return {"notes": notes_import.journal_notes()}
