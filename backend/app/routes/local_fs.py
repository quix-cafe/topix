"""Unified local filesystem, audio registry, notes import, LLM proxy, and Obsidian sync routes.

Ports 100% of the legacy Node `server.js` `/api/*` contract into FastAPI so Topix v2 runs
as a single unified backend on port 8000 (no separate Node server needed).
"""

from __future__ import annotations

import asyncio
import csv
import io
import json
import os
import re
import shutil
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
import xxhash
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse

router = APIRouter(tags=["local-fs"])

REPO_ROOT = Path(__file__).resolve().parents[3]
AUDIO_DIR = Path("/home/kai/ownCloud/Comedy/Audio")
REGISTRY_FILE = AUDIO_DIR / "audio_registry.json"
CONFIG_FILE = REPO_ROOT / ".topix-config.json"
VAULT_DIR = Path("/home/kai/ownCloud/Comedy")
CLICKUP_CSV = Path("/home/kai/ownCloud/Comedy/clickup/data.csv")
KEEP_DIR = Path("/home/kai/ownCloud/skydown/keep")
JOURNAL_DIR = Path("/home/kai/ownCloud/skydown/journals")

AUDIO_EXT = ".m4a"
TRANSCRIPT_EXT = ".md"
RATING_RE = re.compile(r"^\[(.{5})\]\s*")
DURATION_RE = re.compile(r"\s*\{(\d+):(\d+)\}\.m4a$")
HASH_CHUNK_SIZE = 1024 * 1024

_registry_lock = asyncio.Lock()


# ── Filename & Registry Helpers ──────────────────────────────────────

def parse_filename(filename: str) -> dict[str, str | None] | None:
    rating_m = RATING_RE.match(filename)
    dur_m = DURATION_RE.search(filename)
    if not rating_m and not dur_m:
        return None
    rating = rating_m.group(1) if rating_m else "_____"
    title = RATING_RE.sub("", filename)
    title = DURATION_RE.sub("", title).strip()
    duration = f"{int(dur_m.group(1)):02d}:{int(dur_m.group(2)):02d}" if dur_m else None
    return {"rating": rating, "title": title, "duration": duration}


def build_filename(rating: str, title: str, duration_str: str) -> str:
    return f"[{rating}] {title} {{{duration_str}}}{AUDIO_EXT}"


def with_rating(filename: str, new_rating: str) -> str:
    parsed = parse_filename(filename)
    if not parsed:
        return filename
    return build_filename(new_rating, parsed["title"] or "", parsed["duration"] or "00:00")


def with_duration(filename: str, new_dur_str: str) -> str:
    parsed = parse_filename(filename)
    if not parsed:
        return filename
    return build_filename(parsed["rating"] or "_____", parsed["title"] or "", new_dur_str)


def transcript_name(audio_filename: str) -> str:
    if audio_filename.endswith(AUDIO_EXT):
        return audio_filename[: -len(AUDIO_EXT)] + TRANSCRIPT_EXT
    return audio_filename + TRANSCRIPT_EXT


def format_duration(seconds: float | None) -> str:
    if not seconds:
        return "--:--"
    m = int(seconds // 60)
    s = int(seconds % 60)
    return f"{m:02d}:{s:02d}"


def get_rating(filename: str) -> str:
    m = RATING_RE.match(filename)
    return m.group(1) if m else "_____"


def hash_file_xxh3(filepath: Path) -> str | None:
    try:
        with filepath.open("rb") as f:
            return xxhash.xxh3_64(f.read(HASH_CHUNK_SIZE)).hexdigest()
    except Exception:
        return None


def get_audio_duration(filepath: Path) -> float | None:
    try:
        out = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(filepath),
            ],
            timeout=10,
            stderr=subprocess.DEVNULL,
        )
        val = float(out.decode().strip())
        return val if val == val else None
    except Exception:
        return None


