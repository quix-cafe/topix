"""Communion & synthesis (server jobs) — port of src/features/touchstones/useCommunion.js.

* Pair communion (one bit, or "mass communion" over every bit with matches): re-judge each
  match with SYSTEM_MATCH_PAIR; remove it below 70 % / not same_bit|evolved / unreadable
  reply, update it when score or relationship changed.
* Touchstone communion (one, or every touchstone with criteria): score each non-sainted
  instance against the user + generated criteria with SYSTEM_TOUCHSTONE_COMMUNE;
  ≥ 70 blessed, ≥ 40 damned, else removed from the touchstone (into removedBitIds).
* Synthesis: one ideal text from the trusted (sainted/blessed) instances, kept as a version
  (and as the ideal text unless the user wrote their own).

Prompts are the browser's (moved here). Every result is committed through the vault model
as it is produced, so the change feed carries it to all tabs and a cancelled job keeps
whatever it already finished.
"""

from __future__ import annotations

import logging
import math
import re
import time
from datetime import datetime, timezone

from pydantic import BaseModel

from app.db.connection import get_conn
from app.ml.llm import ollama_client
from app.services import vault_events
from app.services.errors import NotFound
from app.services.vault_model import (
    ChangeLog,
    _delete_touchstone,
    _ids,
    _read_simple,
    _read_touchstones,
    _record_changes,
    _upsert_match,
    _upsert_touchstone,
)

log = logging.getLogger(__name__)

SYSTEM_MATCH_PAIR = """You compare two comedy bits to determine if they are the SAME JOKE across different performances by Kai (she/her).

"Same joke" = same comedic PREMISE leading to the same core PUNCHLINE or PAYOFF. A comedy fan would say "she's doing that bit again."

NOT the same joke:
- Same broad topic but different setups or different punchlines
- Similar vocabulary or themes but making different comedic points
- One bit references a subject the other bit also mentions — that's just shared topic, not shared joke

SHORT OR FRAGMENTARY BITS: If either bit is very short (under ~30 words), incomplete, or lacks a clear punchline, score conservatively. A fragment that only contains a setup or topic with no clear punchline CANNOT be confirmed as the same joke — it could fit many different bits. Default to "none" unless the specific wording is unmistakably from the same routine.

SCORING — be conservative, most pairs are NOT the same joke:
- 95-100 "same_bit": near-verbatim, shares specific punchline phrases/words
- 90-94 "same_bit": same setup AND same punchline, clearly reworded
- 80-89 "evolved": same premise and payoff, delivery/structure meaningfully changed
- 70-79 "evolved": recognizably the same core joke, substantially reworked
- 40-69 "related": similar topic, different jokes
- 0-39 "none": no meaningful connection

A high score requires SPECIFIC shared elements — a particular punchline, a named scenario, a specific callback. Two bits about the same subject with different punchlines are "related" at best.

Respond: {"match_percentage": <int>, "relationship": "<type>", "reason": "<1 sentence citing the specific shared element>"}
JSON only."""

SYSTEM_TOUCHSTONE_COMMUNE = """You are evaluating whether a comedy bit belongs in a touchstone group. The comedian is Kai (she/her).

You will receive:
1. USER CRITERIA — reasons the user entered for why bits in this group match. These are high-confidence signals.
2. GENERATED CRITERIA — auto-generated reasons for why the group matches.
3. TOUCHSTONE NAME — the name of the joke/bit group.
4. A BIT to evaluate.

Score the bit SEPARATELY against each criteria set:

user_criteria_score: 0-100. How well does this bit match the user's stated reasons? If the user says "the punchline is about X" and this bit has that punchline, score high. If the bit is about a completely different joke, score low.

generated_criteria_score: 0-100. How well does this bit match the auto-generated reasons?

Be STRICT. A comedy fan should recognize this as "oh, she's doing that bit again." Same topic is NOT enough — the setup-to-punchline structure must match.

Respond with JSON only:
{"user_criteria_score": 85, "generated_criteria_score": 70, "reasoning": "One sentence explaining the verdict."}
JSON only. No markdown, no backticks, no preamble."""

