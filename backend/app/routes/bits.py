"""Transcript, Bit, Search, Candidate Retrieval, and Single-Pass Parsing routes."""

from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException, Query

from app.db.connection import get_conn
from app.ml.matcher import match_bit_to_confirmed_touchstones
from app.ml.retrieval import (
    find_hybrid_bit_candidates,
    find_nearest_touchstones,
    search_bits_text,
)

router = APIRouter(tags=["transcripts_and_bits"])


# ─── Transcripts ──────────────────────────────────────────────────────────────


@router.get("/transcripts")
async def list_transcripts(limit: int = 200, offset: int = 0) -> dict:
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT t.id, t.name, LENGTH(t.text) AS char_count, t.play_hash,
                   t.rating, t.duration_sec, t.timestamp,
                   (SELECT COUNT(*) FROM bits b WHERE b.transcript_id = t.id) AS bit_count
            FROM transcripts t
            ORDER BY t.timestamp DESC
            LIMIT ? OFFSET ?
            """,
            (limit, offset),
        ).fetchall()
        total = conn.execute("SELECT COUNT(*) FROM transcripts").fetchone()[0]
    return {"total": total, "transcripts": [dict(r) for r in rows]}


@router.get("/transcripts/{transcript_id}")
async def get_transcript(transcript_id: str) -> dict:
    with get_conn() as conn:
        tr = conn.execute("SELECT * FROM transcripts WHERE id = ?", (transcript_id,)).fetchone()
        if tr is None:
            raise HTTPException(status_code=404, detail="Transcript not found")
        bits = conn.execute(
            """
            SELECT id, title, summary, full_text, start_char, end_char,
                   start_utterance_idx, end_utterance_idx, tags_json, keywords_json,
                   parsed_with_model, timestamp
            FROM bits
            WHERE transcript_id = ?
            ORDER BY start_char ASC
            """,
            (transcript_id,),
        ).fetchall()
        utterances = conn.execute(
            "SELECT idx, text, start_char, end_char, start_ms, end_ms FROM utterances "
            "WHERE transcript_id = ? ORDER BY idx ASC",
            (transcript_id,),
        ).fetchall()
    return {
        "transcript": dict(tr),
        "utterances": [dict(u) for u in utterances],
        "bits": [
            {
                **dict(b),
                "tags": json.loads(b["tags_json"] or "[]"),
                "keywords": json.loads(b["keywords_json"] or "[]"),
            }
            for b in bits
        ],
    }


# ─── Bits & Hybrid Search ─────────────────────────────────────────────────────


@router.get("/bits")
async def list_bits(
    limit: int = 100,
    offset: int = 0,
    source_file: str | None = None,
    unassigned_only: bool = False,
) -> dict:
    where = []
    params: list = []
    if source_file:
        where.append("b.source_file = ?")
        params.append(source_file)
    if unassigned_only:
        where.append(
            "NOT EXISTS (SELECT 1 FROM touchstone_bits tb "
            "JOIN touchstones t ON t.id = tb.touchstone_id "
            "WHERE tb.bit_id = b.id AND t.category = 'confirmed')"
        )
    where_sql = f"WHERE {' AND '.join(where)}" if where else ""

    with get_conn() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM bits b {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT b.id, b.transcript_id, b.source_file, b.title, b.summary,
                   b.full_text, b.start_char, b.end_char, b.tags_json,
                   b.keywords_json, b.parsed_with_model, b.timestamp
            FROM bits b
            {where_sql}
            ORDER BY b.timestamp DESC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()

    return {
        "total": total,
        "bits": [
            {
                **dict(r),
                "tags": json.loads(r["tags_json"] or "[]"),
                "keywords": json.loads(r["keywords_json"] or "[]"),
            }
            for r in rows
        ],
    }


@router.get("/bits/search")
async def search_bits(q: str = Query(..., min_length=1), limit: int = 30) -> dict:
    with get_conn() as conn:
        results = search_bits_text(conn, q, limit=limit)
    return {"query": q, "count": len(results), "results": results}


@router.get("/bits/{bit_id}")
async def get_bit(bit_id: str) -> dict:
    with get_conn() as conn:
        b = conn.execute("SELECT * FROM bits WHERE id = ?", (bit_id,)).fetchone()
        if b is None:
            raise HTTPException(status_code=404, detail="Bit not found")
        touchstones = conn.execute(
            """
            SELECT t.id, t.name, t.category, tb.is_core, tb.confidence,
                   tb.match_percentage, tb.relationship, tb.communion_status
            FROM touchstone_bits tb
            JOIN touchstones t ON t.id = tb.touchstone_id
            WHERE tb.bit_id = ?
            """,
            (bit_id,),
        ).fetchall()
        matches = conn.execute(
            """
            SELECT m.*,
                   CASE WHEN m.source_id = ? THEN m.target_id ELSE m.source_id END AS other_bit_id,
                   ob.title AS other_title, ob.source_file AS other_source_file
            FROM matches m
            JOIN bits ob ON ob.id = (CASE WHEN m.source_id = ? THEN m.target_id ELSE m.source_id END)
            WHERE m.source_id = ? OR m.target_id = ?
            ORDER BY m.match_percentage DESC
            """,
            (bit_id, bit_id, bit_id, bit_id),
        ).fetchall()

    d = dict(b)
    d["tags"] = json.loads(d.pop("tags_json") or "[]")
    d["keywords"] = json.loads(d.pop("keywords_json") or "[]")
    d["edit_history"] = json.loads(d.pop("edit_history_json") or "[]")
    return {
        "bit": d,
        "touchstones": [dict(t) for t in touchstones],
        "matches": [dict(m) for m in matches],
    }


@router.get("/bits/{bit_id}/candidates")
async def get_bit_candidates(
    bit_id: str,
    top_k: int = 16,
    touchstone_k: int = 5,
    cross_transcript_only: bool = True,
) -> dict:
    """Instant (<15ms) hybrid bit neighbors + nearest confirmed touchstone centroids."""
    with get_conn() as conn:
        exists = conn.execute("SELECT id, title FROM bits WHERE id = ?", (bit_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Bit not found")
        bit_cands = find_hybrid_bit_candidates(
            conn,
            source_bit_id=bit_id,
            top_k=top_k,
            cross_transcript_only=cross_transcript_only,
        )
        ts_cands = find_nearest_touchstones(conn, bit_id=bit_id, top_k=touchstone_k)
    return {
        "bit_id": bit_id,
        "title": exists["title"],
        "nearest_touchstones": [tc.__dict__ for tc in ts_cands],
        "hybrid_bit_candidates": [bc.__dict__ for bc in bit_cands],
    }


@router.post("/bits/{bit_id}/match-touchstones")
async def verify_bit_against_touchstones(bit_id: str, top_k: int = 3, model: str | None = None) -> dict:
    """Fast-path structured LLM fit check against top-K confirmed touchstone centroids."""
    with get_conn() as conn:
        suggestions = await match_bit_to_confirmed_touchstones(
            conn, bit_id=bit_id, top_k=top_k, model=model
        )
    return {"bit_id": bit_id, "suggestions": suggestions}


# ─── Bit Mix Operations (Join, Split, Delete) ─────────────────────────────────

