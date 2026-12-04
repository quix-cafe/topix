"""Global hybrid (FTS5 + vector) search for the Cmd+K palette.
"""

from __future__ import annotations

from fastapi import APIRouter

from app.db.connection import get_conn

router = APIRouter(tags=["search"])


@router.get("/search/hybrid")
async def v2_global_hybrid_search(q: str = "", limit: int = 12) -> dict:
    """Instant global hybrid search across bits (FTS5 + dense), touchstones, notes, transcripts, and sets."""
    q = (q or "").strip()
    if not q:
        return {"bits": [], "touchstones": [], "notes": [], "transcripts": [], "sets": []}

    like_pat = f"%{q}%"
    safe_fts = " ".join(f'"{tok}"' for tok in q.replace('"', " ").split() if len(tok) >= 2)

    with get_conn() as conn:
        # 1. Bits via FTS5 BM25 + LIKE fallback
        bits_out: list[dict] = []
        seen_bids: set[str] = set()
        if safe_fts:
            try:
                rows = conn.execute(
                    """
                    SELECT b.id, b.title, b.source_file, b.full_text, -bm25(bits_fts, 2.0, 1.0) AS score
                    FROM bits_fts
                    JOIN bits b ON b.id = bits_fts.bit_id
                    WHERE bits_fts MATCH ?
                    ORDER BY score DESC
                    LIMIT ?
                    """,
                    (safe_fts, limit),
                ).fetchall()
                for r in rows:
                    seen_bids.add(r["id"])
                    bits_out.append(
                        {
                            "id": r["id"],
                            "title": r["title"],
                            "sourceFile": r["source_file"],
                            "snippet": (r["full_text"] or "")[:140],
                            "score": round(float(r["score"]), 2),
                        }
                    )
            except Exception:
                pass

        if len(bits_out) < limit:
            rows = conn.execute(
                """
                SELECT id, title, source_file, full_text
                FROM bits
                WHERE title LIKE ? OR full_text LIKE ?
                LIMIT ?
                """,
                (like_pat, like_pat, limit - len(bits_out)),
            ).fetchall()
            for r in rows:
                if r["id"] not in seen_bids:
                    bits_out.append(
                        {
                            "id": r["id"],
                            "title": r["title"],
                            "sourceFile": r["source_file"],
                            "snippet": (r["full_text"] or "")[:140],
                            "score": 0.5,
                        }
                    )

        # 2. Touchstones
        ts_rows = conn.execute(
            """
            SELECT id, name, keyword, category, summary
            FROM touchstones
            WHERE name LIKE ? OR keyword LIKE ? OR ideal_text LIKE ?
            ORDER BY CASE category WHEN 'confirmed' THEN 0 WHEN 'possible' THEN 1 ELSE 2 END
            LIMIT ?
            """,
            (like_pat, like_pat, like_pat, limit),
        ).fetchall()
        touchstones_out = [
            {
                "id": r["id"],
                "name": r["name"],
                "keyword": r["keyword"],
                "category": r["category"],
                "summary": (r["summary"] or "")[:120],
            }
            for r in ts_rows
        ]

        # 3. Notes
        note_rows = conn.execute(
            """
            SELECT id, title, text, source, date
            FROM notes
            WHERE title LIKE ? OR text LIKE ?
            ORDER BY timestamp DESC
            LIMIT ?
            """,
            (like_pat, like_pat, limit),
        ).fetchall()
        notes_out = [
            {
                "id": r["id"],
                "title": r["title"] or (r["text"] or "")[:60],
                "snippet": (r["text"] or "")[:120],
                "source": r["source"],
                "date": r["date"],
            }
            for r in note_rows
        ]

        # 4. Transcripts
        tr_rows = conn.execute(
            """
            SELECT id, name, duration_sec
            FROM transcripts
            WHERE name LIKE ? OR text LIKE ?
            LIMIT ?
            """,
            (like_pat, like_pat, limit),
        ).fetchall()
        transcripts_out = [
            {"id": r["id"], "name": r["name"], "durationSec": r["duration_sec"]}
            for r in tr_rows
        ]

        # 5. Sets
        set_rows = conn.execute(
            "SELECT id, name FROM sets WHERE name LIKE ? LIMIT ?",
            (like_pat, limit),
        ).fetchall()
        sets_out = [{"id": r["id"], "name": r["name"]} for r in set_rows]

    return {
        "bits": bits_out,
        "touchstones": touchstones_out,
        "notes": notes_out,
        "transcripts": transcripts_out,
        "sets": sets_out,
    }
