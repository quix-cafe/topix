"""Read raw joke notes from external sources: ClickUp CSV export, Google Keep
markdown dump, and dated daily journals. Each returns NotesTab-shaped dicts."""

from __future__ import annotations

import csv
import io
import re
from typing import Any

from app.config import settings
from app.services.errors import ServiceError

JOURNAL_NAME_RE = re.compile(r"^\d{4}[-_]\d{2}[-_]\d{2}\.md$")
KEEP_DATE_RE = re.compile(r"^Untitled\s*-\s*(\d{4}-\d{2}-\d{2})", re.M)


def _clickup_date(date_text: str) -> str:
    """ClickUp exports m/d/yy → ISO yyyy-mm-dd (yy < 50 means 20yy)."""
    parts = date_text.split("/")
    if len(parts) != 3:
        return ""
    yr = int(parts[2])
    full_yr = 2000 + yr if yr < 50 else 1900 + yr
    return f"{full_yr}-{parts[0].zfill(2)}-{parts[1].zfill(2)}"


def clickup_notes() -> list[dict[str, Any]]:
    try:
        reader = csv.reader(io.StringIO(settings.clickup_csv.read_text(encoding="utf-8")))
        next(reader, None)  # header
        notes = []
        for row in reader:
            if not row or not row[0].strip():
                continue
            task_name = row[0]
            date_text = row[1] if len(row) > 1 else ""
            list_name = row[2] if len(row) > 2 else ""
            notes.append(
                {
                    "text": task_name,
                    "title": task_name[:80],
                    "date": _clickup_date(date_text) if date_text else "",
                    "tags": [list_name] if (list_name and list_name != "!") else [],
                    "source": "clickup",
                }
            )
        return notes
    except Exception as exc:
        raise ServiceError(str(exc)) from exc


def keep_notes() -> list[dict[str, Any]]:
    try:
        notes = []
        for fp in sorted(settings.keep_dir.glob("*.md")):
            content = fp.read_text(encoding="utf-8")
            date_m = KEEP_DATE_RE.search(content)
            lines = content.split("\n")
            notes.append(
                {
                    "text": "\n".join(lines[1:]).strip() or (lines[0] if lines else ""),
                    "title": fp.stem,
                    "date": date_m.group(1) if date_m else "",
                    "tags": [],
                    "source": "keep",
                    "sourceFile": fp.name,
                }
            )
        return notes
    except Exception as exc:
        raise ServiceError(str(exc)) from exc


def journal_notes() -> list[dict[str, Any]]:
    try:
        notes = []
        for fp in sorted(settings.journal_dir.iterdir()):
            if not fp.is_file() or not JOURNAL_NAME_RE.match(fp.name):
                continue
            notes.append(
                {
                    "text": fp.read_text(encoding="utf-8"),
                    "title": fp.stem,
                    "date": fp.stem.replace("_", "-"),
                    "tags": [],
                    "source": "journal",
                    "sourceFile": fp.name,
                    "mtime": fp.stat().st_mtime * 1000,
                }
            )
        return notes
    except Exception as exc:
        raise ServiceError(str(exc)) from exc
