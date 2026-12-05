"""Structured LLM joke matcher using Ollama native JSON Schema enforcement."""

from __future__ import annotations

import sqlite3
import time
import uuid
from typing import Literal

from pydantic import BaseModel, Field

from app.config import settings
from app.ml.llm import OllamaClient, ollama_client
from app.ml.retrieval import BitCandidate, find_nearest_touchstones


# ─── Pydantic Structured Output Schemas ───────────────────────────────────────


class BatchMatchHit(BaseModel):
    candidate: int = Field(..., ge=1, description="1-indexed candidate number")
    match_percentage: int = Field(..., ge=0, le=100)
    relationship: Literal["same_bit", "evolved", "related", "none"]
    shared_premise: str = Field(default="", description="Specific shared comedic setup/premise")
    shared_punchline: str = Field(default="", description="Specific shared punchline/payoff")
    reason: str = Field(..., description="1 concise sentence citing the specific shared joke element")


class BatchMatchResponse(BaseModel):
    matches: list[BatchMatchHit] = Field(default_factory=list)


class PairVerifyResponse(BaseModel):
    is_same_joke: bool
    match_percentage: int = Field(..., ge=0, le=100)
    relationship: Literal["same_bit", "evolved", "related", "none"]
    shared_premise: str = ""
    shared_punchline: str = ""
    reason: str


class TouchstoneFitResponse(BaseModel):
    belongs: bool
    match_percentage: int = Field(..., ge=0, le=100)
    relationship: Literal["same_bit", "evolved", "related", "none"]
    reason: str


# ─── Prompts ──────────────────────────────────────────────────────────────────

SYSTEM_HUNT_BATCH_V2 = """You compare a SOURCE stand-up comedy bit against CANDIDATES to find the SAME JOKE across performances by Kai (she/her).

"Same joke" = same comedic PREMISE leading to the same core PUNCHLINE or PAYOFF. A comedy fan would say "she's doing that bit again." Tightened rewrites or extended versions count.

NOT the same joke:
- Same broad topic (e.g., dating, transness, disability, work) with different setups or punchlines
- Similar vocabulary or tone making different comedic points
- Short fragments (<30 words) without an unmistakable shared punchline

SCORING (conservative — most pairs are NOT matches):
- 90-100 "same_bit": same setup AND same punchline (near-verbatim or reworded)
- 75-89 "evolved": same premise and payoff, delivery/structure meaningfully reworked
- <75: omit from matches (do NOT include "related" or "none").

Only return candidates with match_percentage >= 75 and relationship in ["same_bit", "evolved"]."""

SYSTEM_PAIR_VERIFY_V2 = """You are a strict comedy bit verification judge for stand-up comedian Kai (she/her).
Decide if BIT A and BIT B are the SAME JOKE (same comedic premise leading to the same core punchline/payoff).
Same broad topic with different punchlines is NOT the same joke — mark is_same_joke=false and relationship="related" or "none".
Cite the specific shared premise and punchline if they match."""

SYSTEM_TOUCHSTONE_FIT_V2 = """You judge whether a stand-up comedy BIT is a performance of an existing confirmed TOUCHSTONE (recurring joke) by Kai (she/her).
Be STRICT: same broad topic is NOT enough. The bit must share the specific comedic premise and core punchline/payoff described by the touchstone's anchor/ideal text and user criteria."""


# ─── Matching Operations ──────────────────────────────────────────────────────


