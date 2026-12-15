"""Audio library on disk: `[rating] Title {mm:ss}.m4a` files, their `.md` transcripts,
and the xxh3-keyed `audio_registry.json` that tracks renames/trims.

Ported from the legacy Node server (server.js + server/filename.js + server/hash.js).
"""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import subprocess
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

import xxhash

from app.config import settings
from app.services.errors import BadRequest, NotFound, ServiceError

AUDIO_EXT = ".m4a"
TRANSCRIPT_EXT = ".md"
RATING_RE = re.compile(r"^\[(.{5})\]\s*")
DURATION_RE = re.compile(r"\s*\{(\d+):(\d+)\}\.m4a$")
HASH_CHUNK_SIZE = 1024 * 1024
WHISPER_MODEL = "large-v3-turbo"

_registry_lock = asyncio.Lock()


def audio_dir() -> Path:
    return settings.audio_dir


def registry_file() -> Path:
    return settings.audio_dir / "audio_registry.json"


# ── Filename conventions ─────────────────────────────────────────────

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


# ── File probes ──────────────────────────────────────────────────────

def hash_file_xxh3(filepath: Path) -> str | None:
    """Identity hash of the first 1 MiB (stable across renames, changes on trim)."""
    try:
        with filepath.open("rb") as f:
            return xxhash.xxh3_64(f.read(HASH_CHUNK_SIZE)).hexdigest()
    except Exception:
        return None


def get_audio_duration(filepath: Path) -> float | None:
    try:
        out = subprocess.check_output(
            [
                "ffprobe", "-v", "error",
                "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1",
                str(filepath),
            ],
            timeout=10,
            stderr=subprocess.DEVNULL,
        )
        val = float(out.decode().strip())
        return val if val == val else None  # NaN guard
    except Exception:
        return None


def resolve_audio_path(filename: str) -> Path:
    """Resolve a filename inside the audio dir, rejecting traversal and missing files."""
    root = audio_dir().resolve()
    filepath = (root / filename).resolve()
    if not filepath.is_relative_to(root) or not filepath.is_file():
        raise NotFound("Not found")
    return filepath


EXT_MEDIA_TYPES = {
    ".m4a": "audio/mp4",
    ".mp4": "audio/mp4",
    ".mp3": "audio/mpeg",
    ".wav": "audio/wav",
    ".ogg": "audio/ogg",
    ".opus": "audio/ogg",
    ".flac": "audio/flac",
    ".aac": "audio/aac",
}


def detect_audio_media_type(filepath: Path) -> str:
    """Sniff container magic bytes (handles misnamed MP3-in-.m4a files), falling back to extension."""
    try:
        with filepath.open("rb") as f:
            hdr = f.read(12)
        if len(hdr) >= 8 and hdr[4:8] == b"ftyp":
            return "audio/mp4"
        if hdr.startswith(b"ID3") or (len(hdr) >= 2 and hdr[0] == 0xFF and (hdr[1] & 0xE0) == 0xE0):
            return "audio/mpeg"
        if hdr.startswith(b"RIFF") and hdr[8:12] == b"WAVE":
            return "audio/wav"
        if hdr.startswith(b"OggS"):
            return "audio/ogg"
        if hdr.startswith(b"fLaC"):
            return "audio/flac"
    except OSError:
        pass
    return EXT_MEDIA_TYPES.get(filepath.suffix.lower(), "application/octet-stream")


# ── Registry ─────────────────────────────────────────────────────────

