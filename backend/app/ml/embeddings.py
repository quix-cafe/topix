"""Embedding synchronization for bits_vec and confirmed touchstones_vec centroids."""

from __future__ import annotations

import sqlite3
import time
from typing import Callable

import numpy as np

from app.config import settings
from app.db.connection import deserialize_f32, serialize_f32
from app.db.migrate_v1 import compute_bit_text_hash
from app.ml.llm import OllamaClient, ollama_client


EMBED_INSTRUCTION = ("Given a transcript of a stand-up comedy bit, retrieve other performances of the same joke "
                     "(same premise and punchline), not merely bits on the same topic")


def bit_embed_text(title: str, summary: str, full_text: str, fmt: str | None = None) -> str:
    """Text embedded for a bit, per `settings.embed_format` (see config). The LLM-written title
    and summary describe the *topic*, which pulls same-topic/different-joke bits together, so
    the text-only formats leave them out; Qwen3-Embedding takes a task instruction."""
    fmt = fmt or settings.embed_format
    if fmt == "title-summary-text":
        return f"Title: {title}\nSummary: {summary}\nText: {full_text}"
    text = (full_text or "").strip() or (title or "")
    if fmt == "text-instruct":
        return f"Instruct: {EMBED_INSTRUCTION}\nQuery:{text}"
    return text


def embedding_key(model: str, fmt: str | None = None) -> str:
    """What bit_embedding_meta.model records: model plus text format, so changing either
    marks every vector stale."""
    fmt = fmt or settings.embed_format
    return model if fmt == "title-summary-text" else f"{model}|{fmt}"


def fit_dim(vec) -> list[float]:
    """Truncate to the index dimension and re-normalise (no-op for 1024-d models)."""
    v = np.asarray(vec, dtype=np.float32)
    if v.shape[0] > settings.embed_dim:
        v = v[: settings.embed_dim]
        v = v / (float(np.linalg.norm(v)) or 1.0)
    return v.tolist()


async def sync_bit_embeddings(
    conn: sqlite3.Connection,
    client: OllamaClient | None = None,
    model: str | None = None,
    bit_ids: list[str] | None = None,
    on_progress: Callable[[int, int, str], None] | None = None,
) -> dict:
    """Ensure all (or specified) bits have up-to-date vectors in bits_vec."""
    llm = client or ollama_client
    emb_model = model or settings.embed_model
    key = embedding_key(emb_model)

    if bit_ids is not None:
        placeholders = ",".join("?" for _ in bit_ids)
        rows = conn.execute(
            f"""
            SELECT b.id, b.title, b.summary, b.full_text,
                   m.model AS cached_model, m.text_hash AS cached_hash
            FROM bits b
            LEFT JOIN bit_embedding_meta m ON m.bit_id = b.id
            WHERE b.id IN ({placeholders})
            """,
            bit_ids,
        ).fetchall()
    else:
        rows = conn.execute(
            """
            SELECT b.id, b.title, b.summary, b.full_text,
                   m.model AS cached_model, m.text_hash AS cached_hash
            FROM bits b
            LEFT JOIN bit_embedding_meta m ON m.bit_id = b.id
            """
        ).fetchall()

    stale = []
    for r in rows:
        h = compute_bit_text_hash(r["title"], r["summary"], r["full_text"])
        if r["cached_model"] != key or r["cached_hash"] != h:
            stale.append((r["id"], bit_embed_text(r["title"], r["summary"], r["full_text"]), h))

    total = len(rows)
    cached = total - len(stale)
    if not stale:
        if on_progress:
            on_progress(total, total, f"All {total} bits already embedded with {emb_model}")
        return {"total": total, "cached": cached, "computed": 0, "model": emb_model}

    now_ms = int(time.time() * 1000)
    batch_size = 32
    computed = 0
    for i in range(0, len(stale), batch_size):
        chunk = stale[i : i + batch_size]
        texts = [item[1] for item in chunk]
        vecs = await llm.embed_batch(texts, model=emb_model, batch_size=batch_size)
        for (bid, _, text_hash), vec in zip(chunk, vecs):
            conn.execute("DELETE FROM bits_vec WHERE bit_id = ?", (bid,))
            conn.execute(
                "INSERT INTO bits_vec (bit_id, embedding) VALUES (?, ?)",
                (bid, serialize_f32(fit_dim(vec))),
            )
            conn.execute(
                """
                INSERT OR REPLACE INTO bit_embedding_meta (bit_id, model, text_hash, updated_at)
                VALUES (?, ?, ?, ?)
                """,
                (bid, key, text_hash, now_ms),
            )
        conn.commit()
        computed += len(chunk)
        if on_progress:
            on_progress(
                cached + computed,
                total,
                f"Embedded {cached + computed}/{total} bits ({emb_model})",
            )

    return {"total": total, "cached": cached, "computed": computed, "model": emb_model}


def rebuild_touchstone_centroids(
    conn: sqlite3.Connection,
    touchstone_ids: list[str] | None = None,
    model: str | None = None,
) -> int:
    """
    Recompute normalized centroid embeddings in touchstones_vec for confirmed touchstones
    using their member bit embeddings.
    """
    emb_model = model or settings.embed_model
    now_ms = int(time.time() * 1000)

    if touchstone_ids is not None:
        placeholders = ",".join("?" for _ in touchstone_ids)
        ts_rows = conn.execute(
            f"SELECT id FROM touchstones WHERE category = 'confirmed' AND id IN ({placeholders})",
            touchstone_ids,
        ).fetchall()
    else:
        ts_rows = conn.execute(
            "SELECT id FROM touchstones WHERE category = 'confirmed'"
        ).fetchall()

    rebuilt = 0
    for row in ts_rows:
        ts_id = row["id"]
        vec_rows = conn.execute(
            """
            SELECT v.embedding
            FROM touchstone_bits tb
            JOIN bits_vec v ON v.bit_id = tb.bit_id
            WHERE tb.touchstone_id = ?
            """,
            (ts_id,),
        ).fetchall()
        if not vec_rows:
            conn.execute("DELETE FROM touchstones_vec WHERE touchstone_id = ?", (ts_id,))
            conn.execute("DELETE FROM touchstone_embedding_meta WHERE touchstone_id = ?", (ts_id,))
            continue
        vecs = [deserialize_f32(r["embedding"]) for r in vec_rows]
        centroid = np.mean(np.stack(vecs, axis=0), axis=0)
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
            (ts_id, embedding_key(emb_model), len(vecs), now_ms),
        )
        rebuilt += 1

    conn.commit()
    return rebuilt
