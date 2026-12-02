"""Active-learning match calibrator & multi-prototype touchstone medoids.

Trains a lightweight Logistic Regression scorer (scikit-learn, CPU, <1ms inference, ~0.2s train)
directly on Kai's confirmed touchstones, removed-bit hard negatives, and rejected touchstones.
Also computes 2-3 representative medoids per touchstone (earliest, most central, latest) so
jokes that evolved over years match accurately without single-centroid blur.
"""

from __future__ import annotations

import json
import re
import sqlite3
import struct
import time
from typing import Any

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.preprocessing import StandardScaler

_TOKEN_RE = re.compile(r"[a-z0-9']+")
_COMEDY_FILLERS = {
    "um", "uh", "uhh", "umm", "like", "know", "just", "really", "actually",
    "basically", "literally", "yeah", "okay", "ok", "right", "well", "mean",
    "kind", "sort", "thing", "things", "gonna", "wanna", "gotta", "dont",
    "don't", "im", "i'm", "it's", "its", "thats", "that's", "youre", "you're",
    "ive", "i've", "fucking", "fuck", "shit", "the", "and", "that", "have",
    "for", "not", "with", "you", "this", "but", "his", "from", "they", "say",
    "her", "she", "will", "one", "all", "would", "there", "their", "what",
    "out", "about", "who", "get", "which", "when", "make", "can", "take",
    "into", "your", "some", "could", "them", "see", "other", "than", "then",
    "now", "look", "only", "come", "over", "think", "also", "back", "after",
    "use", "two", "how", "our", "way", "even", "new", "want", "because",
    "any", "these", "give", "most", "was", "were", "been", "being", "are",
    "had", "has", "did", "does", "doing", "very",
}


def strip_comedy_fillers(text: str) -> list[str]:
    """Tokenize and strip conversational/stand-up filler words."""
    return [
        t.replace("'", "")
        for t in _TOKEN_RE.findall((text or "").lower())
        if len(t) >= 3 and t not in _COMEDY_FILLERS
    ]


def _char_trigrams(tokens: list[str]) -> set[str]:
    joined = " ".join(tokens)
    if len(joined) < 3:
        return set()
    return {joined[i : i + 3] for i in range(len(joined) - 2)}


