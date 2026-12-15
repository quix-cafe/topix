"""Hunt: find the same joke across transcripts (server job).

Port of the browser hunt (features/touchstones/useHunting.js + engine/huntRunner.js), with
identical semantics:

1. Candidates: hybrid retrieval (dense + BM25, cross-transcript) plus the anchor bit of the
   nearest confirmed touchstones; pairs already in `matches` are skipped; 5 candidates per
   LLM batch.
2. Judge: SYSTEM_HUNT_BATCH (moved here from src/llm/prompts.js) with the user's selected
   model — Ollama or a passthru model (`claude`, `gemini:neon-high`, …).
3. Keep same_bit/evolved ≥ 75 %, then cap each score by actual word overlap
   (`recalc_match_scores` = engine/touchstoneDetector.recalcMatchScores).
4. Absorb: ≥ 90 % same_bit matches pull a bit into a *confirmed* touchstone when the other
   end is core / sainted / blessed there; orphans with ≥ 90 % matches to 2+ members of one
   touchstone join it (convergent evidence).

Every batch is written in its own transaction through the vault model, so it lands in the
change feed and all open tabs update live; a cancelled job keeps what it already found.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import re
import threading
import time
import uuid
from collections.abc import Callable

from pydantic import BaseModel, Field

from app.db.connection import get_conn
from app.ml.embeddings import rebuild_touchstone_centroids, sync_bit_embeddings
from app.ml.llm import ollama_client
from app.ml.retrieval import find_hybrid_bit_candidates, find_nearest_touchstones
from app.services import vault_events
from app.services.vault_model import (
    ChangeLog,
    _ids,
    _read_touchstones,
    _record_changes,
    _upsert_bit,
    _upsert_match,
    _upsert_touchstone,
)

log = logging.getLogger(__name__)

BATCH_SIZE = 5
MIN_PERCENT = 75
ABSORB_PERCENT = 90
LIVE_ABSORB_PERCENT = 85  # live matching / auto-assign
LIVE_TOP_K = 10
MIN_WORDS = 15

# The browser's SYSTEM_HUNT_BATCH (formerly src/llm/prompts.js), except the response format line, which
# asks for an object (Ollama enforces it as a JSON schema; passthru models get it in the prompt).
SYSTEM_HUNT_BATCH = """You compare a SOURCE comedy bit against CANDIDATES to find the SAME JOKE across performances by Kai (she/her).

"Same joke" = same comedic PREMISE leading to the same core PUNCHLINE/PAYOFF. A fan would say "she's doing that bit again." A tightened rewrite or extended version counts.

NOT the same joke:
- Same broad topic but different setups or different punchlines
- Similar vocabulary but different comedic points
- Shared subject matter without shared joke structure
- Two bits about "dating" or "work" are NOT the same joke unless the specific setup and punchline match

SHORT OR FRAGMENTARY BITS: If the source or a candidate is very short (under ~30 words) or lacks a clear punchline, do NOT match it. A vague fragment could fit many bits — require unmistakable specific wording to confirm.

SCORING GUIDE — be conservative, most pairs are NOT matches:
- 95-100 "same_bit": near-verbatim, shares specific punchline phrases/words
- 90-94 "same_bit": same setup AND same punchline, clearly reworded
- 80-89 "evolved": same premise and payoff, but delivery/structure meaningfully changed
- 70-79 "evolved": recognizably the same core joke, substantially reworked
- <70: do NOT include. If in doubt, leave it out.

A high score requires SPECIFIC shared elements (a particular punchline, a specific callback, a named scenario), not just shared topic or tone. Two bits about the same subject with different punchlines are <70.

