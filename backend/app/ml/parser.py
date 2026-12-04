"""Single-pass sentence-indexed comedy transcript parser.

Instead of asking the LLM to re-emit verbatim fullText (v1's #1 cause of truncation,
freezes, and fuzzy-matching drift), v2 splits the transcript into numbered utterances
and asks the LLM (via strict Ollama JSON Schema) for utterance index ranges + metadata.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
import uuid
from dataclasses import dataclass

from pydantic import BaseModel, Field

from app.config import settings
from app.db.connection import rebuild_bit_fts
from app.ml.llm import OllamaClient, ollama_client


# ─── Utterance Splitter ───────────────────────────────────────────────────────

# Split on sentence-ending punctuation followed by whitespace, or blank lines.
_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+|\n+")


@dataclass
class Utterance:
    idx: int
    text: str
    start_char: int
    end_char: int
    start_ms: int | None = None
    end_ms: int | None = None


def split_into_utterances(
    text: str,
    min_utterance_chars: int = 65,
    max_utterance_chars: int = 190,
) -> list[Utterance]:
    """
    Deterministically split a transcript into clean ~90-240 char utterances with
    exact character offsets into `text`.

    Whisper/ASR transcripts often have one short line per phrase (~15-30 chars);
    merging adjacent short sentences keeps utterance counts compact (~40-80 per set)
    so the LLM tracks premise transitions accurately.
    """
    if not text or not text.strip():
        return []

    raw_spans: list[tuple[int, int]] = []
    pos = 0
    for m in _SENTENCE_SPLIT_RE.finditer(text):
        seg_end = m.start()
        if seg_end > pos:
            raw_spans.append((pos, seg_end))
        pos = m.end()
    if pos < len(text):
        raw_spans.append((pos, len(text)))

    # 1. Sub-split very long run-on segments at word boundaries
    atomic_spans: list[tuple[int, int]] = []
    for s, e in raw_spans:
        while s < e and text[s].isspace():
            s += 1
        while e > s and text[e - 1].isspace():
            e -= 1
        if s >= e:
            continue
        if e - s <= max_utterance_chars:
            atomic_spans.append((s, e))
            continue
        cur = s
        while cur < e:
            if e - cur <= max_utterance_chars:
                atomic_spans.append((cur, e))
                break
            split_at = text.rfind(" ", cur, cur + max_utterance_chars)
            if split_at <= cur:
                split_at = cur + max_utterance_chars
            atomic_spans.append((cur, split_at))
            cur = split_at + 1

    # 2. Merge adjacent short ASR lines up to min_utterance_chars (never exceeding max_utterance_chars)
    merged_spans: list[tuple[int, int]] = []
    for s, e in atomic_spans:
        if not merged_spans:
            merged_spans.append((s, e))
            continue
        prev_s, prev_e = merged_spans[-1]
        if (prev_e - prev_s) < min_utterance_chars and (e - prev_s) <= max_utterance_chars:
            merged_spans[-1] = (prev_s, e)
        else:
            merged_spans.append((s, e))

    utterances: list[Utterance] = []
    for s, e in merged_spans:
        display = re.sub(r"\s+", " ", text[s:e]).strip()
        if display:
            utterances.append(Utterance(idx=len(utterances), text=display, start_char=s, end_char=e))
    return utterances


def format_numbered_utterances(utterances: list[Utterance]) -> str:
    return "\n".join(f"[{u.idx}] {u.text}" for u in utterances)


# ─── Pydantic Structured Output Schema ────────────────────────────────────────


class IndexedBit(BaseModel):
    start_idx: int = Field(..., ge=0, description="First utterance index belonging to this bit (inclusive)")
    end_idx: int = Field(..., ge=0, description="Last utterance index belonging to this bit (inclusive)")
    title: str = Field(..., description="Short 2-5 word name for ONE single joke/premise (never combine two jokes with '&' or 'and')")
    summary: str = Field(..., description="1-2 sentence premise/punchline summary based ONLY on the text")
    tags: list[str] = Field(default_factory=list, description="5-12 categorical + thematic lowercase hyphenated tags")
    keywords: list[str] = Field(default_factory=list, description="6-12 concrete words/entities explicitly in the bit")


class ParsedTranscriptResponse(BaseModel):
    bits: list[IndexedBit] = Field(default_factory=list)


GRANULARITY_GUIDANCE = {
    "fine": (
        'A "bit" is ONE single atomic joke, riff, crowd-work beat, or distinct premise (typically 12–24 bits per 10-minute set, '
        "usually 1–6 utterances per bit). ALWAYS split into a new bit the moment Kai shifts to a new subject, premise, target, "
        "callback, or quick crowd-work exchange — even if a joke is only 1–2 sentences long."
    ),
    "standard": (
        'A "bit" is ONE single comedic premise/joke: setup, punchline, and immediate follow-up tags on that EXACT SAME premise '
        "(typically 10–18 bits per 10-minute set, usually 2–7 utterances per bit). Start a new bit whenever Kai pivots "
        "to a new topic, angle, riff, or crowd-work interaction."
    ),
    "broad": (
        'A "bit" is a full comedic chunk or extended story covering one broad premise and all follow-up riffs/tags '
        "(typically 4–8 chunks per 10-minute set). Only split when Kai leaves a topic completely."
    ),
}


def build_parse_system_prompt(granularity: str = "fine") -> str:
    rule_3 = GRANULARITY_GUIDANCE.get(granularity, GRANULARITY_GUIDANCE["fine"])
    return f"""You are a stand-up comedy transcript analyst for comedian Kai (she/her).
