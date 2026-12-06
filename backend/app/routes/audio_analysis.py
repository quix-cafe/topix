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


class TranscribeJobRequest(BaseModel):
    filename: str | None = None  # none: every recording without a transcript
    force: bool = False
    hash: str | None = None      # the recording's hash, for the page to pick up afterwards


@router.post("/audio/transcribe-job")
async def v2_transcribe_job(req: TranscribeJobRequest) -> dict:
    """Timed (Whisper) transcription + laugh analysis as a server job: it keeps running when
    the page reloads or you leave the Play tab, and shows up in the activity feed."""
    import re

    from app.jobs.queue import job_manager
    from app.services.audio_files import transcribe_events

    async def never() -> bool:
        return False

    async def run(on_progress):
        lines: list[str] = []
        done_n, total, code, error = 0, 1 if req.filename else 0, 1, None
        on_progress(0, total, f"Timed transcribing {req.filename}…" if req.filename else "Starting timed transcription…")
        async for ev in transcribe_events(req.filename, req.force, never):
            if ev.get("line"):
                lines.append(ev["line"])
                m = re.search(r"\[(\d+)/(\d+)\]", ev["line"])
                if m:
                    done_n, total = int(m.group(1)) - 1, int(m.group(2))
                on_progress(done_n, total, ev["line"])
            elif ev.get("error"):
                error = ev["error"]
                lines.append(f"ERROR: {error}")
                on_progress(done_n, total, f"ERROR: {error}")
            elif ev.get("done"):
                code = ev.get("code", 1)
        if code != 0:
            raise RuntimeError(error or f"Transcription exited with code {code}")
        return {"code": code, "filename": req.filename, "hash": req.hash, "lines": lines[-40:],
                "status": "Timed transcription & laugh analysis complete"}

    return job_manager.submit("transcribe_audio", {"filename": req.filename, "force": req.force, "hash": req.hash}, run)


@router.post("/audio/analyze-laughs-missing")
async def v2_analyze_laughs_missing() -> dict:
    """Laugh analysis (YAMNet) for every recording that doesn't have one yet, as a server job."""
    import asyncio

    from app.jobs.queue import job_manager
    from app.ml.laughter import detect_laughs_in_audio, save_laugh_analysis
    from app.services.audio_files import AUDIO_EXT, audio_dir

    root = audio_dir()
    with get_conn() as conn:
        done = {r[0].split(":", 1)[1] for r in conn.execute("SELECT key FROM metadata WHERE key LIKE 'laugh_analysis:%'")}
    todo = sorted(f.name for f in root.iterdir() if f.is_file() and f.name.endswith(AUDIO_EXT) and f.name not in done) if root.exists() else []
    sensitivity = LaughAnalyzeRequest(filename="-").sensitivity

    async def run(on_progress):
        ok, failed = 0, []
        for n, name in enumerate(todo, start=1):
            on_progress(n - 1, len(todo), f"Analyzing laughs {n}/{len(todo)}: {name}")
            try:
                result = await asyncio.to_thread(detect_laughs_in_audio, root / name, sensitivity)
                with get_conn() as conn:
                    save_laugh_analysis(conn, name, result)
                    conn.commit()
                ok += 1
            except Exception as exc:  # noqa: BLE001 — one bad file must not stop the rest
                failed.append(f"{name}: {exc}")
        return {"analyzed": ok, "failed": failed[:20],
                "status": f"Analyzed laughs in {ok} recording(s)" + (f"; {len(failed)} failed." if failed else ".")}

    if not todo:
        return {"id": None, "status": "completed", "result": {"analyzed": 0, "status": "Every recording already has laugh timing."}}
    return job_manager.submit("analyze_laughs_missing", {"count": len(todo)}, run)
