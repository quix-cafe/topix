"""Lossless mapping between the client vault shape and the relational tables.

`import_vault(conn, vault)` writes a client-shaped vault (as /state/sync receives it) into
the tables; `read_vault(conn)` rebuilds the client shape from them. Known fields map to
columns; every other field is kept in the row's `extra_json`, so

    read_vault(import_vault(v)) == v

up to (a) references to entities that don't exist (dropped — foreign keys forbid them) and
(b) empty defaults ([], {}, "", None) being interchangeable with absence. That invariant is
what `tests/test_vault_model.py` checks against the live vault.

Collections are independent: `import_vault` only touches the collections present in the
payload, and makes each one match it exactly (upserts + deletions). Rows whose content is
unchanged are not rewritten; every real upsert/delete is recorded in `vault_changes` under a
new `vault revision`, which feeds `changes_since()` (GET /api/v2/vault/changes).
"""

from __future__ import annotations

import json
import sqlite3
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any, Callable

from app.db.connection import rebuild_bit_fts

JSON = "json"
BOOL = "bool"


@dataclass(frozen=True)
class Spec:
    table: str
    fields: dict[str, tuple[str, str | None]]  # client key -> (column, kind)
    order_by: str = "rowid"
    # extra client→row hooks for fields that span several columns
    to_row: Callable[[dict, dict], None] | None = None
    from_row: Callable[[sqlite3.Row, dict], None] | None = None
    special_keys: frozenset[str] = field(default_factory=frozenset)


def _f(*names: str, kind: str | None = None) -> dict[str, tuple[str, str | None]]:
    import re

    return {n: (re.sub(r"(?<!^)(?=[A-Z])", "_", n).lower() + ("_json" if kind == JSON else ""), kind) for n in names}


def _bit_pos_to_row(item: dict, row: dict) -> None:
    pos = item.get("textPosition") or {}
    row["start_char"] = int(pos.get("startChar") or 0)
    row["end_char"] = int(pos.get("endChar") or 0)
    if item.get("textPosition") is None:  # absent or null (e.g. bits promoted from notes)
        row["_extra"]["_noTextPosition"] = True


def _bit_pos_from_row(r: sqlite3.Row, item: dict) -> None:
    if not item.pop("_noTextPosition", False):
        item["textPosition"] = {"startChar": r["start_char"], "endChar": r["end_char"]}


def _match_pair_to_row(item: dict, row: dict) -> None:
    row["pair_key"] = ":".join(sorted((str(item.get("sourceId")), str(item.get("targetId")))))


SPECS: dict[str, Spec] = {
    "transcripts": Spec(
        "transcripts",
        {**_f("id", "name", "text", "playHash", "audioPath", "rating", "timestamp"), "durationSec": ("duration_sec", None)},
    ),
    "topics": Spec(
        "bits",
        {
            **_f("id", "transcriptId", "sourceFile", "title", "summary", "fullText", "startUtteranceIdx",
                 "endUtteranceIdx", "parsedWithModel", "noteId", "timestamp"),
            **_f("tags", "keywords", "editHistory", kind=JSON),
        },
        to_row=_bit_pos_to_row,
        from_row=_bit_pos_from_row,
        special_keys=frozenset({"textPosition"}),
    ),
    "matches": Spec(
        "matches",
        _f("id", "sourceId", "targetId", "confidence", "matchPercentage", "relationship", "reason",
           "sharedPremise", "sharedPunchline", "denseScore", "bm25Score", "hybridScore", "model", "timestamp"),
        to_row=_match_pair_to_row,
    ),
    "notes": Spec(
        "notes",
        {**_f("id", "title", "text", "source", "generation", "date", "sourceFile", "sortOrder", "timestamp"),
         **_f("tags", kind=JSON)},
    ),
    "sets": Spec("sets", {**_f("id", "name", "createdAt", "updatedAt"), **_f("items", kind=JSON)}),
}