You receive a stand-up comedy transcript split into numbered utterances [0]..[N].

TASK: Partition the ENTIRE transcript into discrete, atomic comedic bits by returning utterance index ranges [start_idx, end_idx] (inclusive) plus metadata.

CRITICAL RULES:
1. Do NOT rewrite or output the transcript text — ONLY return utterance index ranges (start_idx, end_idx).
2. Cover the ENTIRE transcript from [0] to [N] in order with NO overlaps and NO gaps (next start_idx == previous end_idx + 1).
3. {rule_3}
4. NEVER lump two separate jokes or topics into one bit. If you are tempted to write a title with "&" or "and" joining two subjects (e.g. "Dating & Rent", "Crowdwork & Dog"), STOP and split them into two separate bits! Each bit must have ONE clear premise.
5. Summary must describe ONLY what is actually said — do not invent backstory or explain why it's funny.
6. Tags: 5-12 lowercase hyphenated tags mixing style (observational, storytelling, crowd-work, self-deprecating, act-out, riff, dark-humor, absurd) and themes (dating, transness, disability, family, work, sex-work, gender, health, etc.).
7. Keywords: 6-12 specific concrete nouns/phrases explicitly present in those utterances."""


def normalize_bit_ranges(
    raw_bits: list[IndexedBit],
    num_utterances: int,
) -> list[IndexedBit]:
    """
    Guarantee sorted, clamped, non-overlapping ranges covering [0, num_utterances - 1].
    """
    if num_utterances == 0 or not raw_bits:
        return []

    cleaned: list[IndexedBit] = []
    for b in sorted(raw_bits, key=lambda x: (x.start_idx, x.end_idx)):
        s = max(0, min(b.start_idx, num_utterances - 1))
        e = max(s, min(b.end_idx, num_utterances - 1))
        if cleaned and s <= cleaned[-1].end_idx:
            s = cleaned[-1].end_idx + 1
            if s > e:
                continue
        cleaned.append(b.model_copy(update={"start_idx": s, "end_idx": e}))

    if not cleaned:
        return []

    # Close any small leading/internal/trailing gaps deterministically
    if cleaned[0].start_idx > 0:
        cleaned[0] = cleaned[0].model_copy(update={"start_idx": 0})
    for i in range(1, len(cleaned)):
        if cleaned[i].start_idx > cleaned[i - 1].end_idx + 1:
            cleaned[i - 1] = cleaned[i - 1].model_copy(
                update={"end_idx": cleaned[i].start_idx - 1}
            )
    if cleaned[-1].end_idx < num_utterances - 1:
        cleaned[-1] = cleaned[-1].model_copy(update={"end_idx": num_utterances - 1})

    return cleaned


async def parse_transcript_indexed(
    transcript_text: str,
    transcript_id: str,
    source_file: str,
    client: OllamaClient | None = None,
    model: str | None = None,
    utterances: list[Utterance] | None = None,
    granularity: str = "standard",
) -> tuple[list[Utterance], list[dict]]:
    """
    Parse a full transcript in a single structured LLM pass.
    Returns (utterances, extracted_bits) with 100% exact character positions and verbatim fullText.
    """
    llm = client or ollama_client
    used_model = model or settings.llm_model
    utts = utterances if utterances is not None else split_into_utterances(transcript_text)
    if not utts:
        return [], []

    numbered = format_numbered_utterances(utts)
    user_msg = (
        f"Transcript has {len(utts)} utterances ([0] to [{len(utts) - 1}]).\n"
        f"Partition all utterances [0..{len(utts) - 1}] into comedy bits:\n\n{numbered}"
    )

    resp = await llm.chat_structured(
        system=build_parse_system_prompt(granularity),
        user=user_msg,
        schema=ParsedTranscriptResponse,
        model=used_model,
        think=False,
        num_ctx=max(settings.llm_num_ctx, 16384),
        num_predict=4096,
    )

    ranges = normalize_bit_ranges(resp.bits, len(utts))
    now_ms = int(time.time() * 1000)
    extracted: list[dict] = []

    for b in ranges:
        start_char = utts[b.start_idx].start_char
        end_char = utts[b.end_idx].end_char
        full_text = transcript_text[start_char:end_char]
        extracted.append(
            {
                "id": uuid.uuid4().hex[:8],
                "transcript_id": transcript_id,
                "source_file": source_file,
                "title": b.title.strip(),
                "summary": b.summary.strip(),
                "full_text": full_text,
                "start_char": start_char,
                "end_char": end_char,
                "start_utterance_idx": b.start_idx,
                "end_utterance_idx": b.end_idx,
                "tags": b.tags,
                "keywords": b.keywords,
                "parsed_with_model": used_model,
                "timestamp": now_ms,
            }
        )

    return utts, extracted


MIN_GAP_CHARS = 40  # ignore slivers between bits (applause, "thank you", whitespace)
# Transcript scaffolding that is never comedy: the "# title" heading and the "[[audio.m4a]]" link
_SCAFFOLD_LINE_RE = re.compile(r"(?m)^[ \t]*(?:#.*|\[\[.*\]\])[ \t]*$")


def uncovered_gaps(text: str, covered: list[tuple[int, int]], min_chars: int = MIN_GAP_CHARS) -> list[tuple[int, int]]:
    """Character spans of `text` not covered by any (start, end) range, trimmed of
    surrounding whitespace, keeping only spans with at least `min_chars` of content."""
    n = len(text)
    gaps, pos = [], 0
    for a, b in sorted((max(0, a), min(n, b)) for a, b in covered if b > a):
        if a > pos:
            gaps.append((pos, a))
        pos = max(pos, b)
    if pos < n:
        gaps.append((pos, n))
    out = []
    for a, b in gaps:
        seg = text[a:b]
        lead = len(seg) - len(seg.lstrip())
        trail = len(seg) - len(seg.rstrip())
        if len(_SCAFFOLD_LINE_RE.sub("", seg).strip()) >= min_chars:
            out.append((a + lead, b - trail))
    return out


async def parse_transcript_gaps(
    transcript_text: str,
    transcript_id: str,
    source_file: str,
    covered: list[tuple[int, int]],
    model: str | None = None,
    granularity: str = "standard",
) -> list[dict]:
    """Parse only the uncovered gaps of a partly parsed transcript; offsets are mapped
    back onto the full text, so new bits never overlap existing ones."""
    extracted: list[dict] = []
    for start, end in uncovered_gaps(transcript_text, covered):
        _, bits = await parse_transcript_indexed(
            transcript_text=transcript_text[start:end],
            transcript_id=transcript_id,
            source_file=source_file,
            model=model,
            granularity=granularity,
        )
        for b in bits:
            b["start_char"] += start
            b["end_char"] += start
            b["full_text"] = transcript_text[b["start_char"] : b["end_char"]]
            extracted.append(b)
    return extracted


def save_parsed_transcript(
    conn: sqlite3.Connection,
    transcript_id: str,
    utterances: list[Utterance],
    bits: list[dict],
    replace_existing_bits: bool = True,
) -> list[dict]:
    """Persist utterances and extracted bits into SQLite + FTS5."""
    conn.execute("DELETE FROM utterances WHERE transcript_id = ?", (transcript_id,))
    conn.executemany(
        """
        INSERT INTO utterances (transcript_id, idx, text, start_char, end_char, start_ms, end_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        [
            (transcript_id, u.idx, u.text, u.start_char, u.end_char, u.start_ms, u.end_ms)
            for u in utterances
        ],
    )

    if replace_existing_bits:
        old_ids = [
            r["id"]
            for r in conn.execute(
                "SELECT id FROM bits WHERE transcript_id = ?", (transcript_id,)
            ).fetchall()
        ]
        for bid in old_ids:
            conn.execute("DELETE FROM bits_fts WHERE bit_id = ?", (bid,))
            conn.execute("DELETE FROM bits_vec WHERE bit_id = ?", (bid,))
        conn.execute("DELETE FROM bits WHERE transcript_id = ?", (transcript_id,))

    for b in bits:
        conn.execute(
            """
            INSERT INTO bits
                (id, transcript_id, source_file, title, summary, full_text,
                 start_char, end_char, start_utterance_idx, end_utterance_idx,
                 tags_json, keywords_json, parsed_with_model, timestamp)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                b["id"], b["transcript_id"], b["source_file"], b["title"],
                b["summary"], b["full_text"], b["start_char"], b["end_char"],
                b["start_utterance_idx"], b["end_utterance_idx"],
                json.dumps(b["tags"], ensure_ascii=False),
                json.dumps(b["keywords"], ensure_ascii=False),
                b["parsed_with_model"], b["timestamp"],
            ),
        )
        rebuild_bit_fts(conn, b["id"])

    conn.commit()
    return bits