SYSTEM_SYNTHESIZE_TOUCHSTONE = """You are a comedy writing editor. The comedian is Kai (she/her). You will receive multiple performances of the SAME joke from different transcripts.

Your job: synthesize a single "ideal" version of this bit — the best possible rendition combining the strongest elements from all versions.

Rules:
- Remove verbal stumbles, false starts, filler words ("um", "uh", "like", "you know")
- Include the strongest punchline and best tags/follow-ups found across versions
- Preserve Kai's voice, word choices, and natural speech patterns — don't make it sound "written"
- If versions differ in punchline, pick the one that lands hardest
- If one version has extra tags/callbacks that work, include them
- Do NOT add new material — only combine and clean up what exists. The comedian's own notes, when given, count as existing material: work in the tags and lines that fit.
- Formatting can include line breaks, bullets, or basic structure if it helps readability.

Respond with JSON only:
{"idealText": "the synthesized ideal version of the bit", "notes": "brief explanation of which elements you chose and why"}

No markdown, no backticks, no preamble."""


# Lenient schemas: a missing field is handled like the browser handled it, not a failed call
class PairVerdict(BaseModel):
    match_percentage: float | None = None
    relationship: str = "none"
    reason: str = ""


class CommuneVerdict(BaseModel):
    user_criteria_score: float | None = None
    generated_criteria_score: float | None = None
    reasoning: str = ""


class Synthesis(BaseModel):
    idealText: str = ""
    notes: str = ""


def js_round(x: float) -> int:
    return math.floor(x + 0.5)


def _bits(conn) -> dict[str, dict]:
    return {r["id"]: {"id": r["id"], "title": r["title"] or "", "fullText": r["full_text"] or "",
                      "summary": r["summary"] or "", "sourceFile": r["source_file"] or ""}
            for r in conn.execute("SELECT id, title, full_text, summary, source_file FROM bits")}


def _matches_of(conn, bit_id: str) -> list[dict]:
    ids = [r[0] for r in conn.execute("SELECT id FROM matches WHERE source_id = ? OR target_id = ? ORDER BY rowid",
                                      (bit_id, bit_id))]
    return _read_simple(conn, "matches", ids)


def _commit(conn, change: ChangeLog, now_ms: int) -> None:
    revision = _record_changes(conn, change, now_ms)
    conn.commit()
    if len(change):
        vault_events.publish({"revision": revision})


# ─── pair communion ─────────────────────────────────────────────────────────────

async def _judge_pair(bit: dict, other: dict, model: str | None) -> PairVerdict:
    user = (f"BIT A:\nTitle: {bit['title']}\nFull text: {bit['fullText']}\n\n"
            f"BIT B:\nTitle: {other['title']}\nFull text: {other['fullText']}")
    return await ollama_client.chat_structured(system=SYSTEM_MATCH_PAIR, user=user, schema=PairVerdict, model=model)


