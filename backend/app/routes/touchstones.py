"""Touchstone management, Leiden community detection, and Hybrid Hunt routes."""

from __future__ import annotations

import json
import time

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.config import settings
from app.db.connection import get_conn
from app.jobs.queue import job_manager
from app.ml.clustering import detect_touchstone_clusters_leiden, persist_possible_touchstones
from app.ml.embeddings import rebuild_touchstone_centroids, sync_bit_embeddings
from app.ml.matcher import hunt_bits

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


class HuntRequest(BaseModel):
    transcript_id: str | None = None
    bit_ids: list[str] | None = None
    unassigned_only: bool = True
    top_k_candidates: int = 12
    batch_size: int = 4
    model: str | None = None
    verify_borderline: bool = True


@router.post("/hunt")
async def start_hunt(req: HuntRequest) -> dict:
    """Launch a background Hybrid Retrieval + Structured LLM Judge hunt job."""
    with get_conn() as conn:
        if req.bit_ids:
            target_ids = req.bit_ids
        elif req.transcript_id:
            rows = conn.execute(
                "SELECT id FROM bits WHERE transcript_id = ?", (req.transcript_id,)
            ).fetchall()
            target_ids = [r["id"] for r in rows]
        elif req.unassigned_only:
            rows = conn.execute(
                """
                SELECT b.id FROM bits b
                WHERE NOT EXISTS (
                    SELECT 1 FROM touchstone_bits tb
                    JOIN touchstones t ON t.id = tb.touchstone_id
                    WHERE tb.bit_id = b.id AND t.category = 'confirmed'
                )
                """
            ).fetchall()
            target_ids = [r["id"] for r in rows]
        else:
            target_ids = None

    async def _run(on_progress):
        with get_conn() as conn:
            await sync_bit_embeddings(conn, bit_ids=target_ids, on_progress=on_progress)
            return await hunt_bits(
                conn,
                bit_ids=target_ids,
                top_k_candidates=req.top_k_candidates,
                batch_size=req.batch_size,
                model=req.model,
                verify_borderline=req.verify_borderline,
                on_progress=on_progress,
            )

    return job_manager.submit(
        "hunt",
        {"target_count": len(target_ids) if target_ids is not None else "all", **req.model_dump()},
        _run,
    )
