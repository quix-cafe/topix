"""LLM edits to bits and touchstones (server jobs) — the remaining browser-side LLM work:

bits         baptize (title / summary / tags / keywords from the bit's text) after split,
             join, phantom-add or on request; re-tag after boundary edits; re-parse tags
touchstones  refresh "why matched" reasons (+ re-score / drop candidates), theme tags,
             modernize titles, LLM-verified merge

Each result is written through the vault model as it is produced (change feed → every tab).
Ports of useBitOperations / useBitManagement / useTouchstoneHandlers. Deliberate differences:
  * baptize uses a single-bit metadata prompt; the browser re-ran the whole-transcript parse
    prompt on one bit and kept the first of possibly several bits it returned
  * a merge updates the target wherever it is; the browser only updated a *confirmed* target,
    so merging into a possible touchstone deleted the source and dropped its accepted bits
"""

from __future__ import annotations

import asyncio
import logging
import re
import time

from pydantic import BaseModel, Field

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
    _upsert_bit,
    _upsert_touchstone,
)

log = logging.getLogger(__name__)

# ─── prompts (bit prompts adapted from SYSTEM_PARSE_V3; the rest are the browser's) ─────────

SYSTEM_BIT_META = """You are a comedy transcript analyst. The comedian is a woman named Kai (she/her). You receive ONE comedic bit (setup, punchlines and follow-up tags on one premise). Describe it.

Return a single JSON object:
- title: 2-6 word memorable name.
- summary: 1-2 sentences describing the premise. Base this ONLY on the text. Do NOT infer backstory, interpret meaning, or explain why it is funny.
- tags: Array of 5-15 tags. Mix broad categories (observational, self-deprecating, crowd-work, callback, one-liner, storytelling, physical, dark-humor, wordplay, topical, absurd, dry, energetic, vulnerable, confrontational, wholesome, act-out, riff, rule-of-three, misdirect) with specific themes (relationship, family, work, food, dating, gender, etc.).
- keywords: 8-15 specific semantic keywords explicitly present in the text (actual words/entities).

JSON only. No markdown, no backticks, no preamble."""

TAG_PROMPT = ("Categorize this comedy bit with 3-8 concise tags. Tags should describe: comedy style (observational, "
              "self-deprecating, dark, etc.), topic (dating, work, family, etc.), and technique (act-out, callback, "
              'crowd-work, etc.). Return ONLY a JSON object: {"tags": ["tag1", "tag2", ...]}')

SYSTEM_TOUCHSTONE_VERIFY = """Comedy bit comparison analyst. Comedian: Kai (she/her).

You receive ANCHOR bits (confirmed instances of a joke) and CANDIDATE bits to evaluate. Decide if each candidate is the SAME JOKE — same premise leading to the same punchline. A fan should recognize it as "she's doing that bit again."

Accept: same setup→punchline structure, even if wording varies, tightened, or extended.
Reject: shared topic but different premise/punchline, similar vocabulary but different comedic point.

Be STRICT. Topic overlap alone is never enough.

Respond JSON only:
{
  "candidates": [
    {"candidate": 1, "accepted": true, "relationship": "same_bit", "confidence": 0.92},
    {"candidate": 2, "accepted": false, "relationship": "related", "confidence": 0.45}
  ],
  "group_reasoning": [
    "The core joke premise and punchline uniting all instances.",
    "How the bit plays out — structure, pivot, payoff.",
    "Key phrases appearing across instances confirming same joke."
  ]
}

Candidate rules:
- accepted=true only if same core premise AND punchline (confidence 70+)
- "same_bit" (90+), "evolved" (70-89), "related" (below 70 → reject)

group_reasoning rules:
- Up to 3 short paragraphs describing the JOKE ITSELF, not comparisons. Never say "both bits."
- Be specific about comedic content, not generic ("they share a theme").

No markdown, no backticks, no preamble."""

