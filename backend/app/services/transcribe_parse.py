"""Background transcript sync + parsing for batch audio transcription jobs.

When a Play-tab batch transcribe runs with a `parse_model`, each newly transcribed
recording is synced into the SQLite vault (clearing stale bits while preserving their
`priorTouchstones`) and parsed on a background asyncio worker while faster-whisper moves
on to the next audio file.
"""

from __future__ import annotations

import time
import uuid

from app.db.connection import get_conn
from app.ml.parser import parse_transcript_indexed
from app.services import vault_events
from app.services.audio_files import audio_dir, hash_file_xxh3
from app.services.llm_edits import _read_touchstones
from app.services.reapply import reapply
from app.services.vault_model import (
    ChangeLog,
    _delete_bit,
    _delete_touchstone,
    _ids,
    _read_simple,
    _record_changes,
    _upsert_bit,
    _upsert_simple,
)


def _collect_prior_touchstones(
    grouped_ts: dict,
    removed_bits: dict[str, dict],
    now_ms: int,
) -> list[dict]:
    """Mirror src/features/transcripts/priorTouchstones.js so services/reapply.py can restore links."""
    if not removed_bits:
        return []
    prior: list[dict] = []
    for cat in ("confirmed", "possible"):
        for ts in grouped_ts.get(cat) or []:
            user_core = set(ts.get("userCoreBitIds") or [])
            for inst in ts.get("instances") or []:
                bid = inst.get("bitId")
                if bid not in removed_bits:
                    continue
                bit = removed_bits[bid]
                tp = bit.get("textPosition") or {}
                prior.append(
                    {
                        "touchstoneId": ts["id"],
                        "touchstoneName": ts.get("name") or "",
                        "keyword": ts.get("keyword"),
                        "bitTitle": bit.get("title") or "",
                        "text": (bit.get("fullText") or "")[:2000],
                        "startChar": tp.get("startChar"),
                        "endChar": tp.get("endChar"),
                        "relationship": inst.get("relationship") or "same_bit",
                        "grade": inst.get("communionStatus"),
                        "userGraded": bool(inst.get("userGraded")),
                        "core": bid in user_core,
                        "recordedAt": now_ms,
                    }
                )
    return prior


def _merge_prior(existing: list[dict] | None, incoming: list[dict]) -> list[dict]:
    if not incoming:
        return list(existing or [])
    new_ts_ids = {p["touchstoneId"] for p in incoming}
    keep = [p for p in (existing or []) if p.get("touchstoneId") not in new_ts_ids]
    return [*keep, *incoming]


def sync_and_reset_transcript(audio_filename: str, transcript_filename: str) -> dict:
    """Upsert the freshly written `.md` transcript into the vault and clear any stale bits."""
    root = audio_dir()
    text = (root / transcript_filename).read_text(encoding="utf-8")
    file_hash = hash_file_xxh3(root / audio_filename)
    now_ms = int(time.time() * 1000)

    change = ChangeLog()
    with get_conn() as conn:
        row = conn.execute(
            "SELECT id FROM transcripts WHERE name = ? OR (? IS NOT NULL AND play_hash = ?) LIMIT 1",
            (transcript_filename, file_hash, file_hash),
        ).fetchone()
        existing_tr = _read_simple(conn, "transcripts", [row[0]])[0] if row else None
        tr_id = existing_tr["id"] if existing_tr else uuid.uuid4().hex[:8]

        stale_rows = conn.execute(
            "SELECT id, title, full_text, start_char, end_char FROM bits WHERE transcript_id = ? OR source_file = ?",
            (tr_id, transcript_filename),
        ).fetchall()
        removed_bits = {
            r["id"]: {
                "id": r["id"],
                "title": r["title"] or "",
                "fullText": r["full_text"] or "",
                "textPosition": {"startChar": r["start_char"], "endChar": r["end_char"]},
            }
            for r in stale_rows
        }

        prior = []
        if removed_bits:
            grouped = _read_touchstones(conn)
            prior = _collect_prior_touchstones(grouped, removed_bits, now_ms)
            affected_ts: set[str] = set()
            for bid in removed_bits:
                for (tid,) in conn.execute(
                    "SELECT touchstone_id FROM touchstone_bits WHERE bit_id = ?", (bid,)
                ).fetchall():
                    affected_ts.add(tid)
                _delete_bit(conn, bid, change)
            for tid in affected_ts:
                rem = conn.execute(
                    "SELECT COUNT(*) FROM touchstone_bits WHERE touchstone_id = ?", (tid,)
                ).fetchone()[0]
                if rem == 0:
                    _delete_touchstone(conn, tid, change)

        merged_prior = _merge_prior(existing_tr.get("priorTouchstones") if existing_tr else None, prior)
        tr_obj = {
            **(existing_tr or {}),
            "id": tr_id,
            "name": transcript_filename,
            "text": text,
            "playHash": file_hash or (existing_tr.get("playHash") if existing_tr else None),
            "timestamp": now_ms,
        }
        if merged_prior:
            tr_obj["priorTouchstones"] = merged_prior
        _upsert_simple(conn, "transcripts", tr_obj, now_ms, change)

        revision = _record_changes(conn, change, now_ms)
        conn.commit()

    if len(change):
        vault_events.publish({"revision": revision})

    return {
        "id": tr_id,
        "name": transcript_filename,
        "text": text,
        "had_prior": bool(merged_prior),
        "cleared_bits": len(removed_bits),
    }


async def parse_and_save_transcript(tr: dict, model: str) -> dict:
    """Parse `tr` with `model` (Ollama or passthru), save the new bits, and re-apply prior touchstones."""
    _, bits = await parse_transcript_indexed(
        transcript_text=tr["text"],
        transcript_id=tr["id"],
        source_file=tr["name"],
        model=model,
        granularity="fine",
    )
    now_ms = int(time.time() * 1000)
    v1_bits = [
        {
            "id": b["id"],
            "title": b["title"],
            "summary": b["summary"],
            "fullText": b["full_text"],
            "tags": b["tags"],
            "keywords": b["keywords"],
            "textPosition": {"startChar": b["start_char"], "endChar": b["end_char"]},
            "sourceFile": b["source_file"],
            "transcriptId": b["transcript_id"],
            "editHistory": [],
            "parsedWithModel": b["parsed_with_model"],
            "timestamp": b["timestamp"],
        }
        for b in bits
    ]

    if v1_bits:
        change = ChangeLog()
        with get_conn() as conn:
            transcript_ids = _ids(conn, "transcripts")
            for bit in v1_bits:
                _upsert_bit(conn, bit, now_ms, change, transcript_ids)
            revision = _record_changes(conn, change, now_ms)
            conn.commit()
        if len(change):
            vault_events.publish({"revision": revision})

        if tr.get("had_prior"):
            try:
                reapply(tr["id"])
            except Exception:
                pass  # non-fatal: priorTouchstones remain on the transcript for manual re-apply

    return {
        "transcript": tr["name"],
        "transcript_id": tr["id"],
        "bits": len(v1_bits),
        "model": model,
    }
