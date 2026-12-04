"""SQLite connection factory with sqlite-vec and FTS5 initialization."""

from __future__ import annotations

import sqlite3
import struct
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

import numpy as np
import sqlite_vec

from app.config import settings

SCHEMA_PATH = Path(__file__).with_name("schema.sql")


def serialize_f32(vec: np.ndarray | list[float]) -> bytes:
    """Pack a 1D float32 vector into sqlite-vec's raw binary format."""
    arr = np.asarray(vec, dtype=np.float32).ravel()
    norm = float(np.linalg.norm(arr))
    if norm > 0.0:
        arr = arr / norm
    return struct.pack(f"<{arr.size}f", *arr.tolist())


def deserialize_f32(blob: bytes) -> np.ndarray:
    """Unpack a raw sqlite-vec float32 blob into a numpy array."""
    return np.frombuffer(blob, dtype=np.float32).copy()


def connect(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or settings.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.enable_load_extension(True)
    sqlite_vec.load(conn)
    conn.enable_load_extension(False)
    conn.execute("PRAGMA foreign_keys = ON;")
    conn.execute("PRAGMA journal_mode = WAL;")
    conn.execute("PRAGMA synchronous = NORMAL;")
    return conn


def init_db(db_path: Path | None = None, embed_dim: int | None = None) -> sqlite3.Connection:
    dim = embed_dim or settings.embed_dim
    conn = connect(db_path)
    schema_sql = SCHEMA_PATH.read_text(encoding="utf-8")
    conn.executescript(schema_sql)

    # Create sqlite-vec virtual tables with configured embedding dimension
    conn.execute(
        f"CREATE VIRTUAL TABLE IF NOT EXISTS bits_vec USING vec0("
        f"bit_id TEXT PRIMARY KEY, "
        f"embedding float[{dim}] distance_metric=cosine"
        f");"
    )
    conn.execute(
        f"CREATE VIRTUAL TABLE IF NOT EXISTS touchstones_vec USING vec0("
        f"touchstone_id TEXT PRIMARY KEY, "
        f"embedding float[{dim}] distance_metric=cosine"
        f");"
    )
    conn.commit()
    return conn


@contextmanager
def get_conn(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    """Connection scoped to a `with` block: commits on a clean exit, rolls back if the
    block raises. (It used to only close, silently discarding uncommitted writes.)"""
    conn = connect(db_path)
    try:
        yield conn
        conn.commit()
    except BaseException:
        conn.rollback()
        raise
    finally:
        conn.close()


def rebuild_bit_fts(conn: sqlite3.Connection, bit_id: str | None = None) -> None:
    """Sync one bit (or all bits) into the bits_fts BM25 index."""
    if bit_id is not None:
        conn.execute("DELETE FROM bits_fts WHERE bit_id = ?", (bit_id,))
        conn.execute(
            "INSERT INTO bits_fts (bit_id, title, full_text) "
            "SELECT id, title, full_text FROM bits WHERE id = ?",
            (bit_id,),
        )
    else:
        conn.execute("DELETE FROM bits_fts")
        conn.execute(
            "INSERT INTO bits_fts (bit_id, title, full_text) "
            "SELECT id, title, full_text FROM bits"
        )
