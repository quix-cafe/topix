"""Whole-vault IndexedDB ⇄ SQLite mirror (/state/sync, /state/load).

Transitional: replaced by granular REST in Phase 3.
"""

from __future__ import annotations

import json
import logging
import time

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict

from app.db.connection import get_conn, rebuild_bit_fts
from app.services.errors import NotFound

log = logging.getLogger(__name__)

router = APIRouter(tags=["state"])


# ─── 4. Authoritative SQLite State Sync & Hydration ───────────────────────────


class VaultSyncPayload(BaseModel):
    # Any other client-owned key (noteListMeta, removedJournals, …) is kept verbatim in
    # the snapshot so the server copy is lossless.
    model_config = ConfigDict(extra="allow")

    transcripts: list[dict] | None = None
    topics: list[dict] | None = None
    matches: list[dict] | None = None
    touchstones: dict | None = None
    notes: list[dict] | None = None
    sets: list[dict] | None = None
    universalCorrections: list[dict] | None = None


HISTORY_KEEP = 30
HISTORY_MIN_INTERVAL_MS = 60 * 60 * 1000
SHRINK_RATIO = 0.8  # archive when a collection drops below 80% of its previous size


def _size(v) -> int:
    if isinstance(v, list):
        return len(v)
    if isinstance(v, dict):  # touchstones: {confirmed, possible, rejected}
        return sum(len(x) for x in v.values() if isinstance(x, list))
    return 0


def _archive_if_needed(conn, previous: dict, incoming: dict, now_ms: int, previous_json: str) -> None:
    """Keep the pre-sync snapshot when this sync shrinks a collection sharply (the
    signature of an accidental empty/partial save), or hourly as a routine checkpoint."""
    shrunk = [
        f"{k} {_size(previous[k])}→{_size(v)}"
        for k, v in incoming.items()
        if k in previous and _size(previous[k]) > 0 and _size(v) < _size(previous[k]) * SHRINK_RATIO
    ]
    last = conn.execute("SELECT MAX(saved_at) FROM vault_snapshot_history").fetchone()[0] or 0
    if not shrunk and now_ms - last < HISTORY_MIN_INTERVAL_MS:
        return
    reason = ("shrink: " + ", ".join(shrunk)) if shrunk else "hourly"
    if shrunk:
        log.warning("state/sync shrinks %s — previous snapshot archived", ", ".join(shrunk))
    conn.execute(
        "INSERT INTO vault_snapshot_history(saved_at, reason, value_json) VALUES (?, ?, ?)",
        (now_ms, reason, previous_json),
    )
    conn.execute(
        "DELETE FROM vault_snapshot_history WHERE id NOT IN "
        "(SELECT id FROM vault_snapshot_history ORDER BY id DESC LIMIT ?)",
        (HISTORY_KEEP,),
    )


@router.get("/state/history")
async def v2_state_history() -> dict:
    """Archived snapshots (newest first), for recovery."""
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT id, saved_at, reason, LENGTH(value_json) AS bytes FROM vault_snapshot_history ORDER BY id DESC"
        ).fetchall()
    return {"history": [dict(r) for r in rows]}


@router.post("/state/history/{history_id}/restore")
async def v2_state_restore(history_id: int) -> dict:
    """Make an archived snapshot current again (the current one is archived first)."""
    now_ms = int(time.time() * 1000)
    with get_conn() as conn:
        row = conn.execute("SELECT value_json FROM vault_snapshot_history WHERE id = ?", (history_id,)).fetchone()
        if not row:
            raise NotFound(f"No archived snapshot {history_id}")
        current = conn.execute("SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'").fetchone()
        if current:
            conn.execute(
                "INSERT INTO vault_snapshot_history(saved_at, reason, value_json) VALUES (?, ?, ?)",
                (now_ms, f"before restore of #{history_id}", current["value_json"]),
            )
        restored = {**json.loads(row["value_json"]), "_syncedAt": now_ms}
        conn.execute(
            "INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('ui_vault_snapshot', ?)",
            (json.dumps(restored),),
        )
        conn.commit()
    return {"ok": True, "restored": history_id, "syncedAt": now_ms}


