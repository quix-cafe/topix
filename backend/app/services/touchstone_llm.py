"""Careful touchstone work with an LLM — external (Gemini / Claude / high-end Ollama via the
passthru, or copy-paste) and local.

Tasks on one touchstone:
  synthesize   ideal text from its performances
  commune      grade every performance against the "why matched" criteria
  verify       "why matched": judge every performance against an anchor; rewrite the reasons
  (autofix — the multi-step conversation — lives in services/autofix.py and reuses the helpers here)

External replies are ground truth (services/external_verdicts.py). Prompts are built here, so
a job can send them and a copied prompt / pasted reply round-trips through the same parser.
Raw replies are appended to llm-replies.log next to passthru.log.
"""

from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path

from app.config import settings
from app.db.connection import get_conn
from app.services import activity, external_verdicts, llm_proxy
from app.services.communion import SYSTEM_SYNTHESIZE_TOUCHSTONE
from app.services.errors import BadRequest, NotFound, ServiceError
from app.services.llm_edits import (
    SYSTEM_TOUCHSTONE_VERIFY,
    _bits_by_id,
    _find_ts,
    _read_touchstones,
    _write_ts,
)

log = logging.getLogger(__name__)
TASKS = ("synthesize", "commune", "verify")
REPLY_LOG = Path(settings.passthru_log).with_name("llm-replies.log")
MAX_OVERLAP_CANDIDATES = 4

SYSTEM_COMMUNE_MULTI = """You are evaluating whether each of several comedy bits belongs in a touchstone group (one recurring joke). The comedian is Kai (she/her).

You will receive:
1. TOUCHSTONE NAME — the name of the joke/bit group.
2. USER CRITERIA — reasons the comedian entered for why the bits match. High-confidence signals. (May be absent.)
3. GENERATED CRITERIA — auto-generated reasons for why the group matches.
4. BIT 1 … BIT N — every performance currently in the group.

Score EACH bit separately against each criteria set:
- user_criteria_score: 0-100, how well the bit matches the comedian's reasons (null if there are none).
- generated_criteria_score: 0-100, how well it matches the generated reasons.

Be STRICT. A comedy fan should recognize it as "oh, she's doing that bit again." Same topic is NOT enough — the setup-to-punchline structure must match.

Respond with JSON only, one entry per bit, using the bit numbers given:
{"bits": [{"bit": 1, "user_criteria_score": 85, "generated_criteria_score": 70, "reasoning": "One sentence."}, {"bit": 2, ...}]}
JSON only. No markdown, no backticks, no preamble."""

# ─── data ───────────────────────────────────────────────────────────────────────

def _corrector(ts: dict):
    corrections = [c for c in ts.get("corrections") or [] if c.get("from")]

    def fix(text: str) -> str:
        for c in corrections:
            text = re.sub(re.escape(c["from"]), lambda _m, to=c.get("to") or "": to, text or "", flags=re.IGNORECASE)
        return text or ""
    return fix


def _load(touchstone_id: str):
    with get_conn() as conn:
        grouped = _read_touchstones(conn)
        bits = _bits_by_id(conn)
        found = _find_ts(grouped, touchstone_id)
        if not found:
            raise NotFound(f"Touchstone {touchstone_id} not found")
        ts = found[1]
        members = set(ts.get("bitIds") or [])
        edges = conn.execute(
            f"SELECT source_id, target_id FROM matches WHERE source_id IN ({','.join('?' * len(members))}) "
            f"OR target_id IN ({','.join('?' * len(members))})", [*members, *members]).fetchall() if members else []
    return grouped, bits, ts, edges


def _performances(ts: dict, bits: dict) -> list[dict]:
    return [bits[i["bitId"]] for i in ts.get("instances") or [] if i.get("bitId") in bits]