async def run_commune_bits(on_progress, model: str | None = None, bit_id: str | None = None) -> dict:
    """One bit (`bit_id`) or mass communion (every bit with matches, most-connected first,
    each match verified once)."""
    with get_conn() as conn:
        bits = _bits(conn)
        if bit_id:
            if bit_id not in bits:
                raise NotFound(f"Bit {bit_id} not found")
            order = [bit_id]
        else:
            counts: dict[str, int] = {}
            for r in conn.execute("SELECT source_id, target_id FROM matches"):
                counts[r[0]] = counts.get(r[0], 0) + 1
                counts[r[1]] = counts.get(r[1], 0) + 1
            order = sorted((b for b in bits if b in counts and bits[b]["fullText"].strip()),
                           key=lambda b: -counts[b])  # stable, like Array.sort
    if not order:
        return {"verified": 0, "removed": 0, "updated": 0, "status": "No bits with connections to commune."}

    verified_ids: set[str] = set()
    verified = removed = updated = 0
    for bi, bid in enumerate(order, start=1):
        bit = bits[bid]
        with get_conn() as conn:
            todo = [m for m in _matches_of(conn, bid) if m["id"] not in verified_ids]
        if not todo:
            continue
        verified_ids.update(m["id"] for m in todo)
        label = (f'Communing "{bit["title"]}"' if bit_id else
                 f'Mass communion: {bi}/{len(order)} — "{bit["title"]}"')
        drop: list[str] = []
        change_items: list[dict] = []
        for i, m in enumerate(todo, start=1):
            other_id = m["targetId"] if m["sourceId"] == bid else m["sourceId"]
            other = bits.get(other_id)
            verified += 1
            if not other:
                drop.append(m["id"])
                continue
            on_progress(bi, len(order), f'{label}: {i}/{len(todo)} — vs "{other["title"]}"...')
            try:
                v = await _judge_pair(bit, other, model)
            except Exception as exc:  # keep the match, as the browser did
                log.warning("commune %s ↔ %s failed: %s", bid, other_id, exc)
                continue
            if v.match_percentage is None:
                drop.append(m["id"])
                continue
            mp = js_round(v.match_percentage)
            rel = v.relationship or "none"
            if mp < 70 or rel not in ("same_bit", "evolved"):
                log.info('commune: removing "%s" ↔ "%s": %s%% %s', bit["title"], other["title"], mp, rel)
                drop.append(m["id"])
            elif mp != m.get("matchPercentage") or rel != m.get("relationship"):
                change_items.append({**m, "matchPercentage": mp, "confidence": mp / 100, "relationship": rel,
                                     "reason": v.reason or m.get("reason")})
        if drop or change_items:
            now_ms = int(time.time() * 1000)
            change = ChangeLog()
            with get_conn() as conn:
                known = _ids(conn, "bits")
                for item in change_items:
                    _upsert_match(conn, item, now_ms, change, known)
                for mid in drop:
                    if conn.execute("DELETE FROM matches WHERE id = ?", (mid,)).rowcount:
                        change.rm("matches", mid)
                _commit(conn, change, now_ms)
            removed += len(drop)
            updated += len(change_items)
        on_progress(bi, len(order), f"{label}: done", {"removed": removed, "updated": updated})

    if bit_id:
        title = bits[bit_id]["title"]
        if not removed and not updated:
            status = f'All {verified} connection(s) for "{title}" verified — all legit.'
        else:
            parts = ([f"removed {removed} false"] if removed else []) + ([f"updated {updated}"] if updated else [])
            status = f'Communed "{title}": {", ".join(parts)} match(es).'
    else:
        status = f"Mass communion complete: {verified} matches verified, {removed} removed, {updated} updated."
    return {"verified": verified, "removed": removed, "updated": updated, "status": status}


# ─── touchstone communion ───────────────────────────────────────────────────────

def _find_touchstone(conn, tid: str) -> tuple[str, dict] | None:
    grouped = _read_touchstones(conn)
    for cat in ("confirmed", "possible", "rejected"):
        for t in grouped.get(cat) or []:
            if t["id"] == tid:
                return cat, t
    return None


def _criteria(ts: dict) -> tuple[list[str], list[str]]:
    user = list(ts.get("userReasons") or [])
    generated = list((ts.get("matchInfo") or {}).get("reasons") or [])
    if len(generated) > 8:  # raw pairwise reasons: de-duplicate and cap
        seen, deduped = set(), []
        for r in generated:
            key = str(r).lower().strip()
            if key not in seen:
                seen.add(key)
                deduped.append(r)
        generated = deduped[:6]
    return user, generated


