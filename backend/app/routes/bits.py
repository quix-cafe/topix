"""Transcript, Bit, Search, Candidate Retrieval, and Single-Pass Parsing routes."""

from __future__ import annotations

import json
import time
import uuid

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.db.connection import get_conn, rebuild_bit_fts
from app.jobs.queue import job_manager
from app.ml.embeddings import sync_bit_embeddings
from app.ml.matcher import match_bit_to_confirmed_touchstones
from app.ml.parser import parse_transcript_indexed, save_parsed_transcript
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


class CreateTranscriptRequest(BaseModel):
    name: str
    text: str
    play_hash: str | None = None
    audio_path: str | None = None


@router.post("/transcripts")
async def create_transcript(req: CreateTranscriptRequest) -> dict:
    tid = uuid.uuid4().hex[:8]
    now_ms = int(time.time() * 1000)
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO transcripts (id, name, text, play_hash, audio_path, timestamp)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (tid, req.name, req.text, req.play_hash, req.audio_path, now_ms),
        )
        conn.commit()
    return {"id": tid, "name": req.name, "char_count": len(req.text), "timestamp": now_ms}


class ParseTranscriptRequest(BaseModel):
    model: str | None = None
    granularity: str = "standard"
    replace_existing: bool = True
    embed_after: bool = True


@router.post("/transcripts/{transcript_id}/parse")
async def parse_transcript(transcript_id: str, req: ParseTranscriptRequest) -> dict:
    with get_conn() as conn:
        tr = conn.execute("SELECT id, name, text FROM transcripts WHERE id = ?", (transcript_id,)).fetchone()
        if tr is None:
            raise HTTPException(status_code=404, detail="Transcript not found")
        tr_data = dict(tr)
        # Preserve existing timed utterances if transcript was transcribed with word timestamps
        utt_rows = conn.execute(
            "SELECT idx, text, start_char, end_char, start_ms, end_ms FROM utterances "
            "WHERE transcript_id = ? ORDER BY idx ASC",
            (transcript_id,),
        ).fetchall()

    from app.ml.parser import Utterance
    existing_utts = (
        [
            Utterance(
                idx=r["idx"],
                text=r["text"],
                start_char=r["start_char"],
                end_char=r["end_char"],
                start_ms=r["start_ms"],
                end_ms=r["end_ms"],
            )
            for r in utt_rows
        ]
        if utt_rows and any(r["start_ms"] is not None for r in utt_rows)
        else None
    )

    async def _run(on_progress):
        on_progress(0, 2, f'Parsing "{tr_data["name"]}" ({req.granularity})...')
        utts, bits = await parse_transcript_indexed(
            transcript_text=tr_data["text"],
            transcript_id=tr_data["id"],
            source_file=tr_data["name"],
            model=req.model,
            utterances=existing_utts,
            granularity=req.granularity,
        )
        with get_conn() as conn:
            save_parsed_transcript(
                conn,
                transcript_id=tr_data["id"],
                utterances=utts,
                bits=bits,
                replace_existing_bits=req.replace_existing,
            )
            on_progress(1, 2, f"Saved {len(bits)} bits across {len(utts)} utterances")
            embed_res = None
            if req.embed_after and bits:
                embed_res = await sync_bit_embeddings(
                    conn, bit_ids=[b["id"] for b in bits]
                )
        on_progress(2, 2, f"Done: {len(bits)} bits parsed")
        return {
            "transcript_id": tr_data["id"],
            "utterances": len(utts),
            "bits_created": len(bits),
            "bit_ids": [b["id"] for b in bits],
            "embeddings": embed_res,
        }

    return job_manager.submit("parse_transcript", {"transcript_id": transcript_id, **req.model_dump()}, _run)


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


class UpdateBitRequest(BaseModel):
    title: str | None = None
    summary: str | None = None
    full_text: str | None = None
    start_char: int | None = None
    end_char: int | None = None
    tags: list[str] | None = None
    keywords: list[str] | None = None


