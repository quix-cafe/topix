"""Lossless mapping between the client vault shape and the relational tables.

`import_vault(conn, vault)` writes a client-shaped vault (as /state/sync receives it) into
the tables; `read_vault(conn)` rebuilds the client shape from them. Known fields map to
columns; every other field is kept in the row's `extra_json`, so

    read_vault(import_vault(v)) == v

up to (a) references to entities that don't exist (dropped — foreign keys forbid them) and
(b) empty defaults ([], {}, "", None) being interchangeable with absence. That invariant is
what `tests/test_vault_model.py` checks against the live vault.

Collections are independent: `import_vault` only touches the collections present in the
payload, and makes each one match it exactly (upserts + deletions).
"""

from __future__ import annotations

import json
import sqlite3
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


def _upsert(conn: sqlite3.Connection, table: str, row: dict) -> None:
    row = {**{k: v for k, v in row.items() if k != "_extra"}, "extra_json": json.dumps(row.get("_extra") or {})}
    cols = list(row)
    conn.execute(
        f"INSERT INTO {table}({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))}) "
        f"ON CONFLICT(id) DO UPDATE SET {', '.join(f'{c} = excluded.{c}' for c in cols if c != 'id')}",
        [row[c] for c in cols],
    )


def _not_null_defaults(conn: sqlite3.Connection, table: str) -> dict[str, Any]:
    """NOT NULL columns without a default need a value even when the client omits it."""
    out = {}
    for _cid, name, ctype, notnull, default, pk in conn.execute(f"PRAGMA table_info({table})"):
        if notnull and default is None and not pk:
            out[name] = 0 if ctype.upper() in ("INTEGER", "REAL") else ""
    return out


# ─── import ────────────────────────────────────────────────────────────────────

def import_vault(conn: sqlite3.Connection, vault: dict, now_ms: int) -> dict:
    """Write every collection present in `vault` to the tables (exact: upserts + deletes)."""
    counts: dict[str, int] = {}
    if vault.get("transcripts") is not None:
        counts["transcripts"] = _import_simple(conn, SPECS["transcripts"], vault["transcripts"], now_ms)
    if vault.get("topics") is not None:
        counts["bits"] = _import_bits(conn, vault["topics"], now_ms)
    if vault.get("touchstones") is not None:
        counts["touchstones"] = _import_touchstones(conn, vault["touchstones"], now_ms)
    if vault.get("matches") is not None:
        counts["matches"] = _import_matches(conn, vault["matches"], now_ms)
    if vault.get("notes") is not None:
        counts["notes"] = _import_simple(conn, SPECS["notes"], vault["notes"], now_ms)
    if vault.get("sets") is not None:
        counts["sets"] = _import_simple(conn, SPECS["sets"], vault["sets"], now_ms)
    if vault.get("universalCorrections") is not None:
        # Full objects (order + flags like `pattern`) as JSON; from/to pairs mirrored into the
        # table the transcription pipeline reads.
        conn.execute(
            "INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('vault:universalCorrections', ?)",
            (json.dumps(vault["universalCorrections"]),),
        )
        conn.execute("DELETE FROM universal_corrections")
        for c in vault["universalCorrections"]:
            conn.execute(
                "INSERT OR IGNORE INTO universal_corrections(from_text, to_text) VALUES (?, ?)",
                (c.get("from") or "", c.get("to") or ""),
            )
        counts["universalCorrections"] = len(vault["universalCorrections"])
    for key in SIDE_KEYS:
        if vault.get(key) is not None:
            conn.execute(
                "INSERT OR REPLACE INTO metadata(key, value_json) VALUES (?, ?)",
                (f"vault:{key}", json.dumps(vault[key])),
            )
    return counts


def _fill_required(conn, table: str, row: dict, now_ms: int) -> dict:
    for col, default in _not_null_defaults(conn, table).items():
        if row.get(col) is None:
            row[col] = now_ms if col in ("timestamp", "created_at", "updated_at") else default
    return row


def _import_simple(conn, spec: Spec, items: list[dict], now_ms: int) -> int:
    keep = set()
    for item in items:
        if not item.get("id"):
            continue
        keep.add(item["id"])
        row = _item_to_row(spec.fields, item, spec.special_keys)
        if spec.to_row:
            spec.to_row(item, row)
        _upsert(conn, spec.table, _fill_required(conn, spec.table, row, now_ms))
    stale = [r[0] for r in conn.execute(f"SELECT id FROM {spec.table}") if r[0] not in keep]
    for sid in stale:
        conn.execute(f"DELETE FROM {spec.table} WHERE id = ?", (sid,))
    return len(keep)