def overlap_candidates(grouped: dict, ts: dict, edges) -> list[dict]:
    """Other (non-rejected) touchstones sharing bits or match edges with this one, strongest first."""
    members = set(ts.get("bitIds") or [])
    owner: dict[str, list[str]] = {}
    others = [t for c in ("confirmed", "possible") for t in grouped.get(c) or [] if t["id"] != ts["id"]]
    for t in others:
        for b in t.get("bitIds") or []:
            owner.setdefault(b, []).append(t["id"])
    score: dict[str, float] = {}
    shared: dict[str, int] = {}
    for t in others:
        n = len(members & set(t.get("bitIds") or []))
        if n:
            shared[t["id"]] = n
            score[t["id"]] = score.get(t["id"], 0) + 3 * n
    for s, d in edges:
        other = d if s in members else s
        if other in members:
            continue
        for tid in owner.get(other, []):
            score[tid] = score.get(tid, 0) + 1
    by_id = {t["id"]: t for t in others}
    ranked = sorted(score, key=lambda k: -score[k])[:MAX_OVERLAP_CANDIDATES]
    return [{"ts": by_id[k], "score": score[k], "shared": shared.get(k, 0),
             "related": k in (ts.get("relatedTouchstoneIds") or [])} for k in ranked if score[k] >= 2]


def _describe_other(t: dict, bits: dict, n: int, shared: int) -> str:
    c = t.get("center") or {}
    if c.get("premise"):
        what = f"Premise: {c['premise']}\nPunchline: {c.get('punchline', '')}"
    elif t.get("idealText"):
        what = f"Ideal text: {t['idealText'][:600]}"
    else:
        what = "Why matched: " + " ".join(((t.get("matchInfo") or {}).get("reasons") or [])[:2])[:600]
    samples = [bits[b] for b in (t.get("bitIds") or [])[:2] if b in bits]
    sample = "\n".join(f'  - "{b["title"]}": {(b["summary"] or b["fullText"])[:240]}' for b in samples)
    return (f'TOUCHSTONE {n}: "{t.get("name")}" ({len(t.get("bitIds") or [])} performances'
            f'{f", shares {shared} bit(s) with this one" if shared else ""})\n{what}\nSample performances:\n{sample}')


def _criteria_block(ts: dict) -> str:
    user = ts.get("userReasons") or []
    gen = (ts.get("matchInfo") or {}).get("reasons") or []
    out = ""
    if user:
        out += "COMEDIAN'S REASONS (trust these):\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(user)) + "\n\n"
    out += "CURRENT GENERATED REASONS:\n" + ("\n".join(f"{i + 1}. {r}" for i, r in enumerate(gen)) or "(none)")
    return out


# ─── prompts ────────────────────────────────────────────────────────────────────

