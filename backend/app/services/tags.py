"""Tag merge — port of src/features/bits/useTagMerge.js.

Proposals (a read-only job):
  1. lexical pre-pass: tags that normalize to the same key fold into the most-used spelling;
  2. the selected LLM defines a canonical master list from the top 150 surviving tags;
  3. every survivor maps to its exact master (by key) or the nearest master by embedding
     cosine ≥ 0.78; chains are resolved.
Applying the reviewed proposals is a separate command that rewrites the bits' tags through
the vault model (change feed → every tab).
"""

from __future__ import annotations

import math
import re
import time

from pydantic import BaseModel, Field

from app.db.connection import get_conn
from app.ml.llm import ollama_client
from app.services import vault_events
from app.services.vault_model import ChangeLog, _ids, _read_simple, _record_changes, _upsert_bit

SYSTEM_DEFINE_MASTER_TAGS = """You are a taxonomy designer for a stand-up comedian's bit-tracking system. You will be given the comedian's most-used tags (with usage counts). Your job is to define a strict, canonical "master list" of parent categories that every existing and future tag can map cleanly into.

REQUIREMENTS:
- Return AT MOST 200 canonical tags (fewer is better — aim for ~80-150).
- Each canonical tag should be a stable, broad-but-meaningful category (e.g. "dating", "family", "body-image", "self-deprecation", "callback", "act-out").
- Use lowercase, hyphenated form. No spaces.
- Cover the conceptual space of the input tags — every distinct concept in the input should be representable by at least one canonical tag.
- Do NOT merge meaningfully different concepts. Two tags that capture different nuances each deserve their own canonical entry.
- Prefer existing high-frequency input tags as canonicals when they are already good category names.
- Avoid hyper-specific tags (e.g. prefer "relationships" over "first-date-disasters"; prefer "family" over "my-uncle-dave").

Respond with a JSON object in this exact shape:
{"canonical": ["tag-one", "tag-two", "tag-three", ...]}

No markdown, no backticks, no preamble."""

TOP_N = 150
ASSIGN_THRESHOLD = 0.78


class MasterTags(BaseModel):
    canonical: list[str] = Field(default_factory=list)


def normalize_tag_key(tag: str | None) -> str:
    """Lowercase, strip punctuation/whitespace, naive suffix stemming (comparison key only)."""
    s = re.sub(r"""[\s\-_.,'"`/\\]""", "", (tag or "").lower().strip())
    if s.endswith("ies") and len(s) > 4:
        s = s[:-3] + "y"
    elif s.endswith("ing") and len(s) > 5:
        s = s[:-3]
    elif s.endswith("ed") and len(s) > 4:
        s = s[:-2]
    elif s.endswith("es") and len(s) > 4:
        s = s[:-2]
    elif s.endswith("s") and len(s) > 3:
        s = s[:-1]
    return s


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    return dot / (na * nb) if na and nb else 0.0


def _all_bits(conn) -> list[dict]:
    return _read_simple(conn, "topics", [r[0] for r in conn.execute("SELECT id FROM bits ORDER BY rowid")])