async def judge_bit_candidates(
    source_bit: dict,
    candidates: list[BitCandidate],
    client: OllamaClient | None = None,
    model: str | None = None,
    verify_borderline: bool = True,
) -> list[dict]:
    """Compare a source bit against a small batch (<=4) of candidates with strict JSON schema."""
    llm = client or ollama_client
    cand_blocks = "\n\n".join(
        f"CANDIDATE {i + 1}:\nTitle: {c.title}\nFull text: {c.full_text}"
        for i, c in enumerate(candidates)
    )
    user_msg = (
        f"SOURCE BIT:\nTitle: {source_bit['title']}\nFull text: {source_bit['full_text']}\n\n"
        f"{cand_blocks}"
    )

    resp = await llm.chat_structured(
        system=SYSTEM_HUNT_BATCH_V2,
        user=user_msg,
        schema=BatchMatchResponse,
        model=model,
        think=False,
        num_predict=1024,
    )

    accepted: list[dict] = []
    for hit in resp.matches:
        idx = hit.candidate - 1
        if idx < 0 or idx >= len(candidates):
            continue
        if hit.relationship not in ("same_bit", "evolved") or hit.match_percentage < 75:
            continue

        cand = candidates[idx]
        mp = hit.match_percentage
        rel = hit.relationship
        reason = hit.reason
        premise = hit.shared_premise
        punchline = hit.shared_punchline

        # Borderline tie-breaker: run a short thinking verification when 75 <= mp <= 84
        if verify_borderline and 75 <= mp <= 84:
            pair_msg = (
                f"BIT A:\nTitle: {source_bit['title']}\nFull text: {source_bit['full_text']}\n\n"
                f"BIT B:\nTitle: {cand.title}\nFull text: {cand.full_text}"
            )
            verdict = await llm.chat_structured(
                system=SYSTEM_PAIR_VERIFY_V2,
                user=pair_msg,
                schema=PairVerifyResponse,
                model=model,
                think=True,
                num_predict=1024,
            )
            if not verdict.is_same_joke or verdict.match_percentage < 75 or verdict.relationship not in ("same_bit", "evolved"):
                continue
            mp = verdict.match_percentage
            rel = verdict.relationship
            reason = verdict.reason
            premise = verdict.shared_premise or premise
            punchline = verdict.shared_punchline or punchline

        accepted.append(
            {
                "id": uuid.uuid4().hex[:8],
                "source_id": source_bit["id"],
                "target_id": cand.bit_id,
                "pair_key": ":".join(sorted((source_bit["id"], cand.bit_id))),
                "confidence": round(mp / 100.0, 3),
                "match_percentage": mp,
                "relationship": rel,
                "shared_premise": premise,
                "shared_punchline": punchline,
                "reason": reason,
                "dense_score": cand.dense_score,
                "bm25_score": cand.bm25_score,
                "hybrid_score": cand.hybrid_score,
                "model": model or settings.llm_model,
                "timestamp": int(time.time() * 1000),
            }
        )

    return accepted


async def match_bit_to_confirmed_touchstones(
    conn: sqlite3.Connection,
    bit_id: str,
    top_k: int = 3,
    client: OllamaClient | None = None,
    model: str | None = None,
) -> list[dict]:
    """
    Fast-path: check a bit directly against its top-K nearest confirmed touchstone centroids.
    Returns verified touchstone match suggestions.
    """
    llm = client or ollama_client
    bit = conn.execute(
        "SELECT id, title, full_text, source_file FROM bits WHERE id = ?",
        (bit_id,),
    ).fetchone()
    if bit is None:
        return []

    ts_cands = find_nearest_touchstones(conn, bit_id, top_k=top_k, min_cosine=0.45)
    suggestions: list[dict] = []

    for tc in ts_cands:
        ts_row = conn.execute(
            "SELECT user_reasons_json, match_info_json FROM touchstones WHERE id = ?",
            (tc.touchstone_id,),
        ).fetchone()
        # Grab 1 core/anchor bit if no ideal_text is available
        anchor_text = tc.ideal_text
        if not anchor_text:
            anchor = conn.execute(
                """
                SELECT b.full_text FROM touchstone_bits tb
                JOIN bits b ON b.id = tb.bit_id
                WHERE tb.touchstone_id = ?
                ORDER BY tb.is_core DESC, tb.confidence DESC
                LIMIT 1
                """,
                (tc.touchstone_id,),
            ).fetchone()
            anchor_text = anchor["full_text"] if anchor else ""

        user_msg = (
            f"TOUCHSTONE: {tc.name}\n"
            f"USER CRITERIA: {ts_row['user_reasons_json'] if ts_row else '[]'}\n"
            f"IDEAL / ANCHOR TEXT:\n{anchor_text}\n\n"
            f"CANDIDATE BIT:\nTitle: {bit['title']}\nFull text: {bit['full_text']}"
        )
        verdict = await llm.chat_structured(
            system=SYSTEM_TOUCHSTONE_FIT_V2,
            user=user_msg,
            schema=TouchstoneFitResponse,
            model=model,
            think=False,
            num_predict=512,
        )
        if verdict.belongs and verdict.match_percentage >= 75:
            suggestions.append(
                {
                    "touchstone_id": tc.touchstone_id,
                    "touchstone_name": tc.name,
                    "cosine_score": tc.cosine_score,
                    "match_percentage": verdict.match_percentage,
                    "relationship": verdict.relationship,
                    "reason": verdict.reason,
                }
            )

    suggestions.sort(key=lambda s: s["match_percentage"], reverse=True)
    return suggestions