def _import_bits(conn, items: list[dict], now_ms: int) -> int:
    transcript_ids = {r[0] for r in conn.execute("SELECT id FROM transcripts")}
    spec = SPECS["topics"]
    keep = set()
    for item in items:
        if not item.get("id"):
            continue
        keep.add(item["id"])
        row = _item_to_row(spec.fields, item, spec.special_keys)
        spec.to_row(item, row)
        tid = item.get("transcriptId")
        if tid and tid not in transcript_ids:  # FK: keep the reference losslessly in extra
            row["transcript_id"] = None
            row["_extra"]["_transcriptIdUnresolved"] = tid
        _upsert(conn, "bits", _fill_required(conn, "bits", row, now_ms))
        rebuild_bit_fts(conn, item["id"])
    for bid in [r[0] for r in conn.execute("SELECT id FROM bits") if r[0] not in keep]:
        conn.execute("DELETE FROM bits_fts WHERE bit_id = ?", (bid,))
        conn.execute("DELETE FROM bits_vec WHERE bit_id = ?", (bid,))
        conn.execute("DELETE FROM bits WHERE id = ?", (bid,))  # cascades meta/matches/memberships
    return len(keep)


def _import_matches(conn, items: list[dict], now_ms: int) -> int:
    bit_ids = {r[0] for r in conn.execute("SELECT id FROM bits")}
    spec = SPECS["matches"]
    conn.execute("DELETE FROM matches")
    n = 0
    for item in items:
        if not item.get("id") or item.get("sourceId") not in bit_ids or item.get("targetId") not in bit_ids:
            continue  # FK: references to deleted bits are dropped
        row = _item_to_row(spec.fields, item, spec.special_keys)
        spec.to_row(item, row)
        _upsert(conn, "matches", _fill_required(conn, "matches", row, now_ms))
        n += 1
    return n


def _import_touchstones(conn, grouped: dict, now_ms: int) -> int:
    bit_ids = {r[0] for r in conn.execute("SELECT id FROM bits")}
    keep = set()
    for category in CATEGORIES:
        for ts in grouped.get(category) or []:
            tid = ts.get("id")
            if not tid:
                continue
            keep.add(tid)
            row = _item_to_row(TOUCHSTONE_FIELDS, ts, TOUCHSTONE_SPECIAL)
            row["category"] = category
            if ts.get("category") not in (None, category):
                row["_extra"]["_categoryField"] = ts.get("category")
            elif "category" not in ts:
                row["_extra"]["_noCategoryField"] = True
            for key in ("bitIds", "instances", "coreBitIds", "removedBitIds"):
                if key not in ts:
                    row["_extra"].setdefault("_absent", []).append(key)
            _upsert(conn, "touchstones", _fill_required(conn, "touchstones", row, now_ms))
            _import_membership(conn, tid, ts, bit_ids, now_ms)
    for tid in [r[0] for r in conn.execute("SELECT id FROM touchstones") if r[0] not in keep]:
        conn.execute("DELETE FROM touchstones_vec WHERE touchstone_id = ?", (tid,))
        conn.execute("DELETE FROM touchstones WHERE id = ?", (tid,))
    unlinked = grouped.get("_unlinkedPairs")
    if unlinked is not None:
        conn.execute("INSERT OR REPLACE INTO metadata(key, value_json) VALUES ('vault:_unlinkedPairs', ?)", (json.dumps(unlinked),))
    return len(keep)


def _import_membership(conn, tid: str, ts: dict, bit_ids: set[str], now_ms: int) -> None:
    """One touchstone_bits row per bit in bitIds ∪ instances ∪ coreBitIds, recording which
    list(s) it appears in and its position there, so all three lists rebuild exactly."""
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

    conn.execute("DELETE FROM touchstone_bits WHERE touchstone_id = ?", (tid,))
    for bid, r in rows.items():
        if bid not in bit_ids:
            continue  # FK: membership of deleted bits is dropped
        cols = {**INSTANCE_DEFAULTS, **{k: v for k, v in r["cols"].items() if v is not None}}
        conn.execute(
            """INSERT INTO touchstone_bits(touchstone_id, bit_id, is_core, instance_number, confidence,
                   match_percentage, relationship, communion_status, communion_score, communion_reasoning, extra_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (tid, bid, 1 if "_coreOrder" in r["extra"] else 0, cols["instance_number"], cols["confidence"],
             cols["match_percentage"], cols["relationship"], cols.get("communion_status"),
             cols.get("communion_score"), cols.get("communion_reasoning"), json.dumps(r["extra"])),
        )

    conn.execute("DELETE FROM touchstone_removed_bits WHERE touchstone_id = ?", (tid,))
    for i, rbid in enumerate(ts.get("removedBitIds") or []):
        if rbid in bit_ids:
            conn.execute(
                "INSERT OR IGNORE INTO touchstone_removed_bits(touchstone_id, bit_id, created_at) VALUES (?, ?, ?)",
                (tid, rbid, now_ms + i),  # created_at preserves list order
            )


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
