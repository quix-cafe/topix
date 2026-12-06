"""services/notes_match.py on a snapshot of the live vault with a scripted embedder: notes are
embedded once (then cached), linked to touchstones by similarity, hand-made links are kept, and
linked notes reach the ideal-text prompt.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_notes_match.py
"""

from __future__ import annotations

import asyncio
import shutil
import sys

from test_llm_edits import snapshot


async def main() -> int:
    tmp = snapshot()
    try:
        from app.db.connection import deserialize_f32, get_conn
        from app.ml import llm
        from app.services import communion, notes_match as N
        from app.services.vault_model import _read_simple

        ok = True

        def check(label, cond, detail=""):
            nonlocal ok
            ok &= bool(cond)
            print(f"{'PASS' if cond else 'FAIL'}  {label}{'  — ' + str(detail)[:160] if detail else ''}")

        with get_conn() as conn:
            row = conn.execute("SELECT tb.bit_id, t.id FROM touchstone_bits tb JOIN touchstones t ON t.id = tb.touchstone_id "
                               "JOIN bits_vec v ON v.bit_id = tb.bit_id WHERE t.category = 'confirmed' LIMIT 1").fetchone()
            target_vec = deserialize_f32(conn.execute("SELECT embedding FROM bits_vec WHERE bit_id = ?", (row[0],)).fetchone()[0])
            tid = row[1]
            note_ids = [r[0] for r in conn.execute("SELECT id FROM notes WHERE length(text) > 20 LIMIT 6")]
            notes = {n["id"]: n for n in _read_simple(conn, "notes", note_ids)}
        embedded = []

        async def fake_embed(texts, model=None, batch_size=32):
            embedded.extend(texts)
            return [list(target_vec) for _ in texts]
        llm.ollama_client.embed_batch = fake_embed

        # one note linked by hand elsewhere must stay
        manual_id = note_ids[0]
        from app.services.vault_model import ChangeLog, _record_changes, _upsert_simple
        with get_conn() as conn:
            _upsert_simple(conn, "notes", {**notes[manual_id], "matchedTouchstoneId": "hand-picked", "matchAuto": False, "matchScore": None}, 1, ChangeLog())
            _record_changes(conn, ChangeLog(), 1)
            conn.commit()

        r = await N.run_match(lambda *a, **k: None, note_ids)
        with get_conn() as conn:
            after = {n["id"]: n for n in _read_simple(conn, "notes", note_ids)}
        check("notes linked to the touchstone of their closest bit", sum(after[i].get("matchedTouchstoneId") == tid for i in note_ids[1:]) == len(note_ids) - 1, r["status"])
        check("…marked automatic, with a score", all(after[i].get("matchAuto") and after[i].get("matchScore") == 100 for i in note_ids[1:]))
        check("a link made by hand is never overwritten", after[manual_id]["matchedTouchstoneId"] == "hand-picked")
        first = len(embedded)
        r2 = await N.run_match(lambda *a, **k: None, note_ids)
        check("second run embeds nothing (cached)", len(embedded) == first and r2["embedded"] == 0, r2["status"])

        # linked notes reach the ideal-text prompt
        seen = {}

        async def fake_structured(system, user, schema, model=None, **kw):
            seen["user"], seen["system"] = user, system
            return schema(idealText="X", notes="")
        llm.ollama_client.chat_structured = fake_structured
        await communion.run_synthesize(lambda *a, **k: None, tid)
        check("Synthesize includes the comedian's notes as material", "THE COMEDIAN'S NOTES ON THIS JOKE" in seen.get("user", "")
              and "count as existing material" in seen.get("system", ""))
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
