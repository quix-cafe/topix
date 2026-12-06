"""Per-performance verdicts applied to a touchstone, with a report of what happened to each bit.

External LLMs (Gemini / Claude / high-end Ollama, sent or pasted) are ground truth over the
local model:

- Commune: each performance gets the score; ≥ 70 is blessed, anything lower a no-match.
- Verify ("why matched" / autofix judging): accepted performances get the confidence and
  relationship and are graded blessed (purgatory when accepted with < 70 confidence).
- A no-match isn't deleted on the spot: its relationship and match % are replaced by the verdict
  and it's graded damned, i.e. marked for pruning — Prune (and Autofix's prune step) removes it. The group reasoning replaces the "why matched" reasons (minus ones the user removed).

Every externally judged instance records `externalVerdict`; later local passes (Score Bit
Fits, Refresh, local Autofix) leave those performances alone. Local verdicts (`local=True`)
apply the same way but record nothing and skip externally judged bits. The user's own calls
win over both: sainted and core bits are never removed or regraded.
"""

from __future__ import annotations

import time

from app.db.connection import get_conn
from app.services.errors import BadRequest, NotFound
from app.services.llm_edits import _find_ts, _read_touchstones, _rel_counts, _write_ts

KINDS = ("commune", "verify")
KEEP_VERDICTS = ("same_bit", "evolved")


def _grade(score: float) -> str:
    return "blessed" if score >= 70 else "damned" if score >= 40 else "removed"


def pct(x) -> float | None:
    """Scores arrive as 0-1 or 0-100, sometimes as strings ("85", "85%")."""
    if isinstance(x, str):
        try:
            x = float(x.strip().rstrip("%"))
        except ValueError:
            return None
    if isinstance(x, bool) or not isinstance(x, (int, float)):
        return None
    return float(x) * 100 if 0 <= x <= 1 else float(x)


def _truthy(x) -> bool | None:
    if isinstance(x, bool):
        return x
    if isinstance(x, str):
        return x.strip().lower() in ("true", "yes", "accepted", "keep", "1")
    return None


def homes_elsewhere(grouped: dict, touchstone_id: str) -> dict[str, str]:
    """bitId → name of another *confirmed* touchstone it belongs to (excluding this one)."""
    out: dict[str, str] = {}
    for t in grouped.get("confirmed") or []:
        if t["id"] == touchstone_id:
            continue
        for b in t.get("bitIds") or []:
            out.setdefault(b, t.get("name") or t["id"])
    return out


