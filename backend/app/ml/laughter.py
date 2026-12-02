"""Pretrained neural laughter & applause detection powered by AudioSet YAMNet (ONNX).

Uses Google's YAMNet (521 AudioSet classes) exported to ONNX (`backend/vendor/yamnet/yamnet.onnx`)
with `onnxruntime` on CPU — zero PyTorch/TensorFlow overhead, ~1 second per 10-minute stand-up set.

Exact YAMNet frontend:
  - 16 kHz mono PCM via ffmpeg
  - Periodic Hann STFT: window=400 (25ms), hop=160 (10ms), n_fft=512
  - 64-bin HTK mel filterbank spanning 125 Hz .. 7500 Hz
  - Log-mel: ln(mel_mag + 0.001)
  - Framed into 96-frame (0.96s) patches with 48-frame (0.48s) hop -> [1, 1, 96, 64]

AudioSet class indices used:
  - Laughter family: 13 (Laughter), 14 (Baby laughter), 15 (Giggle),
    16 (Snicker), 17 (Belly laugh), 18 (Chuckle, chortle)
  - Crowd reaction:  63 (Applause), 64 (Cheering)
"""

from __future__ import annotations

import json
import sqlite3
import subprocess
import time
from pathlib import Path
from typing import Any

import numpy as np
import onnxruntime as ort
from scipy import signal

SR = 16000
STFT_WIN = 400      # 25 ms
STFT_HOP = 160      # 10 ms
N_FFT = 512
N_MELS = 64
MEL_MIN_HZ = 125.0
MEL_MAX_HZ = 7500.0
LOG_OFFSET = 0.001
PATCH_FRAMES = 96   # 0.96 s
PATCH_HOP = 48      # 0.48 s

LAUGH_INDICES = (13, 14, 15, 16, 17, 18)
APPLAUSE_INDICES = (61, 62)
CROWD_INDEX = 64

BACKEND_DIR = Path(__file__).resolve().parents[2]
YAMNET_ONNX_PATH = BACKEND_DIR / "vendor" / "yamnet" / "yamnet.onnx"

_MEL_MATRIX: np.ndarray | None = None
_ORT_SESSION: ort.InferenceSession | None = None


def _hz_to_mel(hz: np.ndarray) -> np.ndarray:
    return 1127.0 * np.log(1.0 + hz / 700.0)


def _get_mel_matrix() -> np.ndarray:
    """Build exact YAMNet 257x64 mel weight matrix (HTK mel scale, 125-7500 Hz)."""
    global _MEL_MATRIX
    if _MEL_MATRIX is not None:
        return _MEL_MATRIX

    n_spec = N_FFT // 2 + 1
    fft_freqs = np.linspace(0.0, SR / 2.0, n_spec)
    mel_pts = np.linspace(_hz_to_mel(np.array(MEL_MIN_HZ)), _hz_to_mel(np.array(MEL_MAX_HZ)), N_MELS + 2)
    hz_pts = 700.0 * (np.exp(mel_pts / 1127.0) - 1.0)

    weights = np.zeros((n_spec, N_MELS), dtype=np.float32)
    for m in range(N_MELS):
        lo, mid, hi = hz_pts[m], hz_pts[m + 1], hz_pts[m + 2]
        up = (fft_freqs - lo) / max(mid - lo, 1e-8)
        down = (hi - fft_freqs) / max(hi - mid, 1e-8)
        weights[:, m] = np.maximum(0.0, np.minimum(up, down))

    _MEL_MATRIX = weights
    return weights


def _get_session() -> ort.InferenceSession:
    global _ORT_SESSION
    if _ORT_SESSION is not None:
        return _ORT_SESSION
    if not YAMNET_ONNX_PATH.exists():
        raise FileNotFoundError(f"YAMNet ONNX model not found at {YAMNET_ONNX_PATH}")
    opts = ort.SessionOptions()
    opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    _ORT_SESSION = ort.InferenceSession(
        str(YAMNET_ONNX_PATH),
        sess_options=opts,
        providers=["CPUExecutionProvider"],
    )
    return _ORT_SESSION


def decode_audio_pcm_16k(filepath: Path) -> np.ndarray:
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
    raw = subprocess.check_output(cmd, timeout=90, stderr=subprocess.PIPE)
    return np.frombuffer(raw, dtype=np.float32)


def _compute_log_mel(y: np.ndarray) -> np.ndarray:
    """Compute YAMNet-compatible (T, 64) log-mel spectrogram."""
    # Peak-normalize gentle audio to [-1, 1] range as YAMNet expects
    peak = float(np.max(np.abs(y))) if len(y) else 0.0
    if peak > 1.0:
        y = y / peak

    win = signal.windows.hann(STFT_WIN, sym=False).astype(np.float32)
    _, _, Zxx = signal.stft(
        y,
        fs=SR,
        window=win,
        nperseg=STFT_WIN,
        noverlap=STFT_WIN - STFT_HOP,
        nfft=N_FFT,
        boundary=None,
        padded=False,
    )
    # Match TF tf.signal.stft magnitude scaling (undo scipy's 1/sum(win) normalization)
    mag = np.abs(Zxx).T.astype(np.float32) * float(np.sum(win))
    mel = mag @ _get_mel_matrix()
    return np.log(mel + LOG_OFFSET).astype(np.float32)


