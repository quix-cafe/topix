"""Text-based touchstone maintenance (no LLM): prune weak bits, recalculate match scores.

Ports of src/engine/touchstoneDetector.js (pruneWeakBits, rebuildMatchInfo) and the
useCommunion handlers that drive them (prune one / mass prune / recalc all / recalc one bit's
connections), with JS semantics (tests/test_maintenance.py checks them against the JS).
Results are written through the vault model in one transaction.

Difference: when pruning leaves a non-manual touchstone with < 2 bits it is deleted (the
browser crashed on that case).
"""

from __future__ import annotations

import math
import time

from app.db.connection import get_conn
from app.services import activity, vault_events
from app.services.hunt import _overlap, _word_bag, recalc_match_scores
from app.services.vault_model import (
    CATEGORIES,
    ChangeLog,
    _delete_touchstone,
    _ids,
    _record_changes,
    _upsert_match,
    _upsert_touchstone,
    read_vault,
)

MIN_EDGE_SCORE = 50
SIM_FLOOR = 0.08


def _pct(m: dict) -> float:
    return m.get("matchPercentage") or (m.get("confidence") or 0) * 100


def edge_score(m: dict) -> float:
    return _pct(m) * {"same_bit": 1.0, "evolved": 0.8}.get(m.get("relationship"), 0)


def _js_round(x: float) -> int:
    return math.floor(x + 0.5)


def _js_sum(values) -> float:
    """Left-to-right float addition like JS reduce (Python ≥ 3.12 sum() compensates rounding)."""
    total = 0
    for v in values:
        total += v
    return total