SYSTEM_TOUCHSTONE_TAG = """You assign thematic tags to touchstones (recurring comedy bits). The comedian is Kai (she/her).

You receive:
1. TOUCHSTONE NAME — the name of the joke
2. WHY MATCHED — reasons these instances are the same joke
3. IDEAL TEXT — the synthesized best version of the bit (if available)

Your job: assign 1-3 thematic tags that describe what the comedy set is ABOUT. Think "the comedy set about ______" where the blank is the tag.

TAG RULES:
- Tags should be selective and specific — NOT the same as broad bit-level tags
- Each tag should complete the phrase "the set about ______"
- Use lowercase, single words or short hyphenated phrases
- Common tags include: dating, disability, transness, gender, society, philosophy, sex-work, comedy-meta, personality, mental-health, absurdity, relationships, hospital, death, hobbies, family, work, body, identity, trauma, sexuality, drugs, religion, money, food, growing-up, friendship, loneliness, power-dynamics, consent, therapy, appearance
- Prefer existing tags when they fit. Only coin new ones when nothing existing captures the topic.
- Order tags from most to least central to the bit

Respond JSON only:
{"tags": ["primary-tag", "secondary-tag"]}

No markdown, no backticks, no preamble."""

SYSTEM_MODERNIZE_TITLE = ("You are titling a recurring stand-up comedy bit. Given the bit's ideal text and the reasons multiple "
                          "performances are considered the same joke, write ONE great bit title. A great bit title is usually a "
                          "direct reference to the punchline, the tag, or a short unique/quotable phrase from the joke itself — not "
                          "a generic topic label. Aim for 3-7 words. Use the comedian's own phrasing when it's distinctive. Reply "
                          "with ONLY the title text — no quotes, no \"or, alternate\" alt-titles, no preamble, no explanations.")


class BitMeta(BaseModel):
    title: str = ""
    summary: str = ""
    tags: list[str] = Field(default_factory=list)
    keywords: list[str] = Field(default_factory=list)


class TagList(BaseModel):
    tags: list[str] = Field(default_factory=list)


class VerifyCandidate(BaseModel):
    candidate: int
    accepted: bool | None = None
    relationship: str | None = None
    confidence: float | None = None


class VerifyResult(BaseModel):
    candidates: list[VerifyCandidate] = Field(default_factory=list)
    group_reasoning: list[str] = Field(default_factory=list)


# ─── shared helpers ─────────────────────────────────────────────────────────────

def _now() -> int:
    return int(time.time() * 1000)


def _publish(change: ChangeLog, revision: int) -> None:
    if len(change):
        vault_events.publish({"revision": revision})


def _bit(conn, bit_id: str) -> dict | None:
    rows = _read_simple(conn, "topics", [bit_id])
    return rows[0] if rows else None


def _save_bit(bit: dict) -> None:
    now = _now()
    change = ChangeLog()
    with get_conn() as conn:
        _upsert_bit(conn, bit, now, change, _ids(conn, "transcripts"))
        revision = _record_changes(conn, change, now)
    _publish(change, revision)


def _find_ts(grouped: dict, tid: str) -> tuple[str, dict] | None:
    for cat in ("confirmed", "possible", "rejected"):
        for t in grouped.get(cat) or []:
            if t["id"] == tid:
                return cat, t
    return None


def _corrector(ts: dict):
    corrections = [c for c in ts.get("corrections") or [] if c.get("from")]

    def apply(text: str) -> str:
        for c in corrections:
            text = re.sub(re.escape(c["from"]), lambda _m, to=c.get("to") or "": to, text or "", flags=re.IGNORECASE)
        return text or ""
    return apply


# ─── bits ───────────────────────────────────────────────────────────────────────

BAPTIZE_MODES = {"baptize", "split_baptize", "join_baptize", "retag", "phantom"}


def _apply_meta(bit: dict, meta: BitMeta, mode: str, model: str | None) -> dict:
    if mode == "retag":
        return {**bit, "tags": meta.tags or [], "keywords": meta.keywords or []}
    if mode == "phantom":
        return {**bit, "title": meta.title or bit.get("title"), "summary": meta.summary or "",
                "tags": meta.tags or [], "keywords": meta.keywords or []}
    keep_old = mode == "baptize"  # explicit baptize keeps old tags/keywords when the model returns none
    out = {**bit,
           "title": meta.title or bit.get("title"),
           "summary": meta.summary or bit.get("summary"),
           "tags": meta.tags or (bit.get("tags") if keep_old else []) or [],
           "keywords": meta.keywords or (bit.get("keywords") if keep_old else []) or [],
           "editHistory": [*(bit.get("editHistory") or []),
                           {"timestamp": _now(), "action": mode, "details": {"from": bit.get("title"), "to": meta.title}}]}
    if mode != "baptize":
        out["parsedWithModel"] = model
    return out


