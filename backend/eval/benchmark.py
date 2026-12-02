#!/usr/bin/env python3
"""
Topix v2 — Phase 0 Matching & Touchstone Accuracy Benchmark

Evaluates v1 vs v2 matching components on real ground truth from a Topix JSON backup:
  1. Candidate Retrieval: mxbai-embed-large (v1) vs FTS5 BM25 vs qwen3-embedding (0.6b / 4b) vs Hybrid RRF
  2. Touchstone Centroid / Ideal-Text Matching (leave-one-out over all confirmed touchstones)
  3. Cross-Encoder Reranking (BAAI/bge-reranker-v2-m3) on real hard negatives (removedBitIds) & top-40 rerank
  4. Graph Clustering: v1 Union-Find vs Leiden Community Detection (with/without negative edges)
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sqlite3
import time
from collections import defaultdict
from pathlib import Path

import httpx
import igraph as ig
import leidenalg
import numpy as np
from rich.console import Console
from rich.table import Table
from sklearn.metrics import (
    adjusted_rand_score,
    average_precision_score,
    homogeneity_completeness_v_measure,
    normalized_mutual_info_score,
    roc_auc_score,
)

console = Console()

OLLAMA_URL = "http://127.0.0.1:11434"
CACHE_DIR = Path(__file__).parent / "cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)


# ─── Data Loading ─────────────────────────────────────────────────────────────


def load_backup(path: Path) -> dict:
    with path.open("r", encoding="utf-8") as f:
        root = json.load(f)
    return root.get("data", root)


def build_bit_text(bit: dict, max_chars: int | None = None) -> str:
    title = bit.get("title") or ""
    summary = bit.get("summary") or ""
    full_text = bit.get("fullText") or ""
    prefix = f"Title: {title}\nSummary: {summary}\nText: "
    if max_chars is not None:
        remaining = max(0, max_chars - len(prefix))
        return prefix + full_text[:remaining]
    return prefix + full_text


def build_raw_bit_text(bit: dict) -> str:
    """Title + fullText only (matches what the LLM judge sees, avoids summary drift)."""
    title = bit.get("title") or ""
    full_text = bit.get("fullText") or ""
    return f"{title}\n{full_text}".strip()


# ─── Ollama Embedding Client with Disk Cache ──────────────────────────────────


def embed_texts_ollama(
    texts: list[str],
    model: str,
    cache_key: str,
    batch_size: int = 32,
) -> np.ndarray:
    cache_path = CACHE_DIR / f"{cache_key}.npz"
    if cache_path.exists():
        data = np.load(cache_path)
        vecs = data["vectors"]
        if vecs.shape[0] == len(texts):
            console.print(f"[dim]Loaded cached embeddings for {cache_key} {vecs.shape}[/dim]")
            return vecs

    console.print(f"[cyan]Embedding {len(texts)} texts with {model} ({cache_key})...[/cyan]")
    t0 = time.perf_counter()
    all_vecs: list[list[float]] = []

    with httpx.Client(timeout=180.0) as client:
        for i in range(0, len(texts), batch_size):
            batch = texts[i : i + batch_size]
            resp = client.post(
                f"{OLLAMA_URL}/api/embed",
                json={"model": model, "input": batch},
            )
            resp.raise_for_status()
            embs = resp.json()["embeddings"]
            all_vecs.extend(embs)
            if (i + batch_size) % 320 == 0 or i + batch_size >= len(texts):
                elapsed = time.perf_counter() - t0
                done = min(i + batch_size, len(texts))
                console.print(f"  [dim]{model}: {done}/{len(texts)} ({elapsed:.1f}s)[/dim]")

    arr = np.asarray(all_vecs, dtype=np.float32)
    # L2 normalize for fast dot-product cosine similarity
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    norms = np.where(norms == 0, 1.0, norms)
    arr = arr / norms
    np.savez_compressed(cache_path, vectors=arr)
    elapsed = time.perf_counter() - t0
    console.print(
        f"[green]Embedded {len(texts)} texts with {model} in {elapsed:.1f}s (dim={arr.shape[1]})[/green]"
    )
    return arr


# ─── SQLite FTS5 BM25 Retriever ───────────────────────────────────────────────


_FTS_TOKEN_RE = re.compile(r"[a-zA-Z0-9']+")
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
    "its", "it's", "youre", "you're", "thats", "that's", "ive", "i've",
}


class FTS5Retriever:
    def __init__(self, bits: list[dict]):
        self.conn = sqlite3.connect(":memory:")
        self.conn.execute(
            "CREATE VIRTUAL TABLE bits_fts USING fts5(bit_idx UNINDEXED, title, full_text, tokenize='porter unicode61')"
        )
        rows = [
            (i, b.get("title") or "", b.get("fullText") or "")
            for i, b in enumerate(bits)
        ]
        self.conn.executemany("INSERT INTO bits_fts VALUES (?, ?, ?)", rows)
        self.conn.commit()
        self.bits = bits

    def _build_query(self, bit: dict, max_terms: int = 35) -> str:
        text = f"{bit.get('title') or ''} {bit.get('fullText') or ''}".lower()
        tokens = [
            t.replace("'", "")
            for t in _FTS_TOKEN_RE.findall(text)
            if len(t) >= 3 and t not in _STOPWORDS
        ]
        if not tokens:
            return ""
        # Keep top distinctive terms (dedup preserving order, prefer longer / repeated words)
        freq: dict[str, int] = defaultdict(int)
        for t in tokens:
            freq[t] += 1
        ranked = sorted(freq.keys(), key=lambda w: (freq[w], len(w)), reverse=True)[:max_terms]
        return " OR ".join(f'"{w}"' for w in ranked)

    def search(self, query_idx: int, top_k: int = 100) -> list[tuple[int, float]]:
        q = self._build_query(self.bits[query_idx])
        if not q:
            return []
        try:
            cur = self.conn.execute(
                "SELECT bit_idx, -bm25(bits_fts, 1.5, 1.0) AS score "
                "FROM bits_fts WHERE bits_fts MATCH ? ORDER BY score DESC LIMIT ?",
                (q, top_k + 5),
            )
            return [(int(row[0]), float(row[1])) for row in cur.fetchall() if int(row[0]) != query_idx]
        except sqlite3.OperationalError:
            return []


# ─── Retrieval Evaluation ─────────────────────────────────────────────────────


def evaluate_retrieval(
    name: str,
    bits: list[dict],
    bit_to_ts: dict[int, set[str]],
    get_ranked_candidates,
    hard_neg_pairs: list[tuple[int, int]] | None = None,
    pair_scorer=None,
) -> dict:
    """
    Evaluate cross-transcript retrieval on all bits that have at least 1 cross-transcript
    sibling in a confirmed touchstone.
    """
    ks = (1, 5, 10, 16, 40)
    recalls = {k: [] for k in ks}
    hits = {k: [] for k in ks}
    mrrs = []
    query_count = 0

    # Precompute cross-transcript siblings per bit index
    ts_to_bits: dict[str, list[int]] = defaultdict(list)
    for idx, ts_ids in bit_to_ts.items():
        for tid in ts_ids:
            ts_to_bits[tid].append(idx)

    for q_idx, q_bit in enumerate(bits):
        ts_ids = bit_to_ts.get(q_idx)
        if not ts_ids:
            continue
        q_file = q_bit.get("sourceFile")
        true_siblings = set()
        for tid in ts_ids:
            for other_idx in ts_to_bits[tid]:
                if other_idx != q_idx and bits[other_idx].get("sourceFile") != q_file:
                    true_siblings.add(other_idx)
        if not true_siblings:
            continue

        query_count += 1
        ranked = get_ranked_candidates(q_idx, 40)
        # Filter to cross-transcript candidates (same as Topix Hunt)
        cross_ranked = [idx for idx in ranked if idx != q_idx and bits[idx].get("sourceFile") != q_file][:40]

        first_hit_rank = None
        for rank_i, cand_idx in enumerate(cross_ranked, start=1):
            if cand_idx in true_siblings:
                first_hit_rank = rank_i
                break
        mrrs.append(1.0 / first_hit_rank if first_hit_rank else 0.0)

        for k in ks:
            top_k = set(cross_ranked[:k])
            found = len(top_k & true_siblings)
            recalls[k].append(found / len(true_siblings))
            hits[k].append(1.0 if found > 0 else 0.0)

    metrics = {
        "name": name,
        "queries": query_count,
        "hit1": float(np.mean(hits[1])) if hits[1] else 0.0,
        "mrr": float(np.mean(mrrs)) if mrrs else 0.0,
        "r5": float(np.mean(recalls[5])) if recalls[5] else 0.0,
        "r10": float(np.mean(recalls[10])) if recalls[10] else 0.0,
        "r16": float(np.mean(recalls[16])) if recalls[16] else 0.0,
        "r40": float(np.mean(recalls[40])) if recalls[40] else 0.0,
    }

    if hard_neg_pairs and pair_scorer is not None:
        # Build balanced positive sample of same size as hard negatives
        rng = np.random.default_rng(42)
        pos_pairs = []
        for tid, members in ts_to_bits.items():
            if len(members) < 2:
                continue
            for i in range(len(members)):
                for j in range(i + 1, len(members)):
                    if bits[members[i]].get("sourceFile") != bits[members[j]].get("sourceFile"):
                        pos_pairs.append((members[i], members[j]))
        if len(pos_pairs) > len(hard_neg_pairs):
            idxs = rng.choice(len(pos_pairs), size=len(hard_neg_pairs), replace=False)
            pos_sample = [pos_pairs[i] for i in idxs]
        else:
            pos_sample = pos_pairs

        y_true = [1] * len(pos_sample) + [0] * len(hard_neg_pairs)
        y_score = [pair_scorer(a, b) for a, b in pos_sample] + [
            pair_scorer(a, b) for a, b in hard_neg_pairs
        ]
        metrics["hn_auc"] = float(roc_auc_score(y_true, y_score))
        metrics["hn_ap"] = float(average_precision_score(y_true, y_score))
    else:
        metrics["hn_auc"] = None
        metrics["hn_ap"] = None

    return metrics


def evaluate_touchstone_centroid_matching(
    name: str,
    vecs: np.ndarray,
    confirmed_ts: list[dict],
    bit_id_to_idx: dict[str, int],
) -> dict:
    """
    Leave-one-out evaluation: given a bit belonging to a confirmed touchstone (size >= 3),
    compute the centroid of the OTHER members of each confirmed touchstone, and check
    whether the bit's true touchstone is ranked #1, top-3, or top-5 out of all 159 touchstones.
    """
    ts_members: list[tuple[str, list[int]]] = []
    for ts in confirmed_ts:
        idxs = [bit_id_to_idx[bid] for bid in (ts.get("bitIds") or []) if bid in bit_id_to_idx]
        if len(idxs) >= 2:
            ts_members.append((ts["id"], idxs))

    # Precompute sum vectors for fast leave-one-out centroid
    ts_sums = np.array([vecs[idxs].sum(axis=0) for _, idxs in ts_members], dtype=np.float32)
    ts_counts = np.array([len(idxs) for _, idxs in ts_members], dtype=np.float32)
    base_centroids = ts_sums / np.maximum(np.linalg.norm(ts_sums, axis=1, keepdims=True), 1e-8)

    top1 = top3 = top5 = total = 0
    for ts_pos, (tid, idxs) in enumerate(ts_members):
        if len(idxs) < 2:
            continue
        for b_idx in idxs:
            # Remove b_idx from its own touchstone centroid
            loo_vec = ts_sums[ts_pos] - vecs[b_idx]
            loo_norm = np.linalg.norm(loo_vec)
            if loo_norm < 1e-8:
                continue
            loo_centroid = loo_vec / loo_norm

            scores = base_centroids @ vecs[b_idx]
            scores[ts_pos] = float(loo_centroid @ vecs[b_idx])
            rank = int(np.sum(scores > scores[ts_pos])) + 1
            total += 1
            if rank == 1:
                top1 += 1
            if rank <= 3:
                top3 += 1
            if rank <= 5:
                top5 += 1

    return {
        "name": name,
        "total": total,
        "top1": top1 / total if total else 0.0,
        "top3": top3 / total if total else 0.0,
        "top5": top5 / total if total else 0.0,
    }


# ─── Clustering Evaluation (v1 Union-Find vs Leiden) ──────────────────────────


def run_v1_union_find(
    bits: list[dict],
    matches: list[dict],
    negative_edges: set[tuple[str, str]] | None = None,
) -> dict[str, int]:
    """Replicates v1 touchstoneDetector.js Union-Find with edge sorting, growth threshold, and file cap."""
    bit_by_id = {b["id"]: b for b in bits}
    strong_edges = []
    for m in matches:
        rel = m.get("relationship")
        if rel not in ("same_bit", "evolved"):
            continue
        s, t = m.get("sourceId"), m.get("targetId")
        if s not in bit_by_id or t not in bit_by_id or s == t:
            continue
        if negative_edges and tuple(sorted((s, t))) in negative_edges:
            continue
        pct = m.get("matchPercentage") or (m.get("confidence") or 0) * 100
        weight = 1.0 if rel == "same_bit" else 0.8
        score = pct * weight
        if score >= 50:
            strong_edges.append((score, s, t))

    strong_edges.sort(key=lambda x: x[0], reverse=True)

    parent = {b["id"]: b["id"] for b in bits}
    cluster_files = {b["id"]: [b.get("sourceFile")] for b in bits}
    cluster_scores: dict[str, list[float]] = defaultdict(list)

    def find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for score, s, t in strong_edges:
        rs, rt = find(s), find(t)
        if rs == rt:
            cluster_scores[rs].append(score)
            continue
        merged_files = cluster_files[rs] + cluster_files[rt]
        counts: dict[str, int] = defaultdict(int)
        for f in merged_files:
            counts[f] += 1
        if any(c > 3 for c in counts.values()):
            continue
        merged_size = len(merged_files)
        existing = cluster_scores[rs] or cluster_scores[rt]
        growth_thresh = 50.0
        if existing and merged_size > 4:
            med = float(np.median(existing))
            growth_thresh = max(50.0, med * 0.6)
        if score < growth_thresh:
            continue
        parent[rt] = rs
        cluster_files[rs] = merged_files
        cluster_scores[rs] = cluster_scores[rs] + cluster_scores[rt] + [score]

    # Map roots with >= 2 bits to cluster IDs
    groups: dict[str, list[str]] = defaultdict(list)
    for b in bits:
        groups[find(b["id"])].append(b["id"])

    labels: dict[str, int] = {}
    cid = 0
    for members in groups.values():
        if len(members) >= 2:
            for bid in members:
                labels[bid] = cid
            cid += 1
    return labels


def run_leiden_clustering(
    bits: list[dict],
    matches: list[dict],
    resolution: float = 1.0,
    min_score: float = 60.0,
    negative_edges: set[tuple[str, str]] | None = None,
) -> dict[str, int]:
    bit_ids = [b["id"] for b in bits]
    id_to_idx = {bid: i for i, bid in enumerate(bit_ids)}

    edge_weights: dict[tuple[int, int], float] = {}
    for m in matches:
        rel = m.get("relationship")
        if rel not in ("same_bit", "evolved"):
            continue
        s, t = m.get("sourceId"), m.get("targetId")
        if s not in id_to_idx or t not in id_to_idx or s == t:
            continue
        if negative_edges and tuple(sorted((s, t))) in negative_edges:
            continue
        pct = m.get("matchPercentage") or (m.get("confidence") or 0) * 100
        weight = 1.0 if rel == "same_bit" else 0.8
        score = pct * weight
        if score < min_score:
            continue
        u, v = sorted((id_to_idx[s], id_to_idx[t]))
        w = score / 100.0
        if (u, v) not in edge_weights or w > edge_weights[(u, v)]:
            edge_weights[(u, v)] = w

    g = ig.Graph(n=len(bit_ids))
    edges = list(edge_weights.keys())
    weights = [edge_weights[e] for e in edges]
    g.add_edges(edges)
    g.es["weight"] = weights

    partition = leidenalg.find_partition(
        g,
        leidenalg.RBConfigurationVertexPartition,
        weights="weight",
        resolution_parameter=resolution,
        seed=42,
    )

    labels: dict[str, int] = {}
    cid = 0
    for cluster in partition:
        if len(cluster) >= 2:
            for idx in cluster:
                labels[bit_ids[idx]] = cid
            cid += 1
    return labels


def evaluate_clustering(
    name: str,
    pred_labels: dict[str, int],
    gt_labels: dict[str, int],
) -> dict:
    # Evaluate over all ground-truth bits (assign unique singleton ID to unclustered bits)
    eval_ids = sorted(gt_labels.keys())
    y_true = [gt_labels[bid] for bid in eval_ids]

    next_singleton = (max(pred_labels.values()) + 1) if pred_labels else 0
    y_pred = []
    for bid in eval_ids:
        if bid in pred_labels:
            y_pred.append(pred_labels[bid])
        else:
            y_pred.append(next_singleton)
            next_singleton += 1

    ari = adjusted_rand_score(y_true, y_pred)
    nmi = normalized_mutual_info_score(y_true, y_pred)
    hom, comp, v_meas = homogeneity_completeness_v_measure(y_true, y_pred)

    # Pairwise precision / recall / F1 over ground-truth bits
    gt_groups: dict[int, list[str]] = defaultdict(list)
    for bid in eval_ids:
        gt_groups[gt_labels[bid]].append(bid)
    pred_groups: dict[int, list[str]] = defaultdict(list)
    for bid in eval_ids:
        if bid in pred_labels:
            pred_groups[pred_labels[bid]].append(bid)

    gt_pairs = set()
    for members in gt_groups.values():
        for i in range(len(members)):
            for j in range(i + 1, len(members)):
                gt_pairs.add(tuple(sorted((members[i], members[j]))))

    pred_pairs = set()
    for members in pred_groups.values():
        for i in range(len(members)):
            for j in range(i + 1, len(members)):
                pred_pairs.add(tuple(sorted((members[i], members[j]))))

    tp = len(gt_pairs & pred_pairs)
    prec = tp / len(pred_pairs) if pred_pairs else 0.0
    rec = tp / len(gt_pairs) if gt_pairs else 0.0
    f1 = (2 * prec * rec / (prec + rec)) if (prec + rec) else 0.0

    return {
        "name": name,
        "clusters": len(set(pred_labels.values())),
        "ari": ari,
        "nmi": nmi,
        "hom": hom,
        "comp": comp,
        "pair_p": prec,
        "pair_r": rec,
        "pair_f1": f1,
    }


# ─── Main Benchmark Runner ────────────────────────────────────────────────────


def main():
    parser = argparse.ArgumentParser(description="Topix v2 Phase 0 Matching Benchmark")
    parser.add_argument(
        "--backup",
        type=Path,
        default=Path(__file__).resolve().parents[2] / "topix-backup-2026-12-02.json",
    )
    parser.add_argument("--rerank-model", default="BAAI/bge-reranker-v2-m3")
    parser.add_argument("--rerank-queries", type=int, default=60, help="Stratified queries for end-to-end top-40 rerank eval")
    parser.add_argument("--skip-reranker", action="store_true")
    args = parser.parse_args()

    console.rule("[bold blue]Topix v2 — Phase 0 Matching & Clustering Benchmark[/bold blue]")
    data = load_backup(args.backup)
    bits: list[dict] = data["topics"]
    matches: list[dict] = data["matches"]
    confirmed_ts: list[dict] = data["touchstones"]["confirmed"]

    bit_id_to_idx = {b["id"]: i for i, b in enumerate(bits)}
    bit_to_ts: dict[int, set[str]] = defaultdict(set)
    gt_labels: dict[str, int] = {}

    for ts_i, ts in enumerate(confirmed_ts):
        for bid in ts.get("bitIds") or []:
            if bid in bit_id_to_idx:
                bit_to_ts[bit_id_to_idx[bid]].add(ts["id"])
                if bid not in gt_labels:
                    gt_labels[bid] = ts_i

    # Extract real hard negatives from removedBitIds on confirmed touchstones
    hard_neg_pairs: list[tuple[int, int]] = []
    negative_edges: set[tuple[str, str]] = set()
    rng = np.random.default_rng(42)

    for ts in confirmed_ts:
        member_ids = [bid for bid in (ts.get("bitIds") or []) if bid in bit_id_to_idx]
        removed_ids = [bid for bid in (ts.get("removedBitIds") or []) if bid in bit_id_to_idx]
        if not member_ids or not removed_ids:
            continue
        # Use first core bit (or first member) as anchor for pair eval, record all for negative_edges
        core_ids = [bid for bid in (ts.get("coreBitIds") or []) if bid in bit_id_to_idx]
        anchor_id = core_ids[0] if core_ids else member_ids[0]
        anchor_idx = bit_id_to_idx[anchor_id]
        for rem_id in removed_ids:
            rem_idx = bit_id_to_idx[rem_id]
            if rem_idx != anchor_idx:
                hard_neg_pairs.append((anchor_idx, rem_idx))
            for mid in member_ids:
                negative_edges.add(tuple(sorted((rem_id, mid))))

    console.print(
        f"Loaded [bold]{len(bits)}[/bold] bits, [bold]{len(matches)}[/bold] matches, "
        f"[bold]{len(confirmed_ts)}[/bold] confirmed touchstones ({len(gt_labels)} bits), "
        f"[bold]{len(hard_neg_pairs)}[/bold] hard-negative removed pairs.\n"
    )

    # ── 1. Compute / Load Embeddings & FTS5 ───────────────────────────────────
    v1_texts = [build_bit_text(b, max_chars=2000) for b in bits]
    full_texts = [build_bit_text(b, max_chars=None) for b in bits]

    mxbai_vecs = embed_texts_ollama(v1_texts, "mxbai-embed-large", "mxbai_v1_2000c", batch_size=64)
    qwen06_vecs = embed_texts_ollama(full_texts, "qwen3-embedding:0.6b", "qwen3_06b_full", batch_size=32)
    qwen4b_vecs = embed_texts_ollama(full_texts, "qwen3-embedding:4b", "qwen3_4b_full", batch_size=16)

    console.print("[cyan]Building in-memory SQLite FTS5 BM25 index...[/cyan]")
    fts = FTS5Retriever(bits)
    # Precompute FTS5 top-80 for every bit once
    t0 = time.perf_counter()
    fts_cache: dict[int, list[tuple[int, float]]] = {}
    for i in range(len(bits)):
        if i in bit_to_ts:
            fts_cache[i] = fts.search(i, top_k=80)
    console.print(f"[green]FTS5 precomputed for {len(fts_cache)} query bits in {time.perf_counter() - t0:.1f}s[/green]\n")

    # Precompute cosine similarity matrices (1948 x 1948 is only ~15 MB!)
    sim_mxbai = mxbai_vecs @ mxbai_vecs.T
    sim_qwen06 = qwen06_vecs @ qwen06_vecs.T
    sim_qwen4b = qwen4b_vecs @ qwen4b_vecs.T

    def dense_top_k(sim_mat: np.ndarray):
        def _fn(q_idx: int, k: int) -> list[int]:
            row = sim_mat[q_idx]
            # Grab extra to cover same-transcript filtering
            n = min(len(row), k + 40)
            top = np.argpartition(-row, n - 1)[:n]
            top = top[np.argsort(-row[top])]
            return [int(x) for x in top if int(x) != q_idx]
        return _fn

    def fts_top_k(q_idx: int, k: int) -> list[int]:
        return [idx for idx, _ in fts_cache.get(q_idx, [])]

    def hybrid_rrf_top_k(sim_mat: np.ndarray, dense_w: float = 0.75, bm25_w: float = 0.25, rrf_k: int = 60):
        d_fn = dense_top_k(sim_mat)
        def _fn(q_idx: int, k: int) -> list[int]:
            scores: dict[int, float] = defaultdict(float)
            for rank, idx in enumerate(d_fn(q_idx, 80), start=1):
                scores[idx] += dense_w / (rrf_k + rank)
            for rank, (idx, _) in enumerate(fts_cache.get(q_idx, [])[:80], start=1):
                scores[idx] += bm25_w / (rrf_k + rank)
            ranked = sorted(scores.items(), key=lambda x: x[1], reverse=True)
            return [idx for idx, _ in ranked[: k + 40]]
        return _fn

    # ── Benchmark 1: Candidate Retrieval ──────────────────────────────────────
    retrieval_results = [
        evaluate_retrieval(
            "v1: mxbai-embed-large (2k cap)",
            bits, bit_to_ts, dense_top_k(sim_mxbai),
            hard_neg_pairs, lambda a, b: float(sim_mxbai[a, b]),
        ),
        evaluate_retrieval(
            "SQLite FTS5 BM25 only",
            bits, bit_to_ts, fts_top_k,
        ),
        evaluate_retrieval(
            "v2: qwen3-embedding:0.6b (full)",
            bits, bit_to_ts, dense_top_k(sim_qwen06),
            hard_neg_pairs, lambda a, b: float(sim_qwen06[a, b]),
        ),
        evaluate_retrieval(
            "v2: qwen3-embedding:4b (full)",
            bits, bit_to_ts, dense_top_k(sim_qwen4b),
            hard_neg_pairs, lambda a, b: float(sim_qwen4b[a, b]),
        ),
        evaluate_retrieval(
            "v2: Hybrid RRF (qwen3:0.6b + FTS5)",
            bits, bit_to_ts, hybrid_rrf_top_k(sim_qwen06),
        ),
        evaluate_retrieval(
            "v2: Hybrid RRF (qwen3:4b + FTS5)",
            bits, bit_to_ts, hybrid_rrf_top_k(sim_qwen4b),
        ),
    ]

    t1 = Table(title="Benchmark 1: Cross-Transcript Candidate Retrieval (All Confirmed Touchstone Bits)")
    t1.add_column("Method", style="bold")
    t1.add_column("Hit@1", justify="right")
    t1.add_column("MRR", justify="right")
    t1.add_column("Recall@5", justify="right")
    t1.add_column("Recall@10", justify="right")
    t1.add_column("Recall@16", justify="right")
    t1.add_column("Recall@40", justify="right")
    t1.add_column("Hard-Neg AUC", justify="right")
    for r in retrieval_results:
        auc_str = f"{r['hn_auc']:.4f}" if r["hn_auc"] is not None else "—"
        t1.add_row(
            r["name"],
            f"{r['hit1']*100:.1f}%",
            f"{r['mrr']:.4f}",
            f"{r['r5']*100:.1f}%",
            f"{r['r10']*100:.1f}%",
            f"{r['r16']*100:.1f}%",
            f"{r['r40']*100:.1f}%",
            auc_str,
        )
    console.print(t1)

    # ── Benchmark 1B: Touchstone Centroid Matching (Leave-One-Out) ────────────
    centroid_results = [
        evaluate_touchstone_centroid_matching("v1: mxbai-embed-large", mxbai_vecs, confirmed_ts, bit_id_to_idx),
        evaluate_touchstone_centroid_matching("v2: qwen3-embedding:0.6b", qwen06_vecs, confirmed_ts, bit_id_to_idx),
        evaluate_touchstone_centroid_matching("v2: qwen3-embedding:4b", qwen4b_vecs, confirmed_ts, bit_id_to_idx),
    ]
    t1b = Table(title="Benchmark 1B: Leave-One-Out Confirmed Touchstone Centroid Matching (159 Touchstones)")
    t1b.add_column("Embedding Model", style="bold")
    t1b.add_column("Bits Tested", justify="right")
    t1b.add_column("Top-1 Accuracy", justify="right")
    t1b.add_column("Top-3 Accuracy", justify="right")
    t1b.add_column("Top-5 Accuracy", justify="right")
    for r in centroid_results:
        t1b.add_row(
            r["name"],
            str(r["total"]),
            f"{r['top1']*100:.1f}%",
            f"{r['top3']*100:.1f}%",
            f"{r['top5']*100:.1f}%",
        )
    console.print(t1b)

    # ── Benchmark 2: Cross-Encoder Reranker ───────────────────────────────────
    if not args.skip_reranker:
        console.print(f"\n[cyan]Loading cross-encoder reranker: {args.rerank_model} (CPU)...[/cyan]")
        from sentence_transformers import CrossEncoder

        t_load = time.perf_counter()
        reranker = CrossEncoder(args.rerank_model, device="cpu", max_length=1024)
        console.print(f"[green]Loaded {args.rerank_model} in {time.perf_counter() - t_load:.1f}s[/green]")

        raw_texts = [build_raw_bit_text(b) for b in bits]

        # 2A. Hard-negative discrimination on 200 positive + 200 real removedBitIds hard negatives
        ts_to_bits: dict[str, list[int]] = defaultdict(list)
        for idx, ts_ids in bit_to_ts.items():
            for tid in ts_ids:
                ts_to_bits[tid].append(idx)

        all_pos = []
        for tid, members in ts_to_bits.items():
            for i in range(len(members)):
                for j in range(i + 1, len(members)):
                    if bits[members[i]].get("sourceFile") != bits[members[j]].get("sourceFile"):
                        all_pos.append((members[i], members[j]))

        n_eval = min(200, len(hard_neg_pairs), len(all_pos))
        pos_sample = [all_pos[i] for i in rng.choice(len(all_pos), size=n_eval, replace=False)]
        neg_sample = [hard_neg_pairs[i] for i in rng.choice(len(hard_neg_pairs), size=n_eval, replace=False)]
        eval_pairs = pos_sample + neg_sample
        y_true = [1] * n_eval + [0] * n_eval

        t_rr = time.perf_counter()
        rr_scores = reranker.predict(
            [(raw_texts[a], raw_texts[b]) for a, b in eval_pairs],
            batch_size=16,
            show_progress_bar=False,
        )
        rr_time = time.perf_counter() - t_rr

        mxbai_s = [float(sim_mxbai[a, b]) for a, b in eval_pairs]
        q06_s = [float(sim_qwen06[a, b]) for a, b in eval_pairs]
        q4b_s = [float(sim_qwen4b[a, b]) for a, b in eval_pairs]

        t2a = Table(
            title=f"Benchmark 2A: Hard-Negative Discrimination ({n_eval} True Positives vs {n_eval} Removed-Bit Hard Negatives)"
        )
        t2a.add_column("Scorer", style="bold")
        t2a.add_column("ROC-AUC", justify="right")
        t2a.add_column("Avg Precision (AP)", justify="right")
        t2a.add_column("Pos Mean / Neg Mean", justify="right")
        for label, sc in [
            ("v1: mxbai-embed-large cosine", mxbai_s),
            ("v2: qwen3-embedding:0.6b cosine", q06_s),
            ("v2: qwen3-embedding:4b cosine", q4b_s),
            (f"v2: {args.rerank_model} ({rr_time:.1f}s for {len(eval_pairs)} pairs)", list(rr_scores)),
        ]:
            sc_arr = np.asarray(sc, dtype=np.float32)
            t2a.add_row(
                label,
                f"{roc_auc_score(y_true, sc_arr):.4f}",
                f"{average_precision_score(y_true, sc_arr):.4f}",
                f"{sc_arr[:n_eval].mean():.3f} / {sc_arr[n_eval:].mean():.3f}",
            )
        console.print(t2a)

        # 2B. End-to-End Top-40 Hybrid RRF -> Rerank to Top-8 on stratified sample
        eligible_queries = []
        for q_idx, q_bit in enumerate(bits):
            ts_ids = bit_to_ts.get(q_idx)
            if not ts_ids:
                continue
            q_file = q_bit.get("sourceFile")
            sibs = {
                other
                for tid in ts_ids
                for other in ts_to_bits[tid]
                if other != q_idx and bits[other].get("sourceFile") != q_file
            }
            if sibs:
                eligible_queries.append((q_idx, sibs))

        q_sample_idxs = rng.choice(
            len(eligible_queries),
            size=min(args.rerank_queries, len(eligible_queries)),
            replace=False,
        )
        sampled_queries = [eligible_queries[i] for i in q_sample_idxs]

        rrf_fn = hybrid_rrf_top_k(sim_qwen4b)
        before_hit1, before_p5, before_r8 = [], [], []
        after_hit1, after_p5, after_r8 = [], [], []
        t_e2e = time.perf_counter()

        for q_idx, sibs in sampled_queries:
            q_file = bits[q_idx].get("sourceFile")
            cands = [c for c in rrf_fn(q_idx, 40) if c != q_idx and bits[c].get("sourceFile") != q_file][:40]
            if not cands:
                continue

            before_hit1.append(1.0 if cands[0] in sibs else 0.0)
            before_p5.append(len(set(cands[:5]) & sibs) / min(5, len(cands)))
            before_r8.append(len(set(cands[:8]) & sibs) / len(sibs))

            scores = reranker.predict(
                [(raw_texts[q_idx], raw_texts[c]) for c in cands],
                batch_size=16,
                show_progress_bar=False,
            )
            reranked = [c for _, c in sorted(zip(scores, cands), key=lambda x: x[0], reverse=True)]
            after_hit1.append(1.0 if reranked[0] in sibs else 0.0)
            after_p5.append(len(set(reranked[:5]) & sibs) / min(5, len(reranked)))
            after_r8.append(len(set(reranked[:8]) & sibs) / len(sibs))

        e2e_time = time.perf_counter() - t_e2e
        t2b = Table(
            title=f"Benchmark 2B: Top-40 Hybrid RRF -> Cross-Encoder Rerank ({len(sampled_queries)} queries, {e2e_time/len(sampled_queries):.2f}s/query on CPU)"
        )
        t2b.add_column("Stage", style="bold")
        t2b.add_column("Hit@1", justify="right")
        t2b.add_column("Precision@5", justify="right")
        t2b.add_column("Recall@8", justify="right")
        t2b.add_row(
            "Before Rerank (Hybrid RRF qwen3:4b + FTS5)",
            f"{np.mean(before_hit1)*100:.1f}%",
            f"{np.mean(before_p5)*100:.1f}%",
            f"{np.mean(before_r8)*100:.1f}%",
        )
        t2b.add_row(
            f"After Rerank ({args.rerank_model})",
            f"{np.mean(after_hit1)*100:.1f}%",
            f"{np.mean(after_p5)*100:.1f}%",
            f"{np.mean(after_r8)*100:.1f}%",
        )
        console.print(t2b)

    # ── Benchmark 3: Graph Clustering (Union-Find vs Leiden) ──────────────────
    cluster_results = [
        evaluate_clustering("v1: Union-Find (raw matches)", run_v1_union_find(bits, matches), gt_labels),
        evaluate_clustering(
            "v1: Union-Find (+ negative edges)",
            run_v1_union_find(bits, matches, negative_edges=negative_edges),
            gt_labels,
        ),
        evaluate_clustering(
            "v2: Leiden (res=1.0, raw matches)",
            run_leiden_clustering(bits, matches, resolution=1.0),
            gt_labels,
        ),
        evaluate_clustering(
            "v2: Leiden (res=1.0, + negative edges)",
            run_leiden_clustering(bits, matches, resolution=1.0, negative_edges=negative_edges),
            gt_labels,
        ),
        evaluate_clustering(
            "v2: Leiden (res=1.5, + negative edges)",
            run_leiden_clustering(bits, matches, resolution=1.5, negative_edges=negative_edges),
            gt_labels,
        ),
        evaluate_clustering(
            "v2: Leiden (res=2.0, + negative edges)",
            run_leiden_clustering(bits, matches, resolution=2.0, negative_edges=negative_edges),
            gt_labels,
        ),
    ]

    t3 = Table(title="Benchmark 3: Touchstone Clustering on Existing Match Graph (vs 159 Ground-Truth Confirmed Touchstones)")
    t3.add_column("Algorithm", style="bold")
    t3.add_column("Clusters", justify="right")
    t3.add_column("ARI", justify="right")
    t3.add_column("NMI", justify="right")
    t3.add_column("Homogeneity", justify="right")
    t3.add_column("Pair Prec", justify="right")
    t3.add_column("Pair Rec", justify="right")
    t3.add_column("Pair F1", justify="right")
    for r in cluster_results:
        t3.add_row(
            r["name"],
            str(r["clusters"]),
            f"{r['ari']:.4f}",
            f"{r['nmi']:.4f}",
            f"{r['hom']:.4f}",
            f"{r['pair_p']*100:.1f}%",
            f"{r['pair_r']*100:.1f}%",
            f"{r['pair_f1']*100:.1f}%",
        )
    console.print(t3)


if __name__ == "__main__":
    main()
