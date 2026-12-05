"""Bridge endpoints that run the v2 engine on v1-shaped payloads from the React UI:
single-pass parse, hybrid candidates, Leiden detection, PCA embedding coords.

Transitional: Phase 3 moves the UI onto server-owned bits/touchstones, after which
these should operate on SQLite state instead of client-sent payloads.
"""

from __future__ import annotations


from fastapi import APIRouter
from pydantic import BaseModel

from app.db.connection import get_conn
from app.ml.parser import parse_transcript_gaps, parse_transcript_indexed

router = APIRouter(tags=["engine"])


# ─── 1. Single-Pass Sentence-Indexed Parser (v1 bit shape) ────────────────────


class CharRange(BaseModel):
    startChar: int
    endChar: int


class V2ParseRequest(BaseModel):
    transcriptId: str
    sourceFile: str
    text: str
    model: str | None = None  # Ollama model, or claude / gemini[:model-effort] via passthru
    granularity: str = "fine"
    # Already-parsed spans: when given, only the uncovered gaps are parsed
    coveredRanges: list[CharRange] | None = None


@router.post("/parse")
async def v2_parse_transcript(req: V2ParseRequest) -> dict:
    covered = [(r.startChar, r.endChar) for r in (req.coveredRanges or [])]
    if covered:
        bits = await parse_transcript_gaps(
            req.text, req.transcriptId, req.sourceFile, covered, model=req.model, granularity=req.granularity
        )
        utterance_count = None
    else:
        utts, bits = await parse_transcript_indexed(
            transcript_text=req.text,
            transcript_id=req.transcriptId,
            source_file=req.sourceFile,
            model=req.model,
            granularity=req.granularity,
        )
        utterance_count = len(utts)
    v1_bits = [
        {
            "id": b["id"],
            "title": b["title"],
            "summary": b["summary"],
            "fullText": b["full_text"],
            "tags": b["tags"],
            "keywords": b["keywords"],
            "textPosition": {
                "startChar": b["start_char"],
                "endChar": b["end_char"],
            },
            "sourceFile": b["source_file"],
            "transcriptId": b["transcript_id"],
            "editHistory": [],
            "parsedWithModel": b["parsed_with_model"],
            "timestamp": b["timestamp"],
        }
        for b in bits
    ]
    spans = sorted(covered + [(b["start_char"], b["end_char"]) for b in bits])
    covered_chars, pos = 0, 0
    for a, b in spans:  # union length
        a = max(a, pos)
        if b > a:
            covered_chars += b - a
            pos = b
    coverage_pct = min(100, round((covered_chars / max(1, len(req.text))) * 100))
    return {
        "bits": v1_bits,
        "utterances": utterance_count,
        "coveragePercent": coverage_pct,
        "gapParse": bool(covered),
    }


# ─── 2. Hybrid Retrieval — moved into the hunt / live-match jobs (services/hunt.py) ─

# ─── 3. Leiden detection — moved to services/touchstone_detection.py (POST /touchstones/detect) ─


# ─── 7. 2D Semantic Embedding Coordinates (PCA for Graph Semantic Galaxy) ───

_PCA_CACHE: dict[str, object] = {"count": -1, "coords": {}}


@router.get("/embeddings/coords")
async def v2_embedding_coords() -> dict:
    """Return 2D PCA coordinates of all embedded bits for the Semantic Galaxy graph view."""
    import struct

    import numpy as np

    with get_conn() as conn:
        rows = conn.execute("SELECT bit_id, embedding FROM bits_vec").fetchall()

    n = len(rows)
    if n < 3:
        return {"count": n, "coords": {}}
    if _PCA_CACHE["count"] == n and _PCA_CACHE["coords"]:
        return {"count": n, "coords": _PCA_CACHE["coords"]}

    ids: list[str] = []
    vecs: list[np.ndarray] = []
    for r in rows:
        blob = r["embedding"]
        if not blob:
            continue
        dim = len(blob) // 4
        v = np.array(struct.unpack(f"<{dim}f", blob), dtype=np.float32)
        norm = float(np.linalg.norm(v))
        if norm > 1e-8:
            v = v / norm
        ids.append(r["bit_id"])
        vecs.append(v)

    if len(vecs) < 3:
        return {"count": len(vecs), "coords": {}}

    X = np.stack(vecs, axis=0)
    X_centered = X - X.mean(axis=0, keepdims=True)
    # Fast randomized/truncated SVD via covariance or full thin SVD (1952 x 1024 takes ~35ms)
    U, S, _ = np.linalg.svd(X_centered, full_matrices=False)
    xy = U[:, :2] * S[:2]
    # Normalize robustly into [-520, 520]
    scale = float(np.percentile(np.abs(xy), 98)) or 1.0
    xy = np.clip(xy / scale, -1.35, 1.35) * 480.0

    coords = {bid: [round(float(xy[i, 0]), 2), round(float(xy[i, 1]), 2)] for i, bid in enumerate(ids)}
    _PCA_CACHE["count"] = n
    _PCA_CACHE["coords"] = coords
    return {"count": len(coords), "coords": coords}