def load_registry() -> dict[str, Any]:
    try:
        return json.loads(REGISTRY_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_registry(data: dict[str, Any]) -> None:
    REGISTRY_FILE.write_text(json.dumps(data, indent=2), encoding="utf-8")


def load_config() -> dict[str, Any]:
    try:
        return json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_config(cfg: dict[str, Any]) -> None:
    CONFIG_FILE.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


async def ollama_healthy() -> bool:
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get("http://localhost:11434/api/tags")
            return r.status_code == 200
    except Exception:
        return False


# ── Health & Ollama Control ──────────────────────────────────────────

@router.get("/health")
async def legacy_health():
    healthy = await ollama_healthy()
    return JSONResponse(
        status_code=200 if healthy else 503,
        content={"healthy": healthy, "status": "ok" if healthy else "down", "engine": "fastapi-v2"},
    )


@router.post("/restart-ollama")
async def restart_ollama():
    strategies = [
        (["systemctl", "restart", "ollama"], "system-level systemctl"),
        (["systemctl", "--user", "restart", "ollama"], "user-level systemctl"),
    ]
    for cmd, label in strategies:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        await proc.communicate()
        if proc.returncode != 0:
            continue
        for attempt in range(1, 31):
            await asyncio.sleep(1.0)
            if await ollama_healthy():
                return {"success": True, "message": f"Ollama restarted via {label} ({attempt}s)"}
    return JSONResponse(
        status_code=500,
        content={"success": False, "message": "All restart strategies failed (tried system and user systemctl)"},
    )


# ── Audio Registry & Streaming ───────────────────────────────────────

@router.get("/transcripts")
async def list_audio_transcripts():
    async with _registry_lock:
        registry = load_registry()
        known_audio = {r.get("audio_filename") for r in registry.values()}
        mutated = False

        if AUDIO_DIR.exists():
            new_m4as = [
                f.name for f in AUDIO_DIR.iterdir()
                if f.is_file() and f.name.endswith(AUDIO_EXT) and f.name not in known_audio
            ]
            for name in new_m4as:
                fp = AUDIO_DIR / name
                h = await asyncio.to_thread(hash_file_xxh3, fp)
                if not h or h in registry:
                    continue
                dur = await asyncio.to_thread(get_audio_duration, fp)
                registry[h] = {
                    "hash": h,
                    "audio_filename": name,
                    "transcript_filename": transcript_name(name),
                    "duration_seconds": dur or 0,
                    "transcript_hash": None,
                }
                mutated = True

        entries = []
        to_remove = []
        for h, record in list(registry.items()):
            audio_fn = record.get("audio_filename", "")
            tr_fn = record.get("transcript_filename", "")
            has_audio = (AUDIO_DIR / audio_fn).exists() if audio_fn else False
            has_transcript = (AUDIO_DIR / tr_fn).exists() if tr_fn else False
            if not has_audio and not has_transcript:
                to_remove.append(h)
                continue
            dur = record.get("duration_seconds") or 0
            entries.append(
                {
                    "hash": h,
                    "audio_filename": audio_fn,
                    "transcript_filename": tr_fn,
                    "has_audio": has_audio,
                    "has_transcript": has_transcript,
                    "duration_seconds": dur,
                    "duration_formatted": format_duration(dur),
                    "rating": get_rating(audio_fn),
                }
            )

        for h in to_remove:
            registry.pop(h, None)
            mutated = True

        if mutated:
            save_registry(registry)

    return entries


@router.get("/transcripts/{file_hash}")
async def get_audio_transcript(file_hash: str):
    registry = load_registry()
    record = registry.get(file_hash)
    if not record:
        raise HTTPException(status_code=404, detail="Not found")
    audio_path = AUDIO_DIR / record["audio_filename"]
    tr_path = AUDIO_DIR / record["transcript_filename"]
    text = ""
    if tr_path.exists():
        try:
            text = tr_path.read_text(encoding="utf-8")
        except Exception:
            text = ""
    dur = record.get("duration_seconds") or 0
    return {
        "hash": file_hash,
        "audio_filename": record["audio_filename"],
        "transcript_filename": record["transcript_filename"],
        "has_audio": audio_path.exists(),
        "has_transcript": tr_path.exists(),
        "duration_seconds": dur,
        "duration_formatted": format_duration(dur),
        "rating": get_rating(record["audio_filename"]),
        "text": text,
    }


@router.get("/audio/{filename:path}")
async def stream_audio(filename: str, request: Request):
    filepath = (AUDIO_DIR / filename).resolve()
    if not str(filepath).startswith(str(AUDIO_DIR.resolve())) or not filepath.is_file():
        raise HTTPException(status_code=404, detail="Not found")

    file_size = filepath.stat().st_size
    range_header = request.headers.get("range")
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
        return StreamingResponse(
            iter_file(start, end), status_code=206, media_type=content_type, headers=headers
        )

    headers = {
        "Content-Length": str(file_size),
        "Accept-Ranges": "bytes",
    }
    return StreamingResponse(
        iter_file(0, file_size - 1), status_code=200, media_type=content_type, headers=headers
    )


@router.post("/files/{file_hash}/rate")
async def rate_file(file_hash: str, body: dict[str, Any]):
    new_rating = str(body.get("rating") or "").strip()
    if len(new_rating) != 5:
        raise HTTPException(status_code=400, detail="Rating must be exactly 5 characters")

    async with _registry_lock:
        registry = load_registry()
        record = registry.get(file_hash)
        if not record:
            raise HTTPException(status_code=404, detail="Not found")

        old_filename = record["audio_filename"]
        old_path = AUDIO_DIR / old_filename
        if not old_path.exists():
            raise HTTPException(status_code=404, detail="Audio file not found")

        new_filename = with_rating(old_filename, new_rating)
        new_path = AUDIO_DIR / new_filename
        old_path.rename(new_path)

        old_tr = AUDIO_DIR / record["transcript_filename"]
        new_tr_name = transcript_name(new_filename)
        new_tr = AUDIO_DIR / new_tr_name
        if old_tr.exists():
            try:
                old_tr.rename(new_tr)
            except Exception:
                new_path.rename(old_path)
                raise HTTPException(status_code=500, detail="Transcript rename failed, rolled back")

        record["audio_filename"] = new_filename
        record["transcript_filename"] = new_tr_name
        save_registry(registry)

    return {"success": True, "filename": new_filename}


@router.post("/files/{file_hash}/rename")
async def rename_file(file_hash: str, body: dict[str, Any]):
    new_title = str(body.get("title") or "").strip()
    if not new_title:
        raise HTTPException(status_code=400, detail="Title required")

    async with _registry_lock:
        registry = load_registry()
        record = registry.get(file_hash)
        if not record:
            raise HTTPException(status_code=404, detail="Not found")

        old_filename = record["audio_filename"]
        old_path = AUDIO_DIR / old_filename
        parsed = parse_filename(old_filename) or {}
        new_filename = build_filename(
            parsed.get("rating") or "_____",
            new_title,
            parsed.get("duration") or "00:00",
        )
        new_path = AUDIO_DIR / new_filename
        old_path.rename(new_path)

        old_tr = AUDIO_DIR / record["transcript_filename"]
        new_tr_name = transcript_name(new_filename)
        new_tr = AUDIO_DIR / new_tr_name
        if old_tr.exists():
            try:
                old_tr.rename(new_tr)
            except Exception:
                new_path.rename(old_path)
                raise HTTPException(status_code=500, detail="Transcript rename failed, rolled back")

        record["audio_filename"] = new_filename
        record["transcript_filename"] = new_tr_name
        save_registry(registry)

    return {"success": True, "filename": new_filename}


@router.post("/files/{file_hash}/trim")
async def trim_file(file_hash: str, body: dict[str, Any]):
    start_time = str(body.get("start") or "0")
    end_time = body.get("end")
    if not end_time:
        raise HTTPException(status_code=400, detail="End time required")

    registry = load_registry()
    record = registry.get(file_hash)
    if not record:
        raise HTTPException(status_code=404, detail="Not found")

    old_filename = record["audio_filename"]
    old_path = AUDIO_DIR / old_filename
    if not old_path.exists():
        raise HTTPException(status_code=404, detail="Audio file not found")

    backup_dir = AUDIO_DIR / "trimmed"
    backup_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(old_path, backup_dir / old_filename)

    temp_output = AUDIO_DIR / f"temp_trim_{int(time.time() * 1000)}.m4a"
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg",
            "-i",
            str(old_path),
            "-ss",
            start_time,
            "-to",
            str(end_time),
            "-c",
            "copy",
            "-y",
            str(temp_output),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _, stderr = await proc.communicate()
        if proc.returncode != 0:
            raise RuntimeError(stderr.decode(errors="ignore") or "ffmpeg trim failed")

        new_dur = await asyncio.to_thread(get_audio_duration, temp_output)
        if not new_dur:
            raise RuntimeError("Could not determine new duration")

        new_filename = with_duration(old_filename, format_duration(new_dur))
        new_path = AUDIO_DIR / new_filename
        old_path.unlink(missing_ok=True)
        temp_output.rename(new_path)

        old_tr = AUDIO_DIR / record["transcript_filename"]
        old_tr.unlink(missing_ok=True)

        new_tr_name = transcript_name(new_filename)
        new_hash = await asyncio.to_thread(hash_file_xxh3, new_path)

        async with _registry_lock:
            reg = load_registry()
            reg.pop(file_hash, None)
            if new_hash:
                reg[new_hash] = {
                    "hash": new_hash,
                    "audio_filename": new_filename,
                    "transcript_filename": new_tr_name,
                    "duration_seconds": new_dur,
                    "transcript_hash": None,
                }
            save_registry(reg)

        return {"success": True, "filename": new_filename, "hash": new_hash}
    except Exception as exc:
        temp_output.unlink(missing_ok=True)
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/files/{file_hash}/delete")
async def delete_file(file_hash: str):
    async with _registry_lock:
        registry = load_registry()
        record = registry.get(file_hash)
        if not record:
            raise HTTPException(status_code=404, detail="Not found")
        (AUDIO_DIR / record["audio_filename"]).unlink(missing_ok=True)
        (AUDIO_DIR / record["transcript_filename"]).unlink(missing_ok=True)
        registry.pop(file_hash, None)
        save_registry(registry)
    return {"success": True}


@router.post("/prune-registry")
async def prune_registry(body: dict[str, Any]):
    hashes = body.get("hashes")
    if not isinstance(hashes, list) or not hashes:
        raise HTTPException(status_code=400, detail="Array of hashes required")
    async with _registry_lock:
        reg = load_registry()
        for h in hashes:
            reg.pop(h, None)
        save_registry(reg)
    return {"success": True}


@router.post("/transcribe")
async def transcribe_sse(request: Request):
    """
    Native faster-whisper SSE transcription with exact per-line timings + automatic
    AudioSet YAMNet laugh analysis. Accepts optional JSON `{ filename, force }`;
    if omitted, transcribes all `.m4a` files in AUDIO_DIR missing a `.md` transcript.
    """
    from app.db.connection import get_conn
    from app.ml.laughter import detect_laughs_in_audio, save_laugh_analysis
    from app.ml.transcribe import _transcribe_sync, save_line_timings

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
        try:
            if not AUDIO_DIR.exists():
                yield f"data: {json.dumps({'error': f'Audio directory not found: {AUDIO_DIR}'})}\n\n"
                yield 'data: {"done":true,"code":1}\n\n'
                return

            if target_filename:
                targets = [AUDIO_DIR / target_filename]
            else:
                targets = sorted(
                    f for f in AUDIO_DIR.iterdir()
                    if f.is_file() and f.name.endswith(AUDIO_EXT)
                    and (force or not (AUDIO_DIR / transcript_name(f.name)).exists())
                )

            if not targets:
                yield f"data: {json.dumps({'line': 'All audio files already have transcripts.'})}\n\n"
                yield 'data: {"done":true,"code":0}\n\n'
                return

            yield f"data: {json.dumps({'line': f'Found {len(targets)} audio file(s) to transcribe with timed faster-whisper (large-v3-turbo)'})}\n\n"

            with get_conn() as conn:
                corrections = [
                    (r["from_text"], r["to_text"])
                    for r in conn.execute("SELECT from_text, to_text FROM universal_corrections").fetchall()
                ]

            loop = asyncio.get_running_loop()

            for idx, audio_path in enumerate(targets, start=1):
                if await request.is_disconnected():
                    break
                if not audio_path.is_file():
                    yield f"data: {json.dumps({'line': f'Skipping missing file: {audio_path.name}'})}\n\n"
                    continue

                yield f"data: {json.dumps({'line': f'[{idx}/{len(targets)}] Transcribing {audio_path.name} with line timings...'})}\n\n"

                progress_queue: asyncio.Queue[str] = asyncio.Queue()
                last_pct = [-1]

                def _on_prog(pct: int, _total: int, msg: str) -> None:
                    # Stream every timestamped transcript segment + milestone updates live to SSE & Debug Panel
                    if msg.startswith("[") or pct == 0 or pct == 100 or pct - last_pct[0] >= 5:
                        last_pct[0] = pct
                        loop.call_soon_threadsafe(progress_queue.put_nowait, msg)

                task = asyncio.create_task(
                    asyncio.to_thread(_transcribe_sync, audio_path, "large-v3-turbo", corrections, _on_prog)
                )
                while not task.done():
                    try:
                        msg = await asyncio.wait_for(progress_queue.get(), timeout=0.5)
                        yield f"data: {json.dumps({'line': msg})}\n\n"
                    except asyncio.TimeoutError:
                        pass
                while not progress_queue.empty():
                    yield f"data: {json.dumps({'line': progress_queue.get_nowait()})}\n\n"

                full_text, utterances, duration = await task
                base_name = audio_path.stem
                md_header = f"# {base_name}\n\n"
                md_content = f"{md_header}{full_text}\n\n[[{audio_path.name}]]\n"
                md_path = AUDIO_DIR / f"{base_name}.md"
                md_path.write_text(md_content, encoding="utf-8")

                # Shift char offsets by header length so line spans align 1:1 with the saved .md file
                header_len = len(md_header)
                timed_lines = [
                    {
                        "idx": u.idx,
                        "text": u.text,
                        "startChar": u.start_char + header_len,
                        "endChar": u.end_char + header_len,
                        "startSec": round((u.start_ms or 0) / 1000.0, 2),
                        "endSec": round((u.end_ms or 0) / 1000.0, 2),
                    }
                    for u in utterances
                ]

                with get_conn() as conn:
                    save_line_timings(conn, audio_path.name, timed_lines, duration, "large-v3-turbo")

                yield f"data: {json.dumps({'line': f'Successfully created {md_path.name} ({len(timed_lines)} timed lines)'})}\n\n"

                # Automatically run AudioSet YAMNet laugh detection so laughs & line timings align immediately
                try:
                    yield f"data: {json.dumps({'line': f'Analyzing audience laughs (YAMNet ONNX) for {audio_path.name}...'})}\n\n"
                    laugh_res = await asyncio.to_thread(detect_laughs_in_audio, audio_path)
                    with get_conn() as conn:
                        save_laugh_analysis(conn, audio_path.name, laugh_res)
                    lc = laugh_res["laughCount"]
                    lpm_val = laugh_res["lpm"]
                    yield f"data: {json.dumps({'line': f'Laugh analysis complete: {lc} laughs ({lpm_val} LPM)'})}\n\n"
                except Exception as l_exc:
                    yield f"data: {json.dumps({'line': f'Laugh analysis skipped: {l_exc}'})}\n\n"

            yield f"data: {json.dumps({'line': 'Transcription complete!'})}\n\n"
            yield f"data: {json.dumps({'done': True, 'code': 0})}\n\n"
        except Exception as exc:
            yield f"data: {json.dumps({'error': str(exc)})}\n\n"
            yield 'data: {"done":true,"code":1}\n\n'

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "Connection": "keep-alive"},
    )


