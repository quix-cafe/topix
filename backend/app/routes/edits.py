"""LLM edits to bits and touchstones as jobs (services/llm_edits.py). Results reach every tab
through the vault change feed; progress on /jobs/{id}/events."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.jobs.queue import job_manager
from app.services import llm_edits
from app.services.errors import BadRequest

router = APIRouter(tags=["edits"])


class BitMetadataRequest(BaseModel):
    bit_ids: list[str]
    model: str | None = None
    mode: str = "baptize"  # baptize | split_baptize | join_baptize | retag | phantom
    then_match: bool = False  # live-match the bits afterwards
    delay_s: float = 0  # e.g. 60 after a split, so unwanted pieces can be deleted first


@router.post("/bits/metadata")
async def bit_metadata(req: BitMetadataRequest) -> dict:
    if req.mode not in llm_edits.BAPTIZE_MODES:
        raise BadRequest(f"unknown mode {req.mode}")
    if not req.bit_ids:
        raise BadRequest("no bits given")

    async def _run(on_progress):
        return await llm_edits.run_bit_metadata(on_progress, req.bit_ids, req.model, req.mode, req.then_match,
                                                min(req.delay_s, 600))
    return job_manager.submit("bit_metadata", req.model_dump(), _run)


class ModelRequest(BaseModel):
    model: str | None = None


@router.post("/bits/{bit_id}/reparse-tags")
async def reparse_tags(bit_id: str, req: ModelRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_reparse_tags(on_progress, bit_id, req.model)
    return job_manager.submit("reparse_tags", {"bit_id": bit_id, **req.model_dump()}, _run)


@router.post("/touchstones/{touchstone_id}/refresh-reasons")
async def refresh_reasons(touchstone_id: str, req: ModelRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_refresh_reasons(on_progress, touchstone_id, req.model)
    return job_manager.submit("refresh_reasons", {"touchstone_id": touchstone_id, **req.model_dump()}, _run)


class ThemeTagsRequest(BaseModel):
    model: str | None = None
    touchstone_ids: list[str] | None = None  # omitted = every untagged confirmed/possible touchstone


@router.post("/touchstones/theme-tags")
async def theme_tags(req: ThemeTagsRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_theme_tags(on_progress, req.touchstone_ids, req.model)
    return job_manager.submit("theme_tags", req.model_dump(), _run)


@router.post("/touchstones/modernize-titles")
async def modernize_titles(req: ModelRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_modernize_titles(on_progress, req.model)
    return job_manager.submit("modernize_titles", req.model_dump(), _run)


class MergeRequest(BaseModel):
    source_id: str
    target_id: str
    model: str | None = None


@router.post("/touchstones/merge")
async def merge(req: MergeRequest) -> dict:
    if req.source_id == req.target_id:
        raise BadRequest("source and target are the same touchstone")

    async def _run(on_progress):
        return await llm_edits.run_merge(on_progress, req.source_id, req.target_id, req.model)
    return job_manager.submit("merge_touchstones", req.model_dump(), _run)


# ─── text-based maintenance (instant commands, no LLM) ───────────────────────────

class PruneRequest(BaseModel):
    touchstone_id: str | None = None  # omitted = every touchstone


@router.post("/maintenance/prune")
def prune(req: PruneRequest) -> dict:
    """Cap internal match scores by text overlap and prune bits the text doesn't support."""
    from app.services import maintenance
    return maintenance.prune(req.touchstone_id)


class RecalcRequest(BaseModel):
    bit_id: str | None = None  # omitted = every match


@router.post("/maintenance/recalc")
def recalc(req: RecalcRequest) -> dict:
    """Cap match scores by text overlap and rebuild touchstone match info."""
    from app.services import maintenance
    return maintenance.recalc(req.bit_id)
