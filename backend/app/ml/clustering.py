"""Leiden community detection for touchstone clustering (replaces v1 Union-Find)."""

from __future__ import annotations

import json
import sqlite3
import time
import uuid
from collections import defaultdict

import igraph as ig
import leidenalg

from app.config import settings


def edge_score(relationship: str, match_percentage: int) -> float:
    rel_weight = {"same_bit": 1.0, "evolved": 0.8}.get(relationship, 0.0)
    return float(match_percentage) * rel_weight


def detect_touchstone_clusters_leiden(
    conn: sqlite3.Connection,
    resolution: float | None = None,
    min_edge_score: float | None = None,
    min_cluster_size: int = 2,
    include_confirmed_bits: bool = False,
) -> dict:
    """
    Run Leiden community detection on the weighted match graph.

    By default (`include_confirmed_bits=False`), confirmed touchstone members stay anchored:
      - Unassigned bits with strong edges into a confirmed touchstone (and NOT in its
        `touchstone_removed_bits`) are returned as `confirmed_additions` proposals.
      - Remaining unassigned bits are clustered with Leiden (`resolution=6.0`, Phase-0 tuned)
        to produce clean `possible_clusters` without single-link mega-cluster chaining.

    When `include_confirmed_bits=True`, runs full-graph Leiden (useful for diagnostics/eval).
    """
    res = resolution if resolution is not None else settings.leiden_resolution
    min_score = min_edge_score if min_edge_score is not None else settings.leiden_min_edge_score

    bits_rows = conn.execute(
        "SELECT id, title, source_file, transcript_id FROM bits"
    ).fetchall()
    bits_by_id = {r["id"]: dict(r) for r in bits_rows}

    # Load confirmed touchstone memberships & per-touchstone exclusions
    confirmed_ts_ids = {
        r["id"]: r["name"]
        for r in conn.execute(
            "SELECT id, name FROM touchstones WHERE category = 'confirmed'"
        ).fetchall()
    }
    bit_to_confirmed_ts: dict[str, set[str]] = defaultdict(set)
    for r in conn.execute("SELECT touchstone_id, bit_id FROM touchstone_bits").fetchall():
        if r["touchstone_id"] in confirmed_ts_ids:
            bit_to_confirmed_ts[r["bit_id"]].add(r["touchstone_id"])

    removed_pairs: set[tuple[str, str]] = {
        (r["touchstone_id"], r["bit_id"])
        for r in conn.execute("SELECT touchstone_id, bit_id FROM touchstone_removed_bits").fetchall()
    }

    match_rows = conn.execute(
        """
        SELECT source_id, target_id, match_percentage, relationship, reason
        FROM matches
        WHERE relationship IN ('same_bit', 'evolved')
        """
    ).fetchall()

    # 1. Propose additions to confirmed touchstones for unassigned bits
    confirmed_additions: list[dict] = []
    if not include_confirmed_bits:
        # Map unassigned bit -> confirmed_ts_id -> list of qualifying edge scores
        ts_votes: dict[str, dict[str, list[float]]] = defaultdict(lambda: defaultdict(list))
        for m in match_rows:
            s, t = m["source_id"], m["target_id"]
            if s not in bits_by_id or t not in bits_by_id or s == t:
                continue
            sc = edge_score(m["relationship"], int(m["match_percentage"]))
            if sc < min_score:
                continue
            s_conf = bit_to_confirmed_ts.get(s)
            t_conf = bit_to_confirmed_ts.get(t)
            if s_conf and not t_conf:
                for ts_id in s_conf:
                    if (ts_id, t) not in removed_pairs:
                        ts_votes[t][ts_id].append(sc)
            elif t_conf and not s_conf:
                for ts_id in t_conf:
                    if (ts_id, s) not in removed_pairs:
                        ts_votes[s][ts_id].append(sc)

        for bid, ts_map in ts_votes.items():
            best_ts_id, scores = max(
                ts_map.items(),
                key=lambda kv: (len(kv[1]), sum(kv[1]) / len(kv[1])),
            )
            confirmed_additions.append(
                {
                    "bit_id": bid,
                    "bit_title": bits_by_id[bid]["title"],
                    "source_file": bits_by_id[bid]["source_file"],
                    "touchstone_id": best_ts_id,
                    "touchstone_name": confirmed_ts_ids[best_ts_id],
                    "supporting_edges": len(scores),
                    "best_score": round(max(scores), 1),
                    "avg_score": round(sum(scores) / len(scores), 1),
                }
            )
        confirmed_additions.sort(
            key=lambda x: (x["supporting_edges"], x["best_score"]),
            reverse=True,
        )

    # 2. Run Leiden over eligible bits
    eligible_ids = [
        bid
        for bid in bits_by_id
        if include_confirmed_bits or bid not in bit_to_confirmed_ts
    ]
    id_to_idx = {bid: i for i, bid in enumerate(eligible_ids)}

    edge_weights: dict[tuple[int, int], float] = {}
    for m in match_rows:
        s, t = m["source_id"], m["target_id"]
        if s not in id_to_idx or t not in id_to_idx or s == t:
            continue
        sc = edge_score(m["relationship"], int(m["match_percentage"]))
        if sc < min_score:
            continue
        u, v = sorted((id_to_idx[s], id_to_idx[t]))
        w = sc / 100.0
        if (u, v) not in edge_weights or w > edge_weights[(u, v)]:
            edge_weights[(u, v)] = w

    g = ig.Graph(n=len(eligible_ids))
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

    possible_clusters: list[dict] = []
    for cluster_indices in partition:
        if len(cluster_indices) < min_cluster_size:
            continue
        member_ids = [eligible_ids[i] for i in cluster_indices]
        files = {bits_by_id[bid]["source_file"] for bid in member_ids if bits_by_id[bid]["source_file"]}
        # Compute internal average edge weight
        member_set = set(cluster_indices)
        internal_w = [
            w for (u, v), w in edge_weights.items() if u in member_set and v in member_set
        ]
        avg_conf = round(sum(internal_w) / len(internal_w), 3) if internal_w else 0.0
        representative = bits_by_id[member_ids[0]]
        possible_clusters.append(
            {
                "suggested_name": representative["title"] or "Untitled Cluster",
                "bit_ids": member_ids,
                "size": len(member_ids),
                "source_count": len(files),
                "avg_confidence": avg_conf,
                "bits": [
                    {
                        "id": bid,
                        "title": bits_by_id[bid]["title"],
                        "source_file": bits_by_id[bid]["source_file"],
                    }
                    for bid in member_ids
                ],
            }
        )

    possible_clusters.sort(key=lambda c: (c["size"], c["avg_confidence"]), reverse=True)
    return {
        "resolution": res,
        "min_edge_score": min_score,
        "confirmed_additions": confirmed_additions,
        "possible_clusters": possible_clusters,
    }


