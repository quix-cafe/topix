"""/api audio library: registry listing, Range streaming, rate/rename/trim/delete, transcription SSE."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import FileResponse, StreamingResponse

from app.services import audio_files

router = APIRouter(tags=["audio-files"])


@router.get("/transcripts")
async def list_audio_transcripts():
    return await audio_files.list_entries()


@router.get("/transcripts/{file_hash}")
async def get_audio_transcript(file_hash: str):
    return audio_files.get_entry_with_text(file_hash)


@router.api_route("/audio/{filename:path}", methods=["GET", "HEAD"])
async def stream_audio(filename: str) -> FileResponse:
    filepath = audio_files.resolve_audio_path(filename)
    return FileResponse(filepath, media_type=audio_files.detect_audio_media_type(filepath))


@router.post("/files/{file_hash}/rate")
async def rate_file(file_hash: str, body: dict[str, Any]):
    filename = await audio_files.set_rating(file_hash, str(body.get("rating") or ""))
    return {"success": True, "filename": filename}


@router.post("/files/{file_hash}/rename")
async def rename_file(file_hash: str, body: dict[str, Any]):
    filename = await audio_files.set_title(file_hash, str(body.get("title") or ""))
    return {"success": True, "filename": filename}


@router.post("/files/{file_hash}/trim")
async def trim_file(file_hash: str, body: dict[str, Any]):
    result = await audio_files.trim(file_hash, str(body.get("start") or "0"), body.get("end"))
    return {"success": True, **result}


@router.post("/files/{file_hash}/delete")
async def delete_file(file_hash: str):
    await audio_files.delete(file_hash)
    return {"success": True}


@router.post("/prune-registry")
async def prune_registry(body: dict[str, Any]):
    await audio_files.prune(body.get("hashes"))
    return {"success": True}


@router.post("/transcribe")
async def transcribe_sse(request: Request):
    """faster-whisper transcription with per-line timings + YAMNet laugh analysis, as SSE.
    Optional JSON body `{ filename, force }`; without a filename, transcribes every .m4a
    that has no .md transcript yet."""
    target_filename: str | None = None
    force = False
    try:
        raw_body = await request.body()
        if raw_body:
            payload = json.loads(raw_body.decode("utf-8"))
            target_filename = payload.get("filename")
            force = bool(payload.get("force", False))
    except Exception:
        pass

    async def event_stream():
        async for event in audio_files.transcribe_events(target_filename, force, request.is_disconnected):
            yield f"data: {json.dumps(event)}\n\n"

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
    )