# ── Notes Import (ClickUp, Keep, Journals) ───────────────────────────

@router.get("/notes/clickup")
async def get_clickup_notes():
    try:
        raw = CLICKUP_CSV.read_text(encoding="utf-8")
        reader = csv.reader(io.StringIO(raw))
        next(reader, None)  # skip header
        notes = []
        for row in reader:
            if not row or not row[0].strip():
                continue
            task_name = row[0]
            date_text = row[1] if len(row) > 1 else ""
            list_name = row[2] if len(row) > 2 else ""
            date_str = ""
            if date_text:
                parts = date_text.split("/")
                if len(parts) == 3:
                    yr = int(parts[2])
                    full_yr = 2000 + yr if yr < 50 else 1900 + yr
                    date_str = f"{full_yr}-{parts[0].zfill(2)}-{parts[1].zfill(2)}"
            tags = [list_name] if (list_name and list_name != "!") else []
            notes.append(
                {
                    "text": task_name,
                    "title": task_name[:80],
                    "date": date_str,
                    "tags": tags,
                    "source": "clickup",
                }
            )
        return {"notes": notes}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/notes/keep")
async def get_keep_notes():
    try:
        notes = []
        for fp in sorted(KEEP_DIR.glob("*.md")):
            content = fp.read_text(encoding="utf-8")
            title = fp.stem
            date_m = re.search(r"^Untitled\s*-\s*(\d{4}-\d{2}-\d{2})", content, re.M)
            date_str = date_m.group(1) if date_m else ""
            lines = content.split("\n")
            text = "\n".join(lines[1:]).strip() or (lines[0] if lines else "")
            notes.append(
                {
                    "text": text,
                    "title": title,
                    "date": date_str,
                    "tags": [],
                    "source": "keep",
                    "sourceFile": fp.name,
                }
            )
        return {"notes": notes}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/notes/journals")