TOUCHSTONE_FIELDS: dict[str, tuple[str, str | None]] = {
    **_f("id", "name", "keyword", "summary", "idealText", "idealTextNotes", "timestamp"),
    **_f("manualIdealText", "manualName", "autoNamed", kind=BOOL),
    **_f("tags", "themeTags", "userReasons", "rejectedReasons", "matchInfo", "corrections", "idealTextVersions", kind=JSON),
    "relatedTouchstoneIds": ("related_ids_json", JSON),
}
TOUCHSTONE_SPECIAL = {"bitIds", "instances", "coreBitIds", "removedBitIds", "category"}
INSTANCE_FIELDS = {
    "instanceNumber": "instance_number", "confidence": "confidence", "matchPercentage": "match_percentage",
    "relationship": "relationship", "communionStatus": "communion_status", "communionScore": "communion_score",
    "communionReasoning": "communion_reasoning",
}
# Column defaults that must not be reported as values the client never sent
INSTANCE_DEFAULTS = {"instance_number": 0, "confidence": 1.0, "match_percentage": 100, "relationship": "same_bit"}
SIDE_KEYS = ("noteListMeta", "removedJournals")  # stored as metadata JSON
CATEGORIES = ("confirmed", "possible", "rejected")


# ─── generic row mapping ───────────────────────────────────────────────────────

def _to_db(value: Any, kind: str | None) -> Any:
    if kind == JSON:
        return json.dumps(value if value is not None else None)
    if kind == BOOL:
        return 1 if value else 0
    if isinstance(value, bool):
        return int(value)
    return value


def _from_db(value: Any, kind: str | None) -> Any:
    if kind == JSON:
        return json.loads(value) if value not in (None, "") else None
    if kind == BOOL:
        return bool(value)
    return value


def _item_to_row(spec_fields: dict, item: dict, special: frozenset | set) -> dict:
    row: dict[str, Any] = {"_extra": {}}
    for k, v in item.items():
        if k in spec_fields:
            col, kind = spec_fields[k]
            row[col] = _to_db(v, kind)
        elif k not in special:
            row["_extra"][k] = v
    return row


def _row_to_item(spec_fields: dict, r: sqlite3.Row) -> dict:
    item: dict[str, Any] = {}
    keys = r.keys()
    for k, (col, kind) in spec_fields.items():
        if col in keys and r[col] is not None:
            item[k] = _from_db(r[col], kind)
    if "extra_json" in keys and r["extra_json"]:
        item.update(json.loads(r["extra_json"]))
    return item


class ChangeLog:
    """Entity ids upserted/deleted by one import, keyed by client collection name."""

    def __init__(self) -> None:
        self.upserted: dict[str, set[str]] = defaultdict(set)
        self.deleted: dict[str, set[str]] = defaultdict(set)

    def up(self, entity: str, eid: str) -> None:
        self.upserted[entity].add(eid)

    def rm(self, entity: str, eid: str) -> None:
        self.deleted[entity].add(eid)
        self.upserted[entity].discard(eid)

    def __len__(self) -> int:
        return sum(map(len, self.upserted.values())) + sum(map(len, self.deleted.values()))


IGNORED_FOR_CHANGE = {"timestamp"}  # re-stamped on every client save; not a content change


def _upsert(conn: sqlite3.Connection, table: str, row: dict) -> bool:
    """Insert or update `row`; returns False (and writes nothing) if the content is unchanged."""
    row = {**{k: v for k, v in row.items() if k != "_extra"}, "extra_json": json.dumps(row.get("_extra") or {})}
    cols = list(row)
    existing = conn.execute(f"SELECT {', '.join(cols)} FROM {table} WHERE id = ?", (row["id"],)).fetchone()
    if existing is not None and all(existing[c] == row[c] for c in cols if c not in IGNORED_FOR_CHANGE):
        stamps = [c for c in cols if c in IGNORED_FOR_CHANGE and existing[c] != row[c]]
        if stamps:  # keep timestamps current without reporting a content change
            conn.execute(f"UPDATE {table} SET {', '.join(f'{c} = ?' for c in stamps)} WHERE id = ?",
                         [row[c] for c in stamps] + [row["id"]])
        return False
    conn.execute(
        f"INSERT INTO {table}({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))}) "
        f"ON CONFLICT(id) DO UPDATE SET {', '.join(f'{c} = excluded.{c}' for c in cols if c != 'id')}",
        [row[c] for c in cols],
    )
    return True


def _not_null_defaults(conn: sqlite3.Connection, table: str) -> dict[str, Any]:
    """NOT NULL columns without a default need a value even when the client omits it."""
    out = {}
    for _cid, name, ctype, notnull, default, pk in conn.execute(f"PRAGMA table_info({table})"):
        if notnull and default is None and not pk:
            out[name] = 0 if ctype.upper() in ("INTEGER", "REAL") else ""
    return out


