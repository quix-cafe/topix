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
    filename: str | None = None      # none: every recording without a timed transcript
    force: bool = False
    hash: str | None = None          # the recording's hash, for the page to pick up afterwards
    parse_model: str | None = None   # Ollama or passthru model; when set, each transcript parses in the background


@router.post("/audio/transcribe-job")
async def v2_transcribe_job(req: TranscribeJobRequest) -> dict:
    """Timed (Whisper) transcription + laugh analysis as a server job: it keeps running when
    the page reloads or you leave the Play tab, and shows up in the activity feed.
    When `parse_model` is provided, each completed transcript is parsed in a background
    asyncio task while the next audio file transcribes."""
    import asyncio
    import re

    from app.jobs.queue import job_manager
    from app.services import activity
    from app.services.audio_files import transcribe_events
    from app.services.transcribe_parse import parse_and_save_transcript, sync_and_reset_transcript

    parse_model = (req.parse_model or "").strip() or None

    async def never() -> bool:
        return False

    async def run(on_progress):
        lines: list[str] = []
        files: list[dict] = []
        done_n, total, code, error = 0, 1 if req.filename else 0, 1, None
        transcribe_done = False
        last_msg = f"Timed transcribing {req.filename}…" if req.filename else "Starting timed transcription…"

        parse_queue: asyncio.Queue[dict | None] | None = asyncio.Queue() if parse_model else None
        parse_state: dict = {"queued": 0, "done": 0, "failed": 0, "status": None, "results": []}

        def _parse_detail() -> dict | None:
            if not parse_model:
                return None
            return {
                "parseModel": parse_model,
                "parseDone": parse_state["done"],
                "parseTotal": max(total, parse_state["queued"]),
                "parseFailed": parse_state["failed"],
                "parseStatus": parse_state["status"],
            }

        def _emit(msg: str | None = None) -> None:
            nonlocal last_msg
            if msg is not None:
                last_msg = msg
            on_progress(done_n, total, last_msg, _parse_detail())

        async def _parse_worker() -> None:
            assert parse_queue is not None and parse_model is not None
            while True:
                item = await parse_queue.get()
                if item is None:
                    parse_queue.task_done()
                    break
                tr_name = item["transcript"]
                parse_state["status"] = f"Parsing {tr_name} with {parse_model}…"
                activity.emit("step", parse_state["status"])
                _emit(parse_state["status"] if transcribe_done else None)
                try:
                    tr = await asyncio.to_thread(sync_and_reset_transcript, item["audio"], tr_name)
                    res = await parse_and_save_transcript(tr, parse_model)
                    parse_state["done"] += 1
                    parse_state["results"].append(res)
                    parse_state["status"] = f"Parsed {tr_name}: {res['bits']} bits ({parse_model})"
                    activity.emit("step", parse_state["status"])
                except Exception as exc:  # noqa: BLE001 — one parse failure must not abort the batch
                    parse_state["done"] += 1
                    parse_state["failed"] += 1
                    parse_state["results"].append({"transcript": tr_name, "error": str(exc), "model": parse_model})
                    parse_state["status"] = f"Parse failed for {tr_name}: {exc}"
                    activity.emit("step", parse_state["status"])
                finally:
                    parse_queue.task_done()
                    _emit(parse_state["status"] if transcribe_done else None)

        worker_task = asyncio.create_task(_parse_worker()) if parse_queue is not None else None
        _emit(last_msg)
        try:
            async for ev in transcribe_events(req.filename, req.force, never):
                if ev.get("line"):
                    lines.append(ev["line"])
                    m = re.search(r"\[(\d+)/(\d+)\]", ev["line"])
                    if m:
                        done_n, total = int(m.group(1)) - 1, int(m.group(2))
                    _emit(ev["line"])
                elif ev.get("file"):
                    files.append(ev["file"])
                    done_n = len(files)
                    if parse_queue is not None:
                        parse_state["queued"] += 1
                        if not parse_state["status"]:
                            parse_state["status"] = f"Queued {ev['file']['transcript']} for {parse_model}…"
                        parse_queue.put_nowait(ev["file"])
                        _emit()
                elif ev.get("error"):
                    error = ev["error"]
                    lines.append(f"ERROR: {error}")
                    _emit(f"ERROR: {error}")
                elif ev.get("done"):
                    code = ev.get("code", 1)

            if code != 0:
                raise RuntimeError(error or f"Transcription exited with code {code}")

            transcribe_done = True
            if worker_task is not None and parse_queue is not None:
                parse_queue.put_nowait(None)
                if parse_state["done"] < parse_state["queued"]:
                    _emit(
                        f"Transcription done; parsing remaining transcripts "
                        f"({parse_state['done']}/{parse_state['queued']}) with {parse_model}…"
                    )
                await worker_task
                worker_task = None
        finally:
            if worker_task is not None and not worker_task.done():
                worker_task.cancel()
                try:
                    await worker_task
                except asyncio.CancelledError:
                    pass

        status_msg = "Timed transcription & laugh analysis complete"
        if parse_model and parse_state["queued"] > 0:
            ok_n = parse_state["done"] - parse_state["failed"]
            status_msg += f"; parsed {ok_n}/{parse_state['queued']} with {parse_model}"
            if parse_state["failed"]:
                status_msg += f" ({parse_state['failed']} failed)"

        return {
            "code": code,
            "filename": req.filename,
            "hash": req.hash,
            "parse_model": parse_model,
            "parsed": parse_state["results"],
            "lines": lines[-40:],
            "files": files,
            "status": status_msg,
        }

    return job_manager.submit(
        "transcribe_audio",
        {"filename": req.filename, "force": req.force, "hash": req.hash, "parse_model": parse_model},
        run,
    )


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
