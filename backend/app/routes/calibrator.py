"""Active-learning match calibrator: status, training, and culling weak matches.
"""

from __future__ import annotations

import json
import time

from fastapi import APIRouter
from pydantic import BaseModel

from app.db.connection import get_conn
from app.services import vault_events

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
    threshold: float = 0.45
    matches: list[dict] | None = None  # ignored: the server's matches are scored (kept for old clients)


@router.post("/matches/cull-weak")
def v2_cull_weak_matches(req: CullWeakMatchesRequest) -> dict:
    """Delete matches the calibrator scores below `threshold`, through the vault model (change
    feed → every tab). Trains the calibrator first if there is none."""
    from app.ml.calibrator import (
        _unpack_vec,
        extract_pair_features,
        load_calibrator,
        score_pair_calibrated,
        train_calibrator,
    )
    from app.services.vault_model import ChangeLog, _record_changes

    with get_conn() as conn:
        cal = load_calibrator(conn)
        if not cal:
            cal = train_calibrator(conn)
        if not cal or not cal.get("trained"):
            return {"ok": False, "removedCount": 0, "reason": "Calibrator not trained"}
        bits = {r["id"]: dict(r) for r in conn.execute("SELECT id, title, full_text, source_file FROM bits")}
        vecs = {r["bit_id"]: _unpack_vec(r["embedding"]) for r in conn.execute("SELECT bit_id, embedding FROM bits_vec")}
        weak = []
        total = 0
        for r in conn.execute("SELECT id, source_id, target_id FROM matches"):
            total += 1
            a, b = bits.get(r["source_id"]), bits.get(r["target_id"])
            if a and b and score_pair_calibrated(
                cal, extract_pair_features(a, b, vecs.get(r["source_id"]), vecs.get(r["target_id"]))
            ) < req.threshold:
                weak.append(r["id"])
        change = ChangeLog()
        for mid in weak:
            if conn.execute("DELETE FROM matches WHERE id = ?", (mid,)).rowcount:
                change.rm("matches", mid)
        revision = _record_changes(conn, change, int(time.time() * 1000))
    if len(change):
        vault_events.publish({"revision": revision})
    return {"ok": True, "removedCount": len(weak), "keptCount": total - len(weak), "threshold": req.threshold}