def _apply_instance_result(ts: dict, bit_id: str, score: int, reasoning: str, status: str) -> dict | None:
    """→ updated touchstone, or None when it lost its last instance (and isn't manual)."""
    if status == "removed":
        instances = [i for i in ts.get("instances") or [] if i.get("bitId") != bit_id]
        out = {**ts, "instances": instances,
               "bitIds": [b for b in ts.get("bitIds") or [] if b != bit_id],
               "coreBitIds": [b for b in ts.get("coreBitIds") or [] if b != bit_id],
               "removedBitIds": list(dict.fromkeys([*(ts.get("removedBitIds") or []), bit_id]))}
    else:
        instances = [{**i, "communionScore": score, "communionReasoning": reasoning, "communionStatus": status}
                     if i.get("bitId") == bit_id else i for i in ts.get("instances") or []]
        out = {**ts, "instances": instances}
    if not instances and not ts.get("manual"):
        return None
    out["frequency"] = len(instances)
    out["sourceCount"] = len({i.get("sourceFile") for i in instances})
    return out


async def _commune_touchstone(on_progress, tid: str, model: str | None, step: tuple[int, int] | None) -> dict:
    with get_conn() as conn:
        found = _find_touchstone(conn, tid)
        bits = _bits(conn)
    if not found:
        raise NotFound(f"Touchstone {tid} not found")
    _, ts = found
    user, generated = _criteria(ts)
    totals = {"blessed": 0, "damned": 0, "removed": 0, "sainted": 0, "external": 0}
    if not user and not generated:
        return {**totals, "status": f'No criteria to commune against for "{ts.get("name")}". Add reasons first.'}
    instances = list(ts.get("instances") or [])
    if user:
        block = ("USER CRITERIA (high-confidence signals from the comedian):\n"
                 + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(user))
                 + "\n\nGENERATED CRITERIA (auto-generated):\n"
                 + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(generated)))
    else:
        block = "GENERATED CRITERIA:\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(generated))

    for n, inst in enumerate(instances, start=1):
        if inst.get("communionStatus") == "sainted" or inst.get("userGraded"):  # your grades stand
            totals["sainted"] += 1
            continue
        if inst.get("externalVerdict"):  # an external LLM already judged it — that stands
            totals["external"] += 1
            continue
        bit = bits.get(inst.get("bitId"))
        if not bit:
            continue
        prefix = f"Mass touchstone communion: {step[0]}/{step[1]} — " if step else ""
        on_progress(*(step or (n, len(instances))), f'{prefix}Communing "{ts.get("name")}": {n}/{len(instances)} — "{bit["title"]}"...')
        user_msg = (f'TOUCHSTONE: "{ts.get("name")}"\n\n{block}\n\nBIT TO EVALUATE:\nTitle: {bit["title"]}\n'
                    f'Source: {bit["sourceFile"]}\nFull text: {bit["fullText"] or bit["summary"]}')
        try:
            v = await ollama_client.chat_structured(system=SYSTEM_TOUCHSTONE_COMMUNE, user=user_msg,
                                                    schema=CommuneVerdict, model=model)
        except Exception as exc:
            log.warning('touchstone communion "%s" / %s failed: %s', ts.get("name"), bit["id"], exc)
            continue
        gen = v.generated_criteria_score if v.generated_criteria_score is not None else 50
        score = (js_round(v.user_criteria_score * 0.51 + gen * 0.49)
                 if user and v.user_criteria_score is not None else gen)
        status = "blessed" if score >= 70 else "damned" if score >= 40 else "removed"
        totals[status] += 1

        # Apply to the touchstone as it is *now* (other edits may have landed meanwhile)
        now_ms = int(time.time() * 1000)
        change = ChangeLog()
        with get_conn() as conn:
            current = _find_touchstone(conn, tid)
            if not current:
                break  # deleted meanwhile
            cat, cur = current
            new = _apply_instance_result(cur, bit["id"], score, v.reasoning or "", status)
            if new is None:
                _delete_touchstone(conn, tid, change)
            else:
                _upsert_touchstone(conn, new, cat, now_ms, change, _ids(conn, "bits"))
            _commit(conn, change, now_ms)
        if new is None:
            break

    totals["status"] = (f'Communed "{ts.get("name")}": {totals["blessed"]} blessed, {totals["damned"]} damned, '
                        f'{totals["removed"]} removed, {totals["sainted"]} sainted (skipped)'
                        + (f', {totals["external"]} judged by an external LLM (kept)' if totals["external"] else ""))
    return totals