@router.post("/state/sync")
async def v2_state_sync(req: VaultSyncPayload) -> dict:
    """Persist UI vault state into SQLite and keep `bits` + `bits_fts` + touchstone exclusions fresh."""
    now_ms = int(time.time() * 1000)
    snapshot = req.model_dump(exclude_none=True)
    bits_upserted = 0
    ts_synced = 0

    with get_conn() as conn:
        # Merge into persisted UI snapshot so partial updates never wipe other keys
        existing_row = conn.execute(
            "SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'"
        ).fetchone()
        merged = json.loads(existing_row["value_json"]) if existing_row else {}
        if existing_row:
            _archive_if_needed(conn, merged, snapshot, now_ms, existing_row["value_json"])
        merged.update(snapshot)
        merged["_syncedAt"] = now_ms
        conn.execute(
            "INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('ui_vault_snapshot', ?)",
            (json.dumps(merged),),
        )

        # Keep `bits` + `bits_fts` fresh for hybrid search & calibrator
        if req.topics is not None:
            for b in req.topics:
                bid = b.get("id")
                if not bid:
                    continue
                pos = b.get("textPosition") or {}
                conn.execute(
                    """
                    INSERT INTO bits(id, transcript_id, source_file, title, summary, full_text,
                                     start_char, end_char, tags_json, keywords_json, timestamp)
                    VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        source_file = excluded.source_file,
                        title = excluded.title,
                        summary = excluded.summary,
                        full_text = excluded.full_text,
                        start_char = excluded.start_char,
                        end_char = excluded.end_char,
                        tags_json = excluded.tags_json,
                        keywords_json = excluded.keywords_json,
                        timestamp = excluded.timestamp
                    """,
                    (
                        bid,
                        b.get("sourceFile") or "",
                        b.get("title") or "",
                        b.get("summary") or "",
                        b.get("fullText") or "",
                        int(pos.get("startChar") or 0),
                        int(pos.get("endChar") or 0),
                        json.dumps(b.get("tags") or []),
                        json.dumps(b.get("keywords") or []),
                        int(b.get("timestamp") or now_ms),
                    ),
                )
                rebuild_bit_fts(conn, bid)
                bits_upserted += 1

        # Keep touchstone memberships & removedBitIds synced for active-learning calibrator
        if req.touchstones is not None:
            for category in ("confirmed", "possible", "rejected"):
                for ts in req.touchstones.get(category) or []:
                    tid = ts.get("id")
                    if not tid:
                        continue
                    conn.execute(
                        """
                        INSERT INTO touchstones(id, name, keyword, summary, category, ideal_text, timestamp)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            name = excluded.name,
                            keyword = excluded.keyword,
                            summary = excluded.summary,
                            category = excluded.category,
                            ideal_text = excluded.ideal_text,
                            timestamp = excluded.timestamp
                        """,
                        (
                            tid,
                            ts.get("name") or "",
                            ts.get("keyword"),
                            ts.get("summary") or "",
                            category,
                            ts.get("idealText"),
                            int(ts.get("timestamp") or now_ms),
                        ),
                    )
                    for bid in ts.get("bitIds") or []:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO touchstone_bits(touchstone_id, bit_id)
                            SELECT ?, ? WHERE EXISTS (SELECT 1 FROM bits WHERE id = ?)
                            """,
                            (tid, bid, bid),
                        )
                    for rbid in ts.get("removedBitIds") or []:
                        conn.execute(
                            """
                            INSERT OR IGNORE INTO touchstone_removed_bits(touchstone_id, bit_id, created_at)
                            SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM bits WHERE id = ?)
                            """,
                            (tid, rbid, now_ms, rbid),
                        )
                    ts_synced += 1

        # get_conn() only closes; without this every sync was silently rolled back.
        conn.commit()

    return {"ok": True, "syncedAt": now_ms, "bitsUpserted": bits_upserted, "touchstonesSynced": ts_synced}


@router.get("/state/load")
async def v2_state_load() -> dict:
    """Hydrate UI vault state from SQLite.

    Returns the client-synced snapshot when one exists (`hasSnapshot: true`, with the
    server time of the last sync in `_syncedAt`); otherwise a best-effort reconstruction
    from the relational tables (`hasSnapshot: false` — lossy: touchstones lack
    `instances`), which clients must not treat as authoritative.
    """
    with get_conn() as conn:
        row = conn.execute(
            "SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'"
        ).fetchone()
        if row:
            return {**json.loads(row["value_json"]), "hasSnapshot": True}

        # Reconstruct cleanly from relational tables if no UI snapshot exists yet
        transcripts = [
            {
                "id": r["id"],
                "name": r["name"],
                "text": r["text"],
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT id, name, text, timestamp FROM transcripts ORDER BY timestamp DESC").fetchall()
        ]
        topics = [
            {
                "id": r["id"],
                "transcriptId": r["transcript_id"],
                "sourceFile": r["source_file"],
                "title": r["title"],
                "summary": r["summary"],
                "fullText": r["full_text"],
                "textPosition": {"startChar": r["start_char"], "endChar": r["end_char"]},
                "tags": json.loads(r["tags_json"] or "[]"),
                "keywords": json.loads(r["keywords_json"] or "[]"),
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT * FROM bits ORDER BY timestamp DESC").fetchall()
        ]
        matches = [
            {
                "id": r["id"],
                "sourceId": r["source_id"],
                "targetId": r["target_id"],
                "confidence": r["confidence"],
                "matchPercentage": r["match_percentage"],
                "relationship": r["relationship"],
                "reason": r["reason"],
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT * FROM matches").fetchall()
        ]
        notes = [
            {
                "id": r["id"],
                "title": r["title"],
                "text": r["text"],
                "source": r["source"],
                "generation": r["generation"],
                "date": r["date"],
                "tags": json.loads(r["tags_json"] or "[]"),
                "sourceFile": r["source_file"],
                "timestamp": r["timestamp"],
            }
            for r in conn.execute("SELECT * FROM notes ORDER BY timestamp DESC").fetchall()
        ]
        sets = [
            {
                "id": r["id"],
                "name": r["name"],
                "items": json.loads(r["items_json"] or "[]"),
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
            }
            for r in conn.execute("SELECT * FROM sets ORDER BY updated_at DESC").fetchall()
        ]
        corrections = [
            {"from": r["from_text"], "to": r["to_text"]}
            for r in conn.execute("SELECT from_text, to_text FROM universal_corrections").fetchall()
        ]
        ts_grouped: dict[str, list[dict]] = {"confirmed": [], "possible": [], "rejected": []}
        for r in conn.execute("SELECT * FROM touchstones").fetchall():
            bit_ids = [
                b["bit_id"]
                for b in conn.execute(
                    "SELECT bit_id FROM touchstone_bits WHERE touchstone_id = ?", (r["id"],)
                ).fetchall()
            ]
            removed_ids = [
                b["bit_id"]
                for b in conn.execute(
                    "SELECT bit_id FROM touchstone_removed_bits WHERE touchstone_id = ?", (r["id"],)
                ).fetchall()
            ]
            cat = r["category"] if r["category"] in ts_grouped else "possible"
            ts_grouped[cat].append(
                {
                    "id": r["id"],
                    "name": r["name"],
                    "keyword": r["keyword"],
                    "summary": r["summary"],
                    "category": cat,
                    "idealText": r["ideal_text"],
                    "bitIds": bit_ids,
                    "removedBitIds": removed_ids,
                    "frequency": len(bit_ids),
                    "tags": json.loads(r["tags_json"] or "[]"),
                    "timestamp": r["timestamp"],
                }
            )

    return {
        "transcripts": transcripts,
        "topics": topics,
        "matches": matches,
        "touchstones": ts_grouped,
        "notes": notes,
        "sets": sets,
        "universalCorrections": corrections,
        "hasSnapshot": False,
    }
