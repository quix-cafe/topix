"""Touchstone detection, server-side: Leiden clustering → assembly with the existing
touchstones → flow relations → auto-naming.

`assemble_and_merge` and `auto_relate` are ports of src/engine/touchstoneAssembler.js and
src/engine/flowRelations.js with JavaScript object semantics kept (a key that is
`undefined` in JS is simply absent here; truthiness follows JS), so the result is identical
to what the browser computed — tests/test_touchstone_detection.py checks that against the
JS originals.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import time
import uuid
from collections import defaultdict

import igraph as ig
import leidenalg

from app.config import settings
from app.db.connection import get_conn
from app.ml.clustering import edge_score
from app.ml.llm import ollama_client
from app.services import vault_events
from app.services.vault_model import (
    CATEGORIES,
    ChangeLog,
    _ids,
    _put_meta,
    _read_touchstones,
    _record_changes,
    _upsert_touchstone,
    read_vault,
)


def leiden_detect(bits: list[dict], matches: list[dict], min_frequency: int = 2,
                  resolution: float | None = None, min_edge_score: float | None = None) -> dict:
    """Leiden communities over same_bit/evolved edges → {confirmed: [], possible: [...], rejected: []}
    in the shape the assembler expects (fresh ids every run)."""
    res = resolution if resolution is not None else settings.leiden_resolution
    min_score = min_edge_score if min_edge_score is not None else settings.leiden_min_edge_score

    bits = bits or []
    if len(bits) < min_frequency:
        return {"confirmed": [], "possible": [], "rejected": []}

    bit_by_id = {b["id"]: b for b in bits if b.get("id")}
    bit_ids = list(bit_by_id.keys())
    id_to_idx = {bid: i for i, bid in enumerate(bit_ids)}

    edge_weights: dict[tuple[int, int], float] = {}
    edge_meta: dict[tuple[str, str], dict] = {}

    for m in matches or []:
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
            if len(sub_c) >= min_frequency:
                mapped = [indices[local_i] for local_i in sub_c]
                _split_if_oversized(mapped, cur_res * 2.0, depth + 1)

    for cluster_indices in partition:
        if len(cluster_indices) < min_frequency:
            continue
        _split_if_oversized(list(cluster_indices), res, 0)

    now_ms = int(time.time() * 1000)
    possible: list[dict] = []

    for cluster_indices in refined_clusters:
        if len(cluster_indices) < min_frequency:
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




# ─── JS semantics helpers ───────────────────────────────────────────────────────

_UNDEF = object()  # a JS `undefined` value: the key is left out of the object


def _truthy(v) -> bool:
    """JavaScript truthiness ({} and [] are truthy; 0, "", None, False, undefined are not)."""
    if v is _UNDEF or v is None or v is False:
        return False
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v != 0 and v == v
    if isinstance(v, str):
        return v != ""
    return True


def _or(a, b):
    """JS `a || b`."""
    return a if _truthy(a) else b


def _obj(*parts: dict, **fields) -> dict:
    """JS `{...parts, field: value}` where an undefined value drops the key."""
    out: dict = {}
    for p in parts:
        out.update(p)
    for k, v in fields.items():
        if v is _UNDEF:
            out.pop(k, None)
        else:
            out[k] = v
    return out


def _g(d: dict, k: str):
    return d.get(k, _UNDEF) if isinstance(d, dict) else _UNDEF


def _key(ts: dict) -> str:
    return ",".join(sorted(ts["bitIds"]))


def _mp(m: dict) -> float:
    """JS `m.matchPercentage || (m.confidence || 0) * 100`."""
    return _or(m.get("matchPercentage"), (_or(m.get("confidence"), 0)) * 100)


# ─── assembly (= touchstoneAssembler.assembleAndMergeTouchstones) ───────────────

def _has_absorption_evidence(bit_id: str, existing: set[str], matches: list[dict]) -> bool:
    """1 same_bit/evolved edge at 90 %+, or 2+ at 85 %+, to an existing member."""
    count85 = 0
    for m in matches:
        is_src = m.get("sourceId") == bit_id and m.get("targetId") in existing
        is_tgt = m.get("targetId") == bit_id and m.get("sourceId") in existing
        if not is_src and not is_tgt:
            continue
        if m.get("relationship") not in ("same_bit", "evolved"):
            continue
        mp = _mp(m)
        if mp >= 90:
            return True
        if mp >= 85:
            count85 += 1
        if count85 >= 2:
            return True
    return False


def _new_instances(existing: dict, new_ids: list[str], existing_set: set[str], bits_by_id: dict, matches: list[dict]) -> list[dict]:
    out = []
    base = len(existing["instances"])
    for n, bid in enumerate(new_ids):
        bit = bits_by_id.get(bid)
        if not bit:
            continue
        edge = next((m for m in matches
                     if ((m.get("sourceId") == bid and m.get("targetId") in existing_set)
                         or (m.get("targetId") == bid and m.get("sourceId") in existing_set))
                     and m.get("relationship") in ("same_bit", "evolved")), None)
        out.append(_obj(
            bitId=bid, sourceFile=_g(bit, "sourceFile"), title=_g(bit, "title"),
            instanceNumber=base + n + 1,
            confidence=(_or(edge.get("matchPercentage"), (edge.get("confidence") or 0) * 100) / 100) if edge else 0.85,
            relationship=_or(edge.get("relationship") if edge else _UNDEF, "evolved"),
        ))
    return out


def find_cached_name(cache: dict[str, str], bit_ids: list[str]):
    """Exact bit-set name, else the cached name sharing the most bits (≥ 50 % overlap)."""
    exact = ",".join(sorted(bit_ids))
    if exact in cache:
        return cache[exact]
    ids = set(bit_ids)
    best, best_overlap = None, 0
    for key, name in cache.items():
        cached = key.split(",")
        overlap = sum(1 for i in cached if i in ids)
        if overlap / max(len(ids), len(cached)) >= 0.5 and overlap > best_overlap:
            best_overlap, best = overlap, name
    return best


def assemble_and_merge(detected: dict, prev: dict, topics: list[dict], matches: list[dict],
                       name_cache: dict[str, str]) -> dict:
    prev = prev or {}
    bits_by_id: dict[str, dict] = {}
    for b in topics:
        bits_by_id.setdefault(b["id"], b)
    det = detected.get("possible") or []
    confirmed_keys = {_key(ts): ts for ts in prev.get("confirmed") or []}
    rejected = [with_rejection_memory(r, bits_by_id) for r in prev.get("rejected") or []]
    rejected_sets = [s for s in (resolve_rejection(r, topics) for r in rejected) if s]

    def subset_of_rejected(dts: dict) -> bool:
        """A group you rejected, found again — even when its bits were re-parsed (new ids)."""
        dset = set(dts["bitIds"])
        for ids in rejected_sets:
            need = len(ids) if len(ids) < 3 else max(2, math.ceil(0.6 * len(ids)))
            if len(ids & dset) >= need:
                return True
        return False

    all_existing = [*(prev.get("confirmed") or []), *(prev.get("possible") or [])]
    global_removed: dict[str, list[str]] = {}
    for ts in all_existing:
        for rid in ts.get("removedBitIds") or []:
            lst = global_removed.setdefault(rid, [])
            if ts["id"] not in lst:
                lst.append(ts["id"])

    def removed_from_overlapping(bit_id: str, detected_ids: list[str]) -> bool:
        for tsid in global_removed.get(bit_id, []):
            ts = next((t for t in all_existing if t["id"] == tsid), None)
            if ts and any(i in detected_ids for i in ts["bitIds"]):
                return True
        return False

    def find_overlapping(dts: dict, existing_list: list[dict]):
        dset = set(dts["bitIds"])
        best, best_overlap = None, 0
        for ex in existing_list:
            overlap = sum(1 for i in ex["bitIds"] if i in dset)
            ratio = overlap / max(1, min(len(dset), len(ex["bitIds"])))
            if ratio >= 0.5 and overlap > best_overlap:
                unique = sum(1 for i in dts["bitIds"] if i not in ex["bitIds"])
                if unique > overlap:
                    continue
                best_overlap, best = overlap, ex
        return best

    def apply_names(lst: list[dict]) -> list[dict]:
        out = []
        for ts in lst:
            cached = find_cached_name(name_cache, ts["bitIds"])
            out.append({**ts, "name": cached} if _truthy(cached) else ts)
        return out

    absorbed_keys: set[str] = set()
    confirmed_absorptions: dict[str, list[str]] = {}
    all_confirmed = prev.get("confirmed") or []
    all_possible = [ts for ts in prev.get("possible") or [] if len(ts.get("bitIds") or []) <= 40]

    for dts in det:
        key = _key(dts)
        if key in confirmed_keys or subset_of_rejected(dts):
            absorbed_keys.add(key)
            continue
        overlapping = find_overlapping(dts, all_confirmed)
        if overlapping:
            absorbed_keys.add(key)
            removed = set(overlapping.get("removedBitIds") or [])
            new_ids = [i for i in dts["bitIds"] if i not in overlapping["bitIds"] and i not in removed]
            if new_ids:
                acc = confirmed_absorptions.setdefault(overlapping["id"], [])
                for i in new_ids:
                    if i not in acc:
                        acc.append(i)
            continue
        if find_overlapping(dts, all_possible):
            absorbed_keys.add(key)

    existing_possible_by_key = {_key(ts): ts for ts in prev.get("possible") or []}
    candidates = [ts for ts in det
                  if _key(ts) not in absorbed_keys and _key(ts) not in confirmed_keys
                  and not subset_of_rejected(ts) and not find_overlapping(ts, all_possible)]
    new_possible = []
    for ts in apply_names(candidates):
        kept = [i for i in ts["bitIds"] if not removed_from_overlapping(i, ts["bitIds"])]
        kept_inst = [i for i in ts["instances"] if i["bitId"] in kept]
        existing = existing_possible_by_key.get(_key(ts))
        if not existing:
            if len(kept) < 2:
                continue
            new_possible.append({**ts, "bitIds": kept, "instances": kept_inst, "frequency": len(kept)})
            continue
        removed = set(existing.get("removedBitIds") or [])
        ids = [i for i in kept if i not in removed]
        inst = [i for i in kept_inst if i["bitId"] not in removed]
        out = _obj(ts, bitIds=ids, instances=inst, frequency=len(ids),
                   name=_g(existing, "name") if (_truthy(_g(existing, "manualName")) or _truthy(_g(existing, "autoNamed"))) else _g(ts, "name"),
                   manualName=_g(existing, "manualName"), autoNamed=_g(existing, "autoNamed"),
                   lastNamedBitCount=_g(existing, "lastNamedBitCount"),
                   matchInfo=_or(_g(existing, "matchInfo"), _g(ts, "matchInfo")),
                   corrections=_g(existing, "corrections"), userReasons=_g(existing, "userReasons"),
                   rejectedReasons=_g(existing, "rejectedReasons"), removedBitIds=_g(existing, "removedBitIds"))
        if len(out["bitIds"]) >= 2:
            new_possible.append(out)

    det_by_key: dict[str, dict] = {}
    for dts in det:
        det_by_key.setdefault(_key(dts), dts)

    updated_confirmed = []
    for existing in prev.get("confirmed") or []:
        fresh = det_by_key.get(_key(existing))
        absorbed = confirmed_absorptions.get(existing["id"])
        updated = existing
        if absorbed:
            ex_set = set(existing["bitIds"])
            removed = set(existing.get("removedBitIds") or [])
            new_ids = [i for i in absorbed if i not in ex_set and i not in removed
                       and _has_absorption_evidence(i, ex_set, matches)]
            if new_ids:
                new_inst = _new_instances(existing, new_ids, ex_set, bits_by_id, matches)
                updated = {**existing, "bitIds": [*existing["bitIds"], *new_ids],
                           "instances": [*existing["instances"], *new_inst],
                           "frequency": len(existing["instances"]) + len(new_inst)}
        if fresh:
            cached = find_cached_name(name_cache, updated["bitIds"])
            removed = set(updated.get("removedBitIds") or [])
            fresh_ids = [i for i in fresh["bitIds"] if i not in removed] if removed else fresh["bitIds"]
            updated = _obj(fresh, updated,
                           bitIds=list(dict.fromkeys([*updated["bitIds"], *fresh_ids])),
                           instances=_g(updated, "instances"), category="confirmed",
                           name=_g(updated, "name") if _truthy(_g(updated, "manualName")) else _or(cached, _g(updated, "name")),
                           manualName=_g(updated, "manualName"), corrections=_g(updated, "corrections"),
                           userReasons=_g(updated, "userReasons"), rejectedReasons=_g(updated, "rejectedReasons"),
                           removedBitIds=_g(updated, "removedBitIds"))
        updated_confirmed.append(updated)

    updated_possible = []
    for existing in prev.get("possible") or []:
        ex_set = set(existing["bitIds"])
        ek = _key(existing)
        overlapping = next((d for d in det if _key(d) != ek and
                            sum(1 for i in d["bitIds"] if i in ex_set) / max(1, min(len(ex_set), len(d["bitIds"]))) >= 0.5), None)
        if not overlapping:
            updated_possible.append(existing)
            continue
        removed = set(existing.get("removedBitIds") or [])
        new_ids = [i for i in overlapping["bitIds"] if i not in ex_set and i not in removed
                   and _has_absorption_evidence(i, ex_set, matches)]
        if not new_ids:
            updated_possible.append(existing)
            continue
        new_inst = _new_instances(existing, new_ids, ex_set, bits_by_id, matches)
        updated_possible.append(_obj(existing, bitIds=[*existing["bitIds"], *new_ids],
                                     instances=[*existing["instances"], *new_inst],
                                     frequency=len(existing["instances"]) + len(new_inst),
                                     autoNamed=_g(existing, "autoNamed"),
                                     lastNamedBitCount=_g(existing, "lastNamedBitCount")))

    return {"confirmed": updated_confirmed, "possible": [*updated_possible, *new_possible],
            "rejected": rejected}


# ─── flow relations (= flowRelations.autoRelateTouchstones) ─────────────────────

MIN_ADJACENCY = 3


def touchstone_adjacency(topics: list[dict], touchstones: dict) -> dict[str, int]:
    bit_to_ts: dict[str, str] = {}
    for ts in [*(touchstones.get("confirmed") or []), *(touchstones.get("possible") or [])]:
        for inst in ts.get("instances") or []:
            bit_to_ts[inst.get("bitId")] = ts["id"]
    adjacency: dict[str, int] = {}
    sources = list(dict.fromkeys(t.get("sourceFile") for t in topics))
    by_source: dict = {}
    for t in topics:
        by_source.setdefault(t.get("sourceFile"), []).append(t)

    def start(t):
        pos = t.get("textPosition")
        v = pos.get("startChar") if isinstance(pos, dict) else None
        return 0 if v is None else v

    for src in sources:
        prev_ts = None
        for bit in sorted(by_source[src], key=start):
            tsid = bit_to_ts.get(bit["id"])
            if not tsid:
                prev_ts = None  # an unmatched bit breaks adjacency
                continue
            if tsid == prev_ts:
                continue
            if prev_ts:
                pair = ":".join(sorted((prev_ts, tsid)))
                adjacency[pair] = adjacency.get(pair, 0) + 1
            prev_ts = tsid
    return adjacency


def auto_relate(touchstones: dict, topics: list[dict], threshold: int = MIN_ADJACENCY) -> dict:
    adjacency = touchstone_adjacency(topics, touchstones)
    unlinked = set(touchstones.get("_unlinkedPairs") or [])
    links: dict[str, list[str]] = {}
    for pair, count in adjacency.items():
        if count >= threshold and pair not in unlinked:
            a, b = pair.split(":")
            for x, y in ((a, b), (b, a)):
                lst = links.setdefault(x, [])
                if y not in lst:
                    lst.append(y)
    # JS Map insertion: both ends are registered before either gets its partner
    changed = False

    def rebuild(lst: list[dict]) -> list[dict]:
        nonlocal changed
        out = []
        for t in lst:
            merged = list(dict.fromkeys([*links.get(t["id"], []), *(t.get("manualFlowLinks") or [])]))
            prev = t.get("relatedTouchstoneIds") or []
            if len(prev) == len(merged) and all(i in prev for i in merged):
                out.append(t)
                continue
            changed = True
            out.append({**t, "relatedTouchstoneIds": merged})
        return out

    result = {"confirmed": rebuild(touchstones.get("confirmed") or []),
              "possible": rebuild(touchstones.get("possible") or []),
              "rejected": touchstones.get("rejected") or [],
              "_unlinkedPairs": touchstones.get("_unlinkedPairs") or []}
    return result if changed else touchstones


# ─── the detection job ──────────────────────────────────────────────────────────

log = logging.getLogger(__name__)

NAME_CACHE_KEY = "touchstones:nameCache"  # [[sorted bit ids joined by ",", name], …] in insertion order
NAMING_SYSTEM_PROMPT = ("Name this recurring comedy bit based on these performances of the SAME joke. Provide a "
                        "descriptive 5-8 word title that captures the core topic or punchline. Reply with ONLY the "
                        "title text, nothing else. No quotes, no punctuation wrapping. Example: 'The Witness "
                        "Protection Line at the DMV'")


def load_name_cache(conn) -> dict[str, str]:
    row = conn.execute("SELECT value_json FROM metadata WHERE key = ?", (NAME_CACHE_KEY,)).fetchone()
    return dict(json.loads(row["value_json"])) if row else {}


def save_name_cache(conn, cache: dict[str, str]) -> None:
    conn.execute(
        "INSERT INTO metadata(key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
        (NAME_CACHE_KEY, json.dumps(list(cache.items()), ensure_ascii=False)),
    )


def _write_grouped(conn, before: dict, after: dict, now_ms: int, change: ChangeLog) -> int:
    """Upsert every touchstone whose content or category differs; also _unlinkedPairs."""
    old = {t["id"]: (cat, t) for cat in CATEGORIES for t in before.get(cat) or []}
    bit_ids = _ids(conn, "bits")
    n = 0
    for cat in CATEGORIES:
        for t in after.get(cat) or []:
            prev = old.get(t["id"])
            if prev and prev[0] == cat and prev[1] == t:
                continue
            _upsert_touchstone(conn, t, cat, now_ms, change, bit_ids)
            n += 1
    pairs = after.get("_unlinkedPairs")
    if pairs is not None and pairs != before.get("_unlinkedPairs") and _put_meta(conn, "vault:_unlinkedPairs", pairs):
        change.up("unlinkedPairs", "*")
    return n


def external_centered(ts: dict) -> bool:
    """Its center (premise, punchline, reasons) was set by an external model."""
    by = (ts.get("center") or {}).get("by")
    return bool(by) and by != "local"


def detect_once(rename_grown: bool) -> dict:
    """Leiden → assemble with the current touchstones → flow relations → write; returns the
    touchstones that want (re)naming. One short transaction, run off the event loop."""
    with get_conn() as conn:
        v = read_vault(conn)
        topics, matches, prev = v["topics"], v["matches"], v["touchstones"]
        if len(topics) < 2:
            return {"status": "Not enough bits to detect touchstones.", "to_name": [], "summary": []}
        cache = load_name_cache(conn)
        detected = leiden_detect(topics, matches, 2)
        assembled = assemble_and_merge(detected, prev, topics, matches, cache)
        assembled["_unlinkedPairs"] = prev.get("_unlinkedPairs") or []
        assembled, settled = drop_settled_possibles(assembled)
        result = auto_relate(assembled, topics)
        now_ms = int(time.time() * 1000)
        change = ChangeLog()
        written = _write_grouped(conn, prev, result, now_ms, change)
        revision = _record_changes(conn, change, now_ms)
    if len(change):
        vault_events.publish({"revision": revision})

    def wants_name(ts: dict) -> bool:
        if _truthy(ts.get("manualName")):  # only titles you set by hand are left alone
            return False
        if not _truthy(ts.get("autoNamed")) and not find_cached_name(cache, ts["bitIds"]):
            return True
        if rename_grown and _truthy(ts.get("autoNamed")) and _truthy(ts.get("lastNamedBitCount")):
            return (len(ts["bitIds"]) - ts["lastNamedBitCount"]) / ts["lastNamedBitCount"] >= 0.25
        return False

    summary = [{"id": t["id"], "bitCount": len(t.get("bitIds") or []), "instanceCount": len(t.get("instances") or []),
                "hasReasons": bool((t.get("matchInfo") or {}).get("reasons")),
                "reasonsBitCount": t.get("reasonsBitCount"),
                # external ground truth: the reason refresh only needs to look at bits it hasn't judged
                "externalCenter": external_centered(t),
                "unjudged": sum(1 for i in t.get("instances") or [] if not i.get("externalVerdict") and not i.get("localChecked"))}
               for cat in CATEGORIES for t in result.get(cat) or []]
    return {
        "status": (f"Re-detected touchstones (Leiden v2): {len(result.get('confirmed') or [])} confirmed, "
                   f"{len(result.get('possible') or [])} possible"),
        "written": written,
        "to_name": [t for t in result.get("possible") or [] if wants_name(t)],
        "summary": summary,
    }


async def run_naming(on_progress, to_name: list[dict], model: str | None) -> dict:
    """Auto-name touchstones (= engine/touchstoneNaming.autoNameTouchstones + the hook's onName)."""
    named = 0
    for n, ts in enumerate(to_name, start=1):
        with get_conn() as conn:
            cache = load_name_cache(conn)
            text = {r["id"]: r["full_text"] or "" for r in conn.execute("SELECT id, full_text FROM bits")}
        if find_cached_name(cache, ts["bitIds"]):
            continue
        core_ids = ts["coreBitIds"] if ts.get("coreBitIds") is not None else ts["bitIds"]
        core = [text[i] for i in core_ids if i in text]
        if not core:
            continue
        core_texts = "\n---\n".join(t[:600] for t in core)
        if not core_texts.strip():
            continue
        on_progress(n, len(to_name), f'Naming touchstone: "{ts.get("name")}"...')
        try:
            raw = await ollama_client.chat_text(NAMING_SYSTEM_PROMPT, f"{len(core)} performances of the same bit:\n\n{core_texts}",
                                                model=model, num_predict=64, num_ctx=4096)
        except Exception as exc:
            log.warning("auto-name failed for %s: %s", ts.get("id"), exc)
            continue
        name = re.sub(r"""^["'\s]+|["'\s]+$""", "", raw).strip()
        if not name:
            continue
        ts_key = _key(ts)
        need = math.ceil(len(ts["bitIds"]) * 0.5)
        now_ms = int(time.time() * 1000)
        change = ChangeLog()
        with get_conn() as conn:
            cache = load_name_cache(conn)
            cache[ts_key] = name
            save_name_cache(conn, cache)
            grouped = _read_touchstones(conn)
            renamed = {"confirmed": grouped.get("confirmed") or []}
            for cat in ("possible", "rejected"):
                out = []
                for t in grouped.get(cat) or []:
                    if _truthy(t.get("manualName")) or t.get("category") == "confirmed":
                        out.append(t)
                        continue
                    t_set = set(t["bitIds"])
                    if _key(t) == ts_key or (sum(1 for i in ts["bitIds"] if i in t_set) >= need
                                             and not find_cached_name(cache, t["bitIds"])):
                        t = {**t, "name": name, "autoNamed": True, "lastNamedBitCount": len(t["bitIds"])}
                    out.append(t)
                renamed[cat] = out
            _write_grouped(conn, grouped, {**renamed, "_unlinkedPairs": grouped.get("_unlinkedPairs")}, now_ms, change)
            revision = _record_changes(conn, change, now_ms)
        if len(change):
            vault_events.publish({"revision": revision})
        named += 1
        log.info('auto-named "%s" → "%s"', ts.get("name"), name)
    return {"named": named, "status": f"Named {named} touchstone(s)." if named else ""}


class Detector:
    """One detection at a time; requests arriving meanwhile coalesce into one more pass.
    A new detection cancels the running naming job (like the browser aborting it)."""

    def __init__(self):
        self.job_id: str | None = None
        self.again = False
        self.naming_job_id: str | None = None

    def request(self, job_manager, model: str | None, naming: bool, rename_grown: bool) -> dict:
        running = job_manager.get_job(self.job_id) if self.job_id else None
        if running and running["status"] in ("queued", "running"):
            self.again = True
            return running

        async def _run(on_progress):
            if self.naming_job_id:
                job_manager.cancel(self.naming_job_id)
            while True:
                self.again = False
                on_progress(0, 0, "Detecting touchstones…")
                res = await asyncio.to_thread(detect_once, rename_grown)
                if not self.again:
                    break
            to_name = res.pop("to_name")
            from app.services.reason_refresh import (
                reason_refresher,  # (imports llm_edits → this module)
            )
            reasons_job = reason_refresher.consider(job_manager, res.get("summary") or [], model)
            if reasons_job:
                res["reasons_job"] = reasons_job
            if naming and to_name:
                async def _name(progress):
                    return await run_naming(progress, to_name, model)
                res["naming_job"] = job_manager.submit("name_touchstones", {"count": len(to_name)}, _name)["id"]
                self.naming_job_id = res["naming_job"]
            return res

        job = job_manager.submit("detect_touchstones", {"naming": naming, "rename_grown": rename_grown}, _run)
        self.job_id = job["id"]
        return job


detector = Detector()


# ─── rejection memory ───────────────────────────────────────────────────────────
# A rejected touchstone remembers its bits by text, not just id: re-parsing or re-transcribing a
# recording replaces its bits with new ones (new ids), and the rejection must still hold.

def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z']+", (text or "").lower()) if len(w) > 2}


def with_rejection_memory(ts: dict, bits_by_id: dict[str, dict]) -> dict:
    """Add the touchstone's live bits to its `rejectedMemory` (id, source, title, text sample)."""
    memory = list(ts.get("rejectedMemory") or [])
    known = {m.get("bitId") for m in memory}
    added = False
    for bid in [*(ts.get("bitIds") or []), *(i.get("bitId") for i in ts.get("instances") or [])]:
        b = bits_by_id.get(bid)
        if b and bid not in known:
            memory.append({"bitId": bid, "sourceFile": b.get("sourceFile"), "title": b.get("title") or "",
                           "text": (b.get("fullText") or "")[:800]})
            known.add(bid)
            added = True
    return {**ts, "rejectedMemory": memory} if added else ts


REMEMBER_MIN = 0.35


def resolve_rejection(ts: dict, topics: list[dict]) -> set[str]:
    """The live bits a rejected touchstone stands for: the same ids when they still exist, else
    the bit from the same recording whose text matches best."""
    by_id = {b["id"]: b for b in topics}
    by_source: dict[str, list[dict]] = {}
    for b in topics:
        by_source.setdefault(b.get("sourceFile") or "", []).append(b)
    out: set[str] = set()
    for m in ts.get("rejectedMemory") or []:
        if m.get("bitId") in by_id:
            out.add(m["bitId"])
            continue
        mine = _words(m.get("text") or m.get("title"))
        best, best_s = None, 0.0
        for b in by_source.get(m.get("sourceFile") or "", []):
            theirs = _words(b.get("fullText") or b.get("title"))
            if mine and theirs:
                s = len(mine & theirs) / len(mine | theirs)
                if s > best_s:
                    best, best_s = b["id"], s
        if best and best_s >= REMEMBER_MIN:
            out.add(best)
    return out


# ─── settled bits ───────────────────────────────────────────────────────────────

SETTLED_SHARE = 0.6


def drop_settled_possibles(grouped: dict) -> tuple[dict, list[dict]]:
    """Leave out automatic possibles made mostly (≥ 60 %) of bits that already belong to confirmed
    touchstones. The match graph still links those bits after a merge or a move (Autofix), and
    Leiden keeps rebuilding them into "new" groups that straddle two confirmed jokes — the same
    group coming back under a new id, again and again. Possibles you or an external model worked
    on (manual, a premise, graded bits) are kept."""
    confirmed_bits = {b for t in grouped.get("confirmed") or [] for b in t.get("bitIds") or []}

    def worked_on(t: dict) -> bool:
        return bool(t.get("manual") or t.get("center") or t.get("manualName")
                    or any(i.get("userGraded") or i.get("externalVerdict") for i in t.get("instances") or []))

    kept, dropped = [], []
    for t in grouped.get("possible") or []:
        ids = t.get("bitIds") or []
        share = sum(1 for b in ids if b in confirmed_bits) / len(ids) if ids else 0
        (dropped if share >= SETTLED_SHARE and not worked_on(t) else kept).append(t)
    return ({**grouped, "possible": kept}, dropped) if dropped else (grouped, [])
