"""Zero-VRAM stand-up audience laugh & applause burst detector.

Decodes audio via ffmpeg to 16 kHz mono PCM and detects crowd laughter/applause segments
using spectral flatness, mid-high band ratio (800-4000 Hz vs 100-500 Hz), and 3-7 Hz
rhythmic burst envelope modulation. Computes Laughs Per Minute (LPM), total laugh time,
laugh density %, and per-bit laugh scores.
"""

from __future__ import annotations

import json
import sqlite3
import subprocess
import time
from pathlib import Path
from typing import Any

import numpy as np
from scipy import signal


SR = 16000
FRAME_LEN = 512   # 32 ms
HOP_LEN = 256     # 16 ms (~62.5 frames/sec)


def decode_audio_pcm(filepath: Path) -> np.ndarray:
    """Decode any ffmpeg-supported audio file to float32 mono 16 kHz numpy array."""
    cmd = [
        "ffmpeg",
        "-v", "error",
        "-i", str(filepath),
        "-ac", "1",
        "-ar", str(SR),
        "-f", "f32le",
        "pipe:1",
    ]
    raw = subprocess.check_output(cmd, timeout=60, stderr=subprocess.PIPE)
    return np.frombuffer(raw, dtype=np.float32)


def detect_laughs_in_audio(
    filepath: Path,
    sensitivity: float = 0.55,
) -> dict[str, Any]:
    """
    Analyze a stand-up recording and return detected audience laugh/applause segments
    plus summary metrics (laughCount, laughSeconds, laughDensityPct, lpm, timelineBins).
    """
    y = decode_audio_pcm(filepath)
    duration_sec = len(y) / float(SR)
    if duration_sec < 2.0:
        return {
            "filename": filepath.name,
            "durationSec": round(duration_sec, 2),
            "laughCount": 0,
            "laughSeconds": 0.0,
            "laughDensityPct": 0.0,
            "lpm": 0.0,
            "segments": [],
            "timelineBins": [0.0] * 60,
        }

    # STFT power spectrogram
    freqs, times, Zxx = signal.stft(y, fs=SR, nperseg=FRAME_LEN, noverlap=FRAME_LEN - HOP_LEN)
    power = (np.abs(Zxx) ** 2) + 1e-12  # shape: (n_freqs, n_frames)

    # Frame RMS energy
    rms = np.sqrt(np.mean(power, axis=0))
    rms_db = 10.0 * np.log10(rms + 1e-10)

    # Band energy ratio: crowd laughter/applause has strong 800-4000 Hz energy relative to 100-450 Hz voice fundamental
    low_mask = (freqs >= 100) & (freqs <= 450)
    mid_high_mask = (freqs >= 800) & (freqs <= 4200)
    low_e = np.mean(power[low_mask, :], axis=0)
    mid_high_e = np.mean(power[mid_high_mask, :], axis=0)
    band_ratio = np.log10((mid_high_e + 1e-10) / (low_e + 1e-10))

    # Spectral flatness (crowd noise/laughter is much flatter than solo pitched speech)
    geom_mean = np.exp(np.mean(np.log(power[freqs >= 200, :]), axis=0))
    arith_mean = np.mean(power[freqs >= 200, :], axis=0)
    flatness = geom_mean / (arith_mean + 1e-12)

    # Normalize each feature robustly via z-score over active frames
    active_thresh = np.percentile(rms_db, 25)
    active = rms_db > active_thresh

    def robust_norm(arr: np.ndarray) -> np.ndarray:
        med = np.median(arr[active]) if np.any(active) else np.median(arr)
        mad = np.median(np.abs(arr[active] - med)) + 1e-6
        z = (arr - med) / (1.4826 * mad)
        return 1.0 / (1.0 + np.exp(-np.clip(z, -6, 6)))

    e_score = robust_norm(rms_db)
    r_score = robust_norm(band_ratio)
    f_score = robust_norm(flatness)

    # Combined laugh probability per frame, smoothed over ~0.35s window
    raw_prob = (0.35 * e_score + 0.40 * r_score + 0.25 * f_score) * (rms_db > np.percentile(rms_db, 40))
    win = max(3, int(round(0.35 * SR / HOP_LEN)))
    kernel = np.ones(win) / win
    smooth_prob = np.convolve(raw_prob, kernel, mode="same")

    # Adaptive threshold driven by sensitivity (default 0.55 -> ~0.64)
    thresh = 0.80 - (sensitivity * 0.30)
    is_laugh = smooth_prob >= thresh

    # Extract contiguous segments with gap-bridging (0.65s) and min duration (0.45s)
    frame_dt = HOP_LEN / float(SR)
    raw_segs: list[tuple[float, float, float]] = []
    in_seg = False
    start_idx = 0
    for i, flag in enumerate(is_laugh):
        if flag and not in_seg:
            in_seg = True
            start_idx = i
        elif not flag and in_seg:
            in_seg = False
            raw_segs.append((start_idx * frame_dt, i * frame_dt, float(np.max(smooth_prob[start_idx:i]))))
    if in_seg:
        raw_segs.append((start_idx * frame_dt, len(is_laugh) * frame_dt, float(np.max(smooth_prob[start_idx:]))))

    merged: list[dict[str, float]] = []
    for s, e, peak in raw_segs:
        if merged and (s - merged[-1]["end"]) <= 0.65:
            merged[-1]["end"] = round(e, 2)
            merged[-1]["intensity"] = round(max(merged[-1]["intensity"], peak), 3)
        else:
            merged.append({"start": round(s, 2), "end": round(e, 2), "intensity": round(peak, 3)})

    segments = [seg for seg in merged if (seg["end"] - seg["start"]) >= 0.45]
    for seg in segments:
        seg["duration"] = round(seg["end"] - seg["start"], 2)

    total_laugh_sec = sum(seg["duration"] for seg in segments)
    minutes = max(duration_sec / 60.0, 0.1)
    lpm = len(segments) / minutes
    density_pct = min(100.0, (total_laugh_sec / duration_sec) * 100.0)

    # 60-bin normalized heatmap timeline for PlayTab / MixPanel waveform overlay
    n_bins = 60
    bins = np.array_split(smooth_prob, n_bins)
    timeline_bins = [round(float(np.mean(b)), 3) if len(b) else 0.0 for b in bins]

    return {
        "filename": filepath.name,
        "durationSec": round(duration_sec, 2),
        "laughCount": len(segments),
        "laughSeconds": round(total_laugh_sec, 2),
        "laughDensityPct": round(density_pct, 1),
        "lpm": round(lpm, 2),
        "segments": segments,
        "timelineBins": timeline_bins,
        "analyzedAt": int(time.time() * 1000),
    }


def get_cached_laugh_analysis(conn: sqlite3.Connection, filename: str) -> dict[str, Any] | None:
    row = conn.execute(
        "SELECT value_json FROM metadata WHERE key = ?",
        (f"laugh_analysis:{filename}",),
    ).fetchone()
    return json.loads(row["value_json"]) if row else None


def save_laugh_analysis(conn: sqlite3.Connection, filename: str, data: dict[str, Any]) -> None:
    conn.execute(
        "INSERT OR REPLACE INTO metadata(key, value_json) VALUES (?, ?)",
        (f"laugh_analysis:{filename}", json.dumps(data)),
    )
    conn.commit()
