"""Touchstone management, Leiden community detection, and Hybrid Hunt routes."""

from __future__ import annotations

import json
import time

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.db.connection import get_conn
from app.jobs.queue import job_manager
from app.services import vault_events
from app.services.communion import (
    run_commune_bits,
    run_commune_touchstones,
    run_revalidate,
    run_synthesize,
)
from app.services.errors import BadRequest, Conflict
from app.services.hunt import absorb_unmatched, run_hunt, run_match_bits
from app.services.reason_refresh import reason_refresher
from app.services.tags import apply_and_publish, run_tag_merge_proposals
from app.services.touchstone_detection import detector, save_name_cache

router = APIRouter(tags=["touchstones_and_hunt"])


@router.get("/touchstones")
async def list_touchstones(category: str | None = None) -> dict:
    where = "WHERE t.category = ?" if category else ""
    params = [category] if category else []
    with get_conn() as conn:
        rows = conn.execute(
            f"""
            SELECT t.id, t.name, t.keyword, t.summary, t.category,
                   t.ideal_text, t.tags_json, t.theme_tags_json, t.timestamp,
                   (SELECT COUNT(*) FROM touchstone_bits tb WHERE tb.touchstone_id = t.id) AS member_count,
                   (SELECT COUNT(DISTINCT b.source_file)
                    FROM touchstone_bits tb JOIN bits b ON b.id = tb.bit_id
                    WHERE tb.touchstone_id = t.id) AS source_count
            FROM touchstones t
            {where}
            ORDER BY member_count DESC, t.timestamp DESC
            """,
            params,
        ).fetchall()

    items = [
        {
            **dict(r),
            "tags": json.loads(r["tags_json"] or "[]"),
            "theme_tags": json.loads(r["theme_tags_json"] or "[]"),
        }
        for r in rows
    ]
    return {"count": len(items), "touchstones": items}


@router.get("/touchstones/{touchstone_id}")
async def get_touchstone(touchstone_id: str) -> dict:
    with get_conn() as conn:
        ts = conn.execute("SELECT * FROM touchstones WHERE id = ?", (touchstone_id,)).fetchone()
        if ts is None:
            raise HTTPException(status_code=404, detail="Touchstone not found")
        members = conn.execute(
            """
            SELECT tb.*, b.title, b.summary, b.full_text, b.source_file, b.transcript_id
            FROM touchstone_bits tb
            JOIN bits b ON b.id = tb.bit_id
            WHERE tb.touchstone_id = ?
            ORDER BY tb.is_core DESC, tb.confidence DESC
            """,
            (touchstone_id,),
        ).fetchall()
        removed = conn.execute(
            """
            SELECT trb.bit_id, trb.created_at, b.title, b.source_file
            FROM touchstone_removed_bits trb
            JOIN bits b ON b.id = trb.bit_id
            WHERE trb.touchstone_id = ?
            """,
            (touchstone_id,),
        ).fetchall()

    d = dict(ts)
    for k in (
        "tags_json", "theme_tags_json", "user_reasons_json",
        "rejected_reasons_json", "match_info_json", "corrections_json",
        "related_ids_json", "ideal_text_versions_json",
    ):
        d[k.removesuffix("_json")] = json.loads(d.pop(k) or "[]")
    return {
        "touchstone": d,
        "members": [dict(m) for m in members],
        "removed_bits": [dict(r) for r in removed],
    }


class DetectRequest(BaseModel):
    model: str | None = None  # for auto-naming new touchstones
    naming: bool = True  # false right after a split/join (the browser's naming cooldown)
    rename_grown: bool = True  # also re-name auto-named touchstones that grew ≥ 25 %


@router.post("/touchstones/detect")
async def detect_touchstones(req: DetectRequest) -> dict:
    """Leiden detection + assembly with the existing touchstones + flow relations, written
    through the vault model; then auto-naming as a follow-up job. Concurrent requests
    coalesce into one more pass."""
    return detector.request(job_manager, req.model, req.naming, req.rename_grown)


@router.delete("/touchstones/name-cache")
def clear_name_cache() -> dict:
    """Forget learned auto-names (the browser calls this when touchstones are reset)."""
    with get_conn() as conn:
        save_name_cache(conn, {})
    reason_refresher.reset()  # touchstones were reset: forget reason-refresh baselines too
    return {"cleared": True}


class HuntTranscript(BaseModel):
    id: str | None = None
    name: str | None = None


class HuntRequest(BaseModel):
    model: str | None = None  # the user's selected model (Ollama name or claude / gemini:<variant>)
    transcript: HuntTranscript | None = None  # hunt one transcript's bits; omitted = everything