# ─── import ────────────────────────────────────────────────────────────────────

def import_vault(conn: sqlite3.Connection, vault: dict, now_ms: int) -> dict:
    """Write every collection present in `vault` to the tables (exact: upserts + deletes).
    Returns per-collection counts plus `revision`/`changed` for the change feed."""
    log = ChangeLog()
    counts: dict[str, Any] = {}
    if vault.get("transcripts") is not None:
        counts["transcripts"] = _import_simple(conn, "transcripts", vault["transcripts"], now_ms, log)
    if vault.get("topics") is not None:
        counts["bits"] = _import_bits(conn, vault["topics"], now_ms, log)
    if vault.get("touchstones") is not None:
        counts["touchstones"] = _import_touchstones(conn, vault["touchstones"], now_ms, log)
    if vault.get("matches") is not None:
        counts["matches"] = _import_matches(conn, vault["matches"], now_ms, log)
    if vault.get("notes") is not None:
        counts["notes"] = _import_simple(conn, "notes", vault["notes"], now_ms, log)
    if vault.get("sets") is not None:
        counts["sets"] = _import_simple(conn, "sets", vault["sets"], now_ms, log)
    if vault.get("universalCorrections") is not None:
        _put_corrections(conn, vault["universalCorrections"], log)
        counts["universalCorrections"] = len(vault["universalCorrections"])
    for key in SIDE_KEYS:
        if vault.get(key) is not None and _put_meta(conn, f"vault:{key}", vault[key]):
            log.up(key, "*")
    counts["changed"] = len(log)
    counts["revision"] = _record_changes(conn, log, now_ms)
    return counts


def _put_corrections(conn, corrections: list, log: ChangeLog) -> None:
    """Full objects (order + flags like `pattern`) as JSON; from/to pairs mirrored into the
    table the transcription pipeline reads."""
    if _put_meta(conn, "vault:universalCorrections", corrections):
        log.up("universalCorrections", "*")
        conn.execute("DELETE FROM universal_corrections")
        for c in corrections:
            conn.execute(
                "INSERT OR IGNORE INTO universal_corrections(from_text, to_text) VALUES (?, ?)",
                (c.get("from") or "", c.get("to") or ""),
            )


def _put_meta(conn, key: str, value: Any) -> bool:
    text = json.dumps(value)
    row = conn.execute("SELECT value_json FROM metadata WHERE key = ?", (key,)).fetchone()
    if row and row[0] == text:
        return False
    conn.execute("INSERT OR REPLACE INTO metadata(key, value_json) VALUES (?, ?)", (key, text))
    return True


CHANGES_KEEP_REVISIONS = 1000


def current_revision(conn) -> int:
    row = conn.execute("SELECT value_json FROM metadata WHERE key = 'vault:revision'").fetchone()
    return int(json.loads(row[0])) if row else 0


def _record_changes(conn, log: ChangeLog, now_ms: int) -> int:
    rev = current_revision(conn)
    if not len(log):
        return rev
    rev += 1
    rows = [(rev, e, i, "upsert", now_ms) for e, ids in log.upserted.items() for i in ids]
    rows += [(rev, e, i, "delete", now_ms) for e, ids in log.deleted.items() for i in ids]
    conn.executemany(
        "INSERT OR REPLACE INTO vault_changes(revision, entity, entity_id, op, created_at) VALUES (?, ?, ?, ?, ?)", rows
    )
    conn.execute("DELETE FROM vault_changes WHERE revision <= ?", (rev - CHANGES_KEEP_REVISIONS,))
    conn.execute("INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('vault:revision', ?)", (json.dumps(rev),))
    from app.services import activity  # (late: activity imports nothing from here, but keep the model import-light)
    parts = [f"{e} +{len(ids)}" for e, ids in log.upserted.items() if ids] + [f"{e} −{len(ids)}" for e, ids in log.deleted.items() if ids]
    activity.emit("vault", f"rev {rev}: " + ", ".join(parts),
                  upserted={e: list(ids)[:30] for e, ids in log.upserted.items() if ids},
                  deleted={e: list(ids)[:30] for e, ids in log.deleted.items() if ids})
    return rev


def _fill_required(conn, table: str, row: dict, now_ms: int) -> dict:
    for col, default in _not_null_defaults(conn, table).items():
        if row.get(col) is None:
            row[col] = now_ms if col in ("timestamp", "created_at", "updated_at") else default
    return row


