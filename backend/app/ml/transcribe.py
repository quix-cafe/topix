"""Audio transcription module using faster-whisper with timed utterances and universal corrections."""

from __future__ import annotations

import asyncio
import re
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Callable

from app.ml.parser import Utterance


def apply_universal_corrections(text: str, corrections: list[tuple[str, str]]) -> str:
    """Apply case-insensitive whole-word universal transcription corrections."""
    out = text
    for frm, to in corrections:
        if not frm:
            continue
        pattern = re.compile(rf"\b{re.escape(frm)}\b", flags=re.IGNORECASE)
        out = pattern.sub(to, out)
    return out


def _transcribe_sync(
    audio_path: Path,
    model_size: str,
    corrections: list[tuple[str, str]],
    on_progress: Callable[[int, int, str], None] | None = None,
) -> tuple[str, list[Utterance], float]:
    try:
        from faster_whisper import WhisperModel
    except ImportError as exc:
        raise RuntimeError(
            "faster-whisper is not installed. Run: uv sync --directory backend --extra asr"
        ) from exc

    if on_progress:
        on_progress(0, 100, f"Loading faster-whisper ({model_size}, INT8 CPU)...")

    model = WhisperModel(model_size, device="cpu", compute_type="int8")
    segments_iter, info = model.transcribe(
        str(audio_path),
        language="en",
        vad_filter=True,
        word_timestamps=True,
    )
    duration = float(info.duration or 0.0)

    parts: list[str] = []
    utterances: list[Utterance] = []
    cursor = 0

    for seg in segments_iter:
        cleaned = apply_universal_corrections(seg.text.strip(), corrections)
        if not cleaned:
            continue
        if parts:
            parts.append("\n")
            cursor += 1
        start_char = cursor
        parts.append(cleaned)
        cursor += len(cleaned)
        end_char = cursor

        utterances.append(
            Utterance(
                idx=len(utterances),
                text=cleaned,
                start_char=start_char,
                end_char=end_char,
                start_ms=int(round(seg.start * 1000)),
                end_ms=int(round(seg.end * 1000)),
            )
        )
        if on_progress and duration > 0:
            pct = min(99, int((seg.end / duration) * 100))
            on_progress(pct, 100, f"Transcribing {audio_path.name}: {pct}% ({int(seg.end)}s/{int(duration)}s)")

    full_text = "".join(parts)
    if on_progress:
        on_progress(100, 100, f"Transcribed {len(utterances)} timed segments ({duration:.0f}s)")
    return full_text, utterances, duration


async def transcribe_audio_to_db(
    conn: sqlite3.Connection,
    audio_path: Path,
    model_size: str = "large-v3-turbo",
    on_progress: Callable[[int, int, str], None] | None = None,
) -> dict:
    """Transcribe an audio file in a worker thread and persist transcript + timed utterances to SQLite."""
    corrections = [
        (r["from_text"], r["to_text"])
        for r in conn.execute("SELECT from_text, to_text FROM universal_corrections").fetchall()
    ]

    full_text, utterances, duration = await asyncio.to_thread(
        _transcribe_sync, audio_path, model_size, corrections, on_progress
    )

    tr_name = f"{audio_path.stem}.md"
    now_ms = int(time.time() * 1000)

    existing = conn.execute(
        "SELECT id FROM transcripts WHERE audio_path = ? OR name = ?",
        (audio_path.name, tr_name),
    ).fetchone()
    tr_id = existing["id"] if existing else uuid.uuid4().hex[:8]

    conn.execute(
        """
        INSERT OR REPLACE INTO transcripts
            (id, name, text, audio_path, duration_sec, timestamp)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (tr_id, tr_name, full_text, audio_path.name, duration, now_ms),
    )
    conn.execute("DELETE FROM utterances WHERE transcript_id = ?", (tr_id,))
    conn.executemany(
        """
        INSERT INTO utterances (transcript_id, idx, text, start_char, end_char, start_ms, end_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        [
            (tr_id, u.idx, u.text, u.start_char, u.end_char, u.start_ms, u.end_ms)
            for u in utterances
        ],
    )
    conn.commit()
    return {
        "transcript_id": tr_id,
        "name": tr_name,
        "audio_file": audio_path.name,
        "duration_sec": round(duration, 1),
        "utterances": len(utterances),
        "chars": len(full_text),
    }