def persist_possible_touchstones(
    conn: sqlite3.Connection,
    clusters: list[dict],
    replace_existing_possible: bool = True,
) -> int:
    """Save Leiden-detected clusters into touchstones (category='possible')."""
    now_ms = int(time.time() * 1000)
    if replace_existing_possible:
        conn.execute("DELETE FROM touchstones WHERE category = 'possible'")

    created = 0
    for c in clusters:
        ts_id = f"touchstone-{now_ms}-{uuid.uuid4().hex[:8]}"
        summary = f"{c['size']} instances across {c['source_count']} transcripts (Leiden)"
        conn.execute(
            """
            INSERT INTO touchstones
                (id, name, summary, category, match_info_json, timestamp)
            VALUES (?, ?, ?, 'possible', ?, ?)
            """,
            (
                ts_id,
                c["suggested_name"],
                summary,
                json.dumps({"avgConfidence": c["avg_confidence"], "algorithm": "leiden"}),
                now_ms,
            ),
        )
        for idx, bid in enumerate(c["bit_ids"], start=1):
            conn.execute(
                """
                INSERT OR IGNORE INTO touchstone_bits
                    (touchstone_id, bit_id, is_core, instance_number, confidence,
                     match_percentage, relationship)
                VALUES (?, ?, ?, ?, ?, ?, 'same_bit')
                """,
                (
                    ts_id,
                    bid,
                    1 if idx <= 2 else 0,
                    idx,
                    c["avg_confidence"],
                    int(round(c["avg_confidence"] * 100)),
                ),
            )
        created += 1

    conn.commit()
    return created
