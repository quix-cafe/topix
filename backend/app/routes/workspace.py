"""Workspace parity routes: Notes, Sets, Universal Corrections, Audio streaming, Ideal Text synthesis, and Export."""

from __future__ import annotations

import io
import json
import re
import time
import uuid
import zipfile
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.config import settings
from app.db.connection import get_conn
from app.jobs.queue import job_manager
from app.ml.llm import ollama_client
from app.ml.transcribe import transcribe_audio_to_db

router = APIRouter(tags=["workspace"])


# ─── Notes ────────────────────────────────────────────────────────────────────


@router.get("/notes")
async def list_notes(
    q: str | None = None,
    source: str | None = None,
    limit: int = 100,
    offset: int = 0,
) -> dict:
    where = []
    params: list = []
    if source:
        where.append("source = ?")
        params.append(source)
    if q:
        where.append("(title LIKE ? OR text LIKE ?)")
        like = f"%{q}%"
        params.extend([like, like])
    where_sql = f"WHERE {' AND '.join(where)}" if where else ""

    with get_conn() as conn:
        total = conn.execute(f"SELECT COUNT(*) FROM notes {where_sql}", params).fetchone()[0]
        rows = conn.execute(
            f"""
            SELECT id, title, text, source, generation, date, tags_json, source_file, sort_order, timestamp
            FROM notes
            {where_sql}
            ORDER BY COALESCE(sort_order, 999999) ASC, timestamp DESC
            LIMIT ? OFFSET ?
            """,
            [*params, limit, offset],
        ).fetchall()
        sources = [
            r["source"]
            for r in conn.execute(
                "SELECT DISTINCT source FROM notes WHERE source IS NOT NULL ORDER BY source"
            ).fetchall()
        ]
    return {
        "total": total,
        "sources": sources,
        "notes": [{**dict(r), "tags": json.loads(r["tags_json"] or "[]")} for r in rows],
    }


class CreateNoteRequest(BaseModel):
    title: str = ""
    text: str
    source: str = "manual"
    tags: list[str] = Field(default_factory=list)
    date: str | None = None


@router.post("/notes")
async def create_note(req: CreateNoteRequest) -> dict:
    nid = f"note-{uuid.uuid4().hex[:8]}"
    now_ms = int(time.time() * 1000)
    title = req.title.strip() or req.text.strip()[:80]
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO notes (id, title, text, source, date, tags_json, timestamp)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (nid, title, req.text, req.source, req.date, json.dumps(req.tags), now_ms),
        )
        conn.commit()
    return {"id": nid, "title": title, "timestamp": now_ms}


# ─── Sets ─────────────────────────────────────────────────────────────────────


@router.get("/sets")
async def list_sets() -> dict:
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, name, items_json, created_at, updated_at FROM sets ORDER BY updated_at DESC"
        ).fetchall()
    return {
        "sets": [
            {
                "id": r["id"],
                "name": r["name"],
                "items": json.loads(r["items_json"] or "[]"),
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
            }
            for r in rows
        ]
    }


class SaveSetRequest(BaseModel):
    id: str | None = None
    name: str
    items: list[dict] = Field(default_factory=list)


