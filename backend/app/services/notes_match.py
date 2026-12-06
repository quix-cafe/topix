"""Notes ↔ touchstones.

match: embed notes (each once — cached by text hash in note_embeddings), compare with every bit
vector, and link an unlinked note to the touchstone of its closest bits (cosine ≥ threshold).
Auto links are marked `matchAuto: true`; links made by hand aren't, and are never overwritten.

for_touchstone: the notes linked to a touchstone that count as the comedian's own material for
the ideal text — every hand-made link, plus strong automatic ones.
"""

from __future__ import annotations

import hashlib
import time

import numpy as np

from app.config import settings
from app.db.connection import deserialize_f32, get_conn, serialize_f32
from app.ml.embeddings import bit_embed_text, embedding_key, fit_dim
from app.ml.llm import ollama_client
from app.services import activity, vault_events
from app.services.vault_model import (
    ChangeLog,
    _read_simple,
    _record_changes,
    _upsert_simple,
)

AUTO_FOR_IDEAL = 75  # automatic links at least this strong count as material for the ideal text


def _ensure_table(conn) -> None:
    conn.execute("""CREATE TABLE IF NOT EXISTS note_embeddings (
        note_id TEXT PRIMARY KEY, text_hash TEXT NOT NULL, model TEXT NOT NULL, embedding BLOB NOT NULL)""")


def _hash(text: str) -> str:
    return hashlib.sha1(text.encode("utf-8")).hexdigest()


def _all_notes(conn) -> list[dict]:
    ids = [r[0] for r in conn.execute("SELECT id FROM notes")]
    return _read_simple(conn, "notes", ids)


def for_touchstone(conn, touchstone_id: str) -> list[dict]:
    """Notes linked to the touchstone that the ideal text should draw on (manual links first)."""
    out = []
    for n in _all_notes(conn):
        if n.get("matchedTouchstoneId") != touchstone_id or not (n.get("text") or "").strip():
            continue
        manual = not n.get("matchAuto") and n.get("matchScore") is None
        if manual or (n.get("matchScore") or 0) >= AUTO_FOR_IDEAL:
            out.append({**n, "manual": manual})
    return sorted(out, key=lambda n: (not n["manual"], -(n.get("matchScore") or 0)))


