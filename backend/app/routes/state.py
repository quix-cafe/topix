"""Whole-vault IndexedDB ⇄ SQLite mirror (/state/sync, /state/load).

Transitional: replaced by granular REST in Phase 3.
"""

from __future__ import annotations

import json
import time

from fastapi import APIRouter
from pydantic import BaseModel

from app.db.connection import get_conn, rebuild_bit_fts

router = APIRouter(tags=["state"])


# ─── 4. Authoritative SQLite State Sync & Hydration ───────────────────────────


class VaultSyncPayload(BaseModel):
    transcripts: list[dict] | None = None
    topics: list[dict] | None = None
    matches: list[dict] | None = None
    touchstones: dict | None = None
    notes: list[dict] | None = None
    sets: list[dict] | None = None
    universalCorrections: list[dict] | None = None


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

    return {"ok": True, "syncedAt": now_ms, "bitsUpserted": bits_upserted, "touchstonesSynced": ts_synced}


@router.get("/state/load")
async def v2_state_load() -> dict:
    """Hydrate UI vault state directly from SQLite (snapshot or relational fallback)."""
    with get_conn() as conn:
        row = conn.execute(
            "SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'"
        ).fetchone()
        if row:
            return json.loads(row["value_json"])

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
    }
