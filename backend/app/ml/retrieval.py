"""Hybrid candidate retrieval: sqlite-vec (qwen3-embedding:0.6b) + SQLite FTS5 BM25 + Touchstone Centroids."""

from __future__ import annotations

import re
import sqlite3
from collections import defaultdict
from dataclasses import dataclass

from app.config import settings

_TOKEN_RE = re.compile(r"[a-zA-Z0-9']+")
_STOPWORDS = {
    "the", "and", "that", "have", "for", "not", "with", "you", "this", "but",
    "his", "from", "they", "say", "her", "she", "will", "one", "all", "would",
    "there", "their", "what", "out", "about", "who", "get", "which", "when",
    "make", "can", "like", "just", "know", "take", "into", "your", "some",
    "could", "them", "see", "other", "than", "then", "now", "look", "only",
    "come", "its", "over", "think", "also", "back", "after", "use", "two",
    "how", "our", "well", "way", "even", "new", "want", "because", "any",
    "these", "give", "most", "was", "were", "been", "being", "are", "had",
    "has", "did", "does", "doing", "very", "really", "yeah", "okay", "right",
    "gonna", "kind", "sort", "thing", "things", "dont", "don't", "im", "i'm",
    "it's", "youre", "you're", "thats", "that's", "ive", "i've",
}


@dataclass
class BitCandidate:
    bit_id: str
    title: str
    source_file: str
    full_text: str
    dense_score: float
    bm25_score: float
    hybrid_score: float
    rrf_score: float


@dataclass
class TouchstoneCandidate:
    touchstone_id: str
    name: str
    keyword: str | None
    ideal_text: str | None
    cosine_score: float
    member_count: int


def build_fts_query(title: str, full_text: str, max_terms: int = 35) -> str:
    """Build a safe OR-query of distinctive non-stopword terms for SQLite FTS5 BM25."""
    raw = f"{title} {full_text}".lower()
    tokens = [
        t.replace("'", "")
        for t in _TOKEN_RE.findall(raw)
        if len(t) >= 3 and t not in _STOPWORDS
    ]
    if not tokens:
        return ""
    freq: dict[str, int] = defaultdict(int)
    for tok in tokens:
        freq[tok] += 1
    ranked = sorted(freq.keys(), key=lambda w: (freq[w], len(w)), reverse=True)[:max_terms]
    return " OR ".join(f'"{w}"' for w in ranked)


def find_hybrid_bit_candidates(
    conn: sqlite3.Connection,
    source_bit_id: str,
    top_k: int = 20,
    cross_transcript_only: bool = True,
    exclude_pair_keys: set[str] | None = None,
    dense_weight: float | None = None,
    bm25_weight: float | None = None,
    min_hybrid_score: float = 0.25,
) -> list[BitCandidate]:
    """
    Phase-0-validated Hybrid Retrieval:
      1. Top-80 dense neighbors via sqlite-vec (cosine similarity = 1 - cosine_distance)
      2. Top-80 lexical neighbors via SQLite FTS5 BM25 (normalized to [0, 1])
      3. Combined score = w_dense * dense + w_bm25 * bm25_norm (plus RRF tie-breaking)
    """
    w_dense = dense_weight if dense_weight is not None else settings.hybrid_dense_weight
    w_bm25 = bm25_weight if bm25_weight is not None else settings.hybrid_bm25_weight

    src = conn.execute(
        "SELECT id, title, full_text, source_file FROM bits WHERE id = ?",
        (source_bit_id,),
    ).fetchone()
    if src is None:
        return []

    src_file = src["source_file"]

    # 1. Dense vector retrieval from sqlite-vec
    vec_row = conn.execute(
        "SELECT embedding FROM bits_vec WHERE bit_id = ?",
        (source_bit_id,),
    ).fetchone()

    dense_scores: dict[str, float] = {}
    dense_ranks: dict[str, int] = {}
    if vec_row is not None:
        knn_rows = conn.execute(
            """
            SELECT bit_id, distance
            FROM bits_vec
            WHERE embedding MATCH ? AND k = 100
            ORDER BY distance ASC
            """,
            (vec_row["embedding"],),
        ).fetchall()
        rank = 0
        for r in knn_rows:
            bid = r["bit_id"]
            if bid == source_bit_id:
                continue
            rank += 1
            dense_scores[bid] = max(0.0, 1.0 - float(r["distance"]))
            dense_ranks[bid] = rank

    # 2. Lexical BM25 retrieval from SQLite FTS5
    bm25_raw: dict[str, float] = {}
    bm25_ranks: dict[str, int] = {}
    fts_query = build_fts_query(src["title"] or "", src["full_text"] or "")
    if fts_query:
        try:
            fts_rows = conn.execute(
                """
                SELECT bit_id, -bm25(bits_fts, 1.5, 1.0) AS score
                FROM bits_fts
                WHERE bits_fts MATCH ?
                ORDER BY score DESC
                LIMIT 100
                """,
                (fts_query,),
            ).fetchall()
            rank = 0
            for r in fts_rows:
                bid = r["bit_id"]
                if bid == source_bit_id:
                    continue
                rank += 1
                bm25_raw[bid] = max(0.0, float(r["score"]))
                bm25_ranks[bid] = rank
        except sqlite3.OperationalError:
            pass

    max_bm25 = max(bm25_raw.values()) if bm25_raw else 1.0
    if max_bm25 <= 0.0:
        max_bm25 = 1.0
    bm25_norm = {bid: val / max_bm25 for bid, val in bm25_raw.items()}

    # 3. Union & fetch metadata
    cand_ids = list(set(dense_scores.keys()) | set(bm25_norm.keys()))
    if not cand_ids:
        return []

    placeholders = ",".join("?" for _ in cand_ids)
    meta_rows = conn.execute(
        f"SELECT id, title, source_file, full_text FROM bits WHERE id IN ({placeholders})",
        cand_ids,
    ).fetchall()

    # Load active-learning calibrator if trained (zero-VRAM <1ms rescoring)
    cal_model = None
    src_dict = dict(src)
    src_vec = None
    try:
        from app.ml.calibrator import extract_pair_features, load_calibrator, score_pair_calibrated, _unpack_vec

        cal_model = load_calibrator(conn)
        if cal_model and vec_row is not None:
            src_vec = _unpack_vec(vec_row["embedding"])
    except Exception:
        cal_model = None

    results: list[BitCandidate] = []
    rrf_k = 60.0
    for r in meta_rows:
        bid = r["id"]
        if cross_transcript_only and src_file and r["source_file"] == src_file:
            continue
        if exclude_pair_keys:
            pk = ":".join(sorted((source_bit_id, bid)))
            if pk in exclude_pair_keys:
                continue

        d_score = dense_scores.get(bid, 0.0)
        b_score = bm25_norm.get(bid, 0.0)
        hyb = w_dense * d_score + w_bm25 * b_score
        if hyb < min_hybrid_score:
            continue
        if cal_model is not None:
            feats = extract_pair_features(src_dict, dict(r), None, None)
            feats[0] = d_score  # reuse already-computed sqlite-vec cosine
            cal_prob = score_pair_calibrated(cal_model, feats)
            # Gentle rerank blend so high-cosine evolved jokes are never suppressed
            hyb = 0.75 * hyb + 0.25 * cal_prob

        rrf = 0.0
        if bid in dense_ranks:
            rrf += w_dense / (rrf_k + dense_ranks[bid])
        if bid in bm25_ranks:
            rrf += w_bm25 / (rrf_k + bm25_ranks[bid])

        results.append(
            BitCandidate(
                bit_id=bid,
                title=r["title"] or "",
                source_file=r["source_file"] or "",
                full_text=r["full_text"] or "",
                dense_score=round(d_score, 4),
                bm25_score=round(b_score, 4),
                hybrid_score=round(hyb, 4),
                rrf_score=round(rrf, 6),
            )
        )

    results.sort(key=lambda c: (c.hybrid_score, c.rrf_score), reverse=True)
    return results[:top_k]