async def get_journal_notes():
    try:
        notes = []
        for fp in sorted(JOURNAL_DIR.iterdir()):
            if not fp.is_file() or not re.match(r"^\d{4}[-_]\d{2}[-_]\d{2}\.md$", fp.name):
                continue
            content = fp.read_text(encoding="utf-8")
            date_str = fp.stem.replace("_", "-")
            mtime_ms = fp.stat().st_mtime * 1000
            notes.append(
                {
                    "text": content,
                    "title": fp.stem,
                    "date": date_str,
                    "tags": [],
                    "source": "journal",
                    "sourceFile": fp.name,
                    "mtime": mtime_ms,
                }
            )
        return {"notes": notes}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


# ── LLM Config & Passthru Proxy ──────────────────────────────────────

@router.get("/llm/config")
async def get_llm_config():
    cfg = load_config()
    return {
        "geminiKey": f"••••{cfg['geminiKey'][-4:]}" if cfg.get("geminiKey") else "",
        "claudeKey": f"••••{cfg['claudeKey'][-4:]}" if cfg.get("claudeKey") else "",
        "ollamaHighModel": cfg.get("ollamaHighModel") or "",
    }


@router.post("/llm/config")
async def set_llm_config(body: dict[str, Any]):
    cfg = load_config()
    if "geminiKey" in body and not str(body["geminiKey"]).startswith("••••"):
        cfg["geminiKey"] = body["geminiKey"]
    if "claudeKey" in body and not str(body["claudeKey"]).startswith("••••"):
        cfg["claudeKey"] = body["claudeKey"]
    if "ollamaHighModel" in body:
        cfg["ollamaHighModel"] = body["ollamaHighModel"]
    save_config(cfg)
    return {"success": True}


