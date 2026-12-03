"""Bridge endpoints (/api/v2/*) adapting the Topix v2 engine directly to the full v1 React UI."""

from __future__ import annotations

import json
import time
import uuid
from collections import defaultdict

import igraph as ig
import leidenalg
from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.config import settings
from app.db.connection import get_conn, rebuild_bit_fts
from app.ml.clustering import edge_score
from app.ml.embeddings import sync_bit_embeddings
from app.ml.llm import ollama_client
from app.ml.parser import parse_transcript_indexed
from app.ml.retrieval import find_hybrid_bit_candidates, find_nearest_touchstones

router = APIRouter(tags=["v2_bridge"])


@router.get("/health")
async def v2_health() -> dict:
    ollama = await ollama_client.health()
    with get_conn() as conn:
        embedded = conn.execute("SELECT COUNT(*) FROM bit_embedding_meta").fetchone()[0]
        bits = conn.execute("SELECT COUNT(*) FROM bits").fetchone()[0]
    return {
        "ok": True,
        "engine": "topix-v2",
        "llm_model": settings.llm_model,
        "embed_model": settings.embed_model,
        "leiden_resolution": settings.leiden_resolution,
        "ollama_healthy": ollama["healthy"],
        "bits_indexed": bits,
        "vectors_cached": embedded,
    }


# ─── 1. Single-Pass Sentence-Indexed Parser (v1 bit shape) ────────────────────


class V2ParseRequest(BaseModel):
    transcriptId: str
    sourceFile: str
    text: str
    model: str | None = None
    granularity: str = "fine"


@router.post("/parse")
async def v2_parse_transcript(req: V2ParseRequest) -> dict:
    utts, bits = await parse_transcript_indexed(
        transcript_text=req.text,
        transcript_id=req.transcriptId,
        source_file=req.sourceFile,
        model=req.model,
        granularity=req.granularity,
    )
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
    covered = sum(b["end_char"] - b["start_char"] for b in bits)
    coverage_pct = min(100, round((covered / max(1, len(req.text))) * 100))
    return {
        "bits": v1_bits,
        "utterances": len(utts),
        "coveragePercent": coverage_pct,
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


# ─── 4. Authoritative SQLite State Sync & Hydration ───────────────────────────


class VaultSyncPayload(BaseModel):
    transcripts: list[dict] | None = None
    topics: list[dict] | None = None
    matches: list[dict] | None = None
    touchstones: dict | None = None
    notes: list[dict] | None = None
    sets: list[dict] | None = None
    universalCorrections: list[dict] | None = None


@router.post("/state/sync")
async def v2_state_sync(req: VaultSyncPayload) -> dict:
    """Persist UI vault state into SQLite and keep `bits` + `bits_fts` + touchstone exclusions fresh."""
    now_ms = int(time.time() * 1000)
    snapshot = req.model_dump(exclude_none=True)
    bits_upserted = 0
    ts_synced = 0

    with get_conn() as conn:
        # Merge into persisted UI snapshot so partial updates never wipe other keys
        existing_row = conn.execute(
            "SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'"
        ).fetchone()
        merged = json.loads(existing_row["value_json"]) if existing_row else {}
        merged.update(snapshot)
        merged["_syncedAt"] = now_ms
        conn.execute(
            "INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('ui_vault_snapshot', ?)",
            (json.dumps(merged),),
        )

        # Keep `bits` + `bits_fts` fresh for hybrid search & calibrator
        if req.topics is not None:
            for b in req.topics:
                bid = b.get("id")
                if not bid:
                    continue
                pos = b.get("textPosition") or {}
                conn.execute(
                    """
                    INSERT INTO bits(id, transcript_id, source_file, title, summary, full_text,
                                     start_char, end_char, tags_json, keywords_json, timestamp)
                    VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        source_file = excluded.source_file,
                        title = excluded.title,
                        summary = excluded.summary,
                        full_text = excluded.full_text,
                        start_char = excluded.start_char,
                        end_char = excluded.end_char,
                        tags_json = excluded.tags_json,
                        keywords_json = excluded.keywords_json,
                        timestamp = excluded.timestamp
                    """,
                    (
                        bid,
                        b.get("sourceFile") or "",
                        b.get("title") or "",
                        b.get("summary") or "",
                        b.get("fullText") or "",
                        int(pos.get("startChar") or 0),
                        int(pos.get("endChar") or 0),
                        json.dumps(b.get("tags") or []),
                        json.dumps(b.get("keywords") or []),
                        int(b.get("timestamp") or now_ms),
                    ),
                )
                rebuild_bit_fts(conn, bid)
                bits_upserted += 1

        # Keep touchstone memberships & removedBitIds synced for active-learning calibrator
        if req.touchstones is not None:
            for category in ("confirmed", "possible", "rejected"):
                for ts in req.touchstones.get(category) or []:
                    tid = ts.get("id")
                    if not tid:
                        continue
                    conn.execute(
                        """
                        INSERT INTO touchstones(id, name, keyword, summary, category, ideal_text, timestamp)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            name = excluded.name,
                            keyword = excluded.keyword,
                            summary = excluded.summary,
                            category = excluded.category,
                            ideal_text = excluded.ideal_text,
                            timestamp = excluded.timestamp
                        """,
                        (
                            tid,
                            ts.get("name") or "",
                            ts.get("keyword"),
                            ts.get("summary") or "",
                            category,
                            ts.get("idealText"),
                            int(ts.get("timestamp") or now_ms),
                        ),
                    )
                    for bid in ts.get("bitIds") or []:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO touchstone_bits(touchstone_id, bit_id)
                            SELECT ?, ? WHERE EXISTS (SELECT 1 FROM bits WHERE id = ?)
                            """,
                            (tid, bid, bid),
                        )
                    for rbid in ts.get("removedBitIds") or []:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO touchstone_removed_bits(touchstone_id, bit_id, created_at)
                            SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM bits WHERE id = ?)
                            """,
                            (tid, rbid, now_ms, rbid),
                        )
                    ts_synced += 1

    return {"ok": True, "syncedAt": now_ms, "bitsUpserted": bits_upserted, "touchstonesSynced": ts_synced}


