"""Bridge endpoints that run the v2 engine on v1-shaped payloads from the React UI:
single-pass parse, hybrid candidates, Leiden detection, PCA embedding coords.

Transitional: Phase 3 moves the UI onto server-owned bits/touchstones, after which
these should operate on SQLite state instead of client-sent payloads.
"""

from __future__ import annotations

import time
import uuid
from collections import defaultdict

import igraph as ig
import leidenalg
from fastapi import APIRouter
from pydantic import BaseModel

from app.config import settings
from app.db.connection import get_conn, rebuild_bit_fts
from app.ml.clustering import edge_score
from app.ml.embeddings import sync_bit_embeddings
from app.ml.parser import parse_transcript_gaps, parse_transcript_indexed
from app.ml.retrieval import find_hybrid_bit_candidates, find_nearest_touchstones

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


# ─── 2. Hybrid Retrieval (qwen3-embedding:0.6b + SQLite FTS5 BM25) ───────────


class V1BitPayload(BaseModel):
    id: str
    title: str = ""
    summary: str = ""
    fullText: str = ""
    sourceFile: str = ""
    transcriptId: str | None = None


class V2HybridCandidatesRequest(BaseModel):
    bits: list[V1BitPayload]
    queryBitIds: list[str]
    topK: int = 16
    crossTranscriptOnly: bool = True
    embedModel: str | None = None


@router.post("/hybrid-candidates")
async def v2_hybrid_candidates(req: V2HybridCandidatesRequest) -> dict:
    """
    Syncs any new/edited bits into SQLite FTS5 + sqlite-vec (qwen3-embedding:0.6b)
    and returns ranked hybrid candidates for each requested queryBitId.
    """
    now_ms = int(time.time() * 1000)
    emb_model = req.embedModel or settings.embed_model

    with get_conn() as conn:
        # Upsert any bits that are missing or whose text changed
        existing = {
            r["id"]: (r["title"], r["full_text"], r["source_file"])
            for r in conn.execute("SELECT id, title, full_text, source_file FROM bits").fetchall()
        }
        changed_ids: list[str] = []
        for b in req.bits:
            prev = existing.get(b.id)
            if prev is None:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO bits
                        (id, source_file, title, summary, full_text, timestamp)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (b.id, b.sourceFile, b.title, b.summary, b.fullText, now_ms),
                )
                changed_ids.append(b.id)
            elif prev[0] != b.title or prev[1] != b.fullText or prev[2] != b.sourceFile:
                conn.execute(
                    """
                    UPDATE bits
                    SET title = ?, summary = ?, full_text = ?, source_file = ?, timestamp = ?
                    WHERE id = ?
                    """,
                    (b.title, b.summary, b.fullText, b.sourceFile, now_ms, b.id),
                )
                changed_ids.append(b.id)

        for cid in changed_ids:
            rebuild_bit_fts(conn, cid)
        if changed_ids:
            conn.commit()

        # Embed only missing/stale bits with qwen3-embedding:0.6b
        all_ids = [b.id for b in req.bits]
        embed_stats = await sync_bit_embeddings(conn, model=emb_model, bit_ids=all_ids)

        candidates_by_bit: dict[str, list[dict]] = {}
        # Map confirmed touchstones -> a representative core/first bit for guaranteed Hunt coverage
        ts_anchor_map: dict[str, tuple[str, str]] = {}
        for row in conn.execute(
            """
            SELECT tb.touchstone_id, tb.bit_id, b.source_file
            FROM touchstone_bits tb
            JOIN touchstones t ON t.id = tb.touchstone_id
            JOIN bits b ON b.id = tb.bit_id
            WHERE t.category = 'confirmed'
            ORDER BY tb.is_core DESC, tb.confidence DESC
            """
        ).fetchall():
            if row["touchstone_id"] not in ts_anchor_map:
                ts_anchor_map[row["touchstone_id"]] = (row["bit_id"], row["source_file"] or "")

        src_file_by_id = {b.id: b.sourceFile for b in req.bits}

        for qid in req.queryBitIds:
            cands = find_hybrid_bit_candidates(
                conn,
                source_bit_id=qid,
                top_k=req.topK,
                cross_transcript_only=req.crossTranscriptOnly,
                min_hybrid_score=0.18,
            )
            merged = [
                {
                    "bitId": c.bit_id,
                    "score": c.hybrid_score,
                    "denseScore": c.dense_score,
                    "bm25Score": c.bm25_score,
                }
                for c in cands
            ]
            seen_cands = {c.bit_id for c in cands}
            q_file = src_file_by_id.get(qid, "")

            # Also inject anchor bit from top-3 nearest confirmed touchstones so fresh bits never miss an existing joke
            try:
                near_ts = find_nearest_touchstones(conn, bit_id=qid, top_k=3, min_cosine=0.42)
                for nts in near_ts:
                    anchor = ts_anchor_map.get(nts.touchstone_id)
                    if not anchor:
                        continue
                    anchor_bid, anchor_file = anchor
                    if anchor_bid == qid or anchor_bid in seen_cands:
                        continue
                    if req.crossTranscriptOnly and q_file and anchor_file == q_file:
                        continue
                    seen_cands.add(anchor_bid)
                    merged.append(
                        {
                            "bitId": anchor_bid,
                            "score": round(nts.cosine_score, 4),
                            "denseScore": round(nts.cosine_score, 4),
                            "bm25Score": 0.0,
                        }
                    )
            except Exception:
                pass

            candidates_by_bit[qid] = merged[: max(req.topK, len(merged))]

    return {
        "embedStats": embed_stats,
        "candidatesByBitId": candidates_by_bit,
    }


