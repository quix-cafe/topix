"""Active-learning match calibrator: status, training, and culling weak matches.
"""

from __future__ import annotations

import json

from fastapi import APIRouter
from pydantic import BaseModel

from app.db.connection import get_conn

router = APIRouter(tags=["calibrator"])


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


# ─── 8. Cull Weak / False-Positive Bridge Matches via Calibrator ─────────────


class CullWeakMatchesRequest(BaseModel):
    matches: list[dict]
    threshold: float = 0.45


@router.post("/matches/cull-weak")
async def v2_cull_weak_matches(req: CullWeakMatchesRequest) -> dict:
    """Filter out weak/false-positive bridge matches using the trained active-learning calibrator."""
    from app.ml.calibrator import (
        _unpack_vec,
        extract_pair_features,
        load_calibrator,
        score_pair_calibrated,
        train_calibrator,
    )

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