# ── per-entity helpers (shared by whole-collection import and batch commands) ──

def _upsert_simple(conn, entity: str, item: dict, now_ms: int, log: ChangeLog) -> None:
    spec = SPECS[entity]
    row = _item_to_row(spec.fields, item, spec.special_keys)
    if spec.to_row:
        spec.to_row(item, row)
    if _upsert(conn, spec.table, _fill_required(conn, spec.table, row, now_ms)):
        log.up(entity, item["id"])


def _delete_simple(conn, entity: str, item_id: str, log: ChangeLog) -> None:
    if conn.execute(f"DELETE FROM {SPECS[entity].table} WHERE id = ?", (item_id,)).rowcount:
        log.rm(entity, item_id)


def _upsert_bit(conn, item: dict, now_ms: int, log: ChangeLog, transcript_ids: set[str]) -> None:
    spec = SPECS["topics"]
    row = _item_to_row(spec.fields, item, spec.special_keys)
    spec.to_row(item, row)
    tid = item.get("transcriptId")
    if tid and tid not in transcript_ids:  # FK: keep the reference losslessly in extra
        row["transcript_id"] = None
        row["_extra"]["_transcriptIdUnresolved"] = tid
    if _upsert(conn, "bits", _fill_required(conn, "bits", row, now_ms)):
        rebuild_bit_fts(conn, item["id"])
        log.up("topics", item["id"])


def _delete_bit(conn, bid: str, log: ChangeLog) -> None:
    # Cascading deletes take matches/memberships with the bit: report those too
    for (mid,) in conn.execute("SELECT id FROM matches WHERE source_id = ? OR target_id = ?", (bid, bid)).fetchall():
        log.rm("matches", mid)
    for (tid,) in conn.execute("SELECT touchstone_id FROM touchstone_bits WHERE bit_id = ?", (bid,)).fetchall():
        log.up("touchstones", tid)
    conn.execute("DELETE FROM bits_fts WHERE bit_id = ?", (bid,))
    conn.execute("DELETE FROM bits_vec WHERE bit_id = ?", (bid,))
    if conn.execute("DELETE FROM bits WHERE id = ?", (bid,)).rowcount:  # cascades meta/matches/memberships
        log.rm("topics", bid)


def _upsert_match(conn, item: dict, now_ms: int, log: ChangeLog, bit_ids: set[str]) -> bool:
    """False (nothing written) when the match references a bit that doesn't exist."""
    if item.get("sourceId") not in bit_ids or item.get("targetId") not in bit_ids:
        return False
    spec = SPECS["matches"]
    row = _item_to_row(spec.fields, item, spec.special_keys)
    spec.to_row(item, row)
    if _upsert(conn, "matches", _fill_required(conn, "matches", row, now_ms)):
        log.up("matches", item["id"])
    return True


def _upsert_touchstone(conn, ts: dict, category: str, now_ms: int, log: ChangeLog, bit_ids: set[str]) -> None:
    tid = ts["id"]
    row = _item_to_row(TOUCHSTONE_FIELDS, ts, TOUCHSTONE_SPECIAL)
    row["category"] = category
    if ts.get("category") not in (None, category):
        row["_extra"]["_categoryField"] = ts.get("category")
    elif "category" not in ts:
        row["_extra"]["_noCategoryField"] = True
    for key in ("bitIds", "instances", "coreBitIds", "removedBitIds"):
        if key not in ts:
            row["_extra"].setdefault("_absent", []).append(key)
    changed = _upsert(conn, "touchstones", _fill_required(conn, "touchstones", row, now_ms))
    if _import_membership(conn, tid, ts, bit_ids, now_ms) or changed:
        log.up("touchstones", tid)


def _delete_touchstone(conn, tid: str, log: ChangeLog) -> None:
    conn.execute("DELETE FROM touchstones_vec WHERE touchstone_id = ?", (tid,))
    if conn.execute("DELETE FROM touchstones WHERE id = ?", (tid,)).rowcount:
        log.rm("touchstones", tid)


def _ids(conn, table: str) -> set[str]:
    return {r[0] for r in conn.execute(f"SELECT id FROM {table}")}


# ── whole-collection import (exact: upserts + deletion of everything not listed) ──