def prune_weak_bits(ts: dict, matches: list[dict], bits_by_id: dict[str, dict]) -> tuple[dict | None, list[str]]:
    """→ (pruned touchstone, or None when it dissolves; removed bit ids)."""
    bit_ids = list(dict.fromkeys(ts.get("bitIds") or []))
    in_ts = set(bit_ids)
    if len(bit_ids) <= 2:
        return ts, []
    core = list(dict.fromkeys(ts.get("coreBitIds") or []))
    if len(core) >= 2:
        anchors = core
    else:
        best, best_score = None, 0
        for m in matches:
            if m.get("sourceId") not in in_ts or m.get("targetId") not in in_ts:
                continue
            sc = edge_score(m)
            if sc > best_score:
                best_score, best = sc, [m["sourceId"], m["targetId"]]
        anchors = best or bit_ids[:2]
    anchor_set = set(anchors)
    anchor_bags = [_word_bag(bits_by_id[i]["fullText"]) for i in anchors if bits_by_id.get(i, {}).get("fullText")]
    if ts.get("idealText"):
        anchor_bags.insert(0, _word_bag(ts["idealText"]))
    reason_kw: set[str] = set()
    for r in ts.get("userReasons") or []:
        reason_kw |= _word_bag(r)
    if not anchor_bags:
        return ts, []

    with_text = [(i, _word_bag((bits_by_id.get(i) or {}).get("fullText") or "")) for i in bit_ids]
    with_text = [(i, b) for i, b in with_text if b]
    sims = sorted(_overlap(with_text[a][1], with_text[b][1]) for a in range(len(with_text)) for b in range(a + 1, len(with_text)))
    median = sims[len(sims) // 2] if sims else 0
    threshold = max(SIM_FLOOR, median * 0.6)

    neighbors = {i: 0 for i in bit_ids}
    for m in matches:
        if m.get("sourceId") not in in_ts or m.get("targetId") not in in_ts or edge_score(m) < MIN_EDGE_SCORE:
            continue
        neighbors[m["sourceId"]] = neighbors.get(m["sourceId"], 0) + 1
        neighbors[m["targetId"]] = neighbors.get(m["targetId"], 0) + 1

    removed = []
    for i in bit_ids:
        inst = next((x for x in ts.get("instances") or [] if x.get("bitId") == i), None)
        if inst and inst.get("communionStatus") in ("sainted", "blessed"):
            continue
        if i in anchor_set:
            continue
        text = (bits_by_id.get(i) or {}).get("fullText")
        bag = _word_bag(text) if text else set()
        best_anchor = 0.0
        for ab in anchor_bags:
            s = _overlap(bag, ab)
            if s > best_anchor:
                best_anchor = s
        reason_score = (sum(1 for k in reason_kw if k in bag) / len(reason_kw)) if reason_kw else 0
        others = [b for j, b in with_text if j != i]
        avg = _js_sum(_overlap(bag, b) for b in others) / len(others) if others else 0
        if reason_score >= 0.4:
            continue
        if not bag or (neighbors.get(i, 0) == 0 and best_anchor < threshold * 1.5) or (best_anchor < threshold and avg < threshold):
            removed.append(i)
    if not removed:
        return ts, []
    gone = set(removed)
    kept_ids = [i for i in ts.get("bitIds") or [] if i not in gone]
    kept_inst = [x for x in ts.get("instances") or [] if x.get("bitId") not in gone]
    if len(kept_ids) < 2 and not ts.get("manual"):
        return None, removed
    return {**ts, "bitIds": kept_ids, "coreBitIds": [i for i in ts.get("coreBitIds") or [] if i not in gone],
            "instances": kept_inst, "frequency": len(kept_ids),
            "sourceCount": len({x.get("sourceFile") for x in kept_inst}),
            "removedBitIds": list(dict.fromkeys([*(ts.get("removedBitIds") or []), *removed]))}, removed


def rebuild_match_info(ts: dict, matches: list[dict]) -> dict:
    ids = set(ts.get("bitIds") or [])
    rel = [m for m in matches if m.get("sourceId") in ids and m.get("targetId") in ids]
    instances = []
    for inst in ts.get("instances") or []:
        best_mp, best_rel = 0, inst.get("relationship")
        for m in rel:
            if inst.get("bitId") not in (m.get("sourceId"), m.get("targetId")):
                continue
            p = _pct(m)
            if p > (best_mp or 0):
                best_mp, best_rel = p, m.get("relationship")
        pct = best_mp or inst.get("matchPercentage") or 0
        out = {**inst, "matchPercentage": pct, "confidence": pct / 100}
        r = best_rel or inst.get("relationship")
        if r is None and "relationship" not in inst:
            out.pop("relationship", None)
        else:
            out["relationship"] = r
        instances.append(out)
    n = len(rel)
    info = {**(ts.get("matchInfo") or {}),
            "totalMatches": n,
            "sameBitCount": sum(1 for m in rel if m.get("relationship") == "same_bit"),
            "evolvedCount": sum(1 for m in rel if m.get("relationship") == "evolved"),
            "relatedCount": sum(1 for m in rel if m.get("relationship") == "related"),
            "callbackCount": sum(1 for m in rel if m.get("relationship") == "callback"),
            "avgConfidence": (_js_sum(m.get("confidence") or 0 for m in rel) / n) if n else 0,
            "avgMatchPercentage": _js_round(_js_sum(_pct(m) for m in rel) / n) if n else 0,
            "reasons": [m["reason"] for m in rel if m.get("reason")]}
    return {**ts, "instances": instances, "matchInfo": info}


def recalc_with_stats(matches: list[dict], bits_by_id: dict[str, dict]) -> tuple[list[dict], dict]:
    """recalc_match_scores + the JS stats (capped = changed, downgraded, removed, unchanged)."""
    out = recalc_match_scores(matches, {i: b.get("fullText") for i, b in bits_by_id.items()})
    by_id = {m["id"]: m for m in matches}
    changed = sum(1 for m in out if m is not by_id.get(m["id"]))
    downgraded = sum(1 for m in out if m.get("_priorRelationship") == "same_bit" and m.get("relationship") == "evolved"
                     and m is not by_id.get(m["id"]))
    return out, {"capped": changed, "downgraded": downgraded, "removed": len(matches) - len(out),
                 "unchanged": len(out) - changed}


# ─── commands ───────────────────────────────────────────────────────────────────

def _load(conn):
    v = read_vault(conn)
    return v, {b["id"]: b for b in v["topics"]}


def _write(conn, before_matches: list[dict], after_matches: list[dict], before_ts: dict, after_ts: dict) -> tuple[int, int]:
    now = int(time.time() * 1000)
    change = ChangeLog()
    bit_ids = _ids(conn, "bits")
    old = {m["id"]: m for m in before_matches}
    new = {m["id"]: m for m in after_matches}
    for mid in old.keys() - new.keys():
        if conn.execute("DELETE FROM matches WHERE id = ?", (mid,)).rowcount:
            change.rm("matches", mid)
    for mid, m in new.items():
        if old.get(mid) != m:
            _upsert_match(conn, m, now, change, bit_ids)
    old_ts = {t["id"]: (c, t) for c in CATEGORIES for t in before_ts.get(c) or []}
    new_ts = {t["id"]: (c, t) for c in CATEGORIES for t in after_ts.get(c) or []}
    for tid in old_ts.keys() - new_ts.keys():
        _delete_touchstone(conn, tid, change)
    for tid, (c, t) in new_ts.items():
        if old_ts.get(tid) != (c, t):
            _upsert_touchstone(conn, t, c, now, change, bit_ids)
    revision = _record_changes(conn, change, now)
    if len(change):
        vault_events.publish({"revision": revision})
    return revision, len(change)


def compute_prune(v: dict, bits: dict[str, dict], touchstone_id: str | None = None):
    """→ (new matches, new grouped touchstones, stats). Pure: nothing is written."""
    before_ts, matches = v["touchstones"], v["matches"]
    after = {c: list(before_ts.get(c) or []) for c in CATEGORIES}
    after["_unlinkedPairs"] = before_ts.get("_unlinkedPairs")
    stats = {"capped": 0, "downgraded": 0, "removed": 0, "removedBits": 0, "prunedTouchstones": 0}
    for cat in CATEGORIES:
        out = []
        if cat == "rejected":  # a rejection is a memory, not a group to prune
            continue
        for ts in after[cat]:
            if touchstone_id and ts["id"] != touchstone_id:
                out.append(ts)
                continue
            ids = set(ts.get("bitIds") or [])
            inside = [m for m in matches if m["sourceId"] in ids and m["targetId"] in ids]
            outside = [m for m in matches if not (m["sourceId"] in ids and m["targetId"] in ids)]
            recalced, st = recalc_with_stats(inside, bits)
            for k in ("capped", "downgraded", "removed"):
                stats[k] += st[k]
            matches = outside + recalced
            pruned, removed = prune_weak_bits(rebuild_match_info(ts, recalced), matches, bits)
            if removed:
                stats["removedBits"] += len(removed)
                stats["prunedTouchstones"] += 1
            if pruned is None:
                continue
            keep = set(pruned.get("bitIds") or [])
            out.append(rebuild_match_info(pruned, [m for m in matches if m["sourceId"] in keep and m["targetId"] in keep]))
        after[cat] = out
    return matches, after, stats


def drop_damned(touchstones: dict, touchstone_id: str | None, titles: dict[str, str]) -> tuple[dict, list[dict]]:
    """Remove performances graded damned (by Score Fits, Commune, Autofix or an external model) —
    never core or sainted ones. → (new grouped touchstones, [{touchstone, bitId, title}])."""
    out = {c: [] for c in CATEGORIES}
    out["_unlinkedPairs"] = touchstones.get("_unlinkedPairs")
    removed: list[dict] = []
    for cat in CATEGORIES:
        for ts in touchstones.get(cat) or []:
            if (touchstone_id and ts["id"] != touchstone_id) or cat == "rejected":
                out[cat].append(ts)
                continue
            core = set(ts.get("coreBitIds") or [])
            gone = [i["bitId"] for i in ts.get("instances") or [] if i.get("communionStatus") == "damned" and i["bitId"] not in core]
            if not gone:
                out[cat].append(ts)
                continue
            removed += [{"touchstone": ts.get("name"), "bitId": b, "title": titles.get(b, b)} for b in gone]
            g = set(gone)
            inst = [i for i in ts.get("instances") or [] if i["bitId"] not in g]
            if not inst and not ts.get("manual"):
                continue
            out[cat].append({**ts, "instances": inst, "bitIds": [b for b in ts.get("bitIds") or [] if b not in g],
                             "removedBitIds": list(dict.fromkeys([*(ts.get("removedBitIds") or []), *gone])),
                             "frequency": len(inst), "sourceCount": len({i.get("sourceFile") for i in inst})})
    return out, removed


def prune(touchstone_id: str | None = None) -> dict:
    """One touchstone (or all): remove damned performances, cap the internal match scores by text
    overlap, rebuild match info, prune bits the text doesn't support. "Why matched" reasons are
    kept (the text pass would otherwise replace them with raw pair reasons)."""
    with get_conn() as conn:
        v, bits = _load(conn)
        titles = {b["id"]: b.get("title") or b["id"] for b in v["topics"]}
        undamned, damned = drop_damned(v["touchstones"], touchstone_id, titles)
        matches, after, st = compute_prune({**v, "touchstones": undamned}, bits, touchstone_id)
        before_reasons = {t["id"]: (t.get("matchInfo") or {}).get("reasons") for c in CATEGORIES for t in v["touchstones"].get(c) or []}
        for c in CATEGORIES:
            after[c] = [{**t, "matchInfo": {**(t.get("matchInfo") or {}), "reasons": before_reasons[t["id"]]}}
                        if before_reasons.get(t["id"]) else t for t in after[c]]
        text_removed = []
        for c in CATEGORIES:
            new_ids = {t["id"]: set(t.get("bitIds") or []) for t in after[c]}
            for t in undamned.get(c) or []:
                if t["id"] in new_ids:
                    text_removed += [{"touchstone": t.get("name"), "bitId": b, "title": titles.get(b, b)}
                                     for b in t.get("bitIds") or [] if b not in new_ids[t["id"]]]
        revision, changed = _write(conn, v["matches"], matches, v["touchstones"], after)
    st = {**st, "damnedRemoved": len(damned), "removedBits": st["removedBits"] + len(damned)}
    activity.emit("prune", f"Prune{' (one touchstone)' if touchstone_id else ''}: {len(damned)} damned removed, "
                  f"{len(text_removed)} removed by text check, {st['capped']} scores capped",
                  damned=damned[:200], text_removed=text_removed[:200])
    if touchstone_id:
        name = next((t.get("name") for c in CATEGORIES for t in v["touchstones"].get(c) or [] if t["id"] == touchstone_id), touchstone_id)
        bits_msg = []
        if damned:
            bits_msg.append(f"removed {len(damned)} damned")
        if text_removed:
            bits_msg.append(f"{len(text_removed)} the text doesn't support")
        parts = [f"{st['capped']} scores capped"] if st["capped"] else []
        parts += [f"{st['downgraded']} downgraded"] if st["downgraded"] else []
        parts += [f"{st['removed']} matches removed"] if st["removed"] else []
        status = f'"{name}": {", ".join(bits_msg) if bits_msg else "no bits pruned"}' + (f", {', '.join(parts)}" if parts else "") + "."
    elif not st["removedBits"] and not st["capped"]:
        status = "All touchstones well-connected — nothing to prune or recalc."
    else:
        status = (f"Mass prune: {len(damned)} damned performances removed, {st['prunedTouchstones']} touchstone(s) pruned by "
                  f"text ({st['removedBits'] - len(damned)} bits), {st['capped']} match scores recalculated.")
    return {**st, "changed": changed, "revision": revision, "status": status,
            "prunedBits": damned + text_removed}


def compute_recalc(v: dict, bits: dict[str, dict], bit_id: str | None = None):
    """→ (new matches, new grouped touchstones, stats, number of connections recalculated)."""
    matches = v["matches"]
    if bit_id:
        mine = [m for m in matches if bit_id in (m["sourceId"], m["targetId"])]
        others = [m for m in matches if bit_id not in (m["sourceId"], m["targetId"])]
        updated, stats = recalc_with_stats(mine, bits)
        new_matches = others + updated
        touched = lambda t: bit_id in (t.get("bitIds") or [])  # noqa: E731
        n = len(mine)
    else:
        new_matches, stats = recalc_with_stats(matches, bits)
        touched = lambda t: True  # noqa: E731
        n = len(matches)
    after = {c: [rebuild_match_info(t, new_matches) if touched(t) else t for t in v["touchstones"].get(c) or []]
             for c in CATEGORIES}
    after["_unlinkedPairs"] = v["touchstones"].get("_unlinkedPairs")
    return new_matches, after, stats, n


def recalc(bit_id: str | None = None) -> dict:
    """Cap match scores by text overlap (all matches, or one bit's) and rebuild the match info
    of every touchstone (or those containing the bit)."""
    with get_conn() as conn:
        v, bits = _load(conn)
        if bit_id and not any(bit_id in (m["sourceId"], m["targetId"]) for m in v["matches"]):
            return {"status": "No connections to recalculate.", "changed": 0}
        if not v["matches"]:
            return {"status": "No matches to recalculate.", "changed": 0}
        new_matches, after, stats, n = compute_recalc(v, bits, bit_id)
        revision, changed = _write(conn, v["matches"], new_matches, v["touchstones"], after)
    parts = [f"{stats[k]} {k}" for k in ("capped", "downgraded", "removed", "unchanged") if stats[k]]
    head = f"Recalculated {n} connections" if bit_id else "Recalculated match scores"
    return {**stats, "changed": changed, "revision": revision, "status": f"{head}: {', '.join(parts)}."}