def apply(touchstone_id: str, kind: str, provider: str, payload: dict, *, local: bool = False,
          extra=None) -> dict:
    """`extra(ts) -> ts` runs inside the same write (center, ideal text, suggestions…)."""
    if kind not in KINDS:
        raise BadRequest(f"unknown verdict kind {kind!r}")
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
        titles = {r["id"]: r["title"] for r in conn.execute("SELECT id, title FROM bits")}
    found = _find_ts(grouped, touchstone_id)
    if not found:
        raise NotFound(f"Touchstone {touchstone_id} not found")
    # Bits that also belong to another confirmed touchstone: a no-match here just means "not this
    # one" — they leave this touchstone directly instead of being marked for review
    home = homes_elsewhere(grouped, touchstone_id)
    now_iso = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    counts = {"judged": 0, "kept": 0, "blessed": 0, "purgatory": 0, "damned": 0, "removed": 0, "protected": 0, "skipped": 0}
    report: list[dict] = []

    def mutate(ts: dict) -> dict | None:
        # Your own calls win: sainted bits, and core bits you starred yourself. A core bit without that
        # record (older data, or set by automation) only holds against a weak verdict — a confident
        # external no-match overrides it.
        sainted = {i["bitId"] for i in ts.get("instances") or []
                   if i.get("communionStatus") == "sainted" or i.get("userGraded")}  # any grade you set by hand
        user_core = set(ts.get("userCoreBitIds") or [])
        legacy_core = set(ts.get("coreBitIds") or []) - user_core
        protected = sainted | (user_core & set(ts.get("coreBitIds") or []))
        judged: dict[str, dict] = {}
        drop: set[str] = set()
        drop_core: set[str] = set()

        if kind == "commune":
            for r in payload.get("results") or []:
                gen, user, score = pct(r.get("generatedScore")), pct(r.get("userScore")), pct(r.get("score"))
                if score is None:
                    if gen is None and user is None:
                        continue
                    score = (user * 0.51 + gen * 0.49) if (user is not None and gen is not None) else (gen if gen is not None else user)
                score = round(score)
                judged[r.get("bitId")] = {"provider": provider, "kind": kind, "score": score, "status": _grade(score),
                                          "userScore": user, "generatedScore": gen, "reasoning": r.get("reasoning") or "",
                                          "date": now_iso}
        else:
            for c in payload.get("candidates") or []:
                conf = pct(c.get("confidence"))
                verdict = (c.get("verdict") or "").strip().lower().replace(" ", "_").replace("-", "_") or None
                accepted = _truthy(c.get("accepted"))
                if accepted is None:
                    accepted = verdict in KEEP_VERDICTS if verdict else (conf is not None and conf >= 70)
                rel = c.get("relationship") or (verdict if verdict in KEEP_VERDICTS else None) or ("same_bit" if accepted else "related")
                judged[c.get("bitId")] = {"provider": provider, "kind": kind, "accepted": bool(accepted), "verdict": verdict,
                                          "confidence": None if conf is None else round(conf) / 100, "relationship": rel,
                                          "reasoning": c.get("reasoning") or "", "date": now_iso}

        instances = []
        for inst in ts.get("instances") or []:
            bid = inst.get("bitId")
            v = judged.get(bid)
            if not v:
                instances.append(inst)
                continue
            counts["judged"] += 1
            line = {"bitId": bid, "title": titles.get(bid, bid), "reasoning": v["reasoning"],
                    "verdict": v.get("verdict") or v.get("status") or ("accepted" if v.get("accepted") else "rejected"),
                    "score": v.get("score") if kind == "commune" else (None if v.get("confidence") is None else round(v["confidence"] * 100))}
            report.append(line)
            if local and inst.get("externalVerdict"):
                counts["skipped"] += 1
                line["action"] = "kept (external verdict stands)"
                instances.append(inst)
                continue
            no_match = (v["status"] != "blessed") if kind == "commune" else not v["accepted"]
            c = v.get("confidence") if kind == "verify" else None
            # For a no-match, models give their certainty ("unrelated, 100"), not how well it belongs
            if kind == "verify" and no_match and c is not None:
                belong = min(c, 1 - c)
            else:
                belong = c
            strong = (v["score"] < 40) if kind == "commune" else (c is None or max(c, 1 - c) >= 0.9)
            if kind == "verify" and belong is not None:
                line["score"] = round(belong * 100)
            if bid in legacy_core and not (no_match and strong and not local):
                protected_now = True
            else:
                protected_now = bid in protected
            if protected_now:
                counts["protected"] += 1
                line["action"] = "kept (core/sainted)"
                instances.append(inst if local else {**inst, "externalVerdict": v})
                continue
            if bid in legacy_core:
                drop_core.add(bid)  # a confident external no-match outranks an automatic core mark
            mark = {} if local else {"externalVerdict": v}
            if kind == "commune":
                score = v["score"]
                status = "blessed" if not no_match else "damned"
                new = {**inst, **mark, "communionScore": score, "communionReasoning": v["reasoning"],
                       "communionStatus": status, "confidence": score / 100, "matchPercentage": score}
            else:
                conf = belong
                if no_match:
                    status = "damned"
                elif conf is None or conf >= 0.7:
                    status = "blessed"
                else:
                    status = "purgatory"  # accepted, but not confidently: for review, Prune leaves it
                new = {**inst, **mark, "communionStatus": status, "relationship": v["relationship"]}
                if v["reasoning"]:
                    new["communionReasoning"] = v["reasoning"]
                if conf is not None:
                    new["confidence"] = conf
                    new["matchPercentage"] = round(conf * 100)
            if no_match and bid in home:
                drop.add(bid)
                counts["removed"] += 1
                line["action"] = f'removed — already in "{home[bid]}"'
                line["elsewhere"] = home[bid]
                continue
            if no_match:
                # A non-match no longer reads "same bit 100%": relationship and match % follow the
                # verdict, and it's graded damned — Prune removes it
                verdict = (v.get("verdict") or "").lower()
                new["relationship"] = verdict if verdict in ("related", "unrelated") else "related"
                counts["damned"] += 1
                line["action"] = "damned — marked for pruning"
            else:
                counts[status] += 1
                counts["kept"] += 1
                line["action"] = f"kept · {status}" + (" (review)" if status == "purgatory" else "")
            instances.append(new)

        if not instances and not ts.get("manual"):
            return None
        out = {**ts, "instances": instances,
               "bitIds": [i["bitId"] for i in instances],
               # (stale core ids — bits no longer in the touchstone — go too)
               "coreBitIds": [b for b in ts.get("coreBitIds") or [] if b not in drop and b not in drop_core
                              and b in {i["bitId"] for i in instances}],
               "removedBitIds": list(dict.fromkeys([*(ts.get("removedBitIds") or []), *drop])),
               "frequency": len(instances),
               "sourceCount": len({i.get("sourceFile") for i in instances})}
        if not local:
            history_key = "highEndCommunionResults" if kind == "commune" else "highEndVerifyResults"
            out[history_key] = [*(ts.get(history_key) or []),
                                {"provider": provider, "date": now_iso,
                                 **{k: payload.get(k) for k in ("results", "candidates", "reasons") if payload.get(k)}}]
        avg = sum(i.get("confidence") or 0 for i in instances) / len(instances) if instances else 0
        info = {**(ts.get("matchInfo") or {}), "totalMatches": len(instances), **_rel_counts(instances),
                "avgConfidence": avg, "avgMatchPercentage": round(avg * 100)}
        rejected = {str(r).lower().strip() for r in ts.get("rejectedReasons") or []}
        reasons = [r for r in payload.get("reasons") or [] if isinstance(r, str) and r.lower().strip() not in rejected][:6]
        if reasons:
            info["reasons"] = reasons
        out["matchInfo"] = info
        return extra(out) if extra else out

    result = _write_ts(touchstone_id, mutate)
    name = found[1].get("name")
    parts = [f'{counts["judged"]} judged']
    for k, label in (("blessed", "blessed"), ("purgatory", "purgatory (review)"), ("damned", "damned — marked for pruning"), ("removed", "removed"),
                     ("protected", "core/sainted kept"), ("skipped", "external verdicts kept")):
        if counts[k]:
            parts.append(f"{counts[k]} {label}")
    status = f'{provider} on "{name}": ' + ", ".join(parts) + "."
    if result is None and counts["judged"]:
        status += " No performances were left, so the touchstone was deleted."
    return {**counts, "deleted": result is None, "status": status, "bits": report, "touchstone": result}