@router.patch("/bits/{bit_id}")
async def update_bit(bit_id: str, req: UpdateBitRequest) -> dict:
    updates = {}
    if req.title is not None:
        updates["title"] = req.title
    if req.summary is not None:
        updates["summary"] = req.summary
    if req.full_text is not None:
        updates["full_text"] = req.full_text
    if req.start_char is not None:
        updates["start_char"] = req.start_char
    if req.end_char is not None:
        updates["end_char"] = req.end_char
    if req.tags is not None:
        updates["tags_json"] = json.dumps(req.tags, ensure_ascii=False)
    if req.keywords is not None:
        updates["keywords_json"] = json.dumps(req.keywords, ensure_ascii=False)

    if not updates:
        return {"updated": False}

    set_clause = ", ".join(f"{k} = ?" for k in updates)
    with get_conn() as conn:
        exists = conn.execute("SELECT 1 FROM bits WHERE id = ?", (bit_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Bit not found")
        conn.execute(f"UPDATE bits SET {set_clause} WHERE id = ?", [*updates.values(), bit_id])
        rebuild_bit_fts(conn, bit_id)
        conn.commit()
    return {"updated": True, "bit_id": bit_id}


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


class JoinBitsRequest(BaseModel):
    first_bit_id: str
    second_bit_id: str
    title: str | None = None


@router.post("/bits/join")
async def join_bits(req: JoinBitsRequest) -> dict:
    """Join two bits from the same transcript into one clean bit without re-parsing."""
    if req.first_bit_id == req.second_bit_id:
        raise HTTPException(status_code=400, detail="Cannot join a bit with itself")

    now_ms = int(time.time() * 1000)
    with get_conn() as conn:
        b1 = conn.execute("SELECT * FROM bits WHERE id = ?", (req.first_bit_id,)).fetchone()
        b2 = conn.execute("SELECT * FROM bits WHERE id = ?", (req.second_bit_id,)).fetchone()
        if b1 is None or b2 is None:
            raise HTTPException(status_code=404, detail="One or both bits not found")
        if b1["transcript_id"] != b2["transcript_id"]:
            raise HTTPException(status_code=400, detail="Bits must belong to the same transcript")

        # Order by start_char
        first, second = (b1, b2) if b1["start_char"] <= b2["start_char"] else (b2, b1)
        start_char = min(first["start_char"], second["start_char"])
        end_char = max(first["end_char"], second["end_char"])

        tr = (
            conn.execute("SELECT text FROM transcripts WHERE id = ?", (first["transcript_id"],)).fetchone()
            if first["transcript_id"]
            else None
        )
        if tr and end_char > start_char and end_char <= len(tr["text"]):
            full_text = tr["text"][start_char:end_char]
        else:
            full_text = f"{first['full_text'].rstrip()}\n{second['full_text'].lstrip()}".strip()

        tags = list(dict.fromkeys(json.loads(first["tags_json"] or "[]") + json.loads(second["tags_json"] or "[]")))
        keywords = list(
            dict.fromkeys(json.loads(first["keywords_json"] or "[]") + json.loads(second["keywords_json"] or "[]"))
        )
        title = (req.title or first["title"] or second["title"]).strip()
        summary = first["summary"] or second["summary"]

        # Update kept bit (`first`) and delete absorbed bit (`second`)
        conn.execute(
            """
            UPDATE bits
            SET title = ?, summary = ?, full_text = ?, start_char = ?, end_char = ?,
                end_utterance_idx = ?, tags_json = ?, keywords_json = ?, timestamp = ?
            WHERE id = ?
            """,
            (
                title,
                summary,
                full_text,
                start_char,
                end_char,
                second["end_utterance_idx"],
                json.dumps(tags, ensure_ascii=False),
                json.dumps(keywords, ensure_ascii=False),
                now_ms,
                first["id"],
            ),
        )
        conn.execute("DELETE FROM bits_fts WHERE bit_id = ?", (second["id"],))
        conn.execute("DELETE FROM bits_vec WHERE bit_id = ?", (second["id"],))
        conn.execute("DELETE FROM bit_embedding_meta WHERE bit_id = ?", (first["id"],))
        conn.execute("DELETE FROM bits WHERE id = ?", (second["id"],))
        rebuild_bit_fts(conn, first["id"])
        conn.commit()

    return {
        "kept_bit_id": first["id"],
        "removed_bit_id": second["id"],
        "title": title,
        "start_char": start_char,
        "end_char": end_char,
    }


class SplitBitRequest(BaseModel):
    split_offset: int  # character offset relative to the bit's full_text
    first_title: str | None = None
    second_title: str | None = None


@router.post("/bits/{bit_id}/split")
async def split_bit(bit_id: str, req: SplitBitRequest) -> dict:
    """Split a bit into two consecutive bits at `split_offset` within its full_text."""
    now_ms = int(time.time() * 1000)
    with get_conn() as conn:
        b = conn.execute("SELECT * FROM bits WHERE id = ?", (bit_id,)).fetchone()
        if b is None:
            raise HTTPException(status_code=404, detail="Bit not found")

        ft = b["full_text"] or ""
        if req.split_offset <= 10 or req.split_offset >= len(ft) - 10:
            raise HTTPException(status_code=400, detail="split_offset must leave at least 10 chars on each side")

        part1 = ft[: req.split_offset].rstrip()
        part2 = ft[req.split_offset :].lstrip()
        leading_trim = len(ft[req.split_offset :]) - len(part2)

        start1 = int(b["start_char"])
        end1 = start1 + len(part1)
        start2 = start1 + req.split_offset + leading_trim
        end2 = max(start2 + len(part2), int(b["end_char"]))

        title1 = (req.first_title or b["title"]).strip()
        title2 = (req.second_title or f"{b['title']} (Part 2)").strip()
        new_id = uuid.uuid4().hex[:8]

        conn.execute(
            """
            UPDATE bits
            SET title = ?, full_text = ?, start_char = ?, end_char = ?, timestamp = ?
            WHERE id = ?
            """,
            (title1, part1, start1, end1, now_ms, bit_id),
        )
        conn.execute("DELETE FROM bit_embedding_meta WHERE bit_id = ?", (bit_id,))
        conn.execute(
            """
            INSERT INTO bits
                (id, transcript_id, source_file, title, summary, full_text,
                 start_char, end_char, tags_json, keywords_json, parsed_with_model, timestamp)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                new_id,
                b["transcript_id"],
                b["source_file"],
                title2,
                b["summary"],
                part2,
                start2,
                end2,
                b["tags_json"],
                b["keywords_json"],
                b["parsed_with_model"],
                now_ms,
            ),
        )
        rebuild_bit_fts(conn, bit_id)
        rebuild_bit_fts(conn, new_id)
        conn.commit()

    return {
        "first_bit_id": bit_id,
        "second_bit_id": new_id,
        "first_chars": len(part1),
        "second_chars": len(part2),
    }


@router.delete("/bits/{bit_id}")
async def delete_bit(bit_id: str) -> dict:
    with get_conn() as conn:
        exists = conn.execute("SELECT 1 FROM bits WHERE id = ?", (bit_id,)).fetchone()
        if not exists:
            raise HTTPException(status_code=404, detail="Bit not found")
        conn.execute("DELETE FROM bits_fts WHERE bit_id = ?", (bit_id,))
        conn.execute("DELETE FROM bits_vec WHERE bit_id = ?", (bit_id,))
        conn.execute("DELETE FROM bits WHERE id = ?", (bit_id,))
        conn.commit()
    return {"deleted": True, "bit_id": bit_id}