def _import_simple(conn, entity: str, items: list[dict], now_ms: int, log: ChangeLog) -> int:
    keep = set()
    for item in items:
        if item.get("id"):
            keep.add(item["id"])
            _upsert_simple(conn, entity, item, now_ms, log)
    for sid in _ids(conn, SPECS[entity].table) - keep:
        _delete_simple(conn, entity, sid, log)
    return len(keep)


def _import_bits(conn, items: list[dict], now_ms: int, log: ChangeLog) -> int:
    transcript_ids = _ids(conn, "transcripts")
    keep = set()
    for item in items:
        if item.get("id"):
            keep.add(item["id"])
            _upsert_bit(conn, item, now_ms, log, transcript_ids)
    for bid in _ids(conn, "bits") - keep:
        _delete_bit(conn, bid, log)
    return len(keep)


def _import_matches(conn, items: list[dict], now_ms: int, log: ChangeLog) -> int:
    bit_ids = _ids(conn, "bits")
    keep = set()
    for item in items:
        if item.get("id") and _upsert_match(conn, item, now_ms, log, bit_ids):  # dangling refs dropped
            keep.add(item["id"])
    for mid in _ids(conn, "matches") - keep:
        if conn.execute("DELETE FROM matches WHERE id = ?", (mid,)).rowcount:
            log.rm("matches", mid)
    return len(keep)


def _import_touchstones(conn, grouped: dict, now_ms: int, log: ChangeLog) -> int:
    bit_ids = _ids(conn, "bits")
    keep = set()
    for category in CATEGORIES:
        for ts in grouped.get(category) or []:
            if ts.get("id"):
                keep.add(ts["id"])
                _upsert_touchstone(conn, ts, category, now_ms, log, bit_ids)
    for tid in _ids(conn, "touchstones") - keep:
        _delete_touchstone(conn, tid, log)
    unlinked = grouped.get("_unlinkedPairs")
    if unlinked is not None and _put_meta(conn, "vault:_unlinkedPairs", unlinked):
        log.up("unlinkedPairs", "*")
    return len(keep)


MEMBER_COLS = ("bit_id", "is_core", "instance_number", "confidence", "match_percentage", "relationship",
               "communion_status", "communion_score", "communion_reasoning", "extra_json")


def _import_membership(conn, tid: str, ts: dict, bit_ids: set[str], now_ms: int) -> bool:
    """One touchstone_bits row per bit in bitIds ∪ instances ∪ coreBitIds, recording which
    list(s) it appears in and its position there, so all three lists rebuild exactly.
    Returns True if membership or removed-bit lists changed."""
    rows: dict[str, dict] = {}

    def row_for(bid: str) -> dict:
        return rows.setdefault(bid, {"extra": {}, "cols": {}})

    for i, bid in enumerate(ts.get("bitIds") or []):
        row_for(bid)["extra"]["_bitIdsOrder"] = i
    for i, inst in enumerate(ts.get("instances") or []):
        r = row_for(inst.get("bitId"))
        r["extra"]["_instanceOrder"] = i
        for k, v in inst.items():
            if k == "bitId":
                continue
            if k in INSTANCE_FIELDS:
                r["cols"][INSTANCE_FIELDS[k]] = v
                r["extra"].setdefault("_instanceKeys", []).append(k)
            else:
                r["extra"].setdefault("_instance", {})[k] = v
    for i, bid in enumerate(ts.get("coreBitIds") or []):
        row_for(bid)["extra"]["_coreOrder"] = i

    new_rows = []
    for bid, r in rows.items():
        if bid not in bit_ids:
            continue  # FK: membership of deleted bits is dropped
        cols = {**INSTANCE_DEFAULTS, **{k: v for k, v in r["cols"].items() if v is not None}}
        new_rows.append((bid, 1 if "_coreOrder" in r["extra"] else 0, cols["instance_number"], cols["confidence"],
                         cols["match_percentage"], cols["relationship"], cols.get("communion_status"),
                         cols.get("communion_score"), cols.get("communion_reasoning"), json.dumps(r["extra"])))
    new_rows.sort()
    old_rows = sorted(tuple(r) for r in conn.execute(
        f"SELECT {', '.join(MEMBER_COLS)} FROM touchstone_bits WHERE touchstone_id = ?", (tid,)))
    new_removed = [b for b in dict.fromkeys(ts.get("removedBitIds") or []) if b in bit_ids]
    old_removed = [r[0] for r in conn.execute(
        "SELECT bit_id FROM touchstone_removed_bits WHERE touchstone_id = ? ORDER BY created_at", (tid,))]
    changed = False
    if new_rows != old_rows:
        conn.execute("DELETE FROM touchstone_bits WHERE touchstone_id = ?", (tid,))
        conn.executemany(
            f"INSERT INTO touchstone_bits(touchstone_id, {', '.join(MEMBER_COLS)}) VALUES (?, {', '.join('?' * len(MEMBER_COLS))})",
            [(tid, *r) for r in new_rows],
        )
        changed = True
    if new_removed != old_removed:
        conn.execute("DELETE FROM touchstone_removed_bits WHERE touchstone_id = ?", (tid,))
        conn.executemany(
            "INSERT INTO touchstone_removed_bits(touchstone_id, bit_id, created_at) VALUES (?, ?, ?)",
            [(tid, b, now_ms + i) for i, b in enumerate(new_removed)],  # created_at preserves list order
        )
        changed = True
    return changed


