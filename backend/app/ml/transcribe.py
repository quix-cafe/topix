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


_CACHED_WHISPER: dict[str, object] = {}


def _get_whisper_model(model_size: str):
    if model_size not in _CACHED_WHISPER:
        from faster_whisper import WhisperModel
        _CACHED_WHISPER[model_size] = WhisperModel(model_size, device="cpu", compute_type="int8")
    return _CACHED_WHISPER[model_size]


def _transcribe_sync(
    audio_path: Path,
    model_size: str,
    corrections: list[tuple[str, str]],
    on_progress: Callable[[int, int, str], None] | None = None,
) -> tuple[str, list[Utterance], float]:
    try:
        from faster_whisper import WhisperModel  # noqa: F401
    except ImportError as exc:
        raise RuntimeError(
            "faster-whisper is not installed. Run: uv sync --directory backend --extra asr"
        ) from exc

    if on_progress:
        on_progress(0, 100, f"Loading faster-whisper ({model_size}, INT8 CPU)...")

    from app.ml.laughter import decode_audio_pcm_16k

    model = _get_whisper_model(model_size)
    audio_pcm = decode_audio_pcm_16k(audio_path)
    segments_iter, info = model.transcribe(
        audio_pcm,
        language="en",
        vad_filter=True,
        word_timestamps=False,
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
            sm, ss = divmod(int(seg.start), 60)
            em, es = divmod(int(seg.end), 60)
            on_progress(pct, 100, f"[{sm:02d}:{ss:02d} -> {em:02d}:{es:02d}] {cleaned}")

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


def save_line_timings(
    conn: sqlite3.Connection,
    audio_filename: str,
    lines: list[dict],
    duration_sec: float,
    model_size: str = "large-v3-turbo",
) -> None:
    """Persist exact per-line timings for an audio file in SQLite metadata."""
    import json

    payload = {
        "audioFilename": audio_filename,
        "durationSec": round(duration_sec, 2),
        "model": model_size,
        "exactTiming": True,
        "lines": lines,
        "updatedAt": int(time.time() * 1000),
    }
    conn.execute(
        "INSERT OR REPLACE INTO metadata(key, value_json) VALUES (?, ?)",
        (f"line_timings:{audio_filename}", json.dumps(payload)),
    )
    conn.commit()


def load_line_timings(conn: sqlite3.Connection, audio_filename: str) -> dict | None:
    import json

    row = conn.execute(
        "SELECT value_json FROM metadata WHERE key = ?",
        (f"line_timings:{audio_filename}",),
    ).fetchone()
    return json.loads(row["value_json"]) if row else None


def _interpolate_lines_from_text(text: str, duration_sec: float) -> list[dict]:
    """Graceful fallback for pre-v2 transcripts without Whisper line timestamps."""
    if not text:
        return []
    raw_lines = text.split("\n")
    total_chars = max(1, len(text))
    cursor = 0
    out: list[dict] = []
    for raw in raw_lines:
        start_c = cursor
        end_c = cursor + len(raw)
        cursor = end_c + 1
        stripped = raw.strip()
        if not stripped or stripped.startswith("# ") or (stripped.startswith("[[") and stripped.endswith("]]")):
            continue
        start_s = (start_c / total_chars) * duration_sec if duration_sec > 0 else 0.0
        end_s = (end_c / total_chars) * duration_sec if duration_sec > 0 else 0.0
        out.append(
            {
                "idx": len(out),
                "text": stripped,
                "startChar": start_c,
                "endChar": end_c,
                "startSec": round(start_s, 2),
                "endSec": round(end_s, 2),
            }
        )
    return out


def build_aligned_timeline(
    conn: sqlite3.Connection,
    audio_filename: str,
    transcript_text: str,
    duration_sec: float,
    bits: list[dict] | None = None,
) -> dict:
    """
    Fuse transcript line timings + AudioSet YAMNet laugh segments + parsed bit spans.
    Returns per-line laugh intensity & bit assignment, plus per-bit stage timing & LPM.
    """
    from app.ml.laughter import get_cached_laugh_analysis

    stored = load_line_timings(conn, audio_filename)
    exact_timing = bool(stored and stored.get("lines"))
    lines = [dict(l) for l in stored["lines"]] if exact_timing else _interpolate_lines_from_text(transcript_text, duration_sec)
    eff_dur = float(stored.get("durationSec") or duration_sec or 0.0) if stored else float(duration_sec or 0.0)

    laugh_data = get_cached_laugh_analysis(conn, audio_filename)
    laugh_segs = laugh_data.get("segments", []) if laugh_data else []

    # Prepare bit ranges in strict chronological order (by startChar)
    norm_bits = []
    for b in bits or []:
        pos = b.get("textPosition") or {}
        sc = int(pos.get("startChar") if pos.get("startChar") is not None else b.get("startChar") or 0)
        ec = int(pos.get("endChar") if pos.get("endChar") is not None else b.get("endChar") or 0)
        norm_bits.append(
            {
                "id": b.get("id", ""),
                "title": b.get("title") or "Untitled Bit",
                "startChar": sc,
                "endChar": ec,
                "startSec": None,
                "endSec": None,
            }
        )
    norm_bits.sort(key=lambda nb: (nb["startChar"], nb["endChar"]))

    # 1. Align each line with overlapping YAMNet laugh segments and parsed bits
    for line in lines:
        ls = float(line.get("startSec") or 0.0)
        le = float(line.get("endSec") or ls)
        # Include a small +1.2s post-line reaction window for punchline laughs
        win_start = ls
        win_end = le + 1.2

        peak_intensity = 0.0
        laugh_type = None
        for seg in laugh_segs:
            if seg["end"] >= win_start and seg["start"] <= win_end:
                if seg["intensity"] > peak_intensity:
                    peak_intensity = float(seg["intensity"])
                    laugh_type = seg.get("type", "laugh")

        line["laughIntensity"] = round(peak_intensity, 3)
        line["laughHit"] = peak_intensity > 0.0
        line["laughType"] = laugh_type

        # Match line to bit by largest character overlap (much more reliable than midpoint alone)
        l_sc = int(line.get("startChar") or 0)
        l_ec = int(line.get("endChar") or l_sc)
        matched_bit = None
        best_overlap = 0
        for nb in norm_bits:
            if nb["endChar"] <= nb["startChar"]:
                continue
            ov = min(l_ec, nb["endChar"]) - max(l_sc, nb["startChar"])
            if ov > best_overlap:
                best_overlap = ov
                matched_bit = nb
        if matched_bit:
            line["bitId"] = matched_bit["id"]
            line["bitTitle"] = matched_bit["title"]
            if matched_bit["startSec"] is None or ls < matched_bit["startSec"]:
                matched_bit["startSec"] = ls
            if matched_bit["endSec"] is None or le > matched_bit["endSec"]:
                matched_bit["endSec"] = le
        else:
            line["bitId"] = None
            line["bitTitle"] = None

    # 2. Compute exact stage duration + laugh count + LPM per bit
    total_chars = max(1, len(transcript_text or ""))
    aligned_bits = []
    for nb in norm_bits:
        bs = nb["startSec"]
        be = nb["endSec"]
        if bs is None or be is None:
            # Fallback to character ratio if no lines landed inside span
            bs = (nb["startChar"] / total_chars) * eff_dur if eff_dur > 0 else 0.0
            be = (nb["endChar"] / total_chars) * eff_dur if eff_dur > 0 else bs
        dur = max(0.0, be - bs)
        bit_laughs = [seg for seg in laugh_segs if seg["end"] >= bs and seg["start"] <= be + 1.0]
        l_sec = sum(float(seg.get("duration") or (seg["end"] - seg["start"])) for seg in bit_laughs)
        peak_i = max((float(seg.get("intensity") or 0.0) for seg in bit_laughs), default=0.0)
        lpm = (len(bit_laughs) / (dur / 60.0)) if dur >= 3.0 else 0.0
        aligned_bits.append(
            {
                "id": nb["id"],
                "title": nb["title"],
                "startChar": nb["startChar"],
                "endChar": nb["endChar"],
                "startSec": round(bs, 2),
                "endSec": round(be, 2),
                "durationSec": round(dur, 1),
                "laughCount": len(bit_laughs),
                "laughSeconds": round(l_sec, 2),
                "lpm": round(lpm, 2),
                "peakLaughIntensity": round(peak_i, 3),
            }
        )

    aligned_bits.sort(key=lambda b: (b["startChar"], b["startSec"]))
    return {
        "audioFilename": audio_filename,
        "exactTiming": exact_timing,
        "hasLaughs": bool(laugh_data),
        "durationSec": round(eff_dur, 2),
        "lines": lines,
        "bits": aligned_bits,
        "laughSummary": (
            {
                "lpm": laugh_data.get("lpm", 0.0),
                "laughCount": laugh_data.get("laughCount", 0),
                "laughDensityPct": laugh_data.get("laughDensityPct", 0.0),
                "model": laugh_data.get("model", "AudioSet YAMNet (ONNX)"),
            }
            if laugh_data
            else None
        ),
    }
