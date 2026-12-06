"""Note kinds — what a note is, by how fleshed out it is.

    Fragment   a scrap: a word, an image, a half-thought — no premise yet
    Premise    a funny idea or setup with an angle, but no worked-out punchline
    One-Liner  a complete short joke: setup and punchline in a line or two
    Bit        a worked-out chunk: a premise developed with beats, tags or a story
    Tag        a comedic tag: an extra line, topper or piece meant for an existing joke
    List       a list of items (a setlist, joke titles, tags, a brainstorm)
    null       not about comedy (errands, reminders, personal notes)

Classified only when you ask (Notes → Categorize), by the local model or an external one. A kind
you set by hand (`kindBy: "you"`), or a Tag from attaching the note to a touchstone (`"link"`), is never overwritten. Each result records confidence and a
one-line reason.
"""

from __future__ import annotations

import time
import uuid

from pydantic import BaseModel, Field

from app.db.connection import get_conn
from app.ml.llm import ollama_client
from app.services import activity, external_safety, genre_history, llm_proxy, vault_events
from app.services.touchstone_llm import _entries, _log_reply, _num, parse_json
from app.services.vault_model import (
    ChangeLog,
    _read_simple,
    _record_changes,
    _upsert_simple,
)

KINDS = ["Fragment", "Premise", "One-Liner", "Bit", "Tag", "List", "null"]

SYSTEM = """You sort the notes of the stand-up comedian Kai (she/her) by what each note is. Kinds:
- Fragment: a scrap — a word, an image, a name, a half-thought. No clear comedic angle yet.
- Premise: a funny idea or setup with an angle or attitude, but no worked-out punchline.
- One-Liner: a complete short joke — setup and punchline — in a line or two.
- Bit: a worked-out chunk: a premise developed with several beats, tags, act-outs or a story.
- Tag: a comedic tag — an extra line, topper, callback or alternate punchline meant to go on an existing joke (it leans on a joke it doesn't spell out).
- List: a list of items — a setlist, joke titles, tags, a brainstorm of short entries.
- null: not about comedy at all (errands, reminders, logistics, personal notes, contacts).
Judge how fleshed out the note is, not how funny. Crude, dark or sexual material is normal for her act and is comedy.
Respond with JSON only: {"notes": [{"n": 1, "kind": "Premise", "confidence": 0.8, "why": "one short sentence"}]}"""

NOTE_CHARS = 2000            # per note (longer notes are cut, marked as such)
# Batches are cut by length only — a note's text plus room for its answer — never by count, so a
# long note travels alone and a run of short scraps shares one call.
BATCH_CHARS = {"local": 6000, "external": 24000}
ANSWER_CHARS = 160  # ~ one JSON result line


class _Item(BaseModel):
    n: int
    kind: str
    confidence: float = 0.5
    why: str = ""


class _Reply(BaseModel):
    notes: list[_Item] = Field(default_factory=list)


def _norm_kind(k) -> str | None:
    if k is None:
        return "null"
    s = str(k).strip().strip(".").lower().replace(" ", "-").replace("_", "-")
    for kind in KINDS:
        if s == kind.lower():
            return kind
    if s in ("oneliner", "one-line", "joke"):
        return "One-Liner"
    if s in ("none", "not-comedy", "n/a", ""):
        return "null"
    return None


def _all_notes(conn) -> list[dict]:
    return _read_simple(conn, "notes", [r[0] for r in conn.execute("SELECT id FROM notes")])


def _targets(note_ids: list[str] | None, only_missing: bool) -> list[dict]:
    with get_conn() as conn:
        notes = _all_notes(conn)
    wanted = set(note_ids) if note_ids is not None else None
    out = []
    for n in notes:
        if not (n.get("text") or n.get("title") or "").strip():
            continue
        if wanted is not None and n["id"] not in wanted:
            continue
        if n.get("kindBy") in ("you", "link"):
            continue  # your call stands
        if only_missing and n.get("kind"):
            continue
        out.append(n)
    return out


def _note_block(i: int, n: dict) -> str:
    text = (n.get("text") or "").strip()
    cut = len(text) > NOTE_CHARS
    title = (n.get("title") or "").strip()
    head = f"NOTE {i}" + (f' — title: "{title}"' if title and not text.startswith(title) else "")
    return f"{head}\n{text[:NOTE_CHARS]}" + (" […cut]" if cut else "")


def _batches(notes: list[dict], external: bool) -> list[list[dict]]:
    budget = BATCH_CHARS["external" if external else "local"]
    out, cur, size = [], [], 0
    for n in notes:
        ln = min(len(n.get("text") or ""), NOTE_CHARS) + ANSWER_CHARS
        if cur and size + ln > budget:
            out.append(cur)
            cur, size = [], 0
        cur.append(n)
        size += ln
    if cur:
        out.append(cur)
    return out


