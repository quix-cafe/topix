"""Re-apply touchstones after a recording is re-transcribed (trimmed, re-recorded, …).

Re-transcribing clears the recording's old bits; before that, the page records which touchstones
they belonged to (`transcript.priorTouchstones`: touchstone, bit title, a text sample, rough
position, your grade). Once the new transcript is parsed, each record is matched to the closest
new bit — by words in common, nudged by position — and the bit joins that touchstone again.
Joke boundaries shift a little; the jokes don't. Records that find no match stay on the transcript.
"""

from __future__ import annotations

import re
import time

from app.db.connection import get_conn
from app.services import activity, vault_events
from app.services.errors import NotFound
from app.services.llm_edits import _find_ts, _read_touchstones, _write_ts
from app.services.vault_model import (
    ChangeLog,
    _read_simple,
    _record_changes,
    _upsert_simple,
)

MIN_SCORE = 0.22


def _words(text: str) -> set[str]:
    return {w for w in re.findall(r"[a-z']+", (text or "").lower()) if len(w) > 2}


def _score(prior: dict, bit: dict) -> float:
    a, b = _words(prior.get("text") or prior.get("bitTitle")), _words(bit.get("fullText") or bit.get("title"))
    if not a or not b:
        return 0.0
    s = len(a & b) / len(a | b)
    pos, tp = prior.get("startChar"), bit.get("textPosition") or {}
    if pos is not None and tp.get("startChar") is not None:  # close to where it used to be: a small nudge
        s += 0.05 * max(0.0, 1 - abs(pos - tp["startChar"]) / 4000)
    return s


def reapply(transcript_id: str) -> dict:
    with get_conn() as conn:
        found = _read_simple(conn, "transcripts", [transcript_id])
        if not found:
            raise NotFound(f"Transcript {transcript_id} not found")
        tr = found[0]
        bits = [{"id": r[0], "title": r[1] or "", "fullText": r[2] or "", "sourceFile": r[3] or "",
                 "textPosition": {"startChar": r[4], "endChar": r[5]}}
                for r in conn.execute("SELECT id, title, full_text, source_file, start_char, end_char FROM bits "
                                      "WHERE transcript_id = ? OR source_file = ?", (transcript_id, tr.get("name") or ""))]
        grouped = _read_touchstones(conn)
    prior = tr.get("priorTouchstones") or []
    if not prior:
        return {"applied": 0, "left": 0, "status": "Nothing to re-apply."}
    if not bits:
        return {"applied": 0, "left": len(prior), "status": "Parse the new transcript first — it has no bits yet."}

    applied, left, lines = [], [], []
    used: set[tuple[str, str]] = set()
    for p in prior:
        ts = _find_ts(grouped, p["touchstoneId"])
        if not ts:
            lines.append({"touchstone": p.get("touchstoneName"), "result": "touchstone no longer exists"})
            continue
        cands = sorted(((_score(p, b), b) for b in bits), key=lambda x: -x[0])
        best = next(((sc, b) for sc, b in cands if (p["touchstoneId"], b["id"]) not in used), None)
        if not best or best[0] < MIN_SCORE:
            left.append(p)
            lines.append({"touchstone": ts[1].get("name"), "was": p.get("bitTitle"), "result": "no matching bit found"})
            continue
        sc, b = best
        used.add((p["touchstoneId"], b["id"]))
        if b["id"] in (ts[1].get("removedBitIds") or []):
            lines.append({"touchstone": ts[1].get("name"), "was": p.get("bitTitle"), "now": b.get("title"), "result": "skipped — it was removed from this touchstone"})
            continue
        if b["id"] in (ts[1].get("bitIds") or []):
            applied.append(p)
            lines.append({"touchstone": ts[1].get("name"), "was": p.get("bitTitle"), "now": b.get("title"), "result": "already there"})
            continue

        def add(t, b=b, p=p, sc=sc):
            inst = {"bitId": b["id"], "sourceFile": b.get("sourceFile"), "title": b.get("title"),
                    "instanceNumber": len(t.get("instances") or []) + 1, "relationship": p.get("relationship") or "same_bit",
                    "confidence": round(min(1.0, 0.7 + sc), 2), "reappliedFrom": p.get("bitTitle")}
            if p.get("userGraded") and p.get("grade"):
                inst.update(communionStatus=p["grade"], userGraded=True)
            out = {**t, "instances": [*(t.get("instances") or []), inst], "bitIds": [*(t.get("bitIds") or []), b["id"]]}
            out["frequency"] = len(out["instances"])
            if p.get("core"):
                out["coreBitIds"] = list(dict.fromkeys([*(t.get("coreBitIds") or []), b["id"]]))
                out["userCoreBitIds"] = list(dict.fromkeys([*(t.get("userCoreBitIds") or []), b["id"]]))
            return out
        _write_ts(p["touchstoneId"], add)
        applied.append(p)
        lines.append({"touchstone": ts[1].get("name"), "was": p.get("bitTitle"), "now": b.get("title"), "score": round(sc, 2), "result": "re-applied"})

    now = int(time.time() * 1000)
    change = ChangeLog()
    with get_conn() as conn:
        _upsert_simple(conn, "transcripts", {**tr, "priorTouchstones": left}, now, change)
        revision = _record_changes(conn, change, now)
        conn.commit()
    if len(change):
        vault_events.publish({"revision": revision})
    done = sum(1 for x in lines if x["result"] == "re-applied")
    activity.emit("step", f'Re-applied {done} touchstone link(s) to "{tr.get("name")}" ({len(left)} left)', lines=lines)
    return {"applied": done, "left": len(left), "lines": lines,
            "status": f"Re-applied {done} touchstone link(s)" + (f"; {len(left)} couldn't be matched and are kept for later." if left else ".")}