async def run_commune_touchstones(on_progress, model: str | None = None, touchstone_id: str | None = None) -> dict:
    if touchstone_id:
        return await _commune_touchstone(on_progress, touchstone_id, model, None)
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
    eligible = [t for cat in ("confirmed", "possible", "rejected") for t in grouped.get(cat) or []
                if t.get("instances") and (t.get("userReasons") or (t.get("matchInfo") or {}).get("reasons"))]
    if not eligible:
        return {"status": "No touchstones with criteria to commune."}
    totals = {"blessed": 0, "damned": 0, "removed": 0}
    for i, t in enumerate(eligible, start=1):
        try:
            r = await _commune_touchstone(on_progress, t["id"], model, (i, len(eligible)))
        except NotFound:
            continue
        for k in totals:
            totals[k] += r.get(k, 0)
    return {**totals, "status": (f"Mass touchstone communion complete: {len(eligible)} touchstones, "
                                 f"{totals['blessed']} blessed, {totals['damned']} damned, {totals['removed']} removed.")}


# ─── synthesis ──────────────────────────────────────────────────────────────────

async def run_synthesize(on_progress, touchstone_id: str, model: str | None = None) -> dict:
    with get_conn() as conn:
        found = _find_touchstone(conn, touchstone_id)
        bits = _bits(conn)
    if not found:
        raise NotFound(f"Touchstone {touchstone_id} not found")
    _, ts = found
    instances = ts.get("instances") or []
    trusted = [i for i in instances if i.get("communionStatus") in ("sainted", "blessed")]
    use = [bits[i["bitId"]] for i in (trusted or instances) if i.get("bitId") in bits]
    if not use:
        return {"status": f'Nothing to synthesize for "{ts.get("name")}".'}

    corrections = ts.get("corrections") or []

    def corrected(text: str) -> str:
        for c in corrections:
            if c.get("from"):
                text = re.sub(re.escape(c["from"]), lambda _m, to=c.get("to") or "": to, text, flags=re.IGNORECASE)
        return text

    texts = "\n\n---\n\n".join(f'[Instance {i + 1} from "{b["sourceFile"]}"]:\n{corrected(b["fullText"] or b["summary"])}'
                               for i, b in enumerate(use))
    user_reasons = ts.get("userReasons") or []
    gen_reasons = (ts.get("matchInfo") or {}).get("reasons") or []
    reasons = ""
    if user_reasons or gen_reasons:
        reasons = "\n\n--- WHY THESE ARE THE SAME BIT ---"
        if user_reasons:
            reasons += "\nCOMEDIAN-PROVIDED REASONS (trust these heavily):\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(user_reasons))
        if gen_reasons:
            reasons += "\nAUTO-DETECTED REASONS:\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(gen_reasons))
    n = len(use)
    from app.services.notes_match import material_block  # (late: notes_match → vault_model)
    with get_conn() as conn:
        notes = material_block(conn, touchstone_id)
    user_msg = f'TOUCHSTONE: "{ts.get("name")}"\n\n{n} performance{"s" if n > 1 else ""} of the same bit:{reasons}{notes}\n\n{texts}'

    on_progress(0, 1, f'Synthesizing ideal text for "{ts.get("name")}"...')
    result = await ollama_client.chat_structured(system=SYSTEM_SYNTHESIZE_TOUCHSTONE, user=user_msg,
                                                 schema=Synthesis, model=model)
    if not result.idealText:
        return {"status": f'Failed to synthesize ideal text for "{ts.get("name")}" — invalid response.'}

    now_ms = int(time.time() * 1000)
    change = ChangeLog()
    with get_conn() as conn:
        current = _find_touchstone(conn, touchstone_id)
        if not current:
            raise NotFound(f"Touchstone {touchstone_id} was deleted")
        cat, cur = current
        version = {"idealText": result.idealText, "notes": result.notes or "", "model": model,
                   "source": "synthesis",
                   "date": datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}
        new = {**cur, "idealTextVersions": [*(cur.get("idealTextVersions") or []), version]}
        if not cur.get("manualIdealText"):
            new.update(idealText=result.idealText, idealTextNotes=result.notes or "")
        _upsert_touchstone(conn, new, cat, now_ms, change, _ids(conn, "bits"))
        _commit(conn, change, now_ms)
    return {"status": f'Synthesized ideal text for "{ts.get("name")}".'}