def _write(batch: list[dict], parsed, by: str, run_id: str | None = None, model: str | None = None) -> int:
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    results: dict[str, dict] = {}
    for e in _entries(parsed, "notes", "results", "items"):
        if not isinstance(e, dict):
            continue
        i = _num(e.get("n") or e.get("note") or e.get("id"))
        kind = _norm_kind(e.get("kind") or e.get("category"))
        if not i or not 1 <= i <= len(batch) or not kind:
            continue
        conf = e.get("confidence")
        results[batch[i - 1]["id"]] = {"kind": kind, "kindConfidence": float(conf) if isinstance(conf, (int, float)) else None,
                                       "kindWhy": str(e.get("why") or e.get("reasoning") or "")[:300], "kindBy": by, "kindAt": now}
    if not results:
        return 0
    stamp = int(time.time() * 1000)
    change = ChangeLog()
    with get_conn() as conn:
        for cur in _read_simple(conn, "notes", list(results)):  # fresh copies: edits made meanwhile are kept
            if cur.get("kindBy") in ("you", "link"):
                results.pop(cur["id"])
                continue
            _upsert_simple(conn, "notes", {**cur, **results[cur["id"]]}, stamp, change)
        genre_history.record_kinds(conn, results, run_id, model)
        revision = _record_changes(conn, change, stamp)
        conn.commit()
    if len(change):
        vault_events.publish({"revision": revision})
    return len(results)


async def run_classify(on_progress, note_ids: list[str] | None = None, only_missing: bool = True,
                       provider: str = "local", gemini_model: str | None = None, thinking_level: str | None = None,
                       model: str | None = None) -> dict:
    targets = _targets(note_ids, only_missing)
    if not targets:
        return {"classified": 0, "status": "Nothing to categorize — every note already has a kind."}
    local = provider == "local"
    targets, held = external_safety.split_sendable(targets, provider, lambda n: f"{n.get('title') or ''} {n.get('text') or ''}")
    run_id, model_label = genre_history.start_run(provider, model, gemini_model, thinking_level, facet="kind")
    batches = _batches(targets, external=not local)
    session = None if local else f"notekinds-{uuid.uuid4().hex[:8]}"
    done = failed = 0
    refused: list[list[dict]] = []  # parts the provider would not answer
    for k, batch in enumerate(batches, start=1):
        on_progress(k - 1, len(batches), f"Categorizing notes: batch {k} of {len(batches)} ({len(batch)} notes, {provider})…")
        by = "local" if local else provider
        try:
            if local:
                block = "\n\n".join(_note_block(i, n) for i, n in enumerate(batch, start=1))
                res = await ollama_client.chat_structured(system=SYSTEM, user=f"--- NOTES ---\n{block}", schema=_Reply,
                                                          model=model, num_predict=4096)
                answered = [(batch, res.model_dump())]
            else:
                async def ask(sub, full, k=k):
                    block = "\n\n".join(_note_block(i, n) for i, n in enumerate(sub, start=1))
                    first = full or k == 1 or provider != "gemini"
                    msg = (f"{SYSTEM}\n\n" if first else "Same task, same kinds, same JSON format — the next notes:\n\n") + f"--- NOTES ---\n{block}"
                    text = await llm_proxy.call(provider, "", msg, gemini_model=gemini_model, thinking_level=thinking_level, session=session)
                    _log_reply("-", "note-kinds", provider, text)
                    return text
                replies = await external_safety.ask_splitting(batch, ask, refused.append)
                answered = [(sub, parse_json(text)) for sub, text in replies]
        except Exception as exc:  # noqa: BLE001 — a failed batch is skipped; the rest go on
            activity.emit("step", f"Note kinds batch {k} failed: {exc}", level="error")
            failed += len(batch)
            continue
        for sub, parsed in answered:
            got = _write(sub, parsed, by, run_id, model_label) if parsed is not None else 0
            done += got
            failed += len(sub) - got
    n_refused = sum(len(p) for p in refused)
    activity.emit("step", f"Note kinds: categorized {done} of {len(targets)} note(s) ({provider})")
    return {"classified": done, "total": len(targets), "failed": failed, "held_back": len(held), "refused": n_refused,
            "status": f"Categorized {done} of {len(targets)} note(s) ({provider})."
            + (f" {failed} got no answer — run again to retry them." if failed else "")
            + (f" {len(held)} not sent to {provider} (explicit words)." if held else "")
            + _refused_note(provider, n_refused, refused)}


def _refused_note(provider: str, n: int, parts: list) -> str:
    if not n:
        return ""
    return f" {n} refused by {provider} (even in smaller batches) — skipped this run; the local model can do them."