def load_registry() -> dict[str, Any]:
    try:
        return json.loads(registry_file().read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_registry(data: dict[str, Any]) -> None:
    registry_file().write_text(json.dumps(data, indent=2), encoding="utf-8")


def _registry_record(registry: dict[str, Any], file_hash: str) -> dict[str, Any]:
    record = registry.get(file_hash)
    if not record:
        raise NotFound("Not found")
    return record


def _entry(file_hash: str, record: dict[str, Any]) -> dict[str, Any]:
    root = audio_dir()
    audio_fn = record.get("audio_filename", "")
    tr_fn = record.get("transcript_filename", "")
    dur = record.get("duration_seconds") or 0
    return {
        "hash": file_hash,
        "audio_filename": audio_fn,
        "transcript_filename": tr_fn,
        "has_audio": (root / audio_fn).exists() if audio_fn else False,
        "has_transcript": (root / tr_fn).exists() if tr_fn else False,
        "duration_seconds": dur,
        "duration_formatted": format_duration(dur),
        "rating": get_rating(audio_fn),
    }


async def list_entries() -> list[dict[str, Any]]:
    """Register any new .m4a files, drop records whose files are all gone, list the rest."""
    root = audio_dir()
    async with _registry_lock:
        registry = load_registry()
        known_audio = {r.get("audio_filename") for r in registry.values()}
        mutated = False

        if root.exists():
            new_m4as = [
                f.name for f in root.iterdir()
                if f.is_file() and f.name.endswith(AUDIO_EXT) and f.name not in known_audio
            ]
            for name in new_m4as:
                fp = root / name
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

        # Which recordings have exact (Whisper) line timings and a laugh analysis
        from app.db.connection import get_conn
        with get_conn() as conn:
            keys = {r[0] for r in conn.execute(
                "SELECT key FROM metadata WHERE key LIKE 'line_timings:%' OR key LIKE 'laugh_analysis:%'")}

        entries = []
        for h, record in list(registry.items()):
            entry = _entry(h, record)
            entry["has_timing"] = f"line_timings:{entry['audio_filename']}" in keys
            entry["has_laughs"] = f"laugh_analysis:{entry['audio_filename']}" in keys
            if not entry["has_audio"] and not entry["has_transcript"]:
                registry.pop(h, None)
                mutated = True
                continue
            entries.append(entry)

        if mutated:
            save_registry(registry)

    return entries


def get_entry_with_text(file_hash: str) -> dict[str, Any]:
    record = _registry_record(load_registry(), file_hash)
    tr_path = audio_dir() / record["transcript_filename"]
    text = ""
    if tr_path.exists():
        try:
            text = tr_path.read_text(encoding="utf-8")
        except Exception:
            text = ""
    entry = _entry(file_hash, record)
    # has_audio/has_transcript are always reported for the single-entry view
    entry["has_audio"] = (audio_dir() / record["audio_filename"]).exists()
    entry["has_transcript"] = tr_path.exists()
    entry["text"] = text
    return entry


def _rename_pair(record: dict[str, Any], new_filename: str) -> None:
    """Rename audio + transcript together, rolling the audio back if the transcript fails."""
    root = audio_dir()
    old_path = root / record["audio_filename"]
    new_path = root / new_filename
    old_path.rename(new_path)

    old_tr = root / record["transcript_filename"]
    new_tr_name = transcript_name(new_filename)
    if old_tr.exists():
        try:
            old_tr.rename(root / new_tr_name)
        except Exception:
            new_path.rename(old_path)
            raise ServiceError("Transcript rename failed, rolled back")

    record["audio_filename"] = new_filename
    record["transcript_filename"] = new_tr_name


async def set_rating(file_hash: str, rating: str) -> str:
    new_rating = rating.strip()
    if len(new_rating) != 5:
        raise BadRequest("Rating must be exactly 5 characters")
    async with _registry_lock:
        registry = load_registry()
        record = _registry_record(registry, file_hash)
        if not (audio_dir() / record["audio_filename"]).exists():
            raise NotFound("Audio file not found")
        new_filename = with_rating(record["audio_filename"], new_rating)
        _rename_pair(record, new_filename)
        save_registry(registry)
    return new_filename


async def set_title(file_hash: str, title: str) -> str:
    new_title = title.strip()
    if not new_title:
        raise BadRequest("Title required")
    async with _registry_lock:
        registry = load_registry()
        record = _registry_record(registry, file_hash)
        parsed = parse_filename(record["audio_filename"]) or {}
        new_filename = build_filename(
            parsed.get("rating") or "_____",
            new_title,
            parsed.get("duration") or "00:00",
        )
        _rename_pair(record, new_filename)
        save_registry(registry)
    return new_filename


async def trim(file_hash: str, start: str, end: str | None) -> dict[str, Any]:
    """ffmpeg stream-copy trim. Keeps the original in `trimmed/`, deletes the stale
    transcript, and re-keys the registry under the new content hash."""
    if not end:
        raise BadRequest("End time required")
    root = audio_dir()
    record = _registry_record(load_registry(), file_hash)
    old_filename = record["audio_filename"]
    old_path = root / old_filename
    if not old_path.exists():
        raise NotFound("Audio file not found")

    backup_dir = root / "trimmed"
    backup_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(old_path, backup_dir / old_filename)

    temp_output = root / f"temp_trim_{int(time.time() * 1000)}.m4a"
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-i", str(old_path), "-ss", start, "-to", str(end), "-c", "copy", "-y", str(temp_output),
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
        new_path = root / new_filename
        old_path.unlink(missing_ok=True)
        temp_output.rename(new_path)
        (root / record["transcript_filename"]).unlink(missing_ok=True)

        new_hash = await asyncio.to_thread(hash_file_xxh3, new_path)
        async with _registry_lock:
            reg = load_registry()
            reg.pop(file_hash, None)
            if new_hash:
                reg[new_hash] = {
                    "hash": new_hash,
                    "audio_filename": new_filename,
                    "transcript_filename": transcript_name(new_filename),
                    "duration_seconds": new_dur,
                    "transcript_hash": None,
                }
            save_registry(reg)
        return {"filename": new_filename, "hash": new_hash}
    except Exception as exc:
        temp_output.unlink(missing_ok=True)
        raise ServiceError(str(exc)) from exc


async def delete(file_hash: str) -> None:
    root = audio_dir()
    async with _registry_lock:
        registry = load_registry()
        record = _registry_record(registry, file_hash)
        (root / record["audio_filename"]).unlink(missing_ok=True)
        (root / record["transcript_filename"]).unlink(missing_ok=True)
        registry.pop(file_hash, None)
        save_registry(registry)


async def prune(hashes: Any) -> None:
    if not isinstance(hashes, list) or not hashes:
        raise BadRequest("Array of hashes required")
    async with _registry_lock:
        reg = load_registry()
        for h in hashes:
            reg.pop(h, None)
        save_registry(reg)


# ── Transcription (faster-whisper + YAMNet laughs) ───────────────────

async def transcribe_events(
    target_filename: str | None,
    force: bool,
    is_cancelled: Callable[[], Awaitable[bool]],
) -> AsyncIterator[dict[str, Any]]:
    """Yield progress events ({line} | {error} | {file} | {done, code}) while transcribing either
    one file or every .m4a without a timed (Whisper) transcript (all of them with force=True).
    A {file} event follows each saved transcript: {audio, transcript, had_transcript}, so the
    caller can clear bits parsed from a transcript that was just replaced."""
    from app.db.connection import get_conn
    from app.ml.laughter import detect_laughs_in_audio, save_laugh_analysis
    from app.ml.transcribe import _transcribe_sync, save_line_timings

    root = audio_dir()
    try:
        if not root.exists():
            yield {"error": f"Audio directory not found: {root}"}
            yield {"done": True, "code": 1}
            return

        if target_filename:
            targets = [root / target_filename]
        else:
            with get_conn() as conn:
                timed = {r[0].split(":", 1)[1] for r in conn.execute(
                    "SELECT key FROM metadata WHERE key LIKE 'line_timings:%'")}
            targets = sorted(
                f for f in root.iterdir()
                if f.is_file() and f.name.endswith(AUDIO_EXT)
                and (force or f.name not in timed)
            )

        if not targets:
            yield {"line": "All audio files already have timed transcripts."}
            yield {"done": True, "code": 0}
            return

        yield {"line": f"Found {len(targets)} audio file(s) to transcribe with timed faster-whisper ({WHISPER_MODEL})"}

        with get_conn() as conn:
            corrections = [
                (r["from_text"], r["to_text"])
                for r in conn.execute("SELECT from_text, to_text FROM universal_corrections").fetchall()
            ]

        loop = asyncio.get_running_loop()

        for idx, audio_path in enumerate(targets, start=1):
            if await is_cancelled():
                break
            if not audio_path.is_file():
                yield {"line": f"Skipping missing file: {audio_path.name}"}
                continue

            yield {"line": f"[{idx}/{len(targets)}] Transcribing {audio_path.name} with line timings..."}

            progress_queue: asyncio.Queue[str] = asyncio.Queue()
            last_pct = [-1]

            def _on_prog(pct: int, _total: int, msg: str) -> None:
                # Every timestamped segment + milestone updates stream live to the Debug Panel
                if msg.startswith("[") or pct == 0 or pct == 100 or pct - last_pct[0] >= 5:
                    last_pct[0] = pct
                    loop.call_soon_threadsafe(progress_queue.put_nowait, msg)

            task = asyncio.create_task(
                asyncio.to_thread(_transcribe_sync, audio_path, WHISPER_MODEL, corrections, _on_prog)
            )
            while not task.done():
                try:
                    yield {"line": await asyncio.wait_for(progress_queue.get(), timeout=0.5)}
                except asyncio.TimeoutError:
                    pass
            while not progress_queue.empty():
                yield {"line": progress_queue.get_nowait()}

            full_text, utterances, duration = await task
            base_name = audio_path.stem
            md_header = f"# {base_name}\n\n"
            md_path = root / f"{base_name}.md"
            had_transcript = md_path.exists()
            md_path.write_text(f"{md_header}{full_text}\n\n[[{audio_path.name}]]\n", encoding="utf-8")

            # Shift char offsets by the header so line spans align 1:1 with the saved .md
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
                save_line_timings(conn, audio_path.name, timed_lines, duration, WHISPER_MODEL)

            yield {"line": f"Successfully created {md_path.name} ({len(timed_lines)} timed lines)"}
            yield {"file": {"audio": audio_path.name, "transcript": md_path.name, "had_transcript": had_transcript}}

            # Run YAMNet laugh detection right away so laughs & line timings align
            try:
                yield {"line": f"Analyzing audience laughs (YAMNet ONNX) for {audio_path.name}..."}
                laugh_res = await asyncio.to_thread(detect_laughs_in_audio, audio_path)
                with get_conn() as conn:
                    save_laugh_analysis(conn, audio_path.name, laugh_res)
                yield {"line": f"Laugh analysis complete: {laugh_res['laughCount']} laughs ({laugh_res['lpm']} LPM)"}
            except Exception as l_exc:
                yield {"line": f"Laugh analysis skipped: {l_exc}"}

        yield {"line": "Transcription complete!"}
        yield {"done": True, "code": 0}
    except Exception as exc:
        yield {"error": str(exc)}
        yield {"done": True, "code": 1}