# ─── read model ────────────────────────────────────────────────────────────────

def read_vault(conn: sqlite3.Connection) -> dict:
    """The client-shaped vault, rebuilt from the tables."""
    out: dict[str, Any] = {}
    for key in ("transcripts", "notes", "sets"):
        spec = SPECS[key]
        out[key] = [_row_to_item(spec.fields, r) for r in conn.execute(f"SELECT * FROM {spec.table} ORDER BY {spec.order_by}")]
    bits = []
    for r in conn.execute("SELECT * FROM bits ORDER BY rowid"):
        item = _row_to_item(SPECS["topics"].fields, r)
        unresolved = item.pop("_transcriptIdUnresolved", None)
        if unresolved:
            item["transcriptId"] = unresolved
        _bit_pos_from_row(r, item)
        bits.append(item)
    out["topics"] = bits
    out["matches"] = [_row_to_item(SPECS["matches"].fields, r) for r in conn.execute("SELECT * FROM matches ORDER BY rowid")]
    out["touchstones"] = _read_touchstones(conn)
    row = conn.execute("SELECT value_json FROM metadata WHERE key = 'vault:universalCorrections'").fetchone()
    out["universalCorrections"] = json.loads(row["value_json"]) if row else [
        {"from": r["from_text"], "to": r["to_text"]} for r in conn.execute("SELECT * FROM universal_corrections ORDER BY id")
    ]
    for key in SIDE_KEYS:
        row = conn.execute("SELECT value_json FROM metadata WHERE key = ?", (f"vault:{key}",)).fetchone()
        if row:
            out[key] = json.loads(row["value_json"])
    return out


def _read_touchstones(conn) -> dict:
    members: dict[str, list[sqlite3.Row]] = {}
    for r in conn.execute("SELECT * FROM touchstone_bits"):
        members.setdefault(r["touchstone_id"], []).append(r)
    removed: dict[str, list[str]] = {}
    for r in conn.execute("SELECT touchstone_id, bit_id FROM touchstone_removed_bits ORDER BY created_at"):
        removed.setdefault(r["touchstone_id"], []).append(r["bit_id"])

    grouped: dict[str, Any] = {c: [] for c in CATEGORIES}
    for r in conn.execute("SELECT * FROM touchstones ORDER BY rowid"):
        ts = _row_to_item(TOUCHSTONE_FIELDS, r)
        absent = set(ts.pop("_absent", []))
        cat_field = ts.pop("_categoryField", None)
        no_cat = ts.pop("_noCategoryField", False)
        if not no_cat:
            ts["category"] = cat_field or r["category"]
        bit_ids, instances, core = [], [], []
        for m in members.get(r["id"], []):
            extra = json.loads(m["extra_json"] or "{}")
            if "_bitIdsOrder" in extra:
                bit_ids.append((extra["_bitIdsOrder"], m["bit_id"]))
            if "_coreOrder" in extra:
                core.append((extra["_coreOrder"], m["bit_id"]))
            if "_instanceOrder" in extra:
                inst: dict[str, Any] = {"bitId": m["bit_id"]}
                for k in extra.get("_instanceKeys", []):
                    inst[k] = m[INSTANCE_FIELDS[k]]
                inst.update(extra.get("_instance", {}))
                instances.append((extra["_instanceOrder"], inst))
        lists = {
            "bitIds": [b for _, b in sorted(bit_ids)],
            "instances": [i for _, i in sorted(instances, key=lambda x: x[0])],
            "coreBitIds": [b for _, b in sorted(core)],
            "removedBitIds": removed.get(r["id"], []),
        }
        for k, v in lists.items():
            if k not in absent:
                ts[k] = v
        grouped[r["category"] if r["category"] in grouped else "possible"].append(ts)
    row = conn.execute("SELECT value_json FROM metadata WHERE key = 'vault:_unlinkedPairs'").fetchone()
    if row:
        grouped["_unlinkedPairs"] = json.loads(row["value_json"])
    return grouped


