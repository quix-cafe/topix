"""/api audio library: registry listing, Range streaming, rate/rename/trim/delete, transcription SSE."""

from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import StreamingResponse

from app.services import audio_files

router = APIRouter(tags=["audio-files"])


@router.get("/transcripts")
async def list_audio_transcripts():
    return await audio_files.list_entries()


@router.get("/transcripts/{file_hash}")
async def get_audio_transcript(file_hash: str):
    return audio_files.get_entry_with_text(file_hash)


@router.get("/audio/{filename:path}")
async def stream_audio(filename: str, request: Request):
    filepath = audio_files.resolve_audio_path(filename)
    file_size = filepath.stat().st_size
    content_type = "audio/mp4" if filepath.suffix.lower() == ".m4a" else "audio/mpeg"

    def iter_file(start: int, end: int, chunk_size: int = 65536):
        with filepath.open("rb") as f:
            f.seek(start)
            remaining = end - start + 1
            while remaining > 0:
                chunk = f.read(min(chunk_size, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk

    range_header = request.headers.get("range")
    if range_header:
        parts = range_header.replace("bytes=", "").split("-")
        start = int(parts[0]) if parts[0] else 0
        end = int(parts[1]) if len(parts) > 1 and parts[1] else file_size - 1
        end = min(end, file_size - 1)
        headers = {
            "Content-Range": f"bytes {start}-{end}/{file_size}",
            "Accept-Ranges": "bytes",
            "Content-Length": str(end - start + 1),
        }
        return StreamingResponse(iter_file(start, end), status_code=206, media_type=content_type, headers=headers)

    headers = {"Content-Length": str(file_size), "Accept-Ranges": "bytes"}
    return StreamingResponse(iter_file(0, file_size - 1), status_code=200, media_type=content_type, headers=headers)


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
