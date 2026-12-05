"""Touchstone management, Leiden community detection, and Hybrid Hunt routes."""

from __future__ import annotations

import json
import time

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.config import settings
from app.db.connection import get_conn
from app.jobs.queue import job_manager
from app.services import vault_events
from app.services.errors import BadRequest, Conflict
from app.services.communion import run_commune_bits, run_commune_touchstones, run_revalidate, run_synthesize
from app.services.tags import apply_and_publish, run_tag_merge_proposals
from app.services.hunt import absorb_unmatched, run_hunt, run_match_bits
from app.ml.clustering import detect_touchstone_clusters_leiden, persist_possible_touchstones
from app.ml.embeddings import rebuild_touchstone_centroids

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


@router.post("/touchstones/{touchstone_id}/confirm")
async def confirm_touchstone(touchstone_id: str) -> dict:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE touchstones SET category = 'confirmed', timestamp = ? WHERE id = ?",
            (int(time.time() * 1000), touchstone_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Touchstone not found")
        conn.commit()
        rebuild_touchstone_centroids(conn, touchstone_ids=[touchstone_id])
    return {"touchstone_id": touchstone_id, "category": "confirmed"}


@router.post("/touchstones/{touchstone_id}/reject")
async def reject_touchstone(touchstone_id: str) -> dict:
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE touchstones SET category = 'rejected', timestamp = ? WHERE id = ?",
            (int(time.time() * 1000), touchstone_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Touchstone not found")
        conn.execute("DELETE FROM touchstones_vec WHERE touchstone_id = ?", (touchstone_id,))
        conn.execute("DELETE FROM touchstone_embedding_meta WHERE touchstone_id = ?", (touchstone_id,))
        conn.commit()
    return {"touchstone_id": touchstone_id, "category": "rejected"}


class UpdateTouchstoneRequest(BaseModel):
    name: str | None = None
    keyword: str | None = None
    ideal_text: str | None = None
    theme_tags: list[str] | None = None
    user_reasons: list[str] | None = None


@router.patch("/touchstones/{touchstone_id}")
async def update_touchstone(touchstone_id: str, req: UpdateTouchstoneRequest) -> dict:
    updates: dict = {}
    if req.name is not None:
        updates["name"] = req.name.strip()
        updates["manual_name"] = 1
    if req.keyword is not None:
        updates["keyword"] = req.keyword.strip() or None
    if req.ideal_text is not None:
        updates["ideal_text"] = req.ideal_text
        updates["manual_ideal_text"] = 1
    if req.theme_tags is not None:
        updates["theme_tags_json"] = json.dumps(req.theme_tags, ensure_ascii=False)
    if req.user_reasons is not None:
        updates["user_reasons_json"] = json.dumps(req.user_reasons, ensure_ascii=False)

    if not updates:
        return {"updated": False}

    updates["timestamp"] = int(time.time() * 1000)
    set_clause = ", ".join(f"{k} = ?" for k in updates)
    with get_conn() as conn:
        cur = conn.execute(
            f"UPDATE touchstones SET {set_clause} WHERE id = ?",
            [*updates.values(), touchstone_id],
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Touchstone not found")
        conn.commit()
    return {"updated": True, "touchstone_id": touchstone_id}


class MergeTouchstonesRequest(BaseModel):
    target_id: str
    source_id: str


@router.post("/touchstones/merge")
async def merge_touchstones(req: MergeTouchstonesRequest) -> dict:
    """Merge source_id into target_id: moves all members, unions tags/criteria/exclusions, deletes source."""
    if req.target_id == req.source_id:
        raise HTTPException(status_code=400, detail="Cannot merge a touchstone into itself")

    now_ms = int(time.time() * 1000)
    with get_conn() as conn:
        tgt = conn.execute("SELECT * FROM touchstones WHERE id = ?", (req.target_id,)).fetchone()
        src = conn.execute("SELECT * FROM touchstones WHERE id = ?", (req.source_id,)).fetchone()
        if tgt is None or src is None:
            raise HTTPException(status_code=404, detail="One or both touchstones not found")

        # Move member bits
        src_members = conn.execute(
            "SELECT * FROM touchstone_bits WHERE touchstone_id = ?", (req.source_id,)
        ).fetchall()
        moved = 0
        for m in src_members:
            cur = conn.execute(
                """
                INSERT OR IGNORE INTO touchstone_bits
                    (touchstone_id, bit_id, is_core, instance_number, confidence,
                     match_percentage, relationship, communion_status, communion_score,
                     communion_reasoning, extra_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    req.target_id, m["bit_id"], m["is_core"], m["instance_number"],
                    m["confidence"], m["match_percentage"], m["relationship"],
                    m["communion_status"], m["communion_score"], m["communion_reasoning"],
                    m["extra_json"],
                ),
            )
            moved += cur.rowcount

        # Carry over exclusions that aren't now members of target
        conn.execute(
            """
            INSERT OR IGNORE INTO touchstone_removed_bits (touchstone_id, bit_id, created_at)
            SELECT ?, bit_id, created_at FROM touchstone_removed_bits
            WHERE touchstone_id = ?
              AND bit_id NOT IN (SELECT bit_id FROM touchstone_bits WHERE touchstone_id = ?)
            """,
            (req.target_id, req.source_id, req.target_id),
        )

        # Union theme_tags and user_reasons
        theme_tags = list(
            dict.fromkeys(
                json.loads(tgt["theme_tags_json"] or "[]") + json.loads(src["theme_tags_json"] or "[]")
            )
        )
        user_reasons = list(
            dict.fromkeys(
                json.loads(tgt["user_reasons_json"] or "[]") + json.loads(src["user_reasons_json"] or "[]")
            )
        )
        ideal_text = tgt["ideal_text"] or src["ideal_text"]

        conn.execute(
            """
            UPDATE touchstones
            SET theme_tags_json = ?, user_reasons_json = ?, ideal_text = ?, timestamp = ?
            WHERE id = ?
            """,
            (
                json.dumps(theme_tags, ensure_ascii=False),
                json.dumps(user_reasons, ensure_ascii=False),
                ideal_text,
                now_ms,
                req.target_id,
            ),
        )

        # Delete source touchstone and its vector
        conn.execute("DELETE FROM touchstones_vec WHERE touchstone_id = ?", (req.source_id,))
        conn.execute("DELETE FROM touchstone_embedding_meta WHERE touchstone_id = ?", (req.source_id,))
        conn.execute("DELETE FROM touchstones WHERE id = ?", (req.source_id,))
        conn.commit()

        if tgt["category"] == "confirmed":
            rebuild_touchstone_centroids(conn, touchstone_ids=[req.target_id])

    return {"target_id": req.target_id, "merged_from": req.source_id, "bits_moved": moved}


@router.post("/touchstones/{touchstone_id}/bits/{bit_id}")
async def add_bit_to_touchstone(touchstone_id: str, bit_id: str, is_core: bool = False) -> dict:
    with get_conn() as conn:
        ts = conn.execute("SELECT category FROM touchstones WHERE id = ?", (touchstone_id,)).fetchone()
        if ts is None:
            raise HTTPException(status_code=404, detail="Touchstone not found")
        bit = conn.execute("SELECT 1 FROM bits WHERE id = ?", (bit_id,)).fetchone()
        if bit is None:
            raise HTTPException(status_code=404, detail="Bit not found")

        # If previously removed, un-exclude it since the user is explicitly adding it
        conn.execute(
            "DELETE FROM touchstone_removed_bits WHERE touchstone_id = ? AND bit_id = ?",
            (touchstone_id, bit_id),
        )
        cnt = conn.execute(
            "SELECT COUNT(*) FROM touchstone_bits WHERE touchstone_id = ?", (touchstone_id,)
        ).fetchone()[0]
        conn.execute(
            """
            INSERT OR REPLACE INTO touchstone_bits
                (touchstone_id, bit_id, is_core, instance_number, confidence,
                 match_percentage, relationship)
            VALUES (?, ?, ?, ?, 1.0, 100, 'same_bit')
            """,
            (touchstone_id, bit_id, 1 if is_core else 0, cnt + 1),
        )
        conn.commit()
        if ts["category"] == "confirmed":
            rebuild_touchstone_centroids(conn, touchstone_ids=[touchstone_id])
    return {"touchstone_id": touchstone_id, "bit_id": bit_id, "added": True}


@router.delete("/touchstones/{touchstone_id}/bits/{bit_id}")
async def remove_bit_from_touchstone(touchstone_id: str, bit_id: str) -> dict:
    """Remove a bit from a touchstone and record an explicit (touchstone, bit) exclusion."""
    now_ms = int(time.time() * 1000)
    with get_conn() as conn:
        ts = conn.execute("SELECT category FROM touchstones WHERE id = ?", (touchstone_id,)).fetchone()
        if ts is None:
            raise HTTPException(status_code=404, detail="Touchstone not found")
        conn.execute(
            "DELETE FROM touchstone_bits WHERE touchstone_id = ? AND bit_id = ?",
            (touchstone_id, bit_id),
        )
        conn.execute(
            """
            INSERT OR IGNORE INTO touchstone_removed_bits (touchstone_id, bit_id, created_at)
            VALUES (?, ?, ?)
            """,
            (touchstone_id, bit_id, now_ms),
        )
        conn.commit()
        if ts["category"] == "confirmed":
            rebuild_touchstone_centroids(conn, touchstone_ids=[touchstone_id])
    return {"touchstone_id": touchstone_id, "bit_id": bit_id, "removed": True, "excluded": True}


class DetectRequest(BaseModel):
    resolution: float = settings.leiden_resolution
    min_edge_score: float = settings.leiden_min_edge_score
    persist_possible: bool = False
    include_confirmed_bits: bool = False


@router.post("/touchstones/detect")
async def detect_touchstones(req: DetectRequest) -> dict:
    """Run Phase-0-validated Leiden community detection on the match graph."""
    with get_conn() as conn:
        result = detect_touchstone_clusters_leiden(
            conn,
            resolution=req.resolution,
            min_edge_score=req.min_edge_score,
            include_confirmed_bits=req.include_confirmed_bits,
        )
        if req.persist_possible and not req.include_confirmed_bits:
            result["persisted_possible"] = persist_possible_touchstones(
                conn, result["possible_clusters"], replace_existing_possible=True
            )
    return result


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