def find_nearest_touchstones(
    conn: sqlite3.Connection,
    bit_id: str,
    top_k: int = 5,
    min_cosine: float = 0.45,
) -> list[TouchstoneCandidate]:
    """
    Match a bit directly against confirmed touchstone centroids (touchstones_vec),
    automatically filtering out touchstones where this bit was explicitly removed.
    """
    vec_row = conn.execute(
        "SELECT embedding FROM bits_vec WHERE bit_id = ?",
        (bit_id,),
    ).fetchone()
    if vec_row is None:
        return []

    excluded_ts = {
        r["touchstone_id"]
        for r in conn.execute(
            "SELECT touchstone_id FROM touchstone_removed_bits WHERE bit_id = ?",
            (bit_id,),
        ).fetchall()
    }
    already_in = {
        r["touchstone_id"]
        for r in conn.execute(
            "SELECT touchstone_id FROM touchstone_bits WHERE bit_id = ?",
            (bit_id,),
        ).fetchall()
    }

    knn_rows = conn.execute(
        """
        SELECT touchstone_id, distance
        FROM touchstones_vec
        WHERE embedding MATCH ? AND k = ?
        ORDER BY distance ASC
        """,
        (vec_row["embedding"], top_k + len(excluded_ts) + len(already_in) + 5),
    ).fetchall()

    results: list[TouchstoneCandidate] = []
    for r in knn_rows:
        ts_id = r["touchstone_id"]
        if ts_id in excluded_ts or ts_id in already_in:
            continue
        cos = max(0.0, 1.0 - float(r["distance"]))
        if cos < min_cosine:
            continue
        ts = conn.execute(
            """
            SELECT t.id, t.name, t.keyword, t.ideal_text,
                   (SELECT COUNT(*) FROM touchstone_bits tb WHERE tb.touchstone_id = t.id) AS cnt
            FROM touchstones t
            WHERE t.id = ? AND t.category = 'confirmed'
            """,
            (ts_id,),
        ).fetchone()
        if ts is None:
            continue
        results.append(
            TouchstoneCandidate(
                touchstone_id=ts["id"],
                name=ts["name"] or "",
                keyword=ts["keyword"],
                ideal_text=ts["ideal_text"],
                cosine_score=round(cos, 4),
                member_count=int(ts["cnt"]),
            )
        )
        if len(results) >= top_k:
            break

    return results


def search_bits_text(
    conn: sqlite3.Connection,
    query: str,
    limit: int = 30,
) -> list[dict]:
    """Fast FTS5 keyword search for the UI Database tab."""
    fts_q = build_fts_query("", query, max_terms=15)
    if not fts_q:
        return []
    rows = conn.execute(
        """
        SELECT b.id, b.title, b.summary, b.source_file, b.full_text,
               -bm25(bits_fts, 1.5, 1.0) AS score
        FROM bits_fts
        JOIN bits b ON b.id = bits_fts.bit_id
        WHERE bits_fts MATCH ?
        ORDER BY score DESC
        LIMIT ?
        """,
        (fts_q, limit),
    ).fetchall()
    return [dict(r) for r in rows]