async def run_bit_metadata(on_progress, bit_ids: list[str], model: str | None, mode: str = "baptize",
                           then_match: bool = False, delay_s: float = 0) -> dict:
    """(Re)write bits' metadata from their text; optionally live-match them afterwards.
    `delay_s` lets the user delete unwanted split pieces first (bits gone by then are skipped)."""
    if mode not in BAPTIZE_MODES:
        raise ValueError(f"unknown mode {mode}")
    if delay_s:
        on_progress(0, len(bit_ids), f"Waiting {int(delay_s)}s before naming {len(bit_ids)} bit(s)…")
        await asyncio.sleep(delay_s)
    done: list[dict] = []
    for n, bid in enumerate(bit_ids, start=1):
        with get_conn() as conn:
            bit = _bit(conn, bid)
        if not bit or not (bit.get("fullText") or "").strip():
            continue
        on_progress(n, len(bit_ids), f'Baptizing "{bit.get("title")}"…')
        try:
            meta = await ollama_client.chat_structured(system=SYSTEM_BIT_META, user=f"COMEDY BIT:\n\n{bit['fullText']}",
                                                       schema=BitMeta, model=model)
        except Exception as exc:
            log.warning("baptize %s failed: %s", bid, exc)
            continue
        with get_conn() as conn:  # apply to the bit as it is now
            current = _bit(conn, bid)
        if not current:
            continue
        updated = _apply_meta(current, meta, mode, model)
        _save_bit(updated)
        done.append(updated)
    result = {"bits": len(done), "status": f"Baptized {len(done)} bit(s)." if mode != "retag" else f"Re-tagged {len(done)} bit(s)."}
    if then_match and done:
        from app.services.hunt import run_match_bits
        m = await run_match_bits(on_progress, done, model=model)
        result.update(found=m["found"], absorbed=m["absorbed"],
                      status=f'{result["status"]} {m["found"]} match(es) found.')
    if len(done) == 1 and mode == "baptize":
        result["bit"] = done[0]
    return result


async def run_reparse_tags(on_progress, bit_id: str, model: str | None) -> dict:
    with get_conn() as conn:
        bit = _bit(conn, bit_id)
    if not bit or not (bit.get("fullText") or "").strip():
        raise NotFound(f"Bit {bit_id} not found or empty")
    on_progress(0, 1, f'Reparsing tags for "{bit.get("title")}"…')
    res = await ollama_client.chat_structured(system="You are a comedy tagging assistant. Return valid JSON only.",
                                              user=f"{TAG_PROMPT}\n\nTitle: {bit.get('title')}\n\n{bit['fullText']}",
                                              schema=TagList, model=model)
    tags = [t for t in (re.sub(r"\s+", "-", str(x)).lower() for x in res.tags) if t]
    if not tags:
        return {"tags": [], "status": "Tag reparse returned no tags"}
    with get_conn() as conn:
        current = _bit(conn, bit_id) or bit
    _save_bit({**current, "tags": tags, "editHistory": [*(current.get("editHistory") or []), {
        "timestamp": _now(), "action": "reparse-tags", "details": {"from": current.get("tags"), "to": tags}}]})
    return {"tags": tags, "status": f"Reparsed tags: {len(tags)} tags (was {len(current.get('tags') or [])})"}


# ─── touchstones ────────────────────────────────────────────────────────────────

def _bits_by_id(conn) -> dict[str, dict]:
    return {r["id"]: {"id": r["id"], "title": r["title"] or "", "fullText": r["full_text"] or "",
                      "summary": r["summary"] or "", "sourceFile": r["source_file"] or ""}
            for r in conn.execute("SELECT id, title, full_text, summary, source_file FROM bits")}