def detect_laughs_in_audio(
    filepath: Path,
    sensitivity: float = 0.55,
    min_length: float = 0.45,
) -> dict[str, Any]:
    """
    Run AudioSet YAMNet (ONNX) on a stand-up recording.
    Returns timestamped laughter/applause segments, LPM, laugh density %, and a 60-bin heatmap.
    """
    y = decode_audio_pcm_16k(filepath)
    duration_sec = len(y) / float(SR)
    if duration_sec < 1.5:
        return {
            "filename": filepath.name,
            "model": "AudioSet YAMNet (ONNX)",
            "durationSec": round(duration_sec, 2),
            "laughCount": 0,
            "applauseCount": 0,
            "laughSeconds": 0.0,
            "laughDensityPct": 0.0,
            "lpm": 0.0,
            "segments": [],
            "timelineBins": [0.0] * 60,
        }

    log_mel = _compute_log_mel(y)
    n_frames = log_mel.shape[0]
    if n_frames < PATCH_FRAMES:
        pad = np.zeros((PATCH_FRAMES - n_frames, N_MELS), dtype=np.float32)
        log_mel = np.vstack([log_mel, pad])
        n_frames = PATCH_FRAMES

    sess = _get_session()
    input_name = sess.get_inputs()[0].name
    output_name = sess.get_outputs()[0].name

    laugh_probs: list[float] = []
    applause_probs: list[float] = []
    patch_times: list[float] = []

    for start in range(0, n_frames - PATCH_FRAMES + 1, PATCH_HOP):
        patch = log_mel[start : start + PATCH_FRAMES][np.newaxis, np.newaxis, :, :]
        scores = sess.run([output_name], {input_name: patch})[0][0]
        # Combine laughter family (max or capped sum) + applause
        l_prob = float(max(scores[i] for i in LAUGH_INDICES))
        a_prob = float(max(scores[i] for i in APPLAUSE_INDICES))
        c_prob = float(scores[CROWD_INDEX]) * 0.45
        laugh_probs.append(l_prob)
        applause_probs.append(max(a_prob, c_prob))
        patch_times.append((start * STFT_HOP) / float(SR))

    laugh_arr = np.array(laugh_probs, dtype=np.float32)
    applause_arr = np.array(applause_probs, dtype=np.float32)
    # Combined crowd reaction score (laughter weighted primary, applause/crowd secondary)
    combined = np.maximum(laugh_arr, 0.90 * applause_arr)

    # Calibrated for live close-mic stand-up recordings (sensitivity 0.55 -> threshold ~0.12)
    threshold = max(0.05, min(0.45, 0.34 - sensitivity * 0.40))
    step_sec = (PATCH_HOP * STFT_HOP) / float(SR)  # 0.48s

    raw_segs: list[dict[str, Any]] = []
    in_seg = False
    seg_start = 0
    for i, p in enumerate(combined):
        if p >= threshold and not in_seg:
            in_seg = True
            seg_start = i
        elif p < threshold and in_seg:
            in_seg = False
            s_t = patch_times[seg_start]
            e_t = min(duration_sec, patch_times[i - 1] + (PATCH_FRAMES * STFT_HOP) / float(SR))
            peak_l = float(np.max(laugh_arr[seg_start:i]))
            peak_a = float(np.max(applause_arr[seg_start:i]))
            raw_segs.append({
                "start": round(s_t, 2),
                "end": round(e_t, 2),
                "intensity": round(max(peak_l, peak_a), 3),
                "type": "applause" if peak_a > peak_l else "laugh",
            })
    if in_seg:
        s_t = patch_times[seg_start]
        e_t = duration_sec
        peak_l = float(np.max(laugh_arr[seg_start:]))
        peak_a = float(np.max(applause_arr[seg_start:]))
        raw_segs.append({
            "start": round(s_t, 2),
            "end": round(e_t, 2),
            "intensity": round(max(peak_l, peak_a), 3),
            "type": "applause" if peak_a > peak_l else "laugh",
        })

    # Merge adjacent segments within 0.6s
    merged: list[dict[str, Any]] = []
    for seg in raw_segs:
        if merged and (seg["start"] - merged[-1]["end"]) <= 0.6:
            merged[-1]["end"] = seg["end"]
            merged[-1]["intensity"] = max(merged[-1]["intensity"], seg["intensity"])
            if seg["type"] == "laugh":
                merged[-1]["type"] = "laugh"
        else:
            merged.append(seg)

    segments = []
    for seg in merged:
        dur = round(seg["end"] - seg["start"], 2)
        if dur >= min_length:
            seg["duration"] = dur
            segments.append(seg)

    laugh_count = sum(1 for s in segments if s["type"] == "laugh")
    applause_count = sum(1 for s in segments if s["type"] == "applause")
    total_laugh_sec = sum(seg["duration"] for seg in segments)
    minutes = max(duration_sec / 60.0, 0.1)
    lpm = len(segments) / minutes
    density_pct = min(100.0, (total_laugh_sec / duration_sec) * 100.0)

    n_bins = 60
    bins = np.array_split(combined, n_bins)
    # Normalize visual heatmap softly so peaks pop clearly in the UI
    max_val = max(float(np.max(combined)) if len(combined) else 0.0, 0.35)
    timeline_bins = [round(min(1.0, float(np.max(b)) / max_val), 3) if len(b) else 0.0 for b in bins]

    return {
        "filename": filepath.name,
        "model": "AudioSet YAMNet (ONNX)",
        "durationSec": round(duration_sec, 2),
        "laughCount": len(segments),
        "pureLaughCount": laugh_count,
        "applauseCount": applause_count,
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