def _spawn_passthru() -> int:
    server_py = REPO_ROOT / "server.py"
    log_path = REPO_ROOT / "passthru.log"
    log_f = open(log_path, "a")
    proc = subprocess.Popen(
        ["python", "-u", str(server_py)],
        cwd=str(REPO_ROOT),
        stdin=subprocess.DEVNULL,
        stdout=log_f,
        stderr=log_f,
        start_new_session=True,
    )
    return proc.pid


@router.post("/passthru/start")
async def start_passthru():
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            r = await client.get("http://localhost:8899/health")
            if r.status_code == 200:
                return {"status": "already_running"}
    except Exception:
        pass
    try:
        pid = _spawn_passthru()
        return {"status": "started", "pid": pid}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/passthru/restart")
async def restart_passthru():
    killed = False
    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            r = await client.get("http://localhost:8899/health")
            if r.status_code == 200:
                try:
                    await client.post("http://localhost:8899/shutdown")
                except Exception:
                    pass
                await asyncio.sleep(1.5)
                killed = True
    except Exception:
        pass

    if not killed:
        subprocess.run(["pkill", "-f", r"python.*server\.py"], check=False)
        await asyncio.sleep(1.0)

    pid = _spawn_passthru()
    up = False
    async with httpx.AsyncClient(timeout=2.0) as client:
        for _ in range(15):
            await asyncio.sleep(1.0)
            try:
                h = await client.get("http://localhost:8899/health")
                if h.status_code == 200:
                    up = True
                    break
            except Exception:
                pass
    return {"status": "restarted" if up else "started_but_not_healthy", "pid": pid}