def _write_ts(tid: str, mutate) -> dict | None:
    """Re-read the touchstone, apply `mutate(ts) -> ts | None` (None deletes), write it."""
    now = _now()
    change = ChangeLog()
    with get_conn() as conn:
        found = _find_ts(_read_touchstones(conn), tid)
        if not found:
            return None
        cat, ts = found
        new = mutate(ts)
        if new is not None and new.get("removedBitIds"):
            members = set(new.get("bitIds") or [])  # a current member is never also "removed"
            new = {**new, "removedBitIds": [b for b in new["removedBitIds"] if b not in members]}
        if new is None:
            _delete_touchstone(conn, tid, change)
        else:
            _upsert_touchstone(conn, new, cat, now, change, _ids(conn, "bits"))
        revision = _record_changes(conn, change, now)
    _publish(change, revision)
    return new


def _rel_counts(instances: list[dict]) -> dict:
    return {"sameBitCount": sum(1 for i in instances if i.get("relationship") == "same_bit"),
            "evolvedCount": sum(1 for i in instances if i.get("relationship") == "evolved")}


async def run_refresh_reasons(on_progress, touchstone_id: str, model: str | None) -> dict:
    """Re-verify a touchstone: core/sainted bits are anchors, the rest candidates; rejected
    candidates leave (into removedBitIds), others get the model's confidence; "why matched"
    reasons are replaced (minus ones the user rejected)."""
    with get_conn() as conn:
        found = _find_ts(_read_touchstones(conn), touchstone_id)
        bits = _bits_by_id(conn)
    if not found:
        raise NotFound(f"Touchstone {touchstone_id} not found")
    _, ts = found
    instances = ts.get("instances") or []
    if len(instances) < 2:
        return {"status": "Need at least 2 instances to refresh reasons."}
    fix = _corrector(ts)
    core = set(ts.get("coreBitIds") or [])
    sainted = {i["bitId"] for i in instances if i.get("communionStatus") == "sainted" or i.get("userGraded")}  # your grades anchor
    # An external LLM's verdict is ground truth: accepted bits anchor, and nothing it judged is
    # re-scored or dropped by the local model
    ext = {i["bitId"] for i in instances if i.get("externalVerdict")}
    sainted |= {i["bitId"] for i in instances if i.get("externalVerdict") and (
        i["externalVerdict"].get("accepted") is True or i["externalVerdict"].get("status") == "blessed")}
    all_bits = [bits[i["bitId"]] for i in instances if i.get("bitId") in bits]
    anchors = [b for b in all_bits if b["id"] in core | sainted]
    cands = [b for b in all_bits if b["id"] not in core | sainted]
    if not anchors or not cands:
        anchors, cands = all_bits[:1], all_bits[1:]
    if not cands:
        return {"status": "Nothing to evaluate."}
    anchor_text = "\n\n".join(f'ANCHOR {i + 1} (core bit, from "{b["sourceFile"]}"):\nTitle: {fix(b["title"])}\n{fix(b["fullText"] or b["summary"])}'
                              for i, b in enumerate(anchors))
    cand_text = "\n\n".join(f'CANDIDATE {i + 1} (from "{b["sourceFile"]}"):\nTitle: {fix(b["title"])}\n{fix(b["fullText"] or b["summary"])}'
                            for i, b in enumerate(cands))
    user_reasons = ts.get("userReasons") or []
    ur_block = ("\n\n--- USER-CONFIRMED REASONING ---\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(user_reasons))) if user_reasons else ""
    msg = (f'TOUCHSTONE: "{ts.get("name")}"\n\n--- ANCHOR INSTANCES ({len(anchors)} core/sainted bits) ---\n{anchor_text}{ur_block}'
           f"\n\n--- CANDIDATES TO EVALUATE ({len(cands)}) ---\n{cand_text}")
    on_progress(0, 1, f'Refreshing reasoning for "{ts.get("name")}" ({model or "default model"})…')
    res = await ollama_client.chat_structured(system=SYSTEM_TOUCHSTONE_VERIFY, user=msg, schema=VerifyResult,
                                              model=model, num_predict=4096)
    rejected_reasons = {str(r).lower().strip() for r in ts.get("rejectedReasons") or []}
    reasons = [r for r in res.group_reasoning if r.lower().strip() not in rejected_reasons][:6]
    center_by = (ts.get("center") or {}).get("by")
    if center_by and center_by != "local":
        reasons = []  # an external model wrote these reasons — keep them; only the new bits get judged
    scores: dict[str, tuple[float, str]] = {}
    drop: set[str] = set()
    for c in res.candidates:
        idx = c.candidate - 1
        if not 0 <= idx < len(cands):
            continue
        bid = cands[idx]["id"]
        if c.confidence is not None:
            scores[bid] = (c.confidence, c.relationship or "same_bit")
        if bid in ext:
            scores.pop(bid, None)
            continue
        if c.accepted is False and bid not in core and bid not in sainted:
            drop.add(bid)
    anchor_ids = {b["id"] for b in anchors}
    seen = anchor_ids | {b["id"] for b in cands}

    def mutate(t: dict) -> dict:
        kept = []
        for inst in t.get("instances") or []:
            if inst.get("bitId") in drop:
                continue
            if inst.get("externalVerdict"):
                pass  # keep the external LLM's confidence and relationship
            elif inst.get("bitId") in anchor_ids:
                inst = {**inst, "confidence": 1, "relationship": "same_bit", "localChecked": True}
            elif inst.get("bitId") in scores:
                conf, rel = scores[inst["bitId"]]
                inst = {**inst, "confidence": conf, "relationship": rel, "localChecked": True}
            elif inst.get("bitId") in seen:
                inst = {**inst, "localChecked": True}  # looked at (the model gave no score): not "new" any more
            kept.append(inst)
        avg = sum(i.get("confidence") or 0 for i in kept) / len(kept) if kept else 0
        removed = [b for b in drop if b in (t.get("bitIds") or [])]
        return {**t, "instances": kept, "bitIds": [i["bitId"] for i in kept], "frequency": len(kept),
                "reasonsBitCount": len(kept),  # the size at this refresh: the next one waits for ≥ 25 % change
                "removedBitIds": list(dict.fromkeys([*(t.get("removedBitIds") or []), *removed])),
                "matchInfo": {**(t.get("matchInfo") or {}), "reasons": reasons or (t.get("matchInfo") or {}).get("reasons") or [],
                              "totalMatches": len(kept), **_rel_counts(kept), "avgConfidence": avg,
                              "avgMatchPercentage": round(avg * 100)}}
    _write_ts(touchstone_id, mutate)
    return {"removed": len(drop), "status": f'Refreshed reasoning for "{ts.get("name")}".' +
            (f" Removed {len(drop)} bit(s)." if drop else "")}


async def run_theme_tags(on_progress, touchstone_ids: list[str] | None, model: str | None) -> dict:
    """1-3 theme tags per touchstone (one, or every confirmed/possible one without tags)."""
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
    if touchstone_ids:
        targets = [f[1] for f in (_find_ts(grouped, t) for t in touchstone_ids) if f]
    else:
        targets = [t for cat in ("confirmed", "possible") for t in grouped.get(cat) or [] if not t.get("themeTags")]
    tagged = []
    for n, ts in enumerate(targets, start=1):
        reasons = [*(ts.get("userReasons") or []), *((ts.get("matchInfo") or {}).get("reasons") or [])]
        msg = f'TOUCHSTONE: "{ts.get("name")}"'
        if reasons:
            msg += "\nWHY MATCHED:\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(reasons))
        if ts.get("idealText"):
            msg += f"\nIDEAL TEXT:\n{ts['idealText']}"
        on_progress(n, len(targets), f'Generating tags for "{ts.get("name")}"…')
        try:
            res = await ollama_client.chat_structured(system=SYSTEM_TOUCHSTONE_TAG, user=msg, schema=TagList,
                                                      model=model, num_predict=1024)
        except Exception as exc:
            log.warning("theme tags for %s failed: %s", ts["id"], exc)
            continue
        tags = [t for t in (str(x).lower().strip() for x in res.tags) if t][:3]
        if tags and _write_ts(ts["id"], lambda t, tags=tags: {**t, "themeTags": tags}) is not None:
            tagged.append((ts.get("name"), tags))
    if len(targets) == 1 and tagged:
        status = f'Tagged "{tagged[0][0]}": {", ".join(tagged[0][1])}'
    else:
        status = f"Tagged {len(tagged)}/{len(targets)} touchstone(s)."
    return {"tagged": len(tagged), "status": status}


def _clean_title(raw: str) -> str:
    text = re.sub(r"<think>[\s\S]*?</think>", "", raw or "")
    text = re.sub(r"```[\s\S]*?```", "", text)
    first = next((ln.strip() for ln in text.split("\n") if ln.strip()), "")
    return re.sub(r"""^["'\s*_\-]+|["'\s*_\-]+$""", "", first).strip()


def _valid_title(t: str) -> bool:
    return 3 <= len(t) <= 120 and not re.match(r"^(<think|```)", t, re.I) and bool(re.search(r"[a-z]", t, re.I))


async def run_modernize_titles(on_progress, model: str | None) -> dict:
    """Retitle every touchstone whose name wasn't set by hand (3 tries each, with backoff)."""
    from app.services.touchstone_detection import load_name_cache, save_name_cache
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
    targets = [t for cat in ("confirmed", "possible", "rejected") for t in grouped.get(cat) or []
               if t.get("name") and not t.get("manualName")]
    if not targets:
        return {"done": 0, "status": "No auto-generated titles to modernize (everything is manually edited)."}
    done = failed = 0
    for n, ts in enumerate(targets, start=1):
        reasons = [*(ts.get("userReasons") or []), *((ts.get("matchInfo") or {}).get("reasons") or [])]
        parts = [f'CURRENT TITLE: "{ts.get("name")}"']
        if ts.get("idealText"):
            parts.append(f"IDEAL TEXT:\n{ts['idealText']}")
        if reasons:
            parts.append("WHY MATCHED (reasons these performances are the same bit):\n" +
                         "\n".join(f"{i + 1}. {r}" for i, r in enumerate(reasons)))
        title = ""
        for attempt in range(1, 4):
            on_progress(n, len(targets), f'Modernizing {n}/{len(targets)}{f" [retry {attempt}/3]" if attempt > 1 else ""}: "{(ts.get("name") or "")[:50]}"…')
            try:
                cand = _clean_title(await asyncio.wait_for(
                    ollama_client.chat_text(SYSTEM_MODERNIZE_TITLE, "\n\n".join(parts), model=model, num_predict=128), 90))
                if _valid_title(cand):
                    title = cand
                    break
            except Exception as exc:
                log.warning("modernize %s attempt %d failed: %s", ts["id"], attempt, exc)
            if attempt < 3:
                await asyncio.sleep(1.2 * 2 ** (attempt - 1))
        if not title:
            failed += 1
            continue
        new = _write_ts(ts["id"], lambda t, title=title: {**t, "name": title, "manualName": False, "autoNamed": True})
        if new is not None:
            with get_conn() as conn:
                cache = load_name_cache(conn)
                cache[",".join(sorted(new.get("bitIds") or []))] = title
                save_name_cache(conn, cache)
            done += 1
    return {"done": done, "failed": failed, "status": f"Modernized {done}/{len(targets)} title{'s' if len(targets) != 1 else ''}"
            + (f" ({failed} failed)." if failed else ".")}


def move_bits(source_id: str, target_id: str, bit_ids: list[str], by: str = "external") -> int:
    """Move performances from one touchstone to another (an external "these belong there" verdict).
    They leave the source (into its removedBitIds) and join the target. → number moved."""
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
    src, tgt = _find_ts(grouped, source_id), _find_ts(grouped, target_id)
    if not src or not tgt:
        return 0
    # never into a touchstone that rejected the bit before (two models can't ping-pong it)
    rejected_there = set(tgt[1].get("removedBitIds") or [])
    insts = {i["bitId"]: i for i in src[1].get("instances") or [] if i.get("bitId") in set(bit_ids) and i["bitId"] not in rejected_there}
    if not insts:
        return 0

    def add(t):
        ids, out = list(t.get("bitIds") or []), list(t.get("instances") or [])
        for b, inst in insts.items():
            if b not in ids:
                out.append({**inst, "instanceNumber": len(out) + 1, "communionStatus": None, "externalVerdict": None})
                ids.append(b)
        return {**t, "instances": out, "bitIds": ids, "frequency": len(out)}

    def remove(t):
        out = [i for i in t.get("instances") or [] if i.get("bitId") not in insts]
        if not out and not t.get("manual"):
            return None
        return {**t, "instances": out, "bitIds": [i["bitId"] for i in out], "frequency": len(out),
                "coreBitIds": [b for b in t.get("coreBitIds") or [] if b not in insts],
                "removedBitIds": list(dict.fromkeys([*(t.get("removedBitIds") or []), *insts]))}
    _write_ts(target_id, add)
    _write_ts(source_id, remove)
    from app.services import activity
    activity.emit("step", f'Moved {len(insts)} bit(s) from "{src[1].get("name")}" to "{tgt[1].get("name")}" ({by} verdict)')
    return len(insts)


def link_related(a_id: str, b_id: str) -> None:
    """Link two touchstones as related (flow neighbours), both ways."""
    for x, y in ((a_id, b_id), (b_id, a_id)):
        _write_ts(x, lambda t, y=y: {**t, "relatedTouchstoneIds": list(dict.fromkeys([*(t.get("relatedTouchstoneIds") or []), y]))})


def set_category(touchstone_id: str, category: str, note: str = "") -> bool:
    """Move a touchstone to confirmed / possible / rejected."""
    now = _now()
    change = ChangeLog()
    with get_conn() as conn:
        found = _find_ts(_read_touchstones(conn), touchstone_id)
        if not found or found[0] == category:
            return False
        ts = {**found[1], "category": category}
        if note:
            ts["rejectedNote"] = note
        if category == "rejected":
            from app.services.touchstone_detection import with_rejection_memory
            ids = list(dict.fromkeys([*(ts.get("bitIds") or []), *(i.get("bitId") for i in ts.get("instances") or [])]))
            rows = conn.execute(f"SELECT id, title, full_text, source_file FROM bits WHERE id IN ({','.join('?' * len(ids))})", ids).fetchall() if ids else []
            ts = with_rejection_memory(ts, {r[0]: {"title": r[1], "fullText": r[2], "sourceFile": r[3]} for r in rows})
        _upsert_touchstone(conn, ts, category, now, change, _ids(conn, "bits"))
        revision = _record_changes(conn, change, now)
    _publish(change, revision)
    return True


def merge_trusted(source_id: str, target_id: str, by: str = "external") -> dict:
    """Merge without asking the local model — for merges an external LLM already called "the same
    joke" (Autofix). The source's bits join the target (except ones the target removed before),
    reasons / tags / links are combined, the source is deleted."""
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
    src, tgt = _find_ts(grouped, source_id), _find_ts(grouped, target_id)
    if not src or not tgt:
        raise NotFound("Source or target touchstone not found")
    source, target = src[1], tgt[1]
    added = []

    def mutate(t: dict) -> dict:
        insts, ids = list(t.get("instances") or []), list(t.get("bitIds") or [])
        removed = set(t.get("removedBitIds") or [])
        for inst in source.get("instances") or []:
            b = inst.get("bitId")
            if b and b not in ids and b not in removed:
                insts.append({**inst, "instanceNumber": len(insts) + 1})
                ids.append(b)
                added.append(b)
        def union(key):
            return list(dict.fromkeys([*(t.get(key) or []), *(source.get(key) or [])]))
        return {**t, "instances": insts, "bitIds": ids, "frequency": len(insts),
                "sourceCount": len({i.get("sourceFile") for i in insts}),
                "userReasons": union("userReasons"), "themeTags": union("themeTags"),
                "relatedTouchstoneIds": [x for x in union("relatedTouchstoneIds") if x not in (source_id, target_id)],
                "autofixSuggestions": [x for x in t.get("autofixSuggestions") or [] if x.get("touchstoneId") != source_id],
                "matchInfo": {**(t.get("matchInfo") or {}), **_rel_counts(insts)}}
    _write_ts(target_id, mutate)
    _write_ts(source_id, lambda t: None)
    from app.services import activity
    activity.emit("step", f'Merged "{source.get("name")}" into "{target.get("name")}" ({by} verdict, no local check): '
                  f"{len(added)} bit(s) joined")
    return {"accepted": len(added), "rejected": 0, "trusted": True,
            "status": f'Merged "{source.get("name")}" into "{target.get("name")}" — {len(added)} bit(s) joined ({by} verdict).'}


async def run_merge(on_progress, source_id: str, target_id: str, model: str | None) -> dict:
    """Merge source into target: the LLM verifies which of the source's bits are the target's
    joke; accepted ones join the target, the source is deleted."""
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
        bits = _bits_by_id(conn)
    src, tgt = _find_ts(grouped, source_id), _find_ts(grouped, target_id)
    if not src or not tgt:
        raise NotFound("Source or target touchstone not found")
    source, target = src[1], tgt[1]
    in_target = {i.get("bitId") for i in target.get("instances") or []}
    group = [bits[i["bitId"]] for i in target.get("instances") or [] if i.get("bitId") in bits]
    rejected_here = set(target.get("removedBitIds") or [])  # a bit the target rejected doesn't come back
    cands = [(i, bits[i["bitId"]]) for i in source.get("instances") or []
             if i.get("bitId") not in in_target and i.get("bitId") not in rejected_here and i.get("bitId") in bits]

    def remove_source() -> None:
        _write_ts(source_id, lambda t: None)

    if not cands:
        remove_source()
        return {"accepted": len(source.get("instances") or []), "rejected": 0,
                "status": f'Merged "{source.get("name")}" into "{target.get("name")}" (all bits already present).'}
    fix = _corrector(target)
    group_text = "\n\n".join(f'EXISTING {i + 1} (from "{b["sourceFile"]}"):\nTitle: {fix(b["title"])}\n{fix(b["fullText"] or b["summary"])}'
                             for i, b in enumerate(group))
    cand_text = "\n\n".join(f'CANDIDATE {i + 1} (from "{b["sourceFile"]}"):\nTitle: {fix(b["title"])}\n{fix(b["fullText"] or b["summary"])}'
                            for i, (_, b) in enumerate(cands))
    rej = target.get("rejectedReasons") or []
    rej_block = ("\n\n--- REJECTED REASONING ---\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(rej))) if rej else ""
    msg = (f'TOUCHSTONE: "{target.get("name")}"\n\n--- EXISTING GROUP ({len(group)} instances) ---\n{group_text}'
           f"\n\n--- CANDIDATES TO EVALUATE ({len(cands)}) ---\n{cand_text}{rej_block}")
    on_progress(0, 1, f'Verifying merge: "{source.get("name")}" → "{target.get("name")}"…')
    res = await ollama_client.chat_structured(system=SYSTEM_TOUCHSTONE_VERIFY, user=msg, schema=VerifyResult, model=model)
    rejected = {str(r).lower().strip() for r in rej}
    reasons = [r for r in res.group_reasoning if r.lower().strip() not in rejected][:6]
    accepted = []
    for c in res.candidates:
        idx = c.candidate - 1
        if 0 <= idx < len(cands) and c.accepted:
            accepted.append({**cands[idx][0], "relationship": c.relationship or "same_bit", "confidence": c.confidence or 0.8})

    def mutate(t: dict) -> dict:
        insts, ids = list(t.get("instances") or []), list(t.get("bitIds") or [])
        for inst in accepted:
            if inst["bitId"] not in ids:
                insts.append({**inst, "instanceNumber": len(insts) + 1})
                ids.append(inst["bitId"])
        return {**t, "instances": insts, "bitIds": ids, "frequency": len(insts),
                "sourceCount": len({i.get("sourceFile") for i in insts}),
                "matchInfo": {**(t.get("matchInfo") or {}), "reasons": reasons, **_rel_counts(insts)}}
    _write_ts(target_id, mutate)
    remove_source()
    return {"accepted": len(accepted), "rejected": len(cands) - len(accepted),
            "status": f'Merged {len(accepted)}/{len(cands)} bits from "{source.get("name")}" into "{target.get("name")}".'}