async def run_tag_merge_proposals(on_progress, model: str | None = None, embed_model: str | None = None) -> dict:
    with get_conn() as conn:
        bits = _all_bits(conn)
    counts: dict[str, int] = {}
    for b in bits:
        for tag in b.get("tags") or []:
            counts[tag] = counts.get(tag, 0) + 1
    if not counts:
        return {"proposals": [], "status": "No tags to merge."}

    # Phase 1 — lexical
    on_progress(1, 3, f"Phase 1: lexical pre-pass on {len(counts)} tags...")
    buckets: dict[str, list[tuple[str, int]]] = {}
    for tag, n in counts.items():
        k = normalize_tag_key(tag)
        if k:
            buckets.setdefault(k, []).append((tag, n))
    lexical_map: dict[str, str] = {}
    lexical: list[dict] = []
    survivors: dict[str, int] = {}
    for members in buckets.values():
        members.sort(key=lambda m: (-m[1], len(m[0])))
        canonical = members[0][0]
        for tag, _ in members:
            if tag != canonical:
                lexical_map[tag] = canonical
                lexical.append({"from": tag, "to": canonical, "source": "lexical"})
        survivors[canonical] = sum(n for _, n in members)
    ranked = sorted(survivors.items(), key=lambda kv: -kv[1])

    # Phase 2 — master list from the selected model
    top = ranked[:TOP_N]
    on_progress(2, 3, f"Phase 2: asking {model or 'the default model'} to define a master list from the top {len(top)} tags...")
    msg = "Here are the comedian's most-used tags with usage counts:\n" + ", ".join(f"{t} ({c})" for t, c in top)
    master = await ollama_client.chat_structured(system=SYSTEM_DEFINE_MASTER_TAGS, user=msg, schema=MasterTags,
                                                 model=model, num_predict=4096)
    masters = list(dict.fromkeys(str(t).strip() for t in master.canonical if str(t).strip()))
    if not masters:
        raise RuntimeError(f"{model or 'The model'} returned no canonical master tags")
    master_by_key = {normalize_tag_key(m): m for m in masters}

    # Phase 3 — assign survivors to masters
    names = [t for t, _ in ranked]
    on_progress(3, 3, f"Phase 3: embedding {len(masters)} masters and {len(names)} tags...")
    master_vecs = await ollama_client.embed_batch(masters, model=embed_model)
    tag_vecs = await ollama_client.embed_batch(names, model=embed_model)
    master_map: dict[str, str] = {}
    assigned_props: list[dict] = []
    unchanged = 0
    for tag, vec in zip(names, tag_vecs):
        direct = master_by_key.get(normalize_tag_key(tag))
        if direct:
            if direct != tag:
                master_map[tag] = direct
                assigned_props.append({"from": tag, "to": direct, "source": "master-exact", "score": 1})
            else:
                unchanged += 1
            continue
        best, best_i = -math.inf, -1
        for j, mv in enumerate(master_vecs):
            sim = _cosine(vec, mv)
            if sim > best:
                best, best_i = sim, j
        if best_i >= 0 and best >= ASSIGN_THRESHOLD and masters[best_i] != tag:
            master_map[tag] = masters[best_i]
            assigned_props.append({"from": tag, "to": masters[best_i], "source": "master", "score": round(best, 4)})
        else:
            unchanged += 1

    final = {**lexical_map, **master_map}
    for frm, to in list(final.items()):  # resolve chains (a → b → c)
        resolved, depth = to, 0
        while resolved in final and depth < 10:
            resolved, depth = final[resolved], depth + 1
        final[frm] = resolved
    proposals = [{**p, "to": final.get(p["from"], p["to"])} for p in (*lexical, *assigned_props)]
    if not proposals:
        return {"proposals": [], "unchanged": unchanged, "masterCount": len(masters),
                "status": "Pipeline complete — no merges proposed."}
    groups = len({p["to"] for p in proposals})
    return {"proposals": proposals, "unchanged": unchanged, "masterCount": len(masters),
            "status": f"Proposed {len(proposals)} merge(s) across {groups} canonical tag(s). Review and confirm."}


def apply_tag_merges(conn, mapping: dict[str, str], now_ms: int) -> dict:
    """Rename tags on every bit (de-duplicated, order kept) in one transaction."""
    change = ChangeLog()
    transcript_ids = _ids(conn, "transcripts")
    touched = 0
    for b in _all_bits(conn):
        tags = b.get("tags") or []
        if not tags:
            continue
        new = list(dict.fromkeys(mapping.get(t, t) for t in tags))
        if new != tags:
            _upsert_bit(conn, {**b, "tags": new}, now_ms, change, transcript_ids)
            touched += 1
    revision = _record_changes(conn, change, now_ms)
    groups: dict[str, list[str]] = {}
    for frm, to in mapping.items():
        groups.setdefault(to, []).append(frm)
    return {"bits": touched, "revision": revision, "changed": len(change),
            "descriptions": [f"{', '.join(fs)} → {to}" for to, fs in groups.items()],
            "status": f"Merged {len(mapping)} tag(s) into {len(groups)} group(s)."}


def now_ms() -> int:
    return int(time.time() * 1000)


def apply_and_publish(mapping: dict[str, str]) -> dict:
    with get_conn() as conn:
        result = apply_tag_merges(conn, mapping, now_ms())
    if result["changed"]:
        vault_events.publish({"revision": result["revision"]})
    return result