def _jaccard(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    inter = len(a & b)
    if inter == 0:
        return 0.0
    return inter / float(len(a | b))


def _unpack_vec(blob: bytes | None) -> np.ndarray | None:
    if not blob:
        return None
    n = len(blob) // 4
    vec = np.array(struct.unpack(f"<{n}f", blob), dtype=np.float32)
    norm = float(np.linalg.norm(vec))
    return vec / norm if norm > 1e-8 else vec


def extract_pair_features(
    a: dict[str, Any],
    b: dict[str, Any],
    vec_a: np.ndarray | None,
    vec_b: np.ndarray | None,
) -> list[float]:
    """Compute 7 fast, interpretable features for a candidate bit pair."""
    cosine = float(np.dot(vec_a, vec_b)) if (vec_a is not None and vec_b is not None) else 0.0
    cosine = max(0.0, min(1.0, cosine))

    toks_a = strip_comedy_fillers(f"{a.get('title', '')} {a.get('full_text', '')}")
    toks_b = strip_comedy_fillers(f"{b.get('title', '')} {b.get('full_text', '')}")
    set_a, set_b = set(toks_a), set(toks_b)

    tok_jacc = _jaccard(set_a, set_b)
    tri_jacc = _jaccard(_char_trigrams(toks_a[:80]), _char_trigrams(toks_b[:80]))

    title_a = set(strip_comedy_fillers(a.get("title", "")))
    title_b = set(strip_comedy_fillers(b.get("title", "")))
    title_jacc = _jaccard(title_a, title_b)

    len_a = max(1, len(a.get("full_text") or ""))
    len_b = max(1, len(b.get("full_text") or ""))
    len_ratio = min(len_a, len_b) / float(max(len_a, len_b))

    rare_shared = sum(1 for t in (set_a & set_b) if len(t) >= 5)
    rare_norm = min(1.0, rare_shared / 12.0)

    same_source = 1.0 if (a.get("source_file") and a.get("source_file") == b.get("source_file")) else 0.0

    return [cosine, tok_jacc, tri_jacc, title_jacc, len_ratio, rare_norm, same_source]


FEATURE_NAMES = [
    "cosine_sim",
    "token_jaccard",
    "trigram_jaccard",
    "title_overlap",
    "length_ratio",
    "shared_rare_terms",
    "same_transcript",
]


def train_calibrator(conn: sqlite3.Connection) -> dict[str, Any]:
    """Train LogisticRegression calibrator on confirmed touchstones + hard negatives."""
    bits_map: dict[str, dict[str, Any]] = {}
    for r in conn.execute("SELECT id, title, full_text, source_file, timestamp FROM bits").fetchall():
        bits_map[r["id"]] = dict(r)

    vecs_map: dict[str, np.ndarray] = {}
    try:
        for r in conn.execute("SELECT bit_id, embedding FROM bits_vec").fetchall():
            v = _unpack_vec(r["embedding"])
            if v is not None:
                vecs_map[r["bit_id"]] = v
    except sqlite3.OperationalError:
        pass

    # Group confirmed touchstone bit memberships
    ts_members: dict[str, list[str]] = {}
    for r in conn.execute(
        """
        SELECT tb.touchstone_id, tb.bit_id
        FROM touchstone_bits tb
        JOIN touchstones t ON t.id = tb.touchstone_id
        WHERE t.category = 'confirmed'
        """
    ).fetchall():
        if r["bit_id"] in bits_map:
            ts_members.setdefault(r["touchstone_id"], []).append(r["bit_id"])

    X_rows: list[list[float]] = []
    y_rows: list[int] = []
    seen_pairs: set[tuple[str, str]] = set()

    # 1. Positives: pairs inside the same confirmed touchstone (capped per TS to stay balanced)
    for tid, members in ts_members.items():
        if len(members) < 2:
            continue
        cap = min(len(members), 12)
        subset = members[:cap]
        for i in range(len(subset)):
            for j in range(i + 1, len(subset)):
                a_id, b_id = sorted((subset[i], subset[j]))
                if (a_id, b_id) in seen_pairs:
                    continue
                seen_pairs.add((a_id, b_id))
                X_rows.append(
                    extract_pair_features(bits_map[a_id], bits_map[b_id], vecs_map.get(a_id), vecs_map.get(b_id))
                )
                y_rows.append(1)

    # 2. Hard negatives: explicit (touchstone, removed_bit) pairs
    hard_neg_count = 0
    for r in conn.execute("SELECT touchstone_id, bit_id FROM touchstone_removed_bits").fetchall():
        rem_id = r["bit_id"]
        members = ts_members.get(r["touchstone_id"], [])
        if rem_id not in bits_map or not members:
            continue
        for m_id in members[:4]:
            if m_id == rem_id:
                continue
            a_id, b_id = sorted((m_id, rem_id))
            if (a_id, b_id) in seen_pairs:
                continue
            seen_pairs.add((a_id, b_id))
            X_rows.append(
                extract_pair_features(bits_map[a_id], bits_map[b_id], vecs_map.get(a_id), vecs_map.get(b_id))
            )
            y_rows.append(0)
            hard_neg_count += 1

    # 3. Rejected touchstone pairs as negatives
    rej_members: dict[str, list[str]] = {}
    for r in conn.execute(
        """
        SELECT tb.touchstone_id, tb.bit_id
        FROM touchstone_bits tb
        JOIN touchstones t ON t.id = tb.touchstone_id
        WHERE t.category = 'rejected'
        """
    ).fetchall():
        if r["bit_id"] in bits_map:
            rej_members.setdefault(r["touchstone_id"], []).append(r["bit_id"])

    for tid, members in rej_members.items():
        for i in range(min(len(members), 6)):
            for j in range(i + 1, min(len(members), 6)):
                a_id, b_id = sorted((members[i], members[j]))
                if (a_id, b_id) in seen_pairs:
                    continue
                seen_pairs.add((a_id, b_id))
                X_rows.append(
                    extract_pair_features(bits_map[a_id], bits_map[b_id], vecs_map.get(a_id), vecs_map.get(b_id))
                )
                y_rows.append(0)
                hard_neg_count += 1

    # 4. Random cross-touchstone negatives to balance class distribution if needed
    n_pos = sum(y_rows)
    n_neg = len(y_rows) - n_pos
    rng = np.random.default_rng(42)
    ts_ids = [t for t, m in ts_members.items() if m]
    if len(ts_ids) >= 2 and n_neg < n_pos:
        needed = n_pos - n_neg
        attempts = 0
        while needed > 0 and attempts < needed * 10:
            attempts += 1
            t1, t2 = rng.choice(ts_ids, size=2, replace=False)
            b1 = ts_members[t1][int(rng.integers(0, len(ts_members[t1])))]
            b2 = ts_members[t2][int(rng.integers(0, len(ts_members[t2])))]
            a_id, b_id = sorted((b1, b2))
            if (a_id, b_id) in seen_pairs:
                continue
            seen_pairs.add((a_id, b_id))
            X_rows.append(
                extract_pair_features(bits_map[a_id], bits_map[b_id], vecs_map.get(a_id), vecs_map.get(b_id))
            )
            y_rows.append(0)
            needed -= 1

    if sum(y_rows) < 10 or (len(y_rows) - sum(y_rows)) < 10:
        return {"trained": False, "reason": "Not enough labeled pairs yet (need >=10 pos and >=10 neg)"}

    X = np.array(X_rows, dtype=np.float64)
    y = np.array(y_rows, dtype=np.int32)

    scaler = StandardScaler()
    X_scaled = scaler.fit_transform(X)

    clf = LogisticRegression(C=1.0, class_weight="balanced", max_iter=500, random_state=42)
    cv = StratifiedKFold(n_splits=5, shuffle=True, random_state=42)
    cv_aucs = cross_val_score(clf, X_scaled, y, cv=cv, scoring="roc_auc")
    clf.fit(X_scaled, y)

    # Compare against raw cosine AUC on the exact same pairs
    cosine_auc = float(roc_auc_score(y, X[:, 0]))
    cal_auc = float(np.mean(cv_aucs))

    model_blob = {
        "trained": True,
        "trained_at": int(time.time() * 1000),
        "feature_names": FEATURE_NAMES,
        "coef": clf.coef_[0].tolist(),
        "intercept": float(clf.intercept_[0]),
        "scaler_mean": scaler.mean_.tolist(),
        "scaler_scale": scaler.scale_.tolist(),
        "n_positives": int(sum(y_rows)),
        "n_negatives": int(len(y_rows) - sum(y_rows)),
        "n_hard_negatives": hard_neg_count,
        "cv_roc_auc": round(cal_auc, 4),
        "raw_cosine_auc": round(cosine_auc, 4),
        "auc_gain": round(cal_auc - cosine_auc, 4),
    }

    conn.execute(
        "INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('match_calibrator_v1', ?)",
        (json.dumps(model_blob),),
    )
    conn.commit()
    return model_blob


def load_calibrator(conn: sqlite3.Connection) -> dict[str, Any] | None:
    row = conn.execute("SELECT value_json FROM metadata WHERE key = 'match_calibrator_v1'").fetchone()
    if not row:
        return None
    data = json.loads(row["value_json"])
    return data if data.get("trained") else None


def score_pair_calibrated(model_blob: dict[str, Any], features: list[float]) -> float:
    """Zero-dependency sigmoid inference (<0.01ms per pair)."""
    x = np.array(features, dtype=np.float64)
    mean = np.array(model_blob["scaler_mean"], dtype=np.float64)
    scale = np.array(model_blob["scaler_scale"], dtype=np.float64)
    coef = np.array(model_blob["coef"], dtype=np.float64)
    z = float(np.dot((x - mean) / np.where(scale == 0, 1.0, scale), coef) + model_blob["intercept"])
    z = max(-30.0, min(30.0, z))
    return float(1.0 / (1.0 + np.exp(-z)))


def compute_touchstone_medoids(conn: sqlite3.Connection, max_medoids: int = 3) -> dict[str, list[str]]:
    """
    Compute up to 3 representative medoid bit IDs per confirmed touchstone:
      1. Most central member (highest average cosine to peers)
      2. Earliest performance (captures original phrasing)
      3. Latest performance (captures evolved 2026 phrasing)
    """
    vecs_map: dict[str, np.ndarray] = {}
    try:
        for r in conn.execute("SELECT bit_id, embedding FROM bits_vec").fetchall():
            v = _unpack_vec(r["embedding"])
            if v is not None:
                vecs_map[r["bit_id"]] = v
    except sqlite3.OperationalError:
        return {}

    ts_rows = conn.execute(
        """
        SELECT tb.touchstone_id, tb.bit_id, b.timestamp
        FROM touchstone_bits tb
        JOIN touchstones t ON t.id = tb.touchstone_id
        JOIN bits b ON b.id = tb.bit_id
        WHERE t.category = 'confirmed'
        ORDER BY b.timestamp ASC
        """
    ).fetchall()

    grouped: dict[str, list[str]] = {}
    for r in ts_rows:
        if r["bit_id"] in vecs_map:
            grouped.setdefault(r["touchstone_id"], []).append(r["bit_id"])

    medoids: dict[str, list[str]] = {}
    for tid, bids in grouped.items():
        if len(bids) <= max_medoids:
            medoids[tid] = bids
            continue
        mat = np.stack([vecs_map[b] for b in bids])
        sim = mat @ mat.T
        central_idx = int(np.argmax(sim.mean(axis=1)))
        picked = []
        for idx in (central_idx, 0, len(bids) - 1):
            bid = bids[idx]
            if bid not in picked:
                picked.append(bid)
        medoids[tid] = picked[:max_medoids]

    conn.execute(
        "INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('touchstone_medoids_v1', ?)",
        (json.dumps(medoids),),
    )
    conn.commit()
    return medoids