# ─── revalidation after boundary edits (= useMatchRevalidation) ─────────────────

async def run_revalidate(on_progress, bit_ids: list[str], model: str | None = None) -> dict:
    """Re-judge every match touching the changed bits: drop it when a side is gone or under
    15 words, or by the pair-communion rules; update changed scores."""
    changed = set(bit_ids)
    with get_conn() as conn:
        bits = _bits(conn)
        ids = [r[0] for r in conn.execute(
            f"SELECT id FROM matches WHERE source_id IN ({','.join('?' * len(changed))}) "
            f"OR target_id IN ({','.join('?' * len(changed))}) ORDER BY rowid", [*changed, *changed])] if changed else []
        matches = _read_simple(conn, "matches", ids)
    if not matches:
        return {"removed": 0, "updated": 0, "status": ""}

    drop: list[str] = []
    upd: list[dict] = []
    for i, m in enumerate(matches, start=1):
        a, b = bits.get(m["sourceId"]), bits.get(m["targetId"])
        if not a or not b:
            drop.append(m["id"])
            continue
        if min(len(a["fullText"].split()), len(b["fullText"].split())) < 15:
            drop.append(m["id"])
            continue
        on_progress(i, len(matches), f"Re-validating {len(matches)} match(es) after boundary change: {i}/{len(matches)}")
        try:
            v = await _judge_pair(a, b, model)
        except Exception as exc:
            log.warning("revalidate %s failed: %s", m["id"], exc)
            continue
        if v.match_percentage is None:
            drop.append(m["id"])
            continue
        mp, rel = js_round(v.match_percentage), v.relationship or "none"
        if mp < 70 or rel not in ("same_bit", "evolved"):
            drop.append(m["id"])
        elif mp != m.get("matchPercentage") or rel != m.get("relationship"):
            upd.append({**m, "matchPercentage": mp, "confidence": mp / 100, "relationship": rel,
                        "reason": v.reason or m.get("reason")})

    if not drop and not upd:
        return {"removed": 0, "updated": 0, "status": f"All {len(matches)} match(es) still valid after boundary change"}
    now_ms = int(time.time() * 1000)
    change = ChangeLog()
    with get_conn() as conn:
        known = _ids(conn, "bits")
        for item in upd:
            _upsert_match(conn, item, now_ms, change, known)
        for mid in drop:
            if conn.execute("DELETE FROM matches WHERE id = ?", (mid,)).rowcount:
                change.rm("matches", mid)
        _commit(conn, change, now_ms)
    parts = ([f"removed {len(drop)} stale"] if drop else []) + ([f"updated {len(upd)}"] if upd else [])
    return {"removed": len(drop), "updated": len(upd), "status": f"Match revalidation: {', '.join(parts)}"}