@router.get("/state/load")
async def v2_state_load() -> dict:
    """Hydrate UI vault state directly from SQLite (snapshot or relational fallback)."""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'"
        ).fetchone()
        if row:
            return json.loads(row["value_json"])

        # Reconstruct cleanly from relational tables if no UI snapshot exists yet
        transcripts = [
            {
                "id": r["id"],
                "name": r["name"],
                "text": r["text"],
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT id, name, text, timestamp FROM transcripts ORDER BY timestamp DESC").fetchall()
        ]
        topics = [
            {
                "id": r["id"],
                "transcriptId": r["transcript_id"],
                "sourceFile": r["source_file"],
                "title": r["title"],
                "summary": r["summary"],
                "fullText": r["full_text"],
                "textPosition": {"startChar": r["start_char"], "endChar": r["end_char"]},
                "tags": json.loads(r["tags_json"] or "[]"),
                "keywords": json.loads(r["keywords_json"] or "[]"),
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT * FROM bits ORDER BY timestamp DESC").fetchall()
        ]
        matches = [
            {
                "id": r["id"],
                "sourceId": r["source_id"],
                "targetId": r["target_id"],
                "confidence": r["confidence"],
                "matchPercentage": r["match_percentage"],
                "relationship": r["relationship"],
                "reason": r["reason"],
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT * FROM matches").fetchall()
        ]
        notes = [
            {
                "id": r["id"],
                "title": r["title"],
                "text": r["text"],
                "source": r["source"],
                "generation": r["generation"],
                "date": r["date"],
                "tags": json.loads(r["tags_json"] or "[]"),
                "sourceFile": r["source_file"],
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT * FROM notes ORDER BY timestamp DESC").fetchall()
        ]
        sets = [
            {
                "id": r["id"],
                "name": r["name"],
                "items": json.loads(r["items_json"] or "[]"),
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
            }
            for r in conn.execute("SELECT * FROM sets ORDER BY updated_at DESC").fetchall()
        ]
        corrections = [
            {"from": r["from_text"], "to": r["to_text"]}
            for r in conn.execute("SELECT from_text, to_text FROM universal_corrections").fetchall()
        ]
        ts_grouped: dict[str, list[dict]] = {"confirmed": [], "possible": [], "rejected": []}
        for r in conn.execute("SELECT * FROM touchstones").fetchall():
            bit_ids = [
                b["bit_id"]
                for b in conn.execute(
                    "SELECT bit_id FROM touchstone_bits WHERE touchstone_id = ?", (r["id"],)
                ).fetchall()
            ]
            removed_ids = [
                b["bit_id"]
                for b in conn.execute(
                    "SELECT bit_id FROM touchstone_removed_bits WHERE touchstone_id = ?", (r["id"],)
                ).fetchall()
            ]
            cat = r["category"] if r["category"] in ts_grouped else "possible"
            ts_grouped[cat].append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "keyword": r["keyword"],
                    "summary": r["summary"],
                    "category": cat,
                    "idealText": r["ideal_text"],
                    "bitIds": bit_ids,
                    "removedBitIds": removed_ids,
                    "frequency": len(bit_ids),
                    "tags": json.loads(r["tags_json"] or "[]"),
                    "timestamp": r["timestamp"],
                }
            )

    return {
        "transcripts": transcripts,
        "topics": topics,
        "matches": matches,
        "touchstones": ts_grouped,
        "notes": notes,
        "sets": sets,
        "universalCorrections": corrections,
    }


# ─── 5. Active-Learning Calibrator & Global Hybrid Search (Cmd+K) ────────────


@router.get("/calibrator/status")
async def v2_calibrator_status() -> dict:
    from app.ml.calibrator import load_calibrator

    with get_conn() as conn:
        model = load_calibrator(conn)
        med_row = conn.execute("SELECT value_json FROM metadata WHERE key = 'touchstone_medoids_v1'").fetchone()
        medoid_count = len(json.loads(med_row["value_json"])) if med_row else 0
    if not model:
        return {"trained": False, "medoidTouchstones": medoid_count}
    return {
        "trained": True,
        "trainedAt": model.get("trained_at"),
        "cvRocAuc": model.get("cv_roc_auc"),
        "rawCosineAuc": model.get("raw_cosine_auc"),
        "aucGain": model.get("auc_gain"),
        "nPositives": model.get("n_positives"),
        "nNegatives": model.get("n_negatives"),
        "nHardNegatives": model.get("n_hard_negatives"),
        "medoidTouchstones": medoid_count,
    }


@router.post("/calibrator/train")
async def v2_calibrator_train() -> dict:
    from app.ml.calibrator import compute_touchstone_medoids, train_calibrator

    with get_conn() as conn:
        res = train_calibrator(conn)
        meds = compute_touchstone_medoids(conn)
    res["medoidTouchstones"] = len(meds)
    return res


@router.get("/search/hybrid")
async def v2_global_hybrid_search(q: str = "", limit: int = 12) -> dict:
    """Instant global hybrid search across bits (FTS5 + dense), touchstones, notes, transcripts, and sets."""
    q = (q or "").strip()
    if not q:
        return {"bits": [], "touchstones": [], "notes": [], "transcripts": [], "sets": []}

    like_pat = f"%{q}%"
    safe_fts = " ".join(f'"{tok}"' for tok in q.replace('"', " ").split() if len(tok) >= 2)

    with get_conn() as conn:
        # 1. Bits via FTS5 BM25 + LIKE fallback
        bits_out: list[dict] = []
        seen_bids: set[str] = set()
        if safe_fts:
            try:
                rows = conn.execute(
                    """
                    SELECT b.id, b.title, b.source_file, b.full_text, -bm25(bits_fts, 2.0, 1.0) AS score
                    FROM bits_fts
                    JOIN bits b ON b.id = bits_fts.bit_id
                    WHERE bits_fts MATCH ?
                    ORDER BY score DESC
                    LIMIT ?
                    """,
                    (safe_fts, limit),
                ).fetchall()
                for r in rows:
                    seen_bids.add(r["id"])
                    bits_out.append(
                        {
                            "id": r["id"],
                            "title": r["title"],
                            "sourceFile": r["source_file"],
                            "snippet": (r["full_text"] or "")[:140],
                            "score": round(float(r["score"]), 2),
                        }
                    )
            except Exception:
                pass

        if len(bits_out) < limit:
            rows = conn.execute(
                """
                SELECT id, title, source_file, full_text
                FROM bits
                WHERE title LIKE ? OR full_text LIKE ?
                LIMIT ?
                """,
                (like_pat, like_pat, limit - len(bits_out)),
            ).fetchall()
            for r in rows:
                if r["id"] not in seen_bids:
                    bits_out.append(
                        {
                            "id": r["id"],
                            "title": r["title"],
                            "sourceFile": r["source_file"],
                            "snippet": (r["full_text"] or "")[:140],
                            "score": 0.5,
                        }
                    )

        # 2. Touchstones
        ts_rows = conn.execute(
            """
            SELECT id, name, keyword, category, summary
            FROM touchstones
            WHERE name LIKE ? OR keyword LIKE ? OR ideal_text LIKE ?
            ORDER BY CASE category WHEN 'confirmed' THEN 0 WHEN 'possible' THEN 1 ELSE 2 END
            LIMIT ?
            """,
            (like_pat, like_pat, like_pat, limit),
        ).fetchall()
        touchstones_out = [
            {
                "id": r["id"],
                "name": r["name"],
                "keyword": r["keyword"],
                "category": r["category"],
                "summary": (r["summary"] or "")[:120],
            }
            for r in ts_rows
        ]

        # 3. Notes
        note_rows = conn.execute(
            """
            SELECT id, title, text, source, date
            FROM notes
            WHERE title LIKE ? OR text LIKE ?
            ORDER BY timestamp DESC
            LIMIT ?
            """,
            (like_pat, like_pat, limit),
        ).fetchall()
        notes_out = [
            {
                "id": r["id"],
                "title": r["title"] or (r["text"] or "")[:60],
                "snippet": (r["text"] or "")[:120],
                "source": r["source"],
                "date": r["date"],
            }
            for r in note_rows
        ]

        # 4. Transcripts
        tr_rows = conn.execute(
            """
            SELECT id, name, duration_sec
            FROM transcripts
            WHERE name LIKE ? OR text LIKE ?
            LIMIT ?
            """,
            (like_pat, like_pat, limit),
        ).fetchall()
        transcripts_out = [
            {"id": r["id"], "name": r["name"], "durationSec": r["duration_sec"]}
            for r in tr_rows
        ]

        # 5. Sets
        set_rows = conn.execute(
            "SELECT id, name FROM sets WHERE name LIKE ? LIMIT ?",
            (like_pat, limit),
        ).fetchall()
        sets_out = [{"id": r["id"], "name": r["name"]} for r in set_rows]

    return {
        "bits": bits_out,
        "touchstones": touchstones_out,
        "notes": notes_out,
        "transcripts": transcripts_out,
        "sets": sets_out,
    }


# ─── 6. Audio Laugh Detection & LPM Analysis ─────────────────────────────────


class LaughAnalyzeRequest(BaseModel):
    filename: str
    sensitivity: float = 0.55
    force: bool = False


@router.post("/audio/analyze-laughs")
async def v2_analyze_laughs(req: LaughAnalyzeRequest) -> dict:
    import asyncio
    from pathlib import Path
    from app.ml.laughter import detect_laughs_in_audio, get_cached_laugh_analysis, save_laugh_analysis
    from app.routes.local_fs import AUDIO_DIR

    filepath = (AUDIO_DIR / req.filename).resolve()
    if not str(filepath).startswith(str(AUDIO_DIR.resolve())) or not filepath.is_file():
        return {"ok": False, "error": f"Audio file not found: {req.filename}"}

    if not req.force:
        with get_conn() as conn:
            cached = get_cached_laugh_analysis(conn, req.filename)
            if cached:
                return {"ok": True, "cached": True, **cached}

    result = await asyncio.to_thread(detect_laughs_in_audio, filepath, req.sensitivity)
    with get_conn() as conn:
        save_laugh_analysis(conn, req.filename, result)
    return {"ok": True, "cached": False, **result}


@router.get("/audio/laughs")
async def v2_get_laughs(filename: str) -> dict:
    from app.ml.laughter import get_cached_laugh_analysis

    with get_conn() as conn:
        cached = get_cached_laugh_analysis(conn, filename)
    if not cached:
        return {"ok": False, "cached": False}
    return {"ok": True, "cached": True, **cached}


class TimelineRequest(BaseModel):
    audioFilename: str
    transcriptText: str = ""
    durationSec: float = 0.0
    bits: list[dict] = Field(default_factory=list)


@router.post("/audio/timeline")
async def v2_audio_timeline(req: TimelineRequest) -> dict:
    """Fuse exact/interpolated line timings, YAMNet laugh segments, and parsed bit spans."""
    from app.ml.transcribe import build_aligned_timeline

    with get_conn() as conn:
        return build_aligned_timeline(
            conn=conn,
            audio_filename=req.audioFilename,
            transcript_text=req.transcriptText,
            duration_sec=req.durationSec,
            bits=req.bits,
        )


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


# ─── 8. Cull Weak / False-Positive Bridge Matches via Calibrator ─────────────


class CullWeakMatchesRequest(BaseModel):
    matches: list[dict]
    threshold: float = 0.45


@router.post("/matches/cull-weak")
async def v2_cull_weak_matches(req: CullWeakMatchesRequest) -> dict:
    """Filter out weak/false-positive bridge matches using the trained active-learning calibrator."""
    from app.ml.calibrator import extract_pair_features, load_calibrator, score_pair_calibrated, train_calibrator, _unpack_vec

    with get_conn() as conn:
        cal = load_calibrator(conn)
        if not cal:
            cal = train_calibrator(conn)
        if not cal or not cal.get("trained"):
            return {"ok": False, "kept": req.matches, "removedCount": 0, "reason": "Calibrator not trained"}

        bits = {
            r["id"]: dict(r)
            for r in conn.execute("SELECT id, title, full_text, source_file FROM bits").fetchall()
        }
        vecs = {
            r["bit_id"]: _unpack_vec(r["embedding"])
            for r in conn.execute("SELECT bit_id, embedding FROM bits_vec").fetchall()
        }

    kept: list[dict] = []
    removed_ids: list[str] = []
    for m in req.matches:
        s_id, t_id = m.get("sourceId"), m.get("targetId")
        a, b = bits.get(s_id), bits.get(t_id)
        if not a or not b:
            kept.append(m)
            continue
        feats = extract_pair_features(a, b, vecs.get(s_id), vecs.get(t_id))
        prob = score_pair_calibrated(cal, feats)
        if prob < req.threshold:
            removed_ids.append(m.get("id", ""))
        else:
            kept.append(m)

    # Also remove culled matches from SQLite matches table
    if removed_ids:
        with get_conn() as conn:
            conn.executemany("DELETE FROM matches WHERE id = ?", [(mid,) for mid in removed_ids if mid])
            conn.commit()

    return {
        "ok": True,
        "kept": kept,
        "removedCount": len(removed_ids),
        "threshold": req.threshold,
    }
