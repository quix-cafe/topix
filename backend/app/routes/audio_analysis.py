"""Laugh detection (YAMNet), cached laugh results, and line-timing timelines.
"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.db.connection import get_conn
from app.services.audio_files import resolve_audio_path
from app.services.errors import NotFound

router = APIRouter(tags=["audio-analysis"])


# ─── 6. Audio Laugh Detection & LPM Analysis ─────────────────────────────────


class LaughAnalyzeRequest(BaseModel):
    filename: str
    sensitivity: float = 0.55
    force: bool = False


@router.post("/audio/analyze-laughs")
async def v2_analyze_laughs(req: LaughAnalyzeRequest) -> dict:
    import asyncio

    from app.ml.laughter import (
        detect_laughs_in_audio,
        get_cached_laugh_analysis,
        save_laugh_analysis,
    )

    try:
        filepath = resolve_audio_path(req.filename)
    except NotFound:
        return {"ok": False, "error": f"Audio file not found: {req.filename}"}

    if not req.force:
        with get_conn() as conn:
            cached = get_cached_laugh_analysis(conn, req.filename)
            if cached:
                return {"ok": True, "cached": True, **cached}

    result = await asyncio.to_thread(detect_laughs_in_audio, filepath, req.sensitivity)
    with get_conn() as conn:
        save_laugh_analysis(conn, req.filename, result)
    return {"ok": True, "cached": False, **result}


@router.get("/audio/laughs")
async def v2_get_laughs(filename: str) -> dict:
    from app.ml.laughter import get_cached_laugh_analysis

    with get_conn() as conn:
        cached = get_cached_laugh_analysis(conn, filename)
    if not cached:
        return {"ok": False, "cached": False}
    return {"ok": True, "cached": True, **cached}


class TimelineRequest(BaseModel):
    audioFilename: str
    transcriptText: str = ""
    durationSec: float = 0.0
    bits: list[dict] = Field(default_factory=list)


@router.post("/audio/timeline")
async def v2_audio_timeline(req: TimelineRequest) -> dict:
    """Fuse exact/interpolated line timings, YAMNet laugh segments, and parsed bit spans."""
    from app.ml.transcribe import build_aligned_timeline

    with get_conn() as conn:
        return build_aligned_timeline(
            conn=conn,
            audio_filename=req.audioFilename,
            transcript_text=req.transcriptText,
            duration_sec=req.durationSec,
            bits=req.bits,
        )
