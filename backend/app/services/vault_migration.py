"""One-time move of the vault from the legacy JSON snapshot blob into the relational tables.

After it runs, the tables are authoritative (`vault:authoritative`), the blob is kept as
`legacy:ui_vault_snapshot` (removed in P4) and the blob-version history table is emptied —
whole-database backups (app.services.backups) replace it.
"""

from __future__ import annotations

import json
import logging
import time

from app.services import backups
from app.services.vault_model import import_vault, read_vault

log = logging.getLogger(__name__)

AUTHORITATIVE_KEY = "vault:authoritative"


def is_authoritative(conn) -> bool:
    return conn.execute("SELECT 1 FROM metadata WHERE key = ?", (AUTHORITATIVE_KEY,)).fetchone() is not None


def mark_authoritative(conn) -> None:
    conn.execute(
        "INSERT OR REPLACE INTO metadata(key, value_json) VALUES (?, ?)",
        (AUTHORITATIVE_KEY, json.dumps({"since": int(time.time() * 1000)})),
    )


def migrate_blob_to_tables(conn) -> dict | None:
    """Import the legacy snapshot blob into the tables (once). Returns import counts, or None."""
    if is_authoritative(conn):
        return None
    row = conn.execute("SELECT value_json FROM metadata WHERE key = 'ui_vault_snapshot'").fetchone()
    if not row:
        return None  # nothing synced yet: tables stay non-authoritative until the first client push
    backup = backups.make_backup("pre-relational-migration")
    vault = {k: v for k, v in json.loads(row[0]).items() if not k.startswith("_")}
    counts = import_vault(conn, vault, int(time.time() * 1000))
    back = read_vault(conn)
    if len(back["topics"]) != len(vault.get("topics") or []) or len(back["transcripts"]) != len(vault.get("transcripts") or []):
        conn.rollback()
        raise RuntimeError(f"vault migration count mismatch — rolled back (backup: {backup})")
    mark_authoritative(conn)
    conn.execute("UPDATE metadata SET key = 'legacy:ui_vault_snapshot' WHERE key = 'ui_vault_snapshot'")
    conn.execute("DELETE FROM vault_snapshot_history")
    conn.commit()
    log.warning("Vault migrated from snapshot blob to tables: %s (backup %s)", counts, backup)
    return counts