@router.post("/llm/call")
async def llm_call_proxy(body: dict[str, Any]):
    provider = body.get("provider")
    system = body.get("system") or ""
    user = body.get("user") or ""
    gemini_model = body.get("gemini_model")
    cfg = load_config()

    try:
        if provider in ("gemini", "claude"):
            passthru_up = False
            async with httpx.AsyncClient(timeout=3.0) as client:
                try:
                    r = await client.get("http://localhost:8899/health")
                    passthru_up = r.status_code == 200
                except Exception:
                    passthru_up = False

            if not passthru_up:
                _spawn_passthru()
                async with httpx.AsyncClient(timeout=2.0) as client:
                    for _ in range(20):
                        await asyncio.sleep(1.0)
                        try:
                            r = await client.get("http://localhost:8899/health")
                            if r.status_code == 200:
                                passthru_up = True
                                break
                        except Exception:
                            pass
                if not passthru_up:
                    raise RuntimeError("Passthru server failed to start")

            prompt = f"{system}\n\n{user}" if system else user
            payload: dict[str, Any] = {"provider": provider, "prompt": prompt}
            if gemini_model:
                payload["gemini_model"] = gemini_model

            async with httpx.AsyncClient(timeout=300.0) as client:
                api_res = await client.post("http://localhost:8899/ask", json=payload)
                if api_res.status_code != 200:
                    raise RuntimeError(f"Passthru {provider} error {api_res.status_code}: {api_res.text}")
                return {"result": api_res.json().get("response", "")}

        if provider == "ollama-high":
            model = cfg.get("ollamaHighModel")
            if not model:
                raise RuntimeError("No high-end Ollama model configured")
            async with httpx.AsyncClient(timeout=300.0) as client:
                api_res = await client.post(
                    "http://localhost:11434/api/chat",
                    json={
                        "model": model,
                        "messages": [
                            {"role": "system", "content": system},
                            {"role": "user", "content": user},
                        ],
                        "stream": False,
                        "think": False,
                        "options": {"num_predict": 8192, "num_ctx": 32768},
                    },
                )
                if api_res.status_code != 200:
                    raise RuntimeError(f"Ollama API {api_res.status_code}: {api_res.text}")
                return {"result": api_res.json().get("message", {}).get("content", "")}

        raise RuntimeError(f"Unknown provider: {provider}")
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


