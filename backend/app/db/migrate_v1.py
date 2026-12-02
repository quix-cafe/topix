"""Lossless importer from Topix v1 JSON backup into Topix v2 SQLite database."""

from __future__ import annotations

import argparse
import hashlib
import json
import time
from pathlib import Path

import numpy as np
from rich.console import Console

from app.config import REPO_ROOT, settings
from app.db.connection import init_db, rebuild_bit_fts, serialize_f32

console = Console()


def compute_bit_text_hash(title: str, summary: str, full_text: str) -> str:
    payload = f"{title}\n{summary}\n{full_text}".encode("utf-8")
    return hashlib.sha256(payload).hexdigest()[:16]


def _extra(obj: dict, known_keys: set[str]) -> str:
    extra = {k: v for k, v in obj.items() if k not in known_keys}
    return json.dumps(extra, ensure_ascii=False)


def import_v1_backup(
    backup_path: Path,
    db_path: Path | None = None,
    cached_npz: Path | None = None,
    embed_model: str | None = None,
    overwrite: bool = False,
) -> dict:
    target_db = db_path or settings.db_path
    if overwrite and target_db.exists():
        target_db.unlink()
        for suffix in ("-wal", "-shm"):
            sidecar = Path(f"{target_db}{suffix}")
            if sidecar.exists():
                sidecar.unlink()

    with backup_path.open("r", encoding="utf-8") as f:
        root = json.load(f)

    data = root.get("data", root)
    now_ms = int(time.time() * 1000)

    conn = init_db(target_db)
    try:
        # 1. Transcripts
        transcripts = data.get("transcripts") or []
        tr_known = {"id", "name", "text", "playHash", "audioPath", "rating", "durationSec", "timestamp"}
        tr_ids: set[str] = set()
        for tr in transcripts:
            tid = str(tr["id"])
            tr_ids.add(tid)
            conn.execute(
                """
                INSERT OR REPLACE INTO transcripts
                    (id, name, text, play_hash, audio_path, rating, duration_sec, timestamp, extra_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    tid,
                    tr.get("name") or "",
                    tr.get("text") or "",
                    tr.get("playHash"),
                    tr.get("audioPath"),
                    tr.get("rating"),
                    tr.get("durationSec"),
                    int(tr.get("timestamp") or now_ms),
                    _extra(tr, tr_known),
                ),
            )

        # 2. Bits (v1 "topics")
        bits = data.get("topics") or []
        bit_known = {
            "id", "transcriptId", "sourceFile", "title", "summary", "fullText",
            "textPosition", "tags", "keywords", "editHistory", "parsedWithModel",
            "noteId", "timestamp",
        }
        bit_ids: set[str] = set()
        for b in bits:
            bid = str(b["id"])
            bit_ids.add(bid)
            pos = b.get("textPosition") or {}
            tr_id = b.get("transcriptId")
            if tr_id is not None and str(tr_id) not in tr_ids:
                tr_id = None  # preserve FK integrity; original id stays in extra_json if needed
            conn.execute(
                """
                INSERT OR REPLACE INTO bits
                    (id, transcript_id, source_file, title, summary, full_text,
                     start_char, end_char, tags_json, keywords_json, edit_history_json,
                     parsed_with_model, note_id, timestamp, extra_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    bid,
                    str(tr_id) if tr_id is not None else None,
                    b.get("sourceFile") or "",
                    b.get("title") or "",
                    b.get("summary") or "",
                    b.get("fullText") or "",
                    int(pos.get("startChar") or 0),
                    int(pos.get("endChar") or 0),
                    json.dumps(b.get("tags") or [], ensure_ascii=False),
                    json.dumps(b.get("keywords") or [], ensure_ascii=False),
                    json.dumps(b.get("editHistory") or [], ensure_ascii=False),
                    b.get("parsedWithModel"),
                    b.get("noteId"),
                    int(b.get("timestamp") or now_ms),
                    _extra(b, bit_known),
                ),
            )

        rebuild_bit_fts(conn)

        # 3. Matches
        matches = data.get("matches") or []
        match_known = {
            "id", "sourceId", "targetId", "confidence", "matchPercentage",
            "relationship", "reason", "timestamp",
        }
        matches_imported = 0
        matches_skipped = 0
        for m in matches:
            src = str(m.get("sourceId") or "")
            tgt = str(m.get("targetId") or "")
            if src not in bit_ids or tgt not in bit_ids:
                matches_skipped += 1
                continue
            pair_key = ":".join(sorted((src, tgt)))
            conn.execute(
                """
                INSERT OR REPLACE INTO matches
                    (id, source_id, target_id, pair_key, confidence, match_percentage,
                     relationship, reason, timestamp, extra_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(m["id"]),
                    src,
                    tgt,
                    pair_key,
                    float(m.get("confidence") or 0.0),
                    int(round(m.get("matchPercentage") or (m.get("confidence") or 0.0) * 100)),
                    m.get("relationship") or "none",
                    m.get("reason") or "",
                    int(m.get("timestamp") or now_ms),
                    _extra(m, match_known),
                ),
            )
            matches_imported += 1

        # 4. Touchstones (confirmed, possible, rejected)
        ts_obj = data.get("touchstones") or {}
        ts_known = {
            "id", "name", "keyword", "summary", "category", "idealText", "idealTextNotes",
            "manualIdealText", "manualName", "autoNamed", "tags", "themeTags",
            "userReasons", "rejectedReasons", "matchInfo", "corrections",
            "relatedTouchstoneIds", "idealTextVersions", "bitIds", "coreBitIds",
            "instances", "removedBitIds", "timestamp",
        }
        ts_counts = {"confirmed": 0, "possible": 0, "rejected": 0}
        member_rows = 0
        removed_rows = 0

        for category in ("confirmed", "possible", "rejected"):
            for ts in ts_obj.get(category) or []:
                ts_id = str(ts["id"])
                ts_counts[category] += 1
                conn.execute(
                    """
                    INSERT OR REPLACE INTO touchstones
                        (id, name, keyword, summary, category, ideal_text, ideal_text_notes,
                         manual_ideal_text, manual_name, auto_named, tags_json, theme_tags_json,
                         user_reasons_json, rejected_reasons_json, match_info_json,
                         corrections_json, related_ids_json, ideal_text_versions_json,
                         timestamp, extra_json)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        ts_id,
                        ts.get("name") or "",
                        ts.get("keyword"),
                        ts.get("summary") or "",
                        category,
                        ts.get("idealText"),
                        ts.get("idealTextNotes"),
                        1 if ts.get("manualIdealText") else 0,
                        1 if ts.get("manualName") else 0,
                        1 if ts.get("autoNamed") else 0,
                        json.dumps(ts.get("tags") or [], ensure_ascii=False),
                        json.dumps(ts.get("themeTags") or [], ensure_ascii=False),
                        json.dumps(ts.get("userReasons") or [], ensure_ascii=False),
                        json.dumps(ts.get("rejectedReasons") or [], ensure_ascii=False),
                        json.dumps(ts.get("matchInfo") or {}, ensure_ascii=False),
                        json.dumps(ts.get("corrections") or [], ensure_ascii=False),
                        json.dumps(ts.get("relatedTouchstoneIds") or [], ensure_ascii=False),
                        json.dumps(ts.get("idealTextVersions") or [], ensure_ascii=False),
                        int(ts.get("timestamp") or now_ms),
                        _extra(ts, ts_known),
                    ),
                )

                core_set = {str(x) for x in (ts.get("coreBitIds") or [])}
                inst_by_bit = {
                    str(inst["bitId"]): inst
                    for inst in (ts.get("instances") or [])
                    if inst.get("bitId") is not None
                }
                all_member_ids = list(dict.fromkeys([
                    *(str(x) for x in (ts.get("bitIds") or [])),
                    *inst_by_bit.keys(),
                ]))
                inst_known = {
                    "bitId", "instanceNumber", "confidence", "matchPercentage",
                    "relationship", "communionStatus", "communionScore", "communionReasoning",
                }
                for idx_m, bid in enumerate(all_member_ids, start=1):
                    if bid not in bit_ids:
                        continue
                    inst = inst_by_bit.get(bid, {})
                    conf = float(inst.get("confidence") if inst.get("confidence") is not None else 1.0)
                    mp = int(round(inst.get("matchPercentage") if inst.get("matchPercentage") is not None else conf * 100))
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO touchstone_bits
                            (touchstone_id, bit_id, is_core, instance_number, confidence,
                             match_percentage, relationship, communion_status, communion_score,
                             communion_reasoning, extra_json)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            ts_id,
                            bid,
                            1 if bid in core_set else 0,
                            int(inst.get("instanceNumber") or idx_m),
                            conf,
                            mp,
                            inst.get("relationship") or "same_bit",
                            inst.get("communionStatus"),
                            inst.get("communionScore"),
                            inst.get("communionReasoning"),
                            _extra(inst, inst_known),
                        ),
                    )
                    member_rows += 1

                for rem_bid in ts.get("removedBitIds") or []:
                    rb = str(rem_bid)
                    if rb not in bit_ids:
                        continue
                    conn.execute(
                        """
                        INSERT OR IGNORE INTO touchstone_removed_bits
                            (touchstone_id, bit_id, created_at)
                        VALUES (?, ?, ?)
                        """,
                        (ts_id, rb, now_ms),
                    )
                    removed_rows += 1

        # 5. Notes
        notes = data.get("notes") or []
        note_known = {
            "id", "title", "text", "source", "generation", "date",
            "tags", "sourceFile", "sortOrder", "timestamp",
        }
        for n in notes:
            conn.execute(
                """
                INSERT OR REPLACE INTO notes
                    (id, title, text, source, generation, date, tags_json,
                     source_file, sort_order, timestamp, extra_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(n["id"]),
                    n.get("title") or "",
                    n.get("text") or "",
                    n.get("source"),
                    n.get("generation"),
                    n.get("date"),
                    json.dumps(n.get("tags") or [], ensure_ascii=False),
                    n.get("sourceFile"),
                    n.get("sortOrder"),
                    int(n.get("timestamp") or now_ms),
                    _extra(n, note_known),
                ),
            )

        # 6. Sets
        sets_list = data.get("sets") or []
        set_known = {"id", "name", "items", "createdAt", "updatedAt", "timestamp"}
        for s in sets_list:
            conn.execute(
                """
                INSERT OR REPLACE INTO sets
                    (id, name, items_json, created_at, updated_at, extra_json)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    str(s["id"]),
                    s.get("name") or "",
                    json.dumps(s.get("items") or [], ensure_ascii=False),
                    int(s.get("createdAt") or s.get("timestamp") or now_ms),
                    int(s.get("updatedAt") or s.get("timestamp") or now_ms),
                    _extra(s, set_known),
                ),
            )

        # 7. Universal Corrections
        corrections = data.get("universalCorrections") or []
        corr_count = 0
        if isinstance(corrections, list):
            for c in corrections:
                frm = c.get("from")
                to = c.get("to")
                if frm and to is not None:
                    conn.execute(
                        "INSERT OR IGNORE INTO universal_corrections (from_text, to_text) VALUES (?, ?)",
                        (str(frm), str(to)),
                    )
                    corr_count += 1

        # 8. Metadata
        conn.execute(
            "INSERT OR REPLACE INTO metadata (key, value_json) VALUES (?, ?)",
            (
                "v1_import",
                json.dumps(
                    {
                        "source_file": str(backup_path.name),
                        "export_date": root.get("exportDate"),
                        "imported_at": now_ms,
                    }
                ),
            ),
        )

        # 9. Optional: Seed sqlite-vec from cached Phase 0 embeddings
        vecs_loaded = 0
        centroids_built = 0
        if cached_npz and cached_npz.exists():
            arr = np.load(cached_npz)["vectors"]
            if arr.shape[0] == len(bits) and arr.shape[1] == settings.embed_dim:
                model_name = embed_model or settings.embed_model
                bit_vec_map: dict[str, np.ndarray] = {}
                for idx, b in enumerate(bits):
                    bid = str(b["id"])
                    vec = arr[idx]
                    bit_vec_map[bid] = vec
                    conn.execute("DELETE FROM bits_vec WHERE bit_id = ?", (bid,))
                    conn.execute(
                        "INSERT INTO bits_vec (bit_id, embedding) VALUES (?, ?)",
                        (bid, serialize_f32(vec)),
                    )
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO bit_embedding_meta (bit_id, model, text_hash, updated_at)
                        VALUES (?, ?, ?, ?)
                        """,
                        (
                            bid,
                            model_name,
                            compute_bit_text_hash(
                                b.get("title") or "",
                                b.get("summary") or "",
                                b.get("fullText") or "",
                            ),
                            now_ms,
                        ),
                    )
                    vecs_loaded += 1

                # Compute confirmed touchstone centroids immediately
                for ts in ts_obj.get("confirmed") or []:
                    ts_id = str(ts["id"])
                    m_vecs = [
                        bit_vec_map[str(bid)]
                        for bid in (ts.get("bitIds") or [])
                        if str(bid) in bit_vec_map
                    ]
                    if not m_vecs:
                        continue
                    centroid = np.mean(np.stack(m_vecs, axis=0), axis=0)
                    conn.execute("DELETE FROM touchstones_vec WHERE touchstone_id = ?", (ts_id,))
                    conn.execute(
                        "INSERT INTO touchstones_vec (touchstone_id, embedding) VALUES (?, ?)",
                        (ts_id, serialize_f32(centroid)),
                    )
                    conn.execute(
                        """
                        INSERT OR REPLACE INTO touchstone_embedding_meta
                            (touchstone_id, model, member_count, updated_at)
                        VALUES (?, ?, ?, ?)
                        """,
                        (ts_id, model_name, len(m_vecs), now_ms),
                    )
                    centroids_built += 1

        conn.commit()
    finally:
        conn.close()

    return {
        "db_path": str(target_db),
        "transcripts": len(transcripts),
        "bits": len(bits),
        "matches_imported": matches_imported,
        "matches_skipped": matches_skipped,
        "touchstones": ts_counts,
        "touchstone_members": member_rows,
        "touchstone_removed": removed_rows,
        "notes": len(notes),
        "sets": len(sets_list),
        "universal_corrections": corr_count,
        "vectors_seeded": vecs_loaded,
        "touchstone_centroids_built": centroids_built,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Import Topix v1 JSON backup into v2 SQLite DB")
    parser.add_argument(
        "--backup",
        type=Path,
        default=REPO_ROOT / "topix-backup-2026-12-02.json",
    )
    parser.add_argument("--db", type=Path, default=settings.db_path)
    parser.add_argument(
        "--seed-npz",
        type=Path,
        default=REPO_ROOT / "backend" / "eval" / "cache" / "qwen3_06b_full.npz",
    )
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()

    stats = import_v1_backup(
        backup_path=args.backup,
        db_path=args.db,
        cached_npz=args.seed_npz if args.seed_npz.exists() else None,
        overwrite=args.overwrite,
    )
    console.print("[bold green]v1 Backup Imported Successfully![/bold green]")
    console.print_json(data=stats)


if __name__ == "__main__":
    main()