# ─── change feed ───────────────────────────────────────────────────────────────

def _read_simple(conn, entity: str, ids: list[str]) -> list[dict]:
    spec = SPECS[entity]
    rows = conn.execute(f"SELECT * FROM {spec.table} WHERE id IN (SELECT value FROM json_each(?))", (json.dumps(ids),))
    out = []
    for r in rows:
        item = _row_to_item(spec.fields, r)
        if entity == "topics":
            unresolved = item.pop("_transcriptIdUnresolved", None)
            if unresolved:
                item["transcriptId"] = unresolved
            _bit_pos_from_row(r, item)
        out.append(item)
    return out


def _read_side(conn, key: str) -> Any:
    meta_key = "vault:_unlinkedPairs" if key == "unlinkedPairs" else f"vault:{key}"
    row = conn.execute("SELECT value_json FROM metadata WHERE key = ?", (meta_key,)).fetchone()
    return json.loads(row["value_json"]) if row else None


def changes_since(conn: sqlite3.Connection, since: int) -> dict:
    """Entities changed after revision `since`, in client shape:
    {revision, upserted: {topics: [...], touchstones: [...with category], noteListMeta: value, ...},
     deleted: {matches: [ids], ...}} — or {revision, reset: true} if `since` predates the log."""
    rev = current_revision(conn)
    if since >= rev:
        return {"revision": rev, "upserted": {}, "deleted": {}}
    oldest = conn.execute("SELECT MIN(revision) FROM vault_changes").fetchone()[0]
    if oldest is None or since < oldest - 1:
        return {"revision": rev, "reset": True}
    last_op: dict[tuple[str, str], str] = {}
    for r in conn.execute(
        "SELECT entity, entity_id, op FROM vault_changes WHERE revision > ? ORDER BY revision", (since,)
    ):
        last_op[(r["entity"], r["entity_id"])] = r["op"]
    up: dict[str, list[str]] = defaultdict(list)
    deleted: dict[str, list[str]] = defaultdict(list)
    for (entity, eid), op in last_op.items():
        (up if op == "upsert" else deleted)[entity].append(eid)

    upserted: dict[str, Any] = {}
    for entity, ids in up.items():
        if entity in ("transcripts", "topics", "matches", "notes", "sets"):
            upserted[entity] = _read_simple(conn, entity, ids)
        elif entity == "touchstones":
            wanted = set(ids)
            grouped = _read_touchstones(conn)
            upserted[entity] = [t for cat in CATEGORIES for t in grouped.get(cat, []) if t["id"] in wanted]
        else:  # whole-value side data: universalCorrections, noteListMeta, removedJournals, unlinkedPairs
            upserted[entity] = _read_side(conn, entity)
    return {"revision": rev, "upserted": upserted, "deleted": dict(deleted)}


# ─── per-entity commands (P2) ──────────────────────────────────────────────────

# Collections whose writes go through per-entity commands instead of /state/sync.
COMMAND_ENTITIES = {"sets", "notes"}  # PUT/DELETE /vault/{entity}/{id}
# Collections written via POST /vault/batch (entity-level diffs); /state/sync ignores all of
# these once the tables are authoritative.
BATCH_COLLECTIONS = ("transcripts", "topics", "touchstones", "matches", "notes", "sets")
# Whole-value side data written by command (PUT /vault/meta/{key} or batch `side`).
COMMAND_SIDE_KEYS = {"noteListMeta", "removedJournals", "universalCorrections", "unlinkedPairs"}