# ── Obsidian Vault Sync (Preview / State / Write / Undo) ─────────────

def _topix_id_of(content: str) -> str | None:
    m = re.search(r"<!--\s*topix:([^\s>]+)\s*-->", content or "")
    return m.group(1) if m else None


@router.post("/export/obsidian/preview")
async def obsidian_preview(body: dict[str, Any]):
    files = body.get("files")
    if not isinstance(files, list):
        raise HTTPException(status_code=400, detail="files array required")

    vault_resolved = VAULT_DIR.resolve()
    created = modified = unchanged = 0
    by_folder: dict[str, dict[str, int]] = {}

    for f in files:
        name = f.get("name")
        content = f.get("content")
        if not name or not isinstance(content, str):
            continue
        fp = (VAULT_DIR / name).resolve()
        if not str(fp).startswith(str(vault_resolved)):
            continue
        folder = name.split("/")[0] if "/" in name else "(root)"
        slot = by_folder.setdefault(folder, {"created": 0, "modified": 0})
        if fp.exists():
            try:
                if fp.read_text(encoding="utf-8") == content:
                    unchanged += 1
                else:
                    modified += 1
                    slot["modified"] += 1
            except Exception:
                created += 1
                slot["created"] += 1
        else:
            created += 1
            slot["created"] += 1

    folders = {k: v for k, v in by_folder.items() if v["created"] > 0 or v["modified"] > 0}
    return {
        "total": len(files),
        "created": created,
        "modified": modified,
        "unchanged": unchanged,
        "folders": folders,
    }


@router.get("/export/obsidian/state")
async def obsidian_state():
    jokes_dir = VAULT_DIR / "Jokes"
    manifest_path = VAULT_DIR / ".topix-sync" / "manifest.json"
    jokes = []
    if jokes_dir.exists():
        for fp in sorted(jokes_dir.glob("*.md")):
            try:
                jokes.append(
                    {
                        "path": f"Jokes/{fp.name}",
                        "content": fp.read_text(encoding="utf-8"),
                        "mtimeMs": fp.stat().st_mtime * 1000,
                    }
                )
            except Exception:
                pass
    manifest = {}
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        except Exception:
            manifest = {}
    return {"jokes": jokes, "manifest": manifest}