@router.post("/hunt")
async def start_hunt(req: HuntRequest) -> dict:
    """Start the hunt as a server job (one at a time). Results land in the vault change feed;
    progress (incl. last prompt/response and recent matches) on /jobs/{id}/events."""
    if job_manager.active("hunt"):
        raise Conflict("A hunt is already running.")
    transcript = req.transcript.model_dump() if req.transcript else None

    async def _run(on_progress):
        return await run_hunt(on_progress, model=req.model, transcript=transcript)

    return job_manager.submit("hunt", req.model_dump(), _run)


class MatchBitsRequest(BaseModel):
    bits: list[dict]  # client-shape bits as the browser has them (saved first)
    model: str | None = None


@router.post("/match-bits")
async def start_match_bits(req: MatchBitsRequest) -> dict:
    """Live matching for new/edited bits (after parse, split, join, baptize) as a job."""
    if not req.bits:
        raise BadRequest("No bits given")

    async def _run(on_progress):
        return await run_match_bits(on_progress, req.bits, model=req.model)

    return job_manager.submit("match_bits", {"bit_ids": [b.get("id") for b in req.bits], "model": req.model}, _run)


@router.post("/touchstones/absorb-unmatched")
def absorb_unmatched_route() -> dict:
    """Auto-assign: pull unassigned bits into touchstones they strongly match."""
    with get_conn() as conn:
        result = absorb_unmatched(conn, int(time.time() * 1000))
    if result["changed"]:
        vault_events.publish({"revision": result["revision"]})
    return result


class CommuneRequest(BaseModel):
    model: str | None = None
    bit_id: str | None = None  # pair communion for one bit; omitted = mass communion


@router.post("/communion/bits")
async def start_commune_bits(req: CommuneRequest) -> dict:
    """Re-verify matches pairwise (one bit or all) as a job."""
    async def _run(on_progress):
        return await run_commune_bits(on_progress, model=req.model, bit_id=req.bit_id)
    return job_manager.submit("commune_bits", req.model_dump(), _run)


class CommuneTouchstonesRequest(BaseModel):
    model: str | None = None
    touchstone_id: str | None = None  # omitted = every touchstone with criteria


@router.post("/communion/touchstones")
async def start_commune_touchstones(req: CommuneTouchstonesRequest) -> dict:
    """Score touchstone instances against their criteria (bless / damn / remove) as a job."""
    async def _run(on_progress):
        return await run_commune_touchstones(on_progress, model=req.model, touchstone_id=req.touchstone_id)
    return job_manager.submit("commune_touchstones", req.model_dump(), _run)


class SynthesizeRequest(BaseModel):
    model: str | None = None


@router.post("/touchstones/{touchstone_id}/synthesize")
async def start_synthesize(touchstone_id: str, req: SynthesizeRequest) -> dict:
    """Synthesize the touchstone's ideal text (kept as a version) as a job."""
    async def _run(on_progress):
        return await run_synthesize(on_progress, touchstone_id, model=req.model)
    return job_manager.submit("synthesize", {"touchstone_id": touchstone_id, **req.model_dump()}, _run)


class RevalidateRequest(BaseModel):
    bit_ids: list[str]
    model: str | None = None


@router.post("/matches/revalidate")
async def start_revalidate(req: RevalidateRequest) -> dict:
    """Re-judge the matches of bits whose boundaries changed, as a job."""
    async def _run(on_progress):
        return await run_revalidate(on_progress, req.bit_ids, model=req.model)
    return job_manager.submit("revalidate", req.model_dump(), _run)


class TagMergeRequest(BaseModel):
    model: str | None = None
    embed_model: str | None = None


@router.post("/tags/merge-proposals")
async def start_tag_merge_proposals(req: TagMergeRequest) -> dict:
    """Propose tag merges (lexical + LLM master list + embeddings) as a job; nothing is changed."""
    async def _run(on_progress):
        return await run_tag_merge_proposals(on_progress, model=req.model, embed_model=req.embed_model)
    return job_manager.submit("tag_merge_proposals", req.model_dump(), _run)


class TagMergeApply(BaseModel):
    mapping: dict[str, str]  # from → to


@router.post("/tags/merge")
def apply_tag_merge(req: TagMergeApply) -> dict:
    """Apply reviewed tag merges to every bit."""
    return apply_and_publish(req.mapping)


@router.get("/hunt/active")
async def active_hunt() -> dict:
    """The running hunt (to re-attach after a reload), or {"job": null}."""
    return {"job": job_manager.active("hunt")}
