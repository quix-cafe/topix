"""Whole-database backups (SQLite online-backup API) — the vault's safety net.

Taken before migrations, before any sync that shrinks a collection sharply, and at most
hourly on regular syncs. Restoring copies a backup back over the live database in place.
"""

from __future__ import annotations

import re
import sqlite3
import time
from datetime import datetime
from pathlib import Path

from app.config import settings
from app.services.errors import NotFound

HOURLY_MS = 60 * 60 * 1000
_NAME_RE = re.compile(r"^topix_v2-\d{8}-\d{6}-[a-z0-9-]+\.db$")


def _dir() -> Path:
    settings.backup_dir.mkdir(parents=True, exist_ok=True)
    return settings.backup_dir


def list_backups() -> list[dict]:
    out = []
    for p in sorted(_dir().glob("topix_v2-*.db"), reverse=True):
        st = p.stat()
        out.append({"name": p.name, "bytes": st.st_size, "createdAt": int(st.st_mtime * 1000),
                    "reason": p.stem.split("-", 3)[-1]})
    return out


def make_backup(reason: str) -> str:
    """Snapshot the live database to backups/topix_v2-<time>-<reason>.db (consistent even
    while other connections write). Keeps the newest `settings.backup_keep`."""
    slug = re.sub(r"[^a-z0-9]+", "-", reason.lower()).strip("-")[:40] or "manual"
    path = _dir() / f"topix_v2-{datetime.now():%Y%m%d-%H%M%S}-{slug}.db"
    src = sqlite3.connect(str(settings.db_path))
    dst = sqlite3.connect(str(path))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    for old in sorted(_dir().glob("topix_v2-*.db"), reverse=True)[settings.backup_keep:]:
        old.unlink(missing_ok=True)
    return path.name


def backup_if_due(reason: str = "hourly") -> str | None:
    newest = next(iter(list_backups()), None)
    if newest and time.time() * 1000 - newest["createdAt"] < HOURLY_MS:
        return None
    return make_backup(reason)


def restore_backup(name: str) -> str:
    """Copy a backup over the live database (the current state is backed up first)."""
    if not _NAME_RE.match(name) or not (_dir() / name).is_file():
        raise NotFound(f"No backup named {name}")
    safety = make_backup("before-restore")
    src = sqlite3.connect(str(_dir() / name))
    dst = sqlite3.connect(str(settings.db_path))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return safety
