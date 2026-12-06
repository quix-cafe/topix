"""History of classifications: joke genres (touchstone premises and notes) and note kinds,
one row per verdict.

The live `genres` / `kind` on a note or touchstone only holds the latest run; this keeps every
run's answer so the Analytics page can show how providers disagree and how the mix drifts.
Rows have a `facet`: "genre" (genres_json = [{id, weight}]) or "kind" (genres_json =
[{id: kind, weight: confidence}]).
"""

from __future__ import annotations

import json
import sqlite3
import uuid
from pathlib import Path

_COLS = "target_type, target_id, run_id, provider, model, at, genres_json, why, version, seeded, facet"


def _slim(genres: list[dict] | None) -> str:
    return json.dumps([{"id": g.get("id"), "weight": g.get("weight")} for g in genres or [] if g.get("id")])


def _kind_json(kind: str, confidence) -> str:
    return json.dumps([{"id": kind, "weight": confidence if isinstance(confidence, (int, float)) else None}])


def _ensure_table(conn: sqlite3.Connection) -> None:
    # The table is in schema.sql; this covers a server not restarted since, and older tables
    conn.execute("""CREATE TABLE IF NOT EXISTS genre_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, target_type TEXT NOT NULL, target_id TEXT NOT NULL, run_id TEXT,
        provider TEXT NOT NULL, model TEXT, at TEXT NOT NULL, genres_json TEXT NOT NULL, why TEXT, version TEXT,
        seeded INTEGER NOT NULL DEFAULT 0, facet TEXT NOT NULL DEFAULT 'genre')""")
    cols = {r[1] for r in conn.execute("PRAGMA table_info(genre_history)")}
    if "facet" not in cols:
        conn.execute("ALTER TABLE genre_history ADD COLUMN facet TEXT NOT NULL DEFAULT 'genre'")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_genre_history_target ON genre_history(target_type, target_id, id)")


def _notes(conn: sqlite3.Connection) -> list[dict]:
    from app.services.vault_model import _read_simple
    return _read_simple(conn, "notes", [r[0] for r in conn.execute("SELECT id FROM notes")])


def _current(conn: sqlite3.Connection) -> list[tuple[str, dict]]:
    """(target_type, item) for every note and touchstone."""
    from app.services.llm_edits import _read_touchstones
    g = _read_touchstones(conn)
    return [("note", n) for n in _notes(conn)] + [("touchstone", t) for c in ("confirmed", "possible", "rejected") for t in g.get(c) or []]


def _verdicts(items: list[tuple[str, dict]]):
    """Seedable verdicts in live items: (facet, type, item, provider, at, json, why, version)."""
    for kind, item in items:
        if item.get("genres"):
            yield ("genre", kind, item, item.get("genresBy") or "unknown", item.get("genresAt") or "", _slim(item["genres"]),
                   item.get("genresWhy") or "", item.get("genresVersion"))
        if kind == "note" and item.get("kind") and item.get("kindBy") not in (None, "link"):
            yield ("kind", kind, item, item["kindBy"], item.get("kindAt") or "", _kind_json(item["kind"], item.get("kindConfidence")),
                   item.get("kindWhy") or "", None)


def _seed(conn: sqlite3.Connection, items: list[tuple[str, dict]]) -> int:
    _ensure_table(conn)
    seen = {tuple(r) for r in conn.execute("SELECT facet, target_type, target_id, at FROM genre_history")}
    rows = []
    for facet, kind, item, by, at, js, why, ver in _verdicts(items):
        if (facet, kind, item["id"], at) in seen:
            continue
        seen.add((facet, kind, item["id"], at))
        rows.append((kind, item["id"], None, by, None, at, js, why, ver, 1, facet))
    conn.executemany(f"INSERT INTO genre_history ({_COLS}) VALUES (?,?,?,?,?,?,?,?,?,?,?)", rows)
    return len(rows)


def seed_missing(conn: sqlite3.Connection) -> int:
    """Record live verdicts the history has not seen (made before it existed or by hand), so a
    later run's changes can be compared against them. Idempotent."""
    return _seed(conn, _current(conn))


def seed_from_backup(conn: sqlite3.Connection, backup: Path) -> int:
    """Recover verdicts a later run overwrote from a database backup (notes only). Idempotent."""
    from app.db.connection import connect
    old = connect(backup)
    try:
        return _seed(conn, [("note", n) for n in _notes(old)])
    finally:
        old.close()


def start_run(provider: str, model: str | None, gemini_model: str | None, thinking_level: str | None,
              facet: str = "genre") -> tuple[str, str | None]:
    """Begin a classify run: capture verdicts from before the history existed (so this run's
    changes show against them), and name the model behind the provider."""
    from app.db.connection import get_conn
    from app.ml.llm import ollama_client
    with get_conn() as conn:
        seed_missing(conn)
    if provider == "local":
        label = model or ollama_client.default_model
    elif provider == "gemini":
        label = "-".join(x for x in (gemini_model, thinking_level) if x) or None
    else:
        label = model
    return f"{facet}-{uuid.uuid4().hex[:10]}", label


def record(conn: sqlite3.Connection, target_type: str, results: dict[str, dict], run_id: str | None,
           model: str | None) -> None:
    """Record one batch of genre verdicts: {target_id: {genres, genresWhy, genresBy, genresAt, genresVersion}}."""
    _ensure_table(conn)
    conn.executemany(
        f"INSERT INTO genre_history ({_COLS}) VALUES (?,?,?,?,?,?,?,?,?,0,'genre')",
        [(target_type, tid, run_id, r.get("genresBy") or "unknown", model, r.get("genresAt") or "", _slim(r.get("genres")),
          r.get("genresWhy") or "", r.get("genresVersion")) for tid, r in results.items()])


def record_kinds(conn: sqlite3.Connection, results: dict[str, dict], run_id: str | None, model: str | None) -> None:
    """Record one batch of note-kind verdicts: {note_id: {kind, kindConfidence, kindWhy, kindBy, kindAt}}."""
    _ensure_table(conn)
    conn.executemany(
        f"INSERT INTO genre_history ({_COLS}) VALUES (?,?,?,?,?,?,?,?,NULL,0,'kind')",
        [("note", nid, run_id, r.get("kindBy") or "unknown", model, r.get("kindAt") or "", _kind_json(r["kind"], r.get("kindConfidence")),
          r.get("kindWhy") or "") for nid, r in results.items()])


def history(conn: sqlite3.Connection) -> dict:
    """Every recorded verdict, oldest first, plus a label for each target."""
    seed_missing(conn)
    rows = [{"id": r[0], "type": r[1], "target": r[2], "run": r[3], "provider": r[4], "model": r[5], "at": r[6],
             "genres": json.loads(r[7]), "why": r[8], "version": r[9], "seeded": bool(r[10]), "facet": r[11]}
            for r in conn.execute(f"SELECT id, {_COLS} FROM genre_history ORDER BY at, id")]
    labels = {}
    for kind, item in _current(conn):
        text = item.get("name") if kind == "touchstone" else (item.get("title") or item.get("text") or "")
        labels[f"{kind}:{item['id']}"] = (text or "").strip().replace("\n", " ")[:120]
    return {"rows": rows, "labels": labels}