@router.post("/export/obsidian")
async def obsidian_write(body: dict[str, Any]):
    files = body.get("files")
    if not isinstance(files, list) or not files:
        raise HTTPException(status_code=400, detail="files array required")

    vault_resolved = VAULT_DIR.resolve()
    backup_dir = VAULT_DIR / ".topix-backup"
    sync_dir = VAULT_DIR / ".topix-sync"
    manifest_path = sync_dir / "manifest.json"

    new_path_by_id: dict[str, str] = {}
    for f in files:
        name = f.get("name") or ""
        content = f.get("content")
        if isinstance(content, str) and name.startswith("Jokes/"):
            tid = _topix_id_of(content)
            if tid:
                new_path_by_id[tid] = name

    backup: list[dict[str, Any]] = []
    for f in files:
        name = f.get("name")
        content = f.get("content")
        if not name or not isinstance(content, str):
            continue
        fp = (VAULT_DIR / name).resolve()
        if not str(fp).startswith(str(vault_resolved)):
            continue
        if fp.exists():
            try:
                backup.append({"name": name, "content": fp.read_text(encoding="utf-8")})
            except Exception:
                backup.append({"name": name, "content": None})
        else:
            backup.append({"name": name, "content": None})

    jokes_dir = VAULT_DIR / "Jokes"
    stale_duplicates: list[str] = []
    if jokes_dir.exists():
        for fp in jokes_dir.glob("*.md"):
            rel = f"Jokes/{fp.name}"
            try:
                existing = fp.read_text(encoding="utf-8")
            except Exception:
                continue
            tid = _topix_id_of(existing)
            if tid and new_path_by_id.get(tid) and new_path_by_id[tid] != rel:
                backup.append({"name": rel, "content": existing})
                stale_duplicates.append(rel)

    try:
        backup_dir.mkdir(parents=True, exist_ok=True)
        (backup_dir / "last-sync.json").write_text(
            json.dumps({"timestamp": datetime.now(timezone.utc).isoformat(), "files": backup}),
            encoding="utf-8",
        )
    except Exception:
        pass

    written: list[str] = []
    errors: list[dict[str, str]] = []
    for f in files:
        name = f.get("name")
        content = f.get("content")
        if not name or not isinstance(content, str):
            continue
        fp = (VAULT_DIR / name).resolve()
        if not str(fp).startswith(str(vault_resolved)):
            errors.append({"name": name, "error": "path traversal rejected"})
            continue
        try:
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text(content, encoding="utf-8")
            written.append(name)
        except Exception as exc:
            errors.append({"name": name, "error": str(exc)})

    removed_renamed = 0
    for rel in stale_duplicates:
        try:
            (VAULT_DIR / rel).unlink(missing_ok=True)
            removed_renamed += 1
        except Exception:
            pass

    new_manifest: dict[str, Any] = {}
    for f in files:
        name = f.get("name") or ""
        content = f.get("content")
        if isinstance(content, str) and name.startswith("Jokes/"):
            tid = _topix_id_of(content)
            if tid:
                new_manifest[tid] = {"path": name, "content": content}
    try:
        sync_dir.mkdir(parents=True, exist_ok=True)
        manifest_path.write_text(json.dumps(new_manifest), encoding="utf-8")
    except Exception:
        pass

    return {
        "written": len(written),
        "errors": errors,
        "files": written,
        "hasBackup": len(backup) > 0,
        "renamed": removed_renamed,
    }


@router.post("/export/obsidian/undo")
async def obsidian_undo():
    backup_path = VAULT_DIR / ".topix-backup" / "last-sync.json"
    if not backup_path.exists():
        raise HTTPException(status_code=404, detail="No backup found to undo")

    vault_resolved = VAULT_DIR.resolve()
    data = json.loads(backup_path.read_text(encoding="utf-8"))
    restored = removed = 0
    errs: list[dict[str, str]] = []
    for f in data.get("files", []):
        name = f.get("name")
        if not name:
            continue
        fp = (VAULT_DIR / name).resolve()
        if not str(fp).startswith(str(vault_resolved)):
            continue
        try:
            if f.get("content") is None:
                fp.unlink(missing_ok=True)
                removed += 1
            else:
                fp.write_text(f["content"], encoding="utf-8")
                restored += 1
        except Exception as exc:
            errs.append({"name": name, "error": str(exc)})

    backup_path.unlink(missing_ok=True)
    return {
        "restored": restored,
        "removed": removed,
        "errors": errs,
        "backupTimestamp": data.get("timestamp"),
    }