def material_block(conn, touchstone_id: str) -> str:
    """Your own material for the ideal text: the "why matched" reasons you typed in, and the notes
    linked to the touchstone. Both are tags, lines and angles to work into the ideal version."""
    from app.services.llm_edits import _find_ts, _read_touchstones
    found = _find_ts(_read_touchstones(conn), touchstone_id)
    reasons = [r for r in ((found[1].get("userReasons") or []) if found else []) if str(r).strip()]
    out = ""
    if reasons:
        out += ("\n\n--- THE COMEDIAN'S OWN REASONS / BEATS FOR THIS JOKE ---\n(She wrote these herself: make sure the "
                "ideal version contains them.)\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(reasons)))
    return out + notes_block(for_touchstone(conn, touchstone_id))


def notes_block(notes: list[dict], limit_chars: int = 4000) -> str:
    """Prompt block: the comedian's notes — tags, lines and angles to work into the ideal text."""
    if not notes:
        return ""
    lines, used = [], 0
    for i, n in enumerate(notes, start=1):
        t = f"{i}. {(n.get('title') + ': ') if n.get('title') else ''}{n['text'].strip()}"
        if used + len(t) > limit_chars:
            break
        lines.append(t)
        used += len(t)
    return ("\n\n--- THE COMEDIAN'S NOTES ON THIS JOKE ---\n(Her own tags, lines and angles she wants to touch on. "
            "They are her material: work the ones that fit into the ideal version as tags or beats.)\n" + "\n".join(lines))


async def run_match(on_progress, note_ids: list[str] | None = None, threshold: float = 0.65, model: str | None = None) -> dict:
    emb_model = model or settings.embed_model
    key = embedding_key(emb_model)
    with get_conn() as conn:
        _ensure_table(conn)
        notes = _all_notes(conn)
        cached = {r["note_id"]: (r["text_hash"], r["model"], r["embedding"])
                  for r in conn.execute("SELECT note_id, text_hash, model, embedding FROM note_embeddings")}
        bit_rows = conn.execute("SELECT bit_id, embedding FROM bits_vec").fetchall()
        owners = conn.execute(
            "SELECT tb.bit_id, t.id, t.name, t.category FROM touchstone_bits tb JOIN touchstones t ON t.id = tb.touchstone_id "
            "WHERE t.category IN ('confirmed', 'possible')").fetchall()
    if not bit_rows:
        return {"matched": 0, "status": "No bit embeddings yet — run a hunt (or Embed All) first."}

    wanted = set(note_ids) if note_ids else None
    targets = [n for n in notes if (n.get("text") or "").strip()
               and (n["id"] in wanted if wanted is not None else not n.get("matchedTouchstoneId"))]
    texts = {n["id"]: bit_embed_text(n.get("title") or "", "", n["text"]) for n in targets}
    vecs: dict[str, np.ndarray] = {}
    todo = []
    for n in targets:
        c = cached.get(n["id"])
        if c and c[0] == _hash(texts[n["id"]]) and c[1] == key:
            vecs[n["id"]] = np.asarray(deserialize_f32(c[2]), dtype=np.float32)
        else:
            todo.append(n["id"])
    activity.emit("step", f"Note matching: {len(targets)} note(s) to match, {len(vecs)} cached, {len(todo)} to embed")

    batch = 32
    for k in range(0, len(todo), batch):
        chunk = todo[k:k + batch]
        on_progress(k, len(todo), f"Embedding notes {k + 1}-{k + len(chunk)} of {len(todo)} (the rest are cached)…")
        embs = await ollama_client.embed_batch([texts[i] for i in chunk], model=emb_model, batch_size=batch)
        with get_conn() as conn:
            _ensure_table(conn)
            for nid, e in zip(chunk, embs):
                v = np.asarray(fit_dim(e), dtype=np.float32)
                vecs[nid] = v
                conn.execute("INSERT OR REPLACE INTO note_embeddings (note_id, text_hash, model, embedding) VALUES (?, ?, ?, ?)",
                             (nid, _hash(texts[nid]), key, serialize_f32(v.tolist())))
            conn.commit()

    on_progress(len(todo), max(1, len(todo)), "Comparing notes with bits…")
    bit_ids = [r["bit_id"] for r in bit_rows]
    B = np.stack([np.asarray(deserialize_f32(r["embedding"]), dtype=np.float32) for r in bit_rows])
    B /= np.linalg.norm(B, axis=1, keepdims=True) + 1e-9
    owner: dict[str, tuple[str, str, str]] = {}
    for bit_id, tid, name, cat in owners:  # prefer confirmed owners
        if bit_id not in owner or (cat == "confirmed" and owner[bit_id][2] != "confirmed"):
            owner[bit_id] = (tid, name, cat)

    by_id = {n["id"]: n for n in targets}
    links = []
    for nid, v in vecs.items():
        v = v / (np.linalg.norm(v) + 1e-9)
        sims = B @ v
        best = None
        for j in np.argsort(-sims)[:10]:
            o = owner.get(bit_ids[j])
            if o and (best is None or sims[j] > best[1]):
                best = (o, float(sims[j]))
        if best and best[1] >= threshold:
            n = by_id[nid]
            manual = n.get("matchedTouchstoneId") and not n.get("matchAuto") and n.get("matchScore") is None
            if manual:
                continue  # never overwrite a link made by hand
            links.append((n, best[0], round(best[1] * 100)))

    now = int(time.time() * 1000)
    change = ChangeLog()
    with get_conn() as conn:
        for n, (tid, _name, _cat), score in links:
            _upsert_simple(conn, "notes", {**n, "matchedTouchstoneId": tid, "matchScore": score, "matchAuto": True}, now, change)
        revision = _record_changes(conn, change, now)
        conn.commit()
    if len(change):
        vault_events.publish({"revision": revision})
    activity.emit("step", f"Note matching: linked {len(links)} of {len(targets)} note(s)",
                  links=[{"note": n.get("title") or n["text"][:60], "touchstone": o[1], "score": s} for n, o, s in links[:200]])
    return {"matched": len(links), "checked": len(targets), "embedded": len(todo),
            "status": f"Matched {len(links)} of {len(targets)} note(s) to touchstones ({len(todo)} newly embedded, "
                      f"{len(targets) - len(todo)} from cache)."}