Respond: {"matches": [{"candidate": <number>, "match_percentage": <70-100>, "relationship": "<type>", "reason": "<1 sentence citing the specific shared punchline or premise>"}]}
{"matches": []} if nothing matches. JSON only. Only same_bit or evolved — no "related" matches."""


class HuntHit(BaseModel):
    candidate: int
    match_percentage: float
    relationship: str = "none"  # lenient: off-list values are filtered, not a failed batch
    reason: str = ""


class HuntHits(BaseModel):
    matches: list[HuntHit] = Field(default_factory=list)


# ─── score validation (= engine/touchstoneDetector.recalcMatchScores) ───────────

_STOP = {"that", "this", "with", "have", "from", "they", "been", "were", "will", "would", "could", "should",
         "their", "there", "about", "which", "when", "what", "just", "like", "know", "going", "really",
         "right", "think", "because", "people", "thing", "things"}


def _word_bag(text: str | None) -> set[str]:
    # ASCII \W like JS's /\W+/
    return {w for w in re.split(r"\W+", (text or "").lower(), flags=re.ASCII) if len(w) >= 4 and w not in _STOP}


def _overlap(a: set[str], b: set[str]) -> float:
    if not a or not b:
        return 0.0
    return len(a & b) / max(len(a), len(b))


def recalc_match_scores(matches: list[dict], text_by_id: dict[str, str]) -> list[dict]:
    """Cap LLM percentages by actual word overlap; drop < 50 %; same_bit < 70 → evolved."""
    out = []
    for m in matches:
        src, tgt = text_by_id.get(m["sourceId"]), text_by_id.get(m["targetId"])
        if not src or not tgt:
            out.append(m)
            continue
        overlap = _overlap(_word_bag(src), _word_bag(tgt))
        ceiling = (100 if overlap >= 0.35 else 90 if overlap >= 0.25 else 80 if overlap >= 0.15
                   else 70 if overlap >= 0.10 else 55 if overlap >= 0.06 else 35)
        stored = m.get("matchPercentage") or (m.get("confidence") or 0) * 100
        pct = min(stored, ceiling)
        if pct < 50:
            continue
        rel = "evolved" if pct < 70 and m["relationship"] == "same_bit" else m["relationship"]
        if pct == stored and rel == m["relationship"]:
            out.append(m)
        else:
            out.append({**m, "matchPercentage": pct, "confidence": pct / 100, "relationship": rel,
                        "_priorMatchPercentage": stored, "_priorRelationship": m["relationship"],
                        "_textOverlap": math.floor(overlap * 100 + 0.5)})  # JS Math.round
    return out


# ─── planning ───────────────────────────────────────────────────────────────────

def _bits(conn) -> dict[str, dict]:
    return {
        r["id"]: {"id": r["id"], "title": r["title"] or "", "fullText": r["full_text"] or "",
                  "sourceFile": r["source_file"] or "", "transcriptId": r["transcript_id"]}
        for r in conn.execute("SELECT id, title, full_text, source_file, transcript_id FROM bits")
    }


def _confirmed_anchors(conn) -> dict[str, tuple[str, str]]:
    """Confirmed touchstone → (representative core/most confident bit, its source file)."""
    anchors: dict[str, tuple[str, str]] = {}
    for row in conn.execute(
        """SELECT tb.touchstone_id, tb.bit_id, b.source_file FROM touchstone_bits tb
           JOIN touchstones t ON t.id = tb.touchstone_id JOIN bits b ON b.id = tb.bit_id
           WHERE t.category = 'confirmed' ORDER BY tb.is_core DESC, tb.confidence DESC"""
    ):
        anchors.setdefault(row["touchstone_id"], (row["bit_id"], row["source_file"] or ""))
    return anchors


def hybrid_candidate_ids(conn, bit_id: str, src_file: str, top_k: int, anchors: dict[str, tuple[str, str]],
                         cross_transcript_only: bool = True) -> list[str]:
    """Hybrid neighbours (min score 0.18) + anchors of the 3 nearest confirmed touchstones —
    the list the former /engine/hybrid-candidates route returned."""
    ids = [c.bit_id for c in find_hybrid_bit_candidates(
        conn, source_bit_id=bit_id, top_k=top_k, cross_transcript_only=cross_transcript_only, min_hybrid_score=0.18)]
    seen = set(ids)
    try:
        for nts in find_nearest_touchstones(conn, bit_id=bit_id, top_k=3, min_cosine=0.42):
            anchor = anchors.get(nts.touchstone_id)
            if not anchor or anchor[0] == bit_id or anchor[0] in seen:
                continue
            if cross_transcript_only and src_file and anchor[1] == src_file:
                continue
            seen.add(anchor[0])
            ids.append(anchor[0])
    except Exception:  # no vectors yet for this bit / touchstones
        pass
    return ids


class Cancelled(Exception):
    pass


def plan_batches(conn, transcript: dict | None = None, on_step: Callable[[int, int], None] | None = None,
                 stop: threading.Event | None = None) -> tuple[list[tuple[dict, list[dict]]], dict[str, dict], str | None]:
    """→ (batches [(source bit, candidate bits)], bits by id, reason when there is nothing to do).
    Slow for a whole-vault hunt (~40 ms retrieval per bit): run it off the event loop."""
    bits = _bits(conn)
    if transcript:
        name, tid = transcript.get("name"), transcript.get("id")
        sources = [b for b in bits.values() if b["sourceFile"] == name or (tid and b["transcriptId"] == tid)]
        if not sources:
            return [], bits, f'No bits found for "{name}".'
        source_ids = {b["id"] for b in sources}
        if len(bits) == len(source_ids):
            return [], bits, "Need bits from at least 1 other transcript."
        top_k = 15
    else:
        sources = list(bits.values())
        source_ids = None
        if len({b["sourceFile"] for b in sources}) < 2:
            return [], bits, "Need bits from at least 2 transcripts."
        top_k = 16

    existing = {r[0] for r in conn.execute("SELECT pair_key FROM matches")}
    anchors = _confirmed_anchors(conn)
    batches = []
    for n, bit in enumerate(sources):
        if stop is not None and stop.is_set():
            raise Cancelled
        if on_step and n % 25 == 0:
            on_step(n, len(sources))
        cands = []
        for cid in hybrid_candidate_ids(conn, bit["id"], bit["sourceFile"], top_k, anchors):
            cand = bits.get(cid)
            if not cand:
                continue
            if source_ids is not None and cid in source_ids:
                continue  # transcript hunt: only compare against other transcripts
            if source_ids is None and cand["sourceFile"] == bit["sourceFile"]:
                continue
            if ":".join(sorted((bit["id"], cid))) in existing:
                continue
            cands.append(cand)
        for i in range(0, len(cands), BATCH_SIZE):
            chunk = cands[i:i + BATCH_SIZE]
            batches.append((bit, chunk))
            existing.update(":".join(sorted((bit["id"], c["id"]))) for c in chunk)
    if not batches:
        return [], bits, (f'All pairs for "{transcript.get("name")}" already compared.' if transcript
                          else "All cross-transcript pairs already compared.")
    return batches, bits, None


# ─── judging ────────────────────────────────────────────────────────────────────

def batch_prompt(source: dict, candidates: list[dict]) -> str:
    # Only title + full text — tags/keywords/summary bias toward topic matching
    cand = "\n\n".join(f"CANDIDATE {i + 1}:\nTitle: {c['title']}\nFull text: {c['fullText']}"
                       for i, c in enumerate(candidates))
    return f"SOURCE BIT:\nTitle: {source['title']}\nFull text: {source['fullText']}\n\n{cand}"


async def judge_batch(source: dict, candidates: list[dict], model: str | None, user_msg: str) -> tuple[list[dict], str]:
    """→ (raw same_bit/evolved ≥ 75 % matches in client shape, raw response for display)."""
    resp = await ollama_client.chat_structured(
        system=SYSTEM_HUNT_BATCH, user=user_msg, schema=HuntHits, model=model, think=False)
    found = []
    for hit in resp.matches:
        idx = hit.candidate - 1
        if idx < 0 or idx >= len(candidates):
            continue
        pct = round(hit.match_percentage)
        if pct < MIN_PERCENT or hit.relationship not in ("same_bit", "evolved"):
            continue
        found.append({
            "id": uuid.uuid4().hex[:8], "sourceId": source["id"], "targetId": candidates[idx]["id"],
            "confidence": pct / 100, "matchPercentage": pct, "relationship": hit.relationship,
            "reason": hit.reason or "", "timestamp": int(time.time() * 1000),
        })
    return found, resp.model_dump_json(indent=2)


# ─── absorption (= useHunting absorbIntoConfirmed / absorbIntoTouchstones / autoAbsorbConvergent) ──

def _blessed_ids(ts: dict) -> set[str]:
    return set(ts.get("coreBitIds") or []) | {
        i.get("bitId") for i in ts.get("instances") or [] if i.get("communionStatus") in ("sainted", "blessed")}


def _add_member(ts: dict, bit: dict, pct: float, rel: str) -> dict:
    instances = list(ts.get("instances") or [])
    instances.append({"bitId": bit["id"], "sourceFile": bit["sourceFile"], "title": bit["title"],
                      "instanceNumber": len(instances) + 1, "confidence": pct / 100, "relationship": rel})
    return {**ts, "bitIds": [*(ts.get("bitIds") or []), bit["id"]], "instances": instances,
            "frequency": len(instances)}


class Absorber:
    """Touchstone membership edits for one transaction: load once, apply rules, write the
    touched touchstones through the vault model."""

    def __init__(self, conn, bits: dict[str, dict]):
        self.conn, self.bits = conn, bits
        grouped = _read_touchstones(conn)
        self.by_id: dict[str, tuple[str, dict]] = {
            t["id"]: (cat, t) for cat in ("confirmed", "possible") for t in grouped.get(cat) or []}
        self.changed: set[str] = set()
        self.notes: list[str] = []

    def members(self) -> set[str]:
        return {b for _, ts in self.by_id.values() for b in ts.get("bitIds") or []}

    def join(self, tid: str, bit: dict, pct: float, rel: str) -> bool:
        cat, ts = self.by_id[tid]
        if bit["id"] in (ts.get("bitIds") or []) or bit["id"] in (ts.get("removedBitIds") or []):
            return False
        self.by_id[tid] = (cat, _add_member(ts, bit, pct, rel))
        self.changed.add(tid)
        self.notes.append(f'"{bit["title"]}" → {cat} "{ts.get("name")}" ({round(pct)}% {rel})')
        return True

    def strong(self, bit_id: str, targets: list[tuple[str, float, str]], confirmed_only: bool) -> int:
        """Join every touchstone that holds a strong-match target — for a confirmed touchstone
        only when that target is core / sainted / blessed there (absorbIntoTouchstones;
        absorbIntoConfirmed when confirmed_only)."""
        bit = self.bits.get(bit_id)
        if not bit:
            return 0
        done: set[str] = set()
        for target_id, pct, rel in targets:
            for tid, (cat, ts) in list(self.by_id.items()):
                if tid in done or (confirmed_only and cat != "confirmed"):
                    continue
                if target_id not in (ts.get("bitIds") or []):
                    continue
                if cat == "confirmed" and target_id not in _blessed_ids(ts):
                    continue
                if self.join(tid, bit, pct, rel):
                    done.add(tid)
        return len(done)

    def convergent(self) -> int:
        """An orphan with ≥ 90 % matches to 2+ members of one touchstone joins it."""
        member_of: dict[str, str] = {}
        for tid, (_, ts) in self.by_id.items():
            for b in ts.get("bitIds") or []:
                member_of[b] = tid
        hits: dict[str, dict[str, list[tuple[float, str]]]] = {}
        for r in self.conn.execute("SELECT source_id, target_id, match_percentage, confidence, relationship FROM matches"):
            pct = r["match_percentage"] or (r["confidence"] or 0) * 100
            if pct < ABSORB_PERCENT:
                continue
            for bit_id, other in ((r["source_id"], r["target_id"]), (r["target_id"], r["source_id"])):
                if bit_id in member_of or other not in member_of:
                    continue
                hits.setdefault(bit_id, {}).setdefault(member_of[other], []).append((round(pct), r["relationship"] or "same_bit"))
        joined = 0
        for bit_id, per_ts in hits.items():
            bit = self.bits.get(bit_id)
            if not bit:
                continue
            for tid, targets in per_ts.items():
                if len(targets) >= 2 and self.join(tid, bit, *max(targets)):
                    joined += 1
                    break  # one touchstone per bit
        return joined

    def write(self, now_ms: int, log_: ChangeLog) -> None:
        bit_ids = _ids(self.conn, "bits")
        for tid in self.changed:
            cat, ts = self.by_id[tid]
            _upsert_touchstone(self.conn, ts, cat, now_ms, log_, bit_ids)


def absorb(conn, new_matches: list[dict], bits: dict[str, dict], now_ms: int, log_: ChangeLog) -> list[str]:
    """Mass-hunt rules: ≥ 90 % same_bit → confirmed only; then convergent."""
    ab = Absorber(conn, bits)
    for m in new_matches:
        if m["matchPercentage"] >= ABSORB_PERCENT and m["relationship"] == "same_bit":
            ab.strong(m["sourceId"], [(m["targetId"], m["matchPercentage"], "same_bit")], confirmed_only=True)
            ab.strong(m["targetId"], [(m["sourceId"], m["matchPercentage"], "same_bit")], confirmed_only=True)
    ab.convergent()
    ab.write(now_ms, log_)
    return ab.notes


def absorb_unmatched(conn, now_ms: int) -> dict:
    """"Auto-assign" (= absorbAllUnmatched): every ≥ 85 % same_bit/evolved match with exactly
    one end in a touchstone pulls the other end in; then convergent absorption."""
    ab = Absorber(conn, _bits(conn))
    in_ts = ab.members()
    count = 0
    for r in conn.execute("SELECT source_id, target_id, match_percentage, confidence, relationship FROM matches "
                          "ORDER BY rowid").fetchall():
        pct = r["match_percentage"] or (r["confidence"] or 0) * 100
        if pct < LIVE_ABSORB_PERCENT or r["relationship"] not in ("same_bit", "evolved"):
            continue
        src, tgt = r["source_id"], r["target_id"]
        for bit_id, target_id in ((tgt, src), (src, tgt)):
            if target_id in in_ts and bit_id not in in_ts and bit_id in ab.bits:
                # Only real joins count (the browser version counted attempts), and a bit no
                # touchstone accepted stays eligible for its other matches.
                if ab.strong(bit_id, [(target_id, round(pct), r["relationship"])], confirmed_only=False):
                    in_ts.add(bit_id)
                    count += 1
                break
    count += ab.convergent()
    change = ChangeLog()
    ab.write(now_ms, change)
    revision = _record_changes(conn, change, now_ms)
    return {"absorbed": count, "joined": ab.notes, "revision": revision, "changed": len(change)}


# ─── saved touchstone links (re-transcribe / re-parse) ──────────────────────────

def reapply_saved_links(transcript_ids: list[str]) -> list[str]:
    """Put new bits back in the touchstones their predecessors belonged to: transcripts keep
    those links (`priorTouchstones`) when their bits are replaced; services/reapply matches
    each to the closest new bit. Runs before matching, so absorption sees the memberships."""
    from app.services import reapply

    with get_conn() as conn:
        pending = [tid for tid in dict.fromkeys(t for t in transcript_ids if t)
                   if (row := conn.execute("SELECT extra_json FROM transcripts WHERE id = ?", (tid,)).fetchone())
                   and json.loads(row[0] or "{}").get("priorTouchstones")]
    out = []
    for tid in pending:
        try:
            out.append(reapply.reapply(tid)["status"])
        except Exception as exc:  # never fail the matching over it
            log.warning("re-applying touchstones to %s failed: %s", tid, exc)
    return out


# ─── the job ────────────────────────────────────────────────────────────────────

ProgressFn = Callable[..., None]


async def run_hunt(on_progress: ProgressFn, model: str | None = None, transcript: dict | None = None) -> dict:
    label = f'"{transcript.get("name")}"' if transcript else "all transcripts"
    reapplied: list[str] = []
    if transcript and transcript.get("id"):
        on_progress(0, 0, f"Re-applying saved touchstone links for {label}…")
        reapplied = await asyncio.to_thread(reapply_saved_links, [transcript["id"]])
    on_progress(0, 0, f"Embedding bits for {label}…")
    with get_conn() as conn:
        await sync_bit_embeddings(conn)

    # Candidate retrieval is CPU/SQLite-bound — in a worker thread so the server stays responsive
    loop = asyncio.get_running_loop()
    stop = threading.Event()

    def step(done: int, of: int) -> None:
        loop.call_soon_threadsafe(on_progress, 0, 0, f"Finding candidates for {label}: {done}/{of} bits")

    def plan():
        with get_conn() as conn:
            # Centroids back the "nearest confirmed touchstone" anchors; touchstone edits made in
            # the browser don't refresh them, so rebuild (≈1 s) before planning.
            rebuild_touchstone_centroids(conn)
            return plan_batches(conn, transcript, on_step=step, stop=stop)

    try:
        batches, bits, nothing = await asyncio.to_thread(plan)
    except asyncio.CancelledError:
        stop.set()  # the thread notices within one bit
        raise
    if nothing:
        return {"batches": 0, "found": 0, "absorbed": 0, "reapplied": reapplied,
                "status": " ".join([*reapplied, nothing])}

    total = len(batches)
    pairs = sum(len(c) for _, c in batches)
    on_progress(0, total, f"{label}: {total} batches, {pairs} candidate pairs", {"found": 0})
    found = absorbed = 0
    for idx, (source, candidates) in enumerate(batches, start=1):
        user_msg = batch_prompt(source, candidates)
        on_progress(idx, total, f'"{source["title"]}" vs {len(candidates)} candidates',
                    {"found": found, "lastPrompt": user_msg, "lastResponse": None})
        try:
            raw, response = await judge_batch(source, candidates, model, user_msg)
        except Exception as exc:  # one bad reply shouldn't end a long hunt
            log.warning("hunt batch %s failed: %s", source["id"], exc)
            on_progress(idx, total, f'Error on "{source["title"]}": {exc}', {"found": found})
            continue
        text = {b["id"]: b["fullText"] for b in (source, *candidates)}
        matches = recalc_match_scores(raw, text)
        recent = [{"sourceTitle": source["title"], "candidateTitle": bits[m["targetId"]]["title"],
                   "percentage": m["matchPercentage"], "relationship": m["relationship"], "reason": m["reason"]}
                  for m in matches]
        if matches:
            now_ms = int(time.time() * 1000)
            change = ChangeLog()
            with get_conn() as conn:
                bit_ids = _ids(conn, "bits")
                saved = [m for m in matches if _upsert_match(conn, m, now_ms, change, bit_ids)]
                joined = absorb(conn, saved, bits, now_ms, change)
                revision = _record_changes(conn, change, now_ms)
            if len(change):
                vault_events.publish({"revision": revision})
            found += len(saved)
            absorbed += len(joined)
            for j in joined:
                log.info("hunt absorb %s", j)
        on_progress(idx, total, f'"{source["title"]}": {len(matches)} match(es)',
                    {"found": found, "lastResponse": response, "recentMatches": recent})

    status = f"Done{' ' + label if transcript else ''}. Found {found} new match{'es' if found != 1 else ''}" + \
        (f", {absorbed} absorbed into touchstones." if absorbed else ".")
    return {"batches": total, "found": found, "absorbed": absorbed, "reapplied": reapplied,
            "status": " ".join([*reapplied, status])}


# ─── live matching of new / edited bits (= useHunting matchBitLive) ─────────────

def _words(text: str | None) -> int:
    return len((text or "").split())  # JS: split(/\s+/).length (≈ same for non-empty text)


async def run_match_bits(on_progress: ProgressFn, bits: list[dict], model: str | None = None) -> dict:
    """Save the given bits (client shape) and match each against the corpus: one LLM call over
    its top cross-transcript candidates (≥ 15 words), keep same_bit/evolved ≥ 75 % after the
    overlap cap, absorb into touchstones on ≥ 85 % matches."""
    now_ms = int(time.time() * 1000)
    change = ChangeLog()
    with get_conn() as conn:
        transcript_ids = _ids(conn, "transcripts")
        for b in bits:
            if b.get("id"):
                _upsert_bit(conn, b, now_ms, change, transcript_ids)
        revision = _record_changes(conn, change, now_ms)
    if len(change):
        vault_events.publish({"revision": revision})

    ids = [b["id"] for b in bits if b.get("id")]
    with get_conn() as conn:
        tids = [r[0] for r in conn.execute(
            "SELECT DISTINCT transcript_id FROM bits WHERE id IN (SELECT value FROM json_each(?))", (json.dumps(ids),))]
    await asyncio.to_thread(reapply_saved_links, tids)
    with get_conn() as conn:
        await sync_bit_embeddings(conn, bit_ids=ids)
    loop = asyncio.get_running_loop()

    def centroids():
        with get_conn() as conn:
            rebuild_touchstone_centroids(conn)
    await loop.run_in_executor(None, centroids)

    found = absorbed = 0
    for n, bit_id in enumerate(ids, start=1):
        def candidates_for():
            with get_conn() as conn:
                corpus = _bits(conn)
                src = corpus.get(bit_id)
                if not src or _words(src["fullText"]) < MIN_WORDS:
                    return src, [], corpus
                if not any(b["sourceFile"] != src["sourceFile"] for b in corpus.values()):
                    return src, [], corpus
                cids = hybrid_candidate_ids(conn, bit_id, src["sourceFile"], LIVE_TOP_K, _confirmed_anchors(conn))
                cands = [corpus[c] for c in cids if c in corpus and corpus[c]["sourceFile"] != src["sourceFile"]
                         and _words(corpus[c]["fullText"]) >= MIN_WORDS]
                return src, cands, corpus

        src, cands, corpus = await loop.run_in_executor(None, candidates_for)
        if not src or not cands:
            continue
        on_progress(n, len(ids), f'Matching "{src["title"]}" — batch comparing {len(cands)} candidates...')
        user_msg = batch_prompt(src, cands)
        try:
            raw, _ = await judge_batch(src, cands, model, user_msg)
        except Exception as exc:
            log.warning("live match %s failed: %s", bit_id, exc)
            continue
        matches = recalc_match_scores(raw, {b["id"]: b["fullText"] for b in (src, *cands)})
        if not matches:
            continue
        now_ms = int(time.time() * 1000)
        change = ChangeLog()
        with get_conn() as conn:
            known = _ids(conn, "bits")
            saved = [m for m in matches if _upsert_match(conn, m, now_ms, change, known)]
            ab = Absorber(conn, corpus)
            strong = [(m["targetId"], m["matchPercentage"], m["relationship"]) for m in saved
                      if m["matchPercentage"] >= LIVE_ABSORB_PERCENT]
            absorbed += ab.strong(bit_id, strong, confirmed_only=False) if strong else 0
            ab.write(now_ms, change)
            revision = _record_changes(conn, change, now_ms)
        if len(change):
            vault_events.publish({"revision": revision})
        found += len(saved)
        on_progress(n, len(ids), f'Matched "{src["title"]}" — {len(saved)} match(es) from {len(cands)} candidates',
                    {"found": found})
    return {"bits": len(ids), "found": found, "absorbed": absorbed}