@router.post("/sets")
async def save_set(req: SaveSetRequest) -> dict:
    sid = req.id or f"set-{uuid.uuid4().hex[:8]}"
    now_ms = int(time.time() * 1000)
    with get_conn() as conn:
        existing = conn.execute("SELECT created_at FROM sets WHERE id = ?", (sid,)).fetchone()
        created = int(existing["created_at"]) if existing else now_ms
        conn.execute(
            """
            INSERT OR REPLACE INTO sets (id, name, items_json, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (sid, req.name, json.dumps(req.items, ensure_ascii=False), created, now_ms),
        )
        conn.commit()
    return {"id": sid, "name": req.name, "updated_at": now_ms}


@router.delete("/sets/{set_id}")
async def delete_set(set_id: str) -> dict:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM sets WHERE id = ?", (set_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Set not found")
        conn.commit()
    return {"deleted": True, "id": set_id}


# ─── Analytics ────────────────────────────────────────────────────────────────


@router.get("/analytics")
async def get_analytics() -> dict:
    with get_conn() as conn:
        total_bits = conn.execute("SELECT COUNT(*) FROM bits").fetchone()[0]
        assigned_bits = conn.execute(
            """
            SELECT COUNT(DISTINCT tb.bit_id)
            FROM touchstone_bits tb
            JOIN touchstones t ON t.id = tb.touchstone_id
            WHERE t.category = 'confirmed'
            """
        ).fetchone()[0]
        total_transcripts = conn.execute("SELECT COUNT(*) FROM transcripts").fetchone()[0]
        parsed_transcripts = conn.execute(
            "SELECT COUNT(DISTINCT transcript_id) FROM bits WHERE transcript_id IS NOT NULL"
        ).fetchone()[0]

        top_touchstones = [
            dict(r)
            for r in conn.execute(
                """
                SELECT t.id, t.name, t.keyword,
                       COUNT(tb.bit_id) AS member_count,
                       COUNT(DISTINCT b.source_file) AS show_count
                FROM touchstones t
                JOIN touchstone_bits tb ON tb.touchstone_id = t.id
                JOIN bits b ON b.id = tb.bit_id
                WHERE t.category = 'confirmed'
                GROUP BY t.id
                ORDER BY member_count DESC
                LIMIT 20
                """
            ).fetchall()
        ]

        # Theme tag frequency across confirmed touchstones
        theme_counts: dict[str, int] = {}
        for r in conn.execute(
            "SELECT theme_tags_json FROM touchstones WHERE category = 'confirmed'"
        ).fetchall():
            for tag in json.loads(r["theme_tags_json"] or "[]"):
                t = str(tag).strip().lower()
                if t:
                    theme_counts[t] = theme_counts.get(t, 0) + 1
        top_themes = sorted(theme_counts.items(), key=lambda x: x[1], reverse=True)[:30]

        rel_breakdown = [
            dict(r)
            for r in conn.execute(
                "SELECT relationship, COUNT(*) AS count, ROUND(AVG(match_percentage), 1) AS avg_pct "
                "FROM matches GROUP BY relationship ORDER BY count DESC"
            ).fetchall()
        ]

    return {
        "total_bits": total_bits,
        "assigned_bits": assigned_bits,
        "unassigned_bits": total_bits - assigned_bits,
        "assigned_pct": round((assigned_bits / total_bits) * 100, 1) if total_bits else 0.0,
        "total_transcripts": total_transcripts,
        "parsed_transcripts": parsed_transcripts,
        "top_touchstones": top_touchstones,
        "top_themes": [{"tag": k, "count": v} for k, v in top_themes],
        "match_breakdown": rel_breakdown,
    }


# ─── Runtime Settings & Universal Corrections ─────────────────────────────────


class RuntimeSettingsPatch(BaseModel):
    llm_model: str | None = None
    embed_model: str | None = None
    leiden_resolution: float | None = Field(default=None, ge=0.5, le=20.0)
    hybrid_dense_weight: float | None = Field(default=None, ge=0.0, le=1.0)
    hybrid_bm25_weight: float | None = Field(default=None, ge=0.0, le=1.0)


@router.get("/settings")
async def get_runtime_settings() -> dict:
    with get_conn() as conn:
        row = conn.execute("SELECT value_json FROM metadata WHERE key = 'runtime_settings'").fetchone()
        saved = json.loads(row["value_json"]) if row else {}
        corrections = [
            dict(r)
            for r in conn.execute(
                "SELECT id, from_text, to_text FROM universal_corrections ORDER BY from_text ASC"
            ).fetchall()
        ]
    return {
        "settings": {
            "llm_model": saved.get("llm_model", settings.llm_model),
            "embed_model": saved.get("embed_model", settings.embed_model),
            "leiden_resolution": saved.get("leiden_resolution", settings.leiden_resolution),
            "hybrid_dense_weight": saved.get("hybrid_dense_weight", settings.hybrid_dense_weight),
            "hybrid_bm25_weight": saved.get("hybrid_bm25_weight", settings.hybrid_bm25_weight),
        },
        "universal_corrections": corrections,
    }


@router.patch("/settings")
async def patch_runtime_settings(req: RuntimeSettingsPatch) -> dict:
    patch = req.model_dump(exclude_none=True)
    for k, v in patch.items():
        setattr(settings, k, v)
    current = {
        "llm_model": settings.llm_model,
        "embed_model": settings.embed_model,
        "leiden_resolution": settings.leiden_resolution,
        "hybrid_dense_weight": settings.hybrid_dense_weight,
        "hybrid_bm25_weight": settings.hybrid_bm25_weight,
    }
    with get_conn() as conn:
        conn.execute(
            "INSERT OR REPLACE INTO metadata (key, value_json) VALUES ('runtime_settings', ?)",
            (json.dumps(current),),
        )
        conn.commit()
    return {"settings": current}


class CorrectionRequest(BaseModel):
    from_text: str
    to_text: str


@router.post("/corrections")
async def add_correction(req: CorrectionRequest) -> dict:
    frm = req.from_text.strip()
    to = req.to_text.strip()
    if not frm:
        raise HTTPException(status_code=400, detail="from_text is required")
    with get_conn() as conn:
        conn.execute(
            "INSERT OR IGNORE INTO universal_corrections (from_text, to_text) VALUES (?, ?)",
            (frm, to),
        )
        conn.commit()
    return {"from_text": frm, "to_text": to}


@router.delete("/corrections/{correction_id}")
async def delete_correction(correction_id: int) -> dict:
    with get_conn() as conn:
        conn.execute("DELETE FROM universal_corrections WHERE id = ?", (correction_id,))
        conn.commit()
    return {"deleted": True, "id": correction_id}


# ─── Touchstone Ideal Text Synthesis (Structured) ─────────────────────────────


class SynthesizeIdealResponse(BaseModel):
    ideal_text: str = Field(..., description="The synthesized ideal rendition of the bit")
    notes: str = Field(..., description="Brief notes on which punchlines/tags were selected and why")


SYSTEM_SYNTHESIZE_V2 = """You are a stand-up comedy editor working for comedian Kai (she/her).
You receive multiple recorded performances of the SAME joke across shows.
Synthesize a single clean "ideal" rendition combining the strongest elements:
- Remove verbal stumbles, false starts, and filler words ("um", "uh", "like", "you know")
- Keep Kai's exact voice, phrasing, and cadence — never make it sound stiff or overly written
- Pick the hardest-hitting punchline and keep the best follow-up tags across versions
- Do NOT invent new jokes — only combine and tighten existing material."""


@router.post("/touchstones/{touchstone_id}/synthesize")
async def synthesize_touchstone_ideal(touchstone_id: str, model: str | None = None) -> dict:
    with get_conn() as conn:
        ts = conn.execute(
            "SELECT id, name, ideal_text_versions_json FROM touchstones WHERE id = ?",
            (touchstone_id,),
        ).fetchone()
        if ts is None:
            raise HTTPException(status_code=404, detail="Touchstone not found")
        members = conn.execute(
            """
            SELECT b.title, b.source_file, b.full_text
            FROM touchstone_bits tb
            JOIN bits b ON b.id = tb.bit_id
            WHERE tb.touchstone_id = ?
            ORDER BY tb.is_core DESC, tb.confidence DESC
            LIMIT 8
            """,
            (touchstone_id,),
        ).fetchall()

    if not members:
        raise HTTPException(status_code=400, detail="Touchstone has no member bits to synthesize")

    blocks = "\n\n".join(
        f"VERSION {i + 1} ({m['source_file']} — {m['title']}):\n{m['full_text']}"
        for i, m in enumerate(members)
    )
    resp = await ollama_client.chat_structured(
        system=SYSTEM_SYNTHESIZE_V2,
        user=f"Touchstone: {ts['name']}\n\n{blocks}",
        schema=SynthesizeIdealResponse,
        model=model,
        think=False,
        num_predict=2048,
    )

    now_ms = int(time.time() * 1000)
    versions = json.loads(ts["ideal_text_versions_json"] or "[]")
    versions.append(
        {
            "text": resp.ideal_text,
            "notes": resp.notes,
            "model": model or settings.llm_model,
            "timestamp": now_ms,
        }
    )

    with get_conn() as conn:
        conn.execute(
            """
            UPDATE touchstones
            SET ideal_text = ?, ideal_text_notes = ?, ideal_text_versions_json = ?, timestamp = ?
            WHERE id = ?
            """,
            (resp.ideal_text, resp.notes, json.dumps(versions, ensure_ascii=False), now_ms, touchstone_id),
        )
        conn.commit()

    return {
        "touchstone_id": touchstone_id,
        "ideal_text": resp.ideal_text,
        "notes": resp.notes,
        "versions_count": len(versions),
    }


# ─── Audio Streaming & Transcription ──────────────────────────────────────────


def _normalize_stem(name: str) -> str:
    stem = Path(name).stem.lower()
    # Strip optional leading rating tag like "[++___] " and trailing duration "{10:04}"
    stem = re.sub(r"^\[.{5}\]\s*", "", stem)
    stem = re.sub(r"\s*\{\d+:\d+\}$", "", stem)
    return re.sub(r"\s+", " ", stem).strip()


def _extract_rating(filename: str) -> int:
    m = re.match(r"^\[([+_]{5})\]", filename)
    return m.group(1).count("+") if m else 0


def _with_rating_filename(filename: str, rating: int) -> str:
    clamped = max(0, min(5, rating))
    prefix = f"[{'+' * clamped}{'_' * (5 - clamped)}]"
    if re.match(r"^\[.{5}\]", filename):
        return re.sub(r"^\[.{5}\]", prefix, filename, count=1)
    return f"{prefix} {filename}"


@router.get("/audio")
async def list_audio_files() -> dict:
    audio_dir = settings.audio_dir
    if not audio_dir.exists():
        return {"audio_dir": str(audio_dir), "exists": False, "count": 0, "files": []}

    with get_conn() as conn:
        tr_rows = conn.execute(
            """
            SELECT t.id, t.name, t.audio_path,
                   (SELECT COUNT(*) FROM bits b WHERE b.transcript_id = t.id) AS bit_count
            FROM transcripts t
            """
        ).fetchall()

    by_audio = {r["audio_path"]: dict(r) for r in tr_rows if r["audio_path"]}
    by_exact_stem = {Path(r["name"]).stem.lower(): dict(r) for r in tr_rows}
    by_norm_stem = {_normalize_stem(r["name"]): dict(r) for r in tr_rows}

    exts = {".mp3", ".m4a", ".wav", ".ogg", ".flac", ".opus", ".aac"}
    files = []
    for p in sorted(audio_dir.iterdir(), key=lambda x: x.stat().st_mtime, reverse=True):
        if p.is_file() and p.suffix.lower() in exts:
            stat = p.stat()
            linked = (
                by_audio.get(p.name)
                or by_exact_stem.get(p.stem.lower())
                or by_norm_stem.get(_normalize_stem(p.name))
            )
            files.append(
                {
                    "name": p.name,
                    "rating": _extract_rating(p.name),
                    "size_bytes": stat.st_size,
                    "mtime": int(stat.st_mtime * 1000),
                    "transcript_id": linked["id"] if linked else None,
                    "transcript_name": linked["name"] if linked else None,
                    "bit_count": linked["bit_count"] if linked else 0,
                }
            )
    return {"audio_dir": str(audio_dir), "exists": True, "count": len(files), "files": files}


class RateAudioRequest(BaseModel):
    rating: int = Field(..., ge=0, le=5)


@router.post("/audio/{filename:path}/rate")
async def rate_audio_file(filename: str, req: RateAudioRequest) -> dict:
    """Update the [+++__] rating prefix on an audio file (and sync linked transcript audio_path)."""
    audio_root = settings.audio_dir.resolve()
    src = (audio_root / filename).resolve()
    if not str(src).startswith(str(audio_root)) or not src.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found")

    new_name = _with_rating_filename(src.name, req.rating)
    dst = src.with_name(new_name)
    if dst != src:
        if dst.exists():
            raise HTTPException(status_code=409, detail=f"Target filename already exists: {new_name}")
        src.rename(dst)
        with get_conn() as conn:
            conn.execute(
                "UPDATE transcripts SET audio_path = ?, rating = ? WHERE audio_path = ?",
                (new_name, f"{'+' * req.rating}{'_' * (5 - req.rating)}", src.name),
            )
            conn.commit()
    return {"old_name": src.name, "new_name": new_name, "rating": req.rating}


class TranscribeRequest(BaseModel):
    model_size: str = "large-v3-turbo"


@router.post("/audio/{filename:path}/transcribe")
async def transcribe_audio_file(filename: str, req: TranscribeRequest) -> dict:
    audio_root = settings.audio_dir.resolve()
    target = (audio_root / filename).resolve()
    if not str(target).startswith(str(audio_root)) or not target.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found")

    async def _run(on_progress):
        with get_conn() as conn:
            return await transcribe_audio_to_db(
                conn, audio_path=target, model_size=req.model_size, on_progress=on_progress
            )

    return job_manager.submit(
        "transcribe", {"filename": filename, "model_size": req.model_size}, _run
    )


@router.get("/audio/{filename:path}")
async def stream_audio(filename: str) -> FileResponse:
    audio_root = settings.audio_dir.resolve()
    target = (audio_root / filename).resolve()
    if not str(target).startswith(str(audio_root)) or not target.is_file():
        raise HTTPException(status_code=404, detail="Audio file not found")
    return FileResponse(target)


# ─── Export (JSON Backup & Obsidian Vault Zip) ────────────────────────────────


@router.get("/export/json")
async def export_json_backup() -> dict:
    with get_conn() as conn:
        transcripts = [dict(r) for r in conn.execute("SELECT * FROM transcripts").fetchall()]
        bits = [dict(r) for r in conn.execute("SELECT * FROM bits").fetchall()]
        matches = [dict(r) for r in conn.execute("SELECT * FROM matches").fetchall()]
        touchstones = [dict(r) for r in conn.execute("SELECT * FROM touchstones").fetchall()]
        tb = [dict(r) for r in conn.execute("SELECT * FROM touchstone_bits").fetchall()]
        trb = [dict(r) for r in conn.execute("SELECT * FROM touchstone_removed_bits").fetchall()]
        notes = [dict(r) for r in conn.execute("SELECT * FROM notes").fetchall()]
        sets = [dict(r) for r in conn.execute("SELECT * FROM sets").fetchall()]
        corrections = [dict(r) for r in conn.execute("SELECT from_text, to_text FROM universal_corrections").fetchall()]
    return {
        "version": 3,
        "exported_at": int(time.time() * 1000),
        "data": {
            "transcripts": transcripts,
            "bits": bits,
            "matches": matches,
            "touchstones": touchstones,
            "touchstone_bits": tb,
            "touchstone_removed_bits": trb,
            "notes": notes,
            "sets": sets,
            "universal_corrections": corrections,
        },
    }


def _safe_filename(name: str) -> str:
    return re.sub(r'[<>:"/\\|?*]+', "_", name).strip()[:100] or "untitled"


@router.get("/export/obsidian.zip")
async def export_obsidian_zip() -> StreamingResponse:
    buf = io.BytesIO()
    with get_conn() as conn:
        touchstones = conn.execute(
            "SELECT * FROM touchstones WHERE category = 'confirmed' ORDER BY name ASC"
        ).fetchall()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for ts in touchstones:
                members = conn.execute(
                    """
                    SELECT b.title, b.source_file, b.full_text, tb.confidence, tb.relationship
                    FROM touchstone_bits tb
                    JOIN bits b ON b.id = tb.bit_id
                    WHERE tb.touchstone_id = ?
                    ORDER BY tb.is_core DESC, tb.confidence DESC
                    """,
                    (ts["id"],),
                ).fetchall()
                theme_tags = json.loads(ts["theme_tags_json"] or "[]")
                tags_yaml = "\n".join(f"  - {t}" for t in theme_tags)
                md_parts = [
                    "---",
                    f'title: "{(ts["name"] or "").replace(chr(34), "")}"',
                    f"keyword: {ts['keyword'] or ''}",
                    f"instances: {len(members)}",
                    "tags:",
                    tags_yaml or "  - comedy",
                    "---",
                    "",
                    f"# {ts['name']}",
                    "",
                ]
                if ts["ideal_text"]:
                    md_parts.extend(["## Ideal Text", "", ts["ideal_text"], ""])
                md_parts.append("## Performances\n")
                for m in members:
                    md_parts.extend(
                        [
                            f"### {m['title']} ({m['source_file']})",
                            "",
                            m["full_text"],
                            "",
                        ]
                    )
                fname = f"Touchstones/{_safe_filename(ts['keyword'] or ts['name'])}.md"
                zf.writestr(fname, "\n".join(md_parts))

    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="topix-v2-obsidian.zip"'},
    )