# ─── 3. Leiden Community Detection (returns exact v1 detectTouchstones shape) ─


class V2LeidenDetectRequest(BaseModel):
    topics: list[dict]
    matches: list[dict]
    minFrequency: int = 2
    resolution: float | None = None
    minEdgeScore: float | None = None


@router.post("/leiden-detect")
async def v2_leiden_detect(req: V2LeidenDetectRequest) -> dict:
    """
    Runs Leiden community detection (res=6.0, 72.9% Pair F1 vs Union-Find's 29.7%)
    and returns `{ confirmed: [], possible: [...], rejected: [] }` in the exact
    object shape expected by v1's `assembleAndMergeTouchstones`.
    """
    res = req.resolution if req.resolution is not None else settings.leiden_resolution
    min_score = req.minEdgeScore if req.minEdgeScore is not None else settings.leiden_min_edge_score

    bits = req.topics or []
    if len(bits) < req.minFrequency:
        return {"confirmed": [], "possible": [], "rejected": []}

    bit_by_id = {b["id"]: b for b in bits if b.get("id")}
    bit_ids = list(bit_by_id.keys())
    id_to_idx = {bid: i for i, bid in enumerate(bit_ids)}

    edge_weights: dict[tuple[int, int], float] = {}
    edge_meta: dict[tuple[str, str], dict] = {}

    for m in req.matches or []:
        rel = m.get("relationship")
        if rel not in ("same_bit", "evolved"):
            continue
        s, t = m.get("sourceId"), m.get("targetId")
        if s not in id_to_idx or t not in id_to_idx or s == t:
            continue
        pct = int(round(m.get("matchPercentage") or (m.get("confidence") or 0) * 100))
        sc = edge_score(rel, pct)
        if sc < min_score:
            continue
        u, v = sorted((id_to_idx[s], id_to_idx[t]))
        w = sc / 100.0
        if (u, v) not in edge_weights or w > edge_weights[(u, v)]:
            edge_weights[(u, v)] = w
            edge_meta[tuple(sorted((s, t)))] = {
                "pct": pct,
                "conf": pct / 100.0,
                "rel": rel,
                "reason": m.get("reason") or "",
            }

    g = ig.Graph(n=len(bit_ids))
    if edge_weights:
        edges = list(edge_weights.keys())
        g.add_edges(edges)
        g.es["weight"] = [edge_weights[e] for e in edges]

    partition = leidenalg.find_partition(
        g,
        leidenalg.RBConfigurationVertexPartition,
        weights="weight" if edge_weights else None,
        resolution_parameter=res,
        seed=42,
    )

    # Guardrail: recursively sub-partition any mega-cluster (>35 bits) at higher resolution
    MAX_CLUSTER_SIZE = 35
    refined_clusters: list[list[int]] = []

    def _split_if_oversized(indices: list[int], cur_res: float, depth: int = 0) -> None:
        if len(indices) <= MAX_CLUSTER_SIZE or depth >= 2:
            if len(indices) <= 60:
                refined_clusters.append(indices)
            return
        subg = g.induced_subgraph(indices)
        sub_part = leidenalg.find_partition(
            subg,
            leidenalg.RBConfigurationVertexPartition,
            weights="weight" if "weight" in subg.es.attributes() else None,
            resolution_parameter=cur_res * 2.0,
            seed=42 + depth,
        )
        if len(sub_part) <= 1:
            if len(indices) <= 60:
                refined_clusters.append(indices)
            return
        for sub_c in sub_part:
            if len(sub_c) >= req.minFrequency:
                mapped = [indices[local_i] for local_i in sub_c]
                _split_if_oversized(mapped, cur_res * 2.0, depth + 1)

    for cluster_indices in partition:
        if len(cluster_indices) < req.minFrequency:
            continue
        _split_if_oversized(list(cluster_indices), res, 0)

    now_ms = int(time.time() * 1000)
    possible: list[dict] = []

    for cluster_indices in refined_clusters:
        if len(cluster_indices) < req.minFrequency:
            continue
        member_ids = [bit_ids[i] for i in cluster_indices]
        member_bits = [bit_by_id[bid] for bid in member_ids]

        # Collect internal edges for matchInfo and per-instance confidence
        same_bit_count = 0
        evolved_count = 0
        confs: list[float] = []
        pcts: list[int] = []
        reasons: list[str] = []
        best_for_bit: dict[str, tuple[float, int, str]] = {}

        for i in range(len(member_ids)):
            for j in range(i + 1, len(member_ids)):
                key = tuple(sorted((member_ids[i], member_ids[j])))
                info = edge_meta.get(key)
                if not info:
                    continue
                if info["rel"] == "same_bit":
                    same_bit_count += 1
                else:
                    evolved_count += 1
                confs.append(info["conf"])
                pcts.append(info["pct"])
                if info["reason"] and len(reasons) < 5:
                    reasons.append(info["reason"])
                for bid in (member_ids[i], member_ids[j]):
                    prev = best_for_bit.get(bid)
                    if prev is None or info["pct"] > prev[1]:
                        best_for_bit[bid] = (info["conf"], info["pct"], info["rel"])

        avg_conf = (sum(confs) / len(confs)) if confs else 0.8
        avg_pct = round(sum(pcts) / len(pcts)) if pcts else 80
        sources = list(dict.fromkeys(b.get("sourceFile") or "" for b in member_bits if b.get("sourceFile")))

        # Collect top tags across members
        tag_counts: dict[str, int] = defaultdict(int)
        for b in member_bits:
            for tag in b.get("tags") or []:
                tag_counts[str(tag)] += 1
        top_tags = [t for t, _ in sorted(tag_counts.items(), key=lambda x: x[1], reverse=True)[:10]]

        first_bit = member_bits[0]
        instances = []
        for idx_m, b in enumerate(member_bits, start=1):
            b_conf, b_pct, b_rel = best_for_bit.get(b["id"], (avg_conf, avg_pct, "same_bit"))
            instances.append(
                {
                    "bitId": b["id"],
                    "sourceFile": b.get("sourceFile") or "",
                    "title": b.get("title") or "",
                    "instanceNumber": idx_m,
                    "confidence": round(b_conf, 3),
                    "matchPercentage": b_pct,
                    "relationship": b_rel,
                }
            )

        possible.append(
            {
                "id": f"touchstone-{now_ms}-{uuid.uuid4().hex[:8]}",
                "name": first_bit.get("title") or "Untitled Bit",
                "summary": f"{len(member_ids)} instances — across {len(sources)} transcript{'s' if len(sources) != 1 else ''} (Leiden)",
                "bitIds": member_ids,
                "coreBitIds": member_ids[:2],
                "instances": instances,
                "firstAppearance": {
                    "transcriptId": first_bit.get("transcriptId"),
                    "bitId": first_bit["id"],
                    "sourceFile": first_bit.get("sourceFile") or "",
                },
                "frequency": len(member_ids),
                "crossTranscript": len(sources) > 1,
                "sourceCount": len(sources),
                "tags": top_tags,
                "commonWords": [],
                "matchInfo": {
                    "totalMatches": same_bit_count + evolved_count,
                    "sameBitCount": same_bit_count,
                    "evolvedCount": evolved_count,
                    "relatedCount": 0,
                    "callbackCount": 0,
                    "avgConfidence": round(avg_conf, 3),
                    "avgMatchPercentage": avg_pct,
                    "reasons": reasons,
                },
                "category": "possible",
                "autoNamed": False,
                "timestamp": now_ms,
            }
        )

    possible.sort(key=lambda ts: (ts["frequency"], ts["matchInfo"]["avgMatchPercentage"]), reverse=True)
    return {"confirmed": [], "possible": possible, "rejected": []}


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
