"""Workspace parity routes: Notes, Sets, Universal Corrections, Audio streaming, Ideal Text synthesis, and Export."""

from __future__ import annotations

import io
import json
import re
import time
import zipfile
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

from app.config import settings
from app.db.connection import get_conn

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
