"""One-way joke export into the Obsidian vault with a single-level undo.

Files are written under settings.vault_dir. `.topix-backup/last-sync.json` holds the
pre-write contents (None = file didn't exist) for undo, and `.topix-sync/manifest.json`
maps each `<!-- topix:<id> -->` marker to its current path so renamed jokes don't leave
stale duplicates behind.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from app.config import settings
from app.services.errors import BadRequest, NotFound

TOPIX_ID_RE = re.compile(r"<!--\s*topix:([^\s>]+)\s*-->")
JOKES_DIR = "Jokes"


def _vault() -> Path:
    return settings.vault_dir


def _backup_file() -> Path:
    return _vault() / ".topix-backup" / "last-sync.json"


def _manifest_file() -> Path:
    return _vault() / ".topix-sync" / "manifest.json"


def topix_id_of(content: str) -> str | None:
    m = TOPIX_ID_RE.search(content or "")
    return m.group(1) if m else None


def _vault_path(name: str) -> Path | None:
    """Resolve a vault-relative path, or None if it escapes the vault."""
    root = _vault().resolve()
    fp = (root / name).resolve()
    return fp if fp.is_relative_to(root) else None


def _valid_files(files: list[dict[str, Any]]):
    for f in files:
        name, content = f.get("name"), f.get("content")
        if name and isinstance(content, str):
            yield name, content


def _ids_to_paths(files: list[dict[str, Any]]) -> dict[str, str]:
    out: dict[str, str] = {}
    for name, content in _valid_files(files):
        if name.startswith(f"{JOKES_DIR}/"):
            tid = topix_id_of(content)
            if tid:
                out[tid] = name
    return out


def preview(files: Any) -> dict[str, Any]:
    if not isinstance(files, list):
        raise BadRequest("files array required")
    created = modified = unchanged = 0
    by_folder: dict[str, dict[str, int]] = {}
    for name, content in _valid_files(files):
        fp = _vault_path(name)
        if fp is None:
            continue
        folder = name.split("/")[0] if "/" in name else "(root)"
        slot = by_folder.setdefault(folder, {"created": 0, "modified": 0})
        kind = "created"
        if fp.exists():
            try:
                kind = "unchanged" if fp.read_text(encoding="utf-8") == content else "modified"
            except Exception:
                kind = "created"
        if kind == "unchanged":
            unchanged += 1
        elif kind == "modified":
            modified += 1
            slot["modified"] += 1
        else:
            created += 1
            slot["created"] += 1
    return {
        "total": len(files),
        "created": created,
        "modified": modified,
        "unchanged": unchanged,
        "folders": {k: v for k, v in by_folder.items() if v["created"] > 0 or v["modified"] > 0},
    }


def state() -> dict[str, Any]:
    """Current jokes in the vault plus the last-sync manifest (for 3-way merge in the UI)."""
    jokes_dir = _vault() / JOKES_DIR
    jokes = []
    if jokes_dir.exists():
        for fp in sorted(jokes_dir.glob("*.md")):
            try:
                jokes.append(
                    {
                        "path": f"{JOKES_DIR}/{fp.name}",
                        "content": fp.read_text(encoding="utf-8"),
                        "mtimeMs": fp.stat().st_mtime * 1000,
                    }
                )
            except Exception:
                pass
    manifest: dict[str, Any] = {}
    if _manifest_file().exists():
        try:
            manifest = json.loads(_manifest_file().read_text(encoding="utf-8"))
        except Exception:
            manifest = {}
    return {"jokes": jokes, "manifest": manifest}


def write(files: Any) -> dict[str, Any]:
    if not isinstance(files, list) or not files:
        raise BadRequest("files array required")
    new_path_by_id = _ids_to_paths(files)

    # 1. Snapshot everything we're about to touch
    backup: list[dict[str, Any]] = []
    for name, _content in _valid_files(files):
        fp = _vault_path(name)
        if fp is None:
            continue
        prior = None
        if fp.exists():
            try:
                prior = fp.read_text(encoding="utf-8")
            except Exception:
                prior = None
        backup.append({"name": name, "content": prior})

    # 2. Jokes whose topix id now lives at a different path are stale duplicates
    jokes_dir = _vault() / JOKES_DIR
    stale_duplicates: list[str] = []
    if jokes_dir.exists():
        for fp in jokes_dir.glob("*.md"):
            rel = f"{JOKES_DIR}/{fp.name}"
            try:
                existing = fp.read_text(encoding="utf-8")
            except Exception:
                continue
            tid = topix_id_of(existing)
            if tid and new_path_by_id.get(tid) and new_path_by_id[tid] != rel:
                backup.append({"name": rel, "content": existing})
                stale_duplicates.append(rel)

    try:
        _backup_file().parent.mkdir(parents=True, exist_ok=True)
        _backup_file().write_text(
            json.dumps({"timestamp": datetime.now(timezone.utc).isoformat(), "files": backup}),
            encoding="utf-8",
        )
    except Exception:
        pass

    # 3. Write
    written: list[str] = []
    errors: list[dict[str, str]] = []
    for name, content in _valid_files(files):
        fp = _vault_path(name)
        if fp is None:
            errors.append({"name": name, "error": "path traversal rejected"})
            continue
        try:
            fp.parent.mkdir(parents=True, exist_ok=True)
            fp.write_text(content, encoding="utf-8")
            written.append(name)
        except Exception as exc:
            errors.append({"name": name, "error": str(exc)})

    removed_renamed = 0
    for rel in stale_duplicates:
        try:
            (_vault() / rel).unlink(missing_ok=True)
            removed_renamed += 1
        except Exception:
            pass

    # 4. New manifest
    manifest: dict[str, Any] = {}
    for name, content in _valid_files(files):
        tid = topix_id_of(content) if name.startswith(f"{JOKES_DIR}/") else None
        if tid:
            manifest[tid] = {"path": name, "content": content}
    try:
        _manifest_file().parent.mkdir(parents=True, exist_ok=True)
        _manifest_file().write_text(json.dumps(manifest), encoding="utf-8")
    except Exception:
        pass

    return {
        "written": len(written),
        "errors": errors,
        "files": written,
        "hasBackup": len(backup) > 0,
        "renamed": removed_renamed,
    }


def undo() -> dict[str, Any]:
    backup_path = _backup_file()
    if not backup_path.exists():
        raise NotFound("No backup found to undo")
    data = json.loads(backup_path.read_text(encoding="utf-8"))
    restored = removed = 0
    errs: list[dict[str, str]] = []
    for f in data.get("files", []):
        name = f.get("name")
        if not name:
            continue
        fp = _vault_path(name)
        if fp is None:
            continue
        try:
            if f.get("content") is None:
                fp.unlink(missing_ok=True)
                removed += 1
            else:
                fp.write_text(f["content"], encoding="utf-8")
                restored += 1
        except Exception as exc:
            errs.append({"name": name, "error": str(exc)})
    backup_path.unlink(missing_ok=True)
    return {
        "restored": restored,
        "removed": removed,
        "errors": errs,
        "backupTimestamp": data.get("timestamp"),
    }