def build_prompt(task: str, touchstone_id: str) -> dict:
    """→ {system, user, layout: {bits: [ids by number], touchstones: [ids by number], anchor}}"""
    if task not in TASKS:
        raise BadRequest(f"unknown task {task!r}")
    _grouped, bits, ts, _edges = _load(touchstone_id)
    fix = _corrector(ts)
    perf = _performances(ts, bits)
    if not perf:
        raise BadRequest("This touchstone has no performances.")
    core = set(ts.get("coreBitIds") or []) | {i["bitId"] for i in ts.get("instances") or [] if i.get("communionStatus") == "sainted"}
    layout: dict = {"bits": [b["id"] for b in perf], "touchstones": []}
    name = ts.get("name")

    def bit_block(n: int, b: dict, label: str = "BIT") -> str:
        tag = " [CORE]" if b["id"] in core else ""
        return f'{label} {n}{tag} (from "{b["sourceFile"]}"):\nTitle: {fix(b["title"])}\n{fix(b["fullText"] or b["summary"])}'

    if task == "synthesize":
        trusted = [i["bitId"] for i in ts.get("instances") or [] if i.get("communionStatus") in ("sainted", "blessed")]
        use = [b for b in perf if b["id"] in trusted] or perf
        texts = "\n\n---\n\n".join(f'[Instance {i + 1} from "{b["sourceFile"]}"]:\n{fix(b["fullText"] or b["summary"])}' for i, b in enumerate(use))
        from app.services.notes_match import material_block
        with get_conn() as conn:
            notes = material_block(conn, touchstone_id)
        user = f'TOUCHSTONE: "{name}"\n\n{len(use)} performance(s) of the same bit:\n\n--- WHY THESE ARE THE SAME BIT ---\n{_criteria_block(ts)}{notes}\n\n{texts}'
        return {"system": SYSTEM_SYNTHESIZE_TOUCHSTONE, "user": user, "layout": layout}

    if task == "commune":
        body = "\n\n========================================\n\n".join(
            f'BIT {n}:\nTitle: {fix(b["title"])}\nSource: {b["sourceFile"]}\nFull text: {fix(b["fullText"] or b["summary"])}'
            for n, b in enumerate(perf, start=1))
        user = f'TOUCHSTONE: "{name}"\n\n{_criteria_block(ts)}\n\n--- {len(perf)} BITS TO SCORE ---\n\n{body}'
        return {"system": SYSTEM_COMMUNE_MULTI, "user": user, "layout": layout}

    if task == "verify":
        anchor = next((b for b in perf if b["id"] in core), perf[0])
        cands = [b for b in perf if b is not anchor]
        layout["bits"] = [b["id"] for b in cands]
        layout["anchor"] = anchor["id"]
        user_reasons = ts.get("userReasons") or []
        rejected = ts.get("rejectedReasons") or []
        user = (f'TOUCHSTONE: "{name}"\n\n--- ANCHOR INSTANCE ---\n{bit_block(1, anchor, "ANCHOR")}'
                + (("\n\n--- USER-CONFIRMED REASONING ---\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(user_reasons))) if user_reasons else "")
                + (("\n\n--- REJECTED REASONING (don't repeat) ---\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(rejected))) if rejected else "")
                + f"\n\n--- CANDIDATES TO EVALUATE ({len(cands)}) ---\n"
                + "\n\n".join(bit_block(n, b, "CANDIDATE") for n, b in enumerate(cands, start=1)))
        return {"system": SYSTEM_TOUCHSTONE_VERIFY, "user": user, "layout": layout}

    raise BadRequest(f"unknown task {task!r}")


# ─── parsing ────────────────────────────────────────────────────────────────────

def _json_candidates(text: str):
    t = re.sub(r"```(?:json|JSON)?", "", text or "").strip()
    t = t.replace("\u201c", '"').replace("\u201d", '"').replace("\u2018", "'").replace("\u2019", "'")
    yield t
    for open_, close in (("{", "}"), ("[", "]")):
        i, j = t.find(open_), t.rfind(close)
        if i != -1 and j > i:
            yield t[i:j + 1]
    # every balanced top-level {...}, largest first
    spans, depth, start, in_str, esc = [], 0, None, False, False
    for k, ch in enumerate(t):
        if in_str:
            esc = (ch == "\\") and not esc
            if ch == '"' and not esc:
                in_str = False
            continue
        if ch == '"':
            in_str = True
        elif ch == "{":
            if depth == 0:
                start = k
            depth += 1
        elif ch == "}" and depth:
            depth -= 1
            if depth == 0 and start is not None:
                spans.append(t[start:k + 1])
    yield from sorted(spans, key=len, reverse=True)


def _escape_inner_quotes(raw: str) -> str:
    """Models sometimes quote inside a string without escaping: "she says "hi" twice". A quote
    inside a string only closes it when what follows is , : } ] (or the end); escape the rest."""
    out, in_str, esc = [], False, False
    n = len(raw)
    for i, ch in enumerate(raw):
        if not in_str:
            out.append(ch)
            if ch == '"':
                in_str = True
            continue
        if esc:
            out.append(ch)
            esc = False
            continue
        if ch == "\\":
            out.append(ch)
            esc = True
            continue
        if ch == '"':
            j = i + 1
            while j < n and raw[j] in " \t\r\n":
                j += 1
            closes = j >= n or raw[j] in "}]"
            if not closes and raw[j] in ",:":
                k = j + 1
                while k < n and raw[k] in " \t\r\n":
                    k += 1
                # after , the next thing is a string, object, array, number, literal or a closer;
                # after : a value — otherwise it's prose ("no", then left)
                closes = (k >= n or raw[k] in '"{[]}-0123456789'
                          or any(raw.startswith(w, k) and (k + len(w) >= n or not raw[k + len(w)].isalnum())
                                 for w in ("true", "false", "null")))
            if closes:
                out.append(ch)
                in_str = False
            else:
                out.append('\\"')
            continue
        out.append(ch)
    return "".join(out)


def parse_json(text: str):
    for raw in _json_candidates(text):
        no_trailing = re.sub(r",\s*([}\]])", r"\1", raw)
        for attempt in (raw, no_trailing, _escape_inner_quotes(no_trailing)):
            try:
                return json.loads(attempt)
            except (json.JSONDecodeError, ValueError):
                pass
            try:  # raw newlines / tabs inside strings
                fixed = re.sub(r'"(?:[^"\\]|\\.)*"', lambda m: m.group(0).replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t"), attempt)
                return json.loads(fixed)
            except (json.JSONDecodeError, ValueError):
                pass
    return None


def _num(x) -> int | None:
    if isinstance(x, bool):
        return None
    if isinstance(x, (int, float)):
        return int(x)
    if isinstance(x, str):
        m = re.search(r"\d+", x)
        return int(m.group()) if m else None
    return None


def _entries(parsed, *keys):
    if isinstance(parsed, list):
        return parsed
    if isinstance(parsed, dict):
        for k in keys:
            if isinstance(parsed.get(k), list):
                return parsed[k]
    return []


def _map_bits(entries: list, ids: list[str], *num_keys) -> list[tuple[str, dict]]:
    out = []
    for idx, e in enumerate(entries):
        if not isinstance(e, dict):
            continue
        n = next((_num(e.get(k)) for k in num_keys if _num(e.get(k)) is not None), None)
        bid = ids[n - 1] if n and 1 <= n <= len(ids) else (ids[idx] if idx < len(ids) else None)
        if bid:
            out.append((bid, e))
    return out


def _log_reply(touchstone_id: str, task: str, provider: str, text: str) -> None:
    try:
        with open(REPLY_LOG, "a", encoding="utf-8") as f:
            f.write(f"\n===== {time.strftime('%Y-%m-%d %H:%M:%S')} {provider} {task} {touchstone_id} ({len(text)} chars)\n{text}\n")
    except OSError:
        pass


# ─── applying ───────────────────────────────────────────────────────────────────

def _now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def _set_ideal(ts: dict, ideal_text: str, notes: str, source: str) -> tuple[dict, bool]:
    version = {"idealText": ideal_text, "notes": notes or "", "model": source, "source": source, "date": _now_iso()}
    out = {**ts, "idealTextVersions": [*(ts.get("idealTextVersions") or []), version]}
    if ts.get("manualIdealText"):
        return out, False
    out.update(idealText=ideal_text, idealTextNotes=notes or "")
    return out, True


def _clean_verdict(v) -> str:
    return str(v or "").strip().lower().replace(" ", "_").replace("-", "_")


def apply_reply(task: str, touchstone_id: str, provider: str, text: str, layout: dict, *, local: bool = False) -> dict:
    """Parse a reply to `build_prompt(task)` and apply it. → report for the UI."""
    _log_reply(touchstone_id, task, provider, text)
    parsed = parse_json(text)
    ids = layout.get("bits") or []

    if task == "synthesize":
        ideal = (parsed or {}).get("idealText") or (parsed or {}).get("ideal_text") if isinstance(parsed, dict) else None
        ideal = ideal or (text.strip() if not parsed else None)
        if not ideal:
            raise ServiceError("The reply had no ideal text in it.")
        notes = parsed.get("notes", "") if isinstance(parsed, dict) else ""
        applied = {}

        def mut(ts):
            out, applied["set"] = _set_ideal(ts, ideal, notes, provider)
            return out
        if _write_ts(touchstone_id, mut) is None:
            raise NotFound(f"Touchstone {touchstone_id} not found")
        return {"task": task, "provider": provider, "ideal": {"text": ideal, "notes": notes, "applied": applied.get("set", False)},
                "status": f"{provider}: ideal text " + ("updated." if applied.get("set") else "saved as a version (yours is hand-edited, so it stays).")}

    if parsed is None:
        raise ServiceError(f"Couldn't find JSON in the {provider} reply (logged to {REPLY_LOG.name}). It starts: {text.strip()[:200]!r}")

    if task == "commune":
        results = [{"bitId": bid, "userScore": e.get("user_criteria_score"), "generatedScore": e.get("generated_criteria_score"),
                    "score": e.get("score"), "reasoning": e.get("reasoning") or ""}
                   for bid, e in _map_bits(_entries(parsed, "bits", "results", "scores"), ids, "bit", "bit_number", "index", "id")]
        if not results and isinstance(parsed, dict) and len(ids) == 1:
            results = [{"bitId": ids[0], "userScore": parsed.get("user_criteria_score"),
                        "generatedScore": parsed.get("generated_criteria_score"), "reasoning": parsed.get("reasoning") or ""}]
        if not results:
            raise ServiceError(f"The {provider} reply had no per-bit scores (logged to {REPLY_LOG.name}).")
        r = external_verdicts.apply(touchstone_id, "commune", provider, {"results": results}, local=local)
        r.pop("touchstone", None)
        return {"task": task, "provider": provider, **r}

    if task == "verify":
        cands = [{"bitId": bid, "accepted": e.get("accepted"), "relationship": e.get("relationship"),
                  "confidence": e.get("confidence"), "verdict": e.get("verdict"), "reasoning": e.get("reasoning") or ""}
                 for bid, e in _map_bits(_entries(parsed, "candidates", "bits"), ids, "candidate", "bit", "index")]
        reasons = parsed.get("group_reasoning") if isinstance(parsed, dict) else None
        reasons = reasons if isinstance(reasons, list) else ([reasons] if isinstance(reasons, str) and reasons else [])
        if not cands and not reasons:
            raise ServiceError(f"The {provider} reply had no candidates or reasons (logged to {REPLY_LOG.name}).")
        r = external_verdicts.apply(touchstone_id, "verify", provider, {"candidates": cands, "reasons": reasons}, local=local)
        r.pop("touchstone", None)
        return {"task": task, "provider": provider, "reasons": reasons, **r}

    raise BadRequest(f"unknown task {task!r}")


# ─── jobs ───────────────────────────────────────────────────────────────────────

async def run_external(on_progress, task: str, touchstone_id: str, provider: str,
                       gemini_model: str | None = None, thinking_level: str | None = None) -> dict:
    prompt = build_prompt(task, touchstone_id)
    label = {"verify": "why matched"}.get(task, task)
    on_progress(0, 2, f"Asking {provider} ({label})… this can take a few minutes")
    t0 = time.time()
    text = await llm_proxy.call(provider, prompt["system"], prompt["user"], gemini_model=gemini_model, thinking_level=thinking_level)
    on_progress(1, 2, f"{provider} answered in {round(time.time() - t0)}s — applying…")
    report = apply_reply(task, touchstone_id, provider, text, prompt["layout"])
    activity.emit("external", f"{provider} {label} applied: {report.get('status')}", report={k: v for k, v in report.items() if k != "raw"})
    report["raw"] = text[:20000]
    return report


def apply_pasted(task: str, touchstone_id: str, text: str, layout: dict) -> dict:
    report = apply_reply(task, touchstone_id, "paste", text, layout)
    activity.emit("external", f"pasted {task} applied: {report.get('status')}", report=report)
    return report