def apply_commands(conn: sqlite3.Connection, entity: str, upsert: list[dict], delete: list[str], now_ms: int) -> dict:
    """Upsert/delete individual entities of a simple collection; records the changes under a
    new revision. Returns the patch envelope {revision, upserted: {entity: [...]}, deleted}."""
    if entity not in COMMAND_ENTITIES:
        raise ValueError(f"{entity} is not managed by commands")
    spec = SPECS[entity]
    log = ChangeLog()
    for item in upsert:
        if not item.get("id"):
            raise ValueError("every upserted item needs an id")
        row = _item_to_row(spec.fields, item, spec.special_keys)
        if spec.to_row:
            spec.to_row(item, row)
        if _upsert(conn, spec.table, _fill_required(conn, spec.table, row, now_ms)):
            log.up(entity, item["id"])
    for item_id in delete:
        if conn.execute(f"DELETE FROM {spec.table} WHERE id = ?", (item_id,)).rowcount:
            log.rm(entity, item_id)
    rev = _record_changes(conn, log, now_ms)
    ids = sorted(log.upserted.get(entity, ()))
    return {
        "revision": rev,
        "changed": len(log),
        "upserted": {entity: _read_simple(conn, entity, ids)} if ids else {},
        "deleted": {entity: sorted(log.deleted[entity])} if log.deleted.get(entity) else {},
    }


def put_side_value(conn: sqlite3.Connection, key: str, value: Any, now_ms: int) -> dict:
    """Replace a whole-value side key (noteListMeta, removedJournals) as a command."""
    if key not in COMMAND_SIDE_KEYS:
        raise ValueError(f"{key} is not a command-managed side key")
    log = ChangeLog()
    _put_side(conn, key, value, log)
    rev = _record_changes(conn, log, now_ms)
    return {"revision": rev, "changed": len(log), "upserted": {key: value} if len(log) else {}, "deleted": {}}


def _put_side(conn, key: str, value: Any, log: ChangeLog) -> None:
    if key == "universalCorrections":
        _put_corrections(conn, value or [], log)
    elif key == "unlinkedPairs":
        if _put_meta(conn, "vault:_unlinkedPairs", value or []):
            log.up("unlinkedPairs", "*")
    elif _put_meta(conn, f"vault:{key}", value):
        log.up(key, "*")


def apply_vault_batch(conn: sqlite3.Connection, batch: dict, now_ms: int) -> dict:
    """Apply entity-level upserts/deletes across collections in one transaction, in
    foreign-key order (transcripts → bits → touchstones → matches; deletes in reverse), plus
    whole-value side keys. `touchstones.upsert` items are {"category": …, "touchstone": {…}}.
    Returns {revision, changed, skipped: {matches: [ids referencing missing bits]}}."""
    log = ChangeLog()
    get = lambda k: batch.get(k) or {}
    for item in get("transcripts").get("upsert") or []:
        _upsert_simple(conn, "transcripts", item, now_ms, log)
    transcript_ids = _ids(conn, "transcripts")
    for item in get("topics").get("upsert") or []:
        _upsert_bit(conn, item, now_ms, log, transcript_ids)
    bit_ids = _ids(conn, "bits")
    for entry in get("touchstones").get("upsert") or []:
        category = entry.get("category") if entry.get("category") in CATEGORIES else "possible"
        _upsert_touchstone(conn, entry["touchstone"], category, now_ms, log, bit_ids)
    skipped = [m["id"] for m in get("matches").get("upsert") or []
               if not _upsert_match(conn, m, now_ms, log, bit_ids)]
    for entity in ("notes", "sets"):
        for item in get(entity).get("upsert") or []:
            _upsert_simple(conn, entity, item, now_ms, log)

    for mid in get("matches").get("delete") or []:
        if conn.execute("DELETE FROM matches WHERE id = ?", (mid,)).rowcount:
            log.rm("matches", mid)
    for tid in get("touchstones").get("delete") or []:
        _delete_touchstone(conn, tid, log)
    for bid in get("topics").get("delete") or []:
        _delete_bit(conn, bid, log)
    for entity in ("transcripts", "notes", "sets"):
        for item_id in get(entity).get("delete") or []:
            _delete_simple(conn, entity, item_id, log)

    for key, value in (batch.get("side") or {}).items():
        if key not in COMMAND_SIDE_KEYS:
            raise ValueError(f"{key} is not a command-managed side key")
        _put_side(conn, key, value, log)
    rev = _record_changes(conn, log, now_ms)
    return {"revision": rev, "changed": len(log), **({"skipped": {"matches": skipped}} if skipped else {})}
