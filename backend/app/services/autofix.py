"""Autofix — a careful, step-by-step clean-up of one touchstone:

  1. CENTER   pin down what the joke is (premise → punchline) and its clearest performances
  2. JUDGE    every performance against that center: same bit / evolved stay, related /
              unrelated wander off (removed, or damned when the local model isn't sure)
  3. IDEAL    write the ideal text from what stayed
  4. PRUNE    damned performances and what the text doesn't support (no LLM)
  5. OVERLAP  only now, with the cleaned-up joke: compare with touchstones that share material →
              merge / move bits / link as related suggestions

Drivers:
  • external (passthru) — each step is one message. Gemini continues the same chat (passthru
    session), so the performances are sent once; other providers get the context again.
  • manual (copy & paste) — the same messages, one at a time; the run is kept in memory.
  • local — structured calls to the local model; its verdicts are applied cautiously and
    never override an external one.
External verdicts are ground truth (services/external_verdicts.py). Every step is logged to
the activity log.
"""

from __future__ import annotations

import re
import time
import uuid

from pydantic import BaseModel, Field

from app.db.connection import get_conn
from app.ml.llm import ollama_client
from app.services import activity, external_verdicts, llm_proxy, maintenance
from app.services.communion import run_synthesize
from app.services.errors import NotFound, ServiceError
from app.services.llm_edits import _find_ts, _read_touchstones, _write_ts
from app.services.touchstone_llm import (
    REPLY_LOG,
    _clean_verdict,
    _corrector,
    _describe_other,
    _entries,
    _load,
    _log_reply,
    _map_bits,
    _now_iso,
    _num,
    _performances,
    _set_ideal,
    overlap_candidates,
    parse_json,
)

STEP_NAMES = {"precheck": "Pre-check", "resume": "Resume", "center": "Center", "judge": "Judge", "ideal": "Ideal text", "prune": "Prune", "overlap": "Overlap", "name": "Name",
              "done": "Done"}
KEEP = ("same_bit", "evolved")
RUNS: dict[str, AutofixRun] = {}  # manual (copy & paste) runs in progress

INTRO = """You are helping the comedian Kai (she/her) clean up one "touchstone": a recurring joke she performs across many shows. Some performances grouped under it may have wandered onto other jokes. We will work through it in a few steps in this conversation. Answer every step with JSON only: no markdown, no backticks, no preamble. Inside text values use single quotes ('like this'), never double quotes."""

CENTER_ASK = """STEP 1 — CENTER. Read every performance below and pin down what the joke IS: its premise (the setup) and its punchline (the payoff), based on what recurs and lands across performances. The comedian's own reasons, her ideal text and bits marked [CORE] are reliable. [ALSO IN: "…"] marks a bit that already belongs to another confirmed joke. Pick the 1-3 clearest, most complete performances as anchors (by bit number). Write up to 3 short reasons describing the joke itself (not comparisons).
Reply: {"premise": "...", "punchline": "...", "anchors": [1, 4], "reasons": ["...", "..."]}"""

JUDGE_ASK = """STEP 2 — JUDGE. Judge every bit (1-{n}) against the center: premise "{premise}" → punchline "{punchline}".
- "same_bit": the same joke — same premise leading to the same punchline; wording may vary.
- "evolved": clearly the same joke, reworked (new tags, changed or extended punchline).
- "related": a different joke on adjacent material — it wanders off the center.
- "unrelated": not this joke.
Give "confidence" 0-100 that the bit belongs, and one short sentence of reasoning. Be strict: shared topic or vocabulary alone is never a match. Every bit must appear.
Reply: {{"bits": [{{"bit": 1, "verdict": "same_bit", "confidence": 95, "reasoning": "..."}}]}}"""

IDEAL_ASK = """STEP 3 — IDEAL. Write the ideal version of the joke from the bits that stayed: {kept}. Use the strongest setup, punchline and tags, in Kai's voice, with filler and stumbles removed. Add no new material beyond the performances and her own notes (if any are given below).
Reply: {{"idealText": "...", "notes": "which bits each part came from"}}"""

OVERLAP_ASK = """STEP 4 — OVERLAP. The joke is now cleaned up (premise "{premise}" → punchline "{punchline}"). These other touchstones share material with it. For each one decide:
- "same": the same joke — the two touchstones should be merged.
- "overlap": a different joke, but some of THIS touchstone's bits belong there (list those bit numbers).
- "related": a genuinely related but different joke (performed alongside it, a callback, the same world) — keep them separate, link them.
- "distinct": no real relationship.
Only say "same" when a fan would call them the same bit; keep related jokes separate.
Reply: {{"overlaps": [{{"touchstone": 1, "verdict": "related", "bits": [], "reasoning": "..."}}]}}"""

NAME_ASK = """STEP {step} — NAME. Now that the joke is settled, name it:
- "title": 4-8 words that capture the premise and punchline, specific to this joke (no quotes, no generic titles).
- "keyword": one short handle for the joke, 1-2 words, lowercase, hyphenated (like "house-fire", "red-robin", "lego-movie").
- "themeTags": 1-3 broad themes, lowercase and hyphenated. Reuse these existing themes when they fit: {vocab}.
Reply: {{"title": "...", "keyword": "...", "themeTags": ["...", "..."]}}"""

# Local model (structured outputs)
LOCAL_CENTER = INTRO + "\n\n" + CENTER_ASK + "\nThe performances are given as titles and summaries."
LOCAL_JUDGE = """You check performances against one recurring joke by the comedian Kai (she/her). You get the joke's CENTER, an ANCHOR performance and some BITS. For each bit: "same_bit" (same premise to same punchline), "evolved" (same joke reworked), "related" (different joke on adjacent material), or "unrelated". Be strict: shared topic alone is never a match. Confidence 0-100 that it belongs, one short sentence why.
Respond with JSON only: {"bits": [{"bit": 7, "verdict": "same_bit", "confidence": 92, "reasoning": "..."}]}"""
LOCAL_OVERLAP = """You compare two recurring jokes by the comedian Kai (she/her). Joke A is described by its center and its bits; joke B by its center or reasons and sample performances. Decide: "same" (merge them), "overlap" (some of A's bits belong to B — give their numbers), "related" (different but related — keep separate, link), or "distinct". Only "same" when a fan would call them the same bit.
Respond with JSON only: {"verdict": "related", "bits": [], "reasoning": "One sentence."}"""


def alive(ts: dict) -> bool:
    """Erosion rule: a touchstone lives with ≥ 2 performances a model or you accepted — or with a
    single one you graded sainted/blessed yourself (or made by hand, e.g. a promoted note you
    haven't performed yet)."""
    insts = ts.get("instances") or []
    accepted = [i for i in insts if i.get("communionStatus") in ("sainted", "blessed")
                or (i.get("externalVerdict") or {}).get("accepted") is True]
    yours = any(i.get("userGraded") and i.get("communionStatus") in ("sainted", "blessed") for i in insts)
    return len(accepted) >= 2 or yours or (bool(ts.get("manual")) and len(accepted) >= 1)


class NameResult(BaseModel):
    title: str = ""
    keyword: str = ""
    themeTags: list[str] = Field(default_factory=list)


class CenterResult(BaseModel):
    premise: str = ""
    punchline: str = ""
    anchors: list[int] = Field(default_factory=list)
    reasons: list[str] = Field(default_factory=list)


class BitVerdict(BaseModel):
    bit: int
    verdict: str = "same_bit"
    confidence: float = 0
    reasoning: str = ""


class BitVerdicts(BaseModel):
    bits: list[BitVerdict] = Field(default_factory=list)


class OverlapVerdict(BaseModel):
    verdict: str = "distinct"
    bits: list[int] = Field(default_factory=list)
    reasoning: str = ""


class AutofixRun:
    def __init__(self, touchstone_id: str, provider: str, *, local: bool = False, continuing: bool = True):
        grouped, bits, ts, _edges = _load(touchstone_id)
        perf = _performances(ts, bits)
        self.elsewhere = external_verdicts.homes_elsewhere(grouped, touchstone_id)
        if len(perf) < 2:
            raise ServiceError("Autofix needs at least 2 performances.")
        self.id = uuid.uuid4().hex[:10]
        self.tid = touchstone_id
        self.name = ts.get("name")
        self.provider = provider
        self.local = local
        self.continuing = continuing  # follow-ups rely on the chat's memory
        self.ids = [b["id"] for b in perf]
        self.core = set(ts.get("coreBitIds") or [])
        self.step = "center"
        self.center: dict = {}
        self.kept: list[int] = []
        self.others: list[str] = []
        self.report: dict = {"task": "autofix", "provider": provider, "steps": [], "bits": [], "overlaps": []}
        self.raw: list[str] = []
        self.t0 = time.perf_counter()

    # ── context ──
    def _fresh(self):
        grouped, bits, ts, edges = _load(self.tid)
        return grouped, bits, ts, edges

    def _performances_block(self, bits: dict, ts: dict, numbers: list[int] | None = None) -> str:
        fix = _corrector(ts)
        out = []
        for n, bid in enumerate(self.ids, start=1):
            if numbers is not None and n not in numbers:
                continue
            b = bits.get(bid)
            if not b:
                continue
            tag = " [CORE]" if bid in self.core else ""
            if bid in self.elsewhere:
                tag += f' [ALSO IN: "{self.elsewhere[bid]}"]'
            out.append(f'BIT {n}{tag} (from "{b["sourceFile"]}"):\nTitle: {fix(b["title"])}\n{fix(b["fullText"] or b["summary"])}')
        return "\n\n".join(out)

    def _header(self, ts: dict) -> str:
        parts = [f'TOUCHSTONE: "{ts.get("name")}" ({len(self.ids)} performances)']
        user = ts.get("userReasons") or []
        if user:
            parts.append("THE COMEDIAN'S OWN REASONS (reliable):\n" + "\n".join(f"{i + 1}. {r}" for i, r in enumerate(user)))
        if ts.get("manualIdealText") and ts.get("idealText"):
            parts.append(f"THE COMEDIAN'S OWN IDEAL TEXT (reliable):\n{ts['idealText']}")
        return "\n\n".join(parts)

    # ── prompts ──
    @property
    def _chat_has_context(self) -> bool:
        return self.continuing and not getattr(self, "fresh", False)

    def prompt(self) -> str | None:
        """The message for the current step (None: a local step, or done). After a resume the
        chat is new, so the first message carries the context the earlier steps would have."""
        if self.step in ("prune", "done"):
            return None
        _g, bits, ts, _e = self._fresh()
        c = self.center
        if self.step == "center":
            return f"{INTRO}\n\n{CENTER_ASK}\n\n{self._header(ts)}\n\n--- PERFORMANCES ({len(self.ids)}) ---\n\n{self._performances_block(bits, ts)}"
        if self.step == "judge":
            ask = JUDGE_ASK.format(n=len(self.ids), premise=c.get("premise", ""), punchline=c.get("punchline", ""))
            if self._chat_has_context:
                return ask
            return f"{INTRO}\n\n{ask}\n\n{self._header(ts)}\n\n--- PERFORMANCES ({len(self.ids)}) ---\n\n{self._performances_block(bits, ts)}"
        if self.step == "ideal":
            from app.services.notes_match import material_block
            with get_conn() as conn:
                notes = material_block(conn, self.tid)
            ask = IDEAL_ASK.format(kept=", ".join(f"BIT {n}" for n in self.kept)) + notes
            if self._chat_has_context:
                return ask
            return f"{INTRO}\n\n{ask}\n\n--- THE BITS THAT STAYED ---\n\n{self._performances_block(bits, ts, self.kept)}"
        if self.step == "name":
            ask = NAME_ASK.format(step=5 if self.others else 4, vocab=", ".join(self._vocab()))
            if self._chat_has_context:
                return ask
            titles = "\n".join(f'- "{bits[b]["title"]}"' for b in ts.get("bitIds") or [] if b in bits)
            return (f'{INTRO}\n\nThe joke: premise "{c.get("premise", "")}" → punchline "{c.get("punchline", "")}".\n'
                    f'Current title: "{ts.get("name")}". Its performances are titled:\n{titles}\n\n{ask}')
        if self.step == "overlap":
            grouped = _g
            others = [o for o in (_find_ts(grouped, t) for t in self.others) if o]
            listing = "\n\n".join(_describe_other(o[1], bits, n, len(set(o[1].get("bitIds") or []) & set(ts.get("bitIds") or [])))
                                  for n, o in enumerate(others, start=1))
            ask = OVERLAP_ASK.format(premise=c.get("premise", ""), punchline=c.get("punchline", ""))
            still = [n for n, bid in enumerate(self.ids, start=1) if bid in set(ts.get("bitIds") or [])]
            mine = "" if self._chat_has_context else ("\n\n--- THIS TOUCHSTONE'S BITS (now) ---\n" + "\n".join(
                f'BIT {n}: "{bits[self.ids[n - 1]]["title"]}" — {(bits[self.ids[n - 1]]["summary"] or "")[:200]}' for n in still if self.ids[n - 1] in bits))
            return f"{ask}{mine}\n\n--- OTHER TOUCHSTONES ({len(others)}) ---\n\n{listing}"
        return None

    # ── applying ──
    def apply(self, text: str) -> None:
        _log_reply(self.tid, f"autofix:{self.step}", self.provider, text)
        self.raw.append(f"===== {STEP_NAMES[self.step]} =====\n{text}")
        parsed = parse_json(text)
        if parsed is None:
            raise ServiceError(f"Couldn't find JSON in the {self.provider} reply to step {STEP_NAMES[self.step]} "
                               f"(logged to {REPLY_LOG.name}). It starts: {text.strip()[:200]!r}")
        self.apply_parsed(parsed)

    def _record(self, status: str, t0: float) -> None:
        self.report["steps"].append({"step": self.step, "status": status, "ms": round((time.perf_counter() - t0) * 1000)})
        activity.emit("step", f"Autofix \"{self.name}\" · {STEP_NAMES[self.step]}: {status}", provider=self.provider)

    def apply_parsed(self, parsed) -> None:
        t0 = time.perf_counter()
        if self.step == "center":
            c = parsed.get("center") if isinstance(parsed, dict) and isinstance(parsed.get("center"), dict) else parsed
            if not isinstance(c, dict) or not (c.get("premise") or c.get("punchline")):
                raise ServiceError("The center reply had no premise/punchline.")
            anchors = [n for n in (_num(a) for a in c.get("anchors") or []) if n and 1 <= n <= len(self.ids)]
            if not anchors:
                anchors = [next((n for n, b in enumerate(self.ids, start=1) if b in self.core), 1)]
            reasons = [r for r in c.get("reasons") or [] if isinstance(r, str) and r.strip()]
            self.center = {"premise": c.get("premise") or "", "punchline": c.get("punchline") or "", "anchors": anchors, "reasons": reasons}
            anchor_ids = [self.ids[n - 1] for n in anchors]

            def mut(ts):
                rejected = {str(r).lower().strip() for r in ts.get("rejectedReasons") or []}
                out = {**ts, "center": {"premise": self.center["premise"], "punchline": self.center["punchline"],
                                        "anchors": anchor_ids, "by": self.provider, "date": _now_iso()}}
                keep = [r for r in reasons if r.lower().strip() not in rejected][:6]
                if keep:
                    out["matchInfo"] = {**(ts.get("matchInfo") or {}), "reasons": keep}
                return out
            if _write_ts(self.tid, mut) is None:
                raise NotFound("The touchstone is gone.")
            self.report["center"] = {**self.center, "anchors": anchor_ids}
            self.report["reasons"] = reasons
            self._record(f'{self.center["premise"][:120]} → {self.center["punchline"][:120]}', t0)
            self.step = "judge"
            return

        if self.step == "judge":
            entries = _map_bits(_entries(parsed, "bits", "verdicts", "candidates"), self.ids, "bit", "candidate", "index")
            if not entries:
                raise ServiceError("The judge reply had no per-bit verdicts.")
            anchors = {self.ids[n - 1] for n in self.center.get("anchors") or []}
            cands = []
            for bid, e in entries:
                verdict = _clean_verdict(e.get("verdict"))
                if bid in anchors and verdict not in KEEP:
                    verdict = "same_bit"
                cands.append({"bitId": bid, "verdict": verdict, "confidence": e.get("confidence"), "accepted": e.get("accepted"),
                              "relationship": verdict if verdict in (*KEEP, "related") else None, "reasoning": e.get("reasoning") or ""})
            r = external_verdicts.apply(self.tid, "verify", self.provider, {"candidates": cands}, local=self.local)
            r.pop("touchstone", None)
            self.report["bits"] = r["bits"]
            self.report["deleted"] = r["deleted"]
            self.kept = [self.ids.index(b["bitId"]) + 1 for b in r["bits"]
                         if str(b.get("action", "")).startswith("kept") and b["bitId"] in self.ids]
            removed = sum(1 for b in r["bits"] if b.get("action") == "removed")
            damned = sum(1 for b in r["bits"] if "damned" in str(b.get("action")))
            self._record(f"{len(self.kept)} kept, {removed} removed, {damned} marked damned", t0)
            if r["deleted"]:
                self.step = "done"
                return
            _g, _b, ts, _e = self._fresh()
            # no ideal text for a touchstone that's about to erode away
            self.step = "ideal" if alive(ts) and self.kept and not ts.get("manualIdealText") else "prune"
            return

        if self.step == "ideal":
            ideal = parsed.get("idealText") or parsed.get("ideal_text") if isinstance(parsed, dict) else None
            if isinstance(parsed, dict) and isinstance(parsed.get("ideal"), dict):
                ideal = ideal or parsed["ideal"].get("idealText")
                parsed = parsed["ideal"]
            if not ideal:
                raise ServiceError("The ideal-text reply had no idealText.")
            notes = parsed.get("notes", "") if isinstance(parsed, dict) else ""
            applied = {}

            def mut(ts):
                out, applied["set"] = _set_ideal(ts, ideal, notes, self.provider)
                return out
            _write_ts(self.tid, mut)
            self.report["ideal"] = {"text": ideal, "notes": notes, "applied": applied.get("set", False)}
            self._record("updated" if applied.get("set") else "saved as a version (hand-edited text kept)", t0)
            self.step = "prune"
            return

        if self.step == "overlap":
            with get_conn() as conn:
                grouped = _read_touchstones(conn)
            names = {t["id"]: t.get("name") for c in ("confirmed", "possible", "rejected") for t in grouped.get(c) or []}
            entries = parsed if isinstance(parsed, list) else _entries(parsed, "overlaps")
            overlaps = []
            for e in entries:
                if not isinstance(e, dict):
                    continue
                n = _num(e.get("touchstone"))
                verdict = _clean_verdict(e.get("verdict"))
                if not n or not 1 <= n <= len(self.others) or verdict not in ("same", "overlap", "related", "distinct"):
                    continue
                overlaps.append({"touchstoneId": self.others[n - 1], "name": names.get(self.others[n - 1], "?"), "verdict": verdict,
                                 "bitIds": [self.ids[b - 1] for b in (_num(x) for x in e.get("bits") or []) if b and 1 <= b <= len(self.ids)],
                                 "reasoning": e.get("reasoning") or ""})
            for o in overlaps:
                o["by"] = self.provider
            merged = self._auto_merge([o for o in overlaps if o["verdict"] == "same"]) if not self.local else []
            done = {m["other"] for m in merged}
            moved, linked = [], []
            if not self.local and not self.report.get("mergedInto"):
                from app.services.llm_edits import link_related, move_bits
                for o in overlaps:
                    if o["touchstoneId"] in done:
                        continue
                    if o["verdict"] == "overlap" and o["bitIds"]:
                        n = move_bits(self.tid, o["touchstoneId"], o["bitIds"], self.provider)
                        if n:
                            moved.append({"other": o["touchstoneId"], "name": o["name"], "count": n})
                    if o["verdict"] in ("related", "overlap"):
                        link_related(self.tid, o["touchstoneId"])
                        linked.append({"other": o["touchstoneId"], "name": o["name"]})
                    done.add(o["touchstoneId"])
            self.report["moved"], self.report["linked"] = moved, linked
            sugg = [o for o in overlaps if o["verdict"] in ("same", "overlap", "related") and o["touchstoneId"] not in done]
            if self.report.get("mergedInto"):
                target = self.report["mergedInto"]["id"]
                _write_ts(target, lambda ts: {**ts, "autofixSuggestions": [x for x in sugg if x["touchstoneId"] != target]})
            else:
                _write_ts(self.tid, lambda ts: {**ts, "autofixSuggestions": sugg})
            self.report["overlaps"] = overlaps
            self.report["merged"] = merged
            self._record(", ".join(f'{o["name"]}: {o["verdict"]}' for o in overlaps) or "nothing to compare", t0)
            self.step = "done" if self.report.get("mergedInto") else "name"
            return

        if self.step == "name":
            d = parsed if isinstance(parsed, dict) else {}
            title = str(d.get("title") or d.get("name") or "").strip().strip('"\'').strip()
            keyword = re.sub(r"[^a-z0-9-]+", "-", str(d.get("keyword") or "").strip().lower()).strip("-")
            tags = [re.sub(r"[^a-z0-9-]+", "-", str(x).strip().lower()).strip("-") for x in d.get("themeTags") or d.get("tags") or []]
            tags = [x for x in dict.fromkeys(tags) if x][:3]
            if not (title or keyword or tags):
                raise ServiceError("The naming reply had no title, keyword or tags.")
            info = {}

            def mut(ts):
                out = dict(ts)
                info["kept"] = bool(ts.get("manualName"))
                if not ts.get("manualName"):  # a title (and keyword) you edited by hand stays
                    if title:
                        out.update(name=title, autoNamed=True, namedBy=self.provider, lastNamedBitCount=len(ts.get("bitIds") or []))
                    if keyword:
                        out["keyword"] = keyword
                if tags:
                    out["themeTags"] = tags
                info.update(name=out.get("name"), keyword=out.get("keyword"))
                return out
            _write_ts(self.tid, mut)
            self.report["naming"] = {"title": info.get("name"), "keyword": info.get("keyword"), "themeTags": tags,
                                     "keptTitle": info.get("kept"), "suggested": title}
            self._record((f'"{info.get("name")}" [{info.get("keyword")}]' if not info.get("kept") else
                          f'kept your title "{info.get("name")}" (suggested "{title}")') + (f" · tags: {', '.join(tags)}" if tags else ""), t0)
            self.step = "done"
            return

    # ── checkpoints: an interrupted external run can be resumed ──
    SAVE_FIELDS = ("step", "center", "kept", "others", "ids", "provider", "continuing")

    def save(self, gemini_model=None, thinking_level=None) -> None:
        state = {k: getattr(self, k) for k in self.SAVE_FIELDS}
        job = activity.current_job.get() or {}
        state.update(report={k: v for k, v in self.report.items() if k != "raw"}, raw=self.raw[-6:],
                     gemini_model=gemini_model, thinking_level=thinking_level, at=_now_iso(), jobId=job.get("id"))
        _write_ts(self.tid, lambda t: {**t, "autofixResume": state})

    @classmethod
    def restore(cls, touchstone_id: str) -> AutofixRun | None:
        with get_conn() as conn:
            found = _find_ts(_read_touchstones(conn), touchstone_id)
        saved = (found[1].get("autofixResume") if found else None) or None
        if not saved or saved.get("step") in (None, "done"):
            return None
        run = cls(touchstone_id, saved["provider"], continuing=saved.get("continuing", True))
        for k in cls.SAVE_FIELDS:
            if k in saved:
                setattr(run, k, saved[k])
        run.report = {**run.report, **(saved.get("report") or {})}
        run.raw = list(saved.get("raw") or [])
        run.fresh = True  # a new chat: the next message brings its own context
        return run

    def clear_checkpoint(self) -> None:
        _write_ts(self.tid, lambda t: {**t, "autofixResume": None} if t.get("autofixResume") else t)

    def _vocab(self, limit: int = 30) -> list[str]:
        """The theme tags already in use, most common first — so new tags reuse them."""
        with get_conn() as conn:
            grouped = _read_touchstones(conn)
        counts: dict[str, int] = {}
        for c in ("confirmed", "possible"):
            for t in grouped.get(c) or []:
                for tag in t.get("themeTags") or []:
                    counts[tag] = counts.get(tag, 0) + 1
        return sorted(counts, key=lambda k: -counts[k])[:limit]

    def _auto_merge(self, same: list[dict]) -> list[dict]:
        """External "same joke" verdicts merge right away (no local check). The confirmed one
        survives over a possible one; otherwise this (just cleaned-up) touchstone does."""
        from app.services.llm_edits import merge_trusted
        out = []
        for o in same:
            with get_conn() as conn:
                grouped = _read_touchstones(conn)
            me, other = _find_ts(grouped, self.tid), _find_ts(grouped, o["touchstoneId"])
            if not me or not other:
                continue
            into_other = other[0] == "confirmed" and me[0] != "confirmed"
            src, tgt = (self.tid, other[1]["id"]) if into_other else (other[1]["id"], self.tid)
            try:
                r = merge_trusted(src, tgt, self.provider)
            except Exception as exc:  # noqa: BLE001 — leave it as a suggestion
                activity.emit("step", f"Auto-merge with \"{o['name']}\" failed: {exc}", level="error")
                continue
            out.append({"other": other[1]["id"], "name": other[1].get("name"), "direction": "this → it" if into_other else "it → this",
                        "joined": r.get("accepted", 0)})
            if into_other:
                self.report["mergedInto"] = {"id": other[1]["id"], "name": other[1].get("name")}
                self.tid = other[1]["id"]  # later merges go into the survivor
        return out

    def _dies(self, grouped, ts: dict) -> bool:
        """Erosion: a touchstone needs at least 2 performances that a model (or you) accepted. A
        possible one below that is rejected — no naming, no keyword; a confirmed one (your call)
        only gets a warning in the report."""
        insts = ts.get("instances") or []
        survivors = [i for i in insts if i.get("communionStatus") in ("sainted", "blessed")
                     or (i.get("externalVerdict") or {}).get("accepted") is True]
        self.report["survivors"] = len(survivors)
        if alive(ts):
            return False
        cat = next((c for c in ("confirmed", "possible", "rejected") if any(t["id"] == self.tid for t in grouped.get(c) or [])), None)
        if cat == "possible" and not self.local:  # the local model warns; only external verdicts kill
            from app.services.llm_edits import set_category
            set_category(self.tid, "rejected", f"Autofix ({self.provider}): only {len(survivors)} performance(s) held up")
            self.report["rejected"] = True
            self.report["steps"].append({"step": "erode", "status": f"rejected — only {len(survivors)} performance(s) held up", "ms": 0})
            activity.emit("step", f'Autofix rejected "{self.name}": only {len(survivors)} performance(s) held up')
            return True
        if cat in ("confirmed", "possible"):
            self.report["warning"] = (f"Only {len(survivors)} performance(s) held up — this touchstone may be dead. "
                                      + ("It's confirmed, so it stays until you reject it." if cat == "confirmed"
                                         else "The local model doesn't reject on its own — run an external Autofix to settle it."))
        return False

    def run_local_step(self) -> None:
        """Prune (no LLM), then pick the touchstones to compare."""
        if self.step != "prune":
            return
        t0 = time.perf_counter()
        p = maintenance.prune(self.tid)
        self.report["prune"] = {"removedBits": p.get("removedBits", 0), "status": p.get("status", ""),
                                "bits": [b["title"] for b in p.get("prunedBits") or []]}
        self._record(p.get("status", ""), t0)
        grouped, _bits, ts, edges = self._fresh()
        if self._dies(grouped, ts):
            self.step = "done"
            return
        self.others = [o["ts"]["id"] for o in overlap_candidates(grouped, ts, edges)]
        self.step = "overlap" if self.others else "name"
        if not self.others:
            self.report["steps"].append({"step": "overlap", "status": "no touchstones share material", "ms": 0})

    def finish(self) -> dict:
        try:
            self.clear_checkpoint()
        except Exception:  # noqa: BLE001 — merged away / deleted: nothing to clear
            pass
        bits = self.report.get("bits") or []
        kept = sum(1 for b in bits if str(b.get("action", "")).startswith("kept"))
        gone = sum(1 for b in bits if str(b.get("action", "")).startswith("removed")) + (self.report.get("prune") or {}).get("removedBits", 0)
        merged = self.report.get("merged") or []
        done = {m["other"] for m in merged}
        sugg = [o for o in self.report.get("overlaps") or [] if o["verdict"] in ("same", "overlap", "related") and o["touchstoneId"] not in done]
        if self.report.get("rejected"):
            self.report["status"] = (f'Autofix ({self.provider}) rejected "{self.name}": only {self.report.get("survivors", 0)} '
                                     f"performance(s) held up after {gone} left.")
            self.report["raw"] = "\n\n".join(self.raw)[:40000]
            self.report["duration_ms"] = round((time.perf_counter() - self.t0) * 1000)
            activity.emit("job", self.report["status"], duration_ms=self.report["duration_ms"])
            return self.report
        moved = sum(m["count"] for m in self.report.get("moved") or [])
        self.report["status"] = (f'Autofix ({self.provider}) on "{self.name}": {kept} performance(s) kept, {gone} removed'
                                 + (f", {moved} moved to related touchstones" if moved else "")
                                 + (f", linked {len(self.report.get('linked') or [])} related" if self.report.get("linked") else "")
                                 + (f", merged {len(merged)} duplicate(s)" if merged else "")
                                 + (f", {len(sugg)} suggestion(s)" if sugg else "")
                                 + (", ideal text updated" if (self.report.get("ideal") or {}).get("applied") else "")
                                 + (f', renamed "{self.report["naming"]["title"]}"' if (self.report.get("naming") or {}).get("title")
                                    and not self.report["naming"].get("keptTitle") else "") + ".")
        self.report["raw"] = "\n\n".join(self.raw)[:40000]
        self.report["duration_ms"] = round((time.perf_counter() - self.t0) * 1000)
        activity.emit("job", self.report["status"], duration_ms=self.report["duration_ms"],
                      report={k: v for k, v in self.report.items() if k != "raw"})
        return self.report


# ─── external (passthru) ────────────────────────────────────────────────────────

PRECHECK_ASK = """Quick check before a full clean-up. Is joke A the SAME joke as joke B (same premise leading to the same punchline — a fan would call them the same bit)? Related or overlapping material is NOT the same.
Reply with JSON only: {{"same": true, "reasoning": "One sentence."}}

JOKE A: {a}

JOKE B: {b}"""


def overlap_precheck(touchstone_id: str) -> dict | None:
    """Free check (no LLM) for a *possible* touchstone: a confirmed touchstone that already holds
    half of its bits, or that most of its bits strongly match into. → {other, shared, linked, n} or None."""
    grouped, _bits, ts, _edges = _load(touchstone_id)
    if not any(t["id"] == touchstone_id for t in grouped.get("possible") or []):
        return None
    mine = set(ts.get("bitIds") or [])
    if len(mine) < 2:
        return None
    with get_conn() as conn:
        strong = conn.execute(
            f"SELECT source_id, target_id FROM matches WHERE COALESCE(match_percentage, confidence * 100) >= 85 AND "
            f"(source_id IN ({','.join('?' * len(mine))}) OR target_id IN ({','.join('?' * len(mine))}))", [*mine, *mine]).fetchall()
    best = None
    for o in grouped.get("confirmed") or []:
        theirs = set(o.get("bitIds") or [])
        shared = len(mine & theirs)
        linked = {a if a in mine else b for a, b in strong if (a in mine and b in theirs) or (b in mine and a in theirs)}
        score = max(shared, len(linked | (mine & theirs)))
        if score / len(mine) >= 0.5 and (best is None or score > best["n"]):
            best = {"other": o, "shared": shared, "linked": len(linked), "n": score}
    return best


def _describe_joke(t: dict, bits: dict) -> str:
    c = t.get("center") or {}
    what = (f"premise: {c.get('premise')}; punchline: {c.get('punchline')}" if c.get("premise")
            else (t.get("idealText") or "")[:700] or " / ".join(((t.get("matchInfo") or {}).get("reasons") or [])[:2]))
    samples = " | ".join(f'"{bits[b]["title"]}": {(bits[b]["summary"] or bits[b]["fullText"])[:200]}'
                         for b in (t.get("bitIds") or [])[:3] if b in bits)
    return f'"{t.get("name")}" — {what}\nSample performances: {samples}'


async def _ask(provider, message, gemini_model, thinking_level, session, attempts: int = 3) -> tuple[str, object]:
    """Send one step; if the reply has no JSON (e.g. Gemini's "Sorry, something went wrong"), ask again."""
    text = ""
    for k in range(attempts):
        text = await llm_proxy.call(provider, "", message if k == 0 else
                                    "Your last reply didn't come through as JSON. Please answer the previous request again — JSON only.\n\n" + message,
                                    gemini_model=gemini_model, thinking_level=thinking_level, session=session)
        parsed = parse_json(text)
        if parsed is not None:
            return text, parsed
        activity.emit("external", f"{provider}: reply had no JSON (attempt {k + 1}/{attempts}) — asking again", level="warn", reply=text)
    return text, None


async def run_external(on_progress, touchstone_id: str, provider: str, gemini_model: str | None = None,
                       thinking_level: str | None = None, resume: bool = False) -> dict:
    session = f"autofix-{uuid.uuid4().hex[:10]}" if provider == "gemini" else None
    if resume:
        with get_conn() as conn:
            cp = (_find_ts(_read_touchstones(conn), touchstone_id) or (None, {}))[1].get("autofixResume") or {}
        from app.jobs.queue import job_manager
        other = job_manager.get_job(cp["jobId"]) if cp.get("jobId") else None
        if other and other["status"] in ("queued", "running") and other["id"] != (activity.current_job.get() or {}).get("id"):
            raise ServiceError("That Autofix is still running — no need to resume it.")
        run = AutofixRun.restore(touchstone_id)
        if run is None:
            raise ServiceError("Nothing to resume — the Autofix finished or was discarded.")
        run.report["steps"].append({"step": "resume", "status": f"resumed at {STEP_NAMES.get(run.step, run.step)} in a new chat", "ms": 0})
        activity.emit("step", f'Autofix "{run.name}": resuming at {STEP_NAMES.get(run.step, run.step)}')
        return await _drive(on_progress, run, provider, gemini_model, thinking_level, session)

    # 0. Pre-check (possible touchstones): mostly someone else's bits? One cheap question first.
    pre = overlap_precheck(touchstone_id)
    if pre:
        _g, bits, ts, _e = _load(touchstone_id)
        on_progress(0, 6, f'Autofix "{ts.get("name")}": overlaps "{pre["other"].get("name")}" ({pre["n"]} of {len(ts["bitIds"])} bits) — checking…')
        _t, parsed = await _ask(provider, PRECHECK_ASK.format(a=_describe_joke(ts, bits), b=_describe_joke(pre["other"], bits)),
                                gemini_model, thinking_level, session)
        same = isinstance(parsed, dict) and str(parsed.get("same")).lower() in ("true", "1", "yes")
        activity.emit("step", f'Pre-check "{ts.get("name")}" vs "{pre["other"].get("name")}": {"same joke" if same else "different"}',
                      reasoning=(parsed or {}).get("reasoning") if isinstance(parsed, dict) else None)
        if same:
            from app.services.llm_edits import merge_trusted
            r = merge_trusted(touchstone_id, pre["other"]["id"], provider)
            return {"task": "autofix", "provider": provider, "steps": [{"step": "precheck", "status": f'same joke as "{pre["other"].get("name")}" — merged', "ms": 0}],
                    "bits": [], "mergedInto": {"id": pre["other"]["id"], "name": pre["other"].get("name")}, "merged": [],
                    "status": f'Pre-check: "{ts.get("name")}" is the same joke as "{pre["other"].get("name")}" — merged into it '
                              f'({r.get("accepted", 0)} bit(s) joined) without a full Autofix.'}
        session = f"autofix-{uuid.uuid4().hex[:10]}" if provider == "gemini" else None  # a clean chat for the full run

    run = AutofixRun(touchstone_id, provider, continuing=(provider == "gemini"))
    run.save(gemini_model, thinking_level)
    if pre:
        run.report["steps"].append({"step": "precheck", "status": f'overlaps "{pre["other"].get("name")}" but is a different joke', "ms": 0})
    return await _drive(on_progress, run, provider, gemini_model, thinking_level, session)


async def _drive(on_progress, run: AutofixRun, provider, gemini_model, thinking_level, session) -> dict:
    """Run the remaining steps, saving a checkpoint after each so an interruption can resume."""
    order = ["center", "judge", "ideal", "prune", "overlap", "name"]
    while run.step != "done":
        n = order.index(run.step) + 1
        if run.step == "prune":
            on_progress(n, len(order), f'Autofix "{run.name}": pruning…')
            run.run_local_step()
        else:
            message = run.prompt()
            on_progress(n, len(order), f'Autofix "{run.name}": {STEP_NAMES[run.step]} — asking {provider}…')
            text, _parsed = await _ask(provider, message, gemini_model, thinking_level, session)
            on_progress(n, len(order), f'Autofix "{run.name}": {STEP_NAMES[run.step]} — applying…')
            run.apply(text)
            run.fresh = False
        if run.step != "done":
            try:
                run.save(gemini_model, thinking_level)
            except Exception:  # noqa: BLE001 — the touchstone may have been merged away
                pass
    return run.finish()


# ─── quick centers (premise / punchline only) ───────────────────────────────────

async def run_quick_centers(on_progress, touchstone_ids: list[str] | None, provider: str = "local",
                            gemini_model: str | None = None, thinking_level: str | None = None,
                            model: str | None = None) -> dict:
    """Just the CENTER step for touchstones that have no premise/punchline yet — nothing else
    changes (no judging, reasons, core marks or naming)."""
    with get_conn() as conn:
        g = _read_touchstones(conn)
    targets = [t for c in ("confirmed", "possible") for t in g.get(c) or []
               if (touchstone_ids is None or t["id"] in touchstone_ids)
               and not ((t.get("center") or {}).get("premise") or (t.get("center") or {}).get("punchline"))
               and len(t.get("bitIds") or []) >= 1]
    done = 0
    for k, t in enumerate(targets, start=1):
        on_progress(k - 1, len(targets), f'Premise for "{t.get("name")}" ({k} of {len(targets)}, {provider})…')
        try:
            run = AutofixRun.__new__(AutofixRun)  # light run: only the center step's prompt and parsing
            _g, bits, ts, _e = _load(t["id"])
            run.tid, run.name, run.provider = t["id"], t.get("name"), provider
            run.ids = [b["id"] for b in _performances(ts, bits)]
            run.core, run.elsewhere = set(ts.get("coreBitIds") or []), {}
            if provider == "local":
                fix = _corrector(ts)
                listing = "\n".join(f'BIT {n}: "{fix(bits[b]["title"])}" — {fix(bits[b]["summary"] or bits[b]["fullText"][:300])}'
                                    for n, b in enumerate(run.ids, start=1) if b in bits)
                res = await ollama_client.chat_structured(system=LOCAL_CENTER, user=f"{run._header(ts)}\n\n--- PERFORMANCES ---\n{listing}",
                                                          schema=CenterResult, model=model, num_predict=768)
                c = res.model_dump()
            else:
                msg = f"{INTRO}\n\n{CENTER_ASK}\n\n{run._header(ts)}\n\n--- PERFORMANCES ({len(run.ids)}) ---\n\n{run._performances_block(bits, ts)}"
                _text, c = await _ask(provider, msg, gemini_model, thinking_level, None)
                c = c.get("center") if isinstance(c, dict) and isinstance(c.get("center"), dict) else c
            if not isinstance(c, dict) or not (c.get("premise") or c.get("punchline")):
                continue
            anchors = [run.ids[n - 1] for n in (_num(a) for a in c.get("anchors") or []) if n and 1 <= n <= len(run.ids)]
            _write_ts(t["id"], lambda x, c=c, anchors=anchors: {**x, "center": {
                "premise": c.get("premise") or "", "punchline": c.get("punchline") or "", "anchors": anchors,
                "by": provider, "date": _now_iso(), "quick": True}})
            done += 1
        except Exception as exc:  # noqa: BLE001 — one failure doesn't stop the rest
            activity.emit("step", f'Premise for "{t.get("name")}" failed: {exc}', level="error")
    activity.emit("step", f"Quick premises: {done} of {len(targets)} written ({provider})")
    return {"written": done, "total": len(targets), "status": f"Wrote a premise & punchline for {done} of {len(targets)} touchstone(s) ({provider})."}


# ─── manual (copy & paste) ──────────────────────────────────────────────────────

def _manual_next(run: AutofixRun) -> dict:
    while run.step == "prune":
        run.run_local_step()
    if run.step == "done":
        RUNS.pop(run.id, None)
        return run.finish()
    return {"task": "autofix", "provider": "paste", "partial": True, "step": run.step, "stepName": STEP_NAMES[run.step],
            "steps": run.report["steps"], "text": run.prompt(), "layout": {"run": run.id, "step": run.step},
            "status": (f'{STEP_NAMES[run.report["steps"][-1]["step"]]} applied — ' if run.report["steps"] else "")
                      + f"next: {STEP_NAMES[run.step]}. Paste this prompt into the same chat."}


def manual_start(touchstone_id: str) -> dict:
    run = AutofixRun(touchstone_id, "paste", continuing=True)
    RUNS[run.id] = run
    return {"text": run.prompt(), "layout": {"run": run.id, "step": run.step}, "step": run.step, "stepName": STEP_NAMES[run.step]}


def manual_reply(layout: dict, text: str) -> dict:
    run = RUNS.get((layout or {}).get("run"))
    if not run:
        raise ServiceError("This copy & paste Autofix is no longer open (the server restarted?). Start it again.")
    run.apply(text)
    return _manual_next(run)


# ─── local ──────────────────────────────────────────────────────────────────────

async def run_local(on_progress, touchstone_id: str, model: str | None = None) -> dict:
    run = AutofixRun(touchstone_id, "local", local=True)
    _g, bits, ts, _e = run._fresh()
    fix = _corrector(ts)
    total = 5

    # 1. center (titles + summaries keep it within the local context)
    on_progress(1, total, f'Autofix "{run.name}": finding the center of the joke…')
    listing = "\n".join(f'BIT {n}{" [CORE]" if bid in run.core else ""}: "{fix(bits[bid]["title"])}" — '
                        f'{fix(bits[bid]["summary"] or bits[bid]["fullText"][:300])}'
                        for n, bid in enumerate(run.ids, start=1) if bid in bits)
    center = await ollama_client.chat_structured(system=LOCAL_CENTER, user=f"{run._header(ts)}\n\n--- PERFORMANCES ---\n{listing}",
                                                 schema=CenterResult, model=model, num_predict=1024)
    run.apply_parsed(center.model_dump())

    # 2. judge in batches; external verdicts already on the touchstone stand
    _g, bits, ts, _e = run._fresh()
    ext = {i["bitId"] for i in ts.get("instances") or [] if i.get("externalVerdict")}
    anchors = run.center["anchors"]
    anchor = bits[run.ids[anchors[0] - 1]]
    todo = [(n, bid) for n, bid in enumerate(run.ids, start=1) if n not in anchors and bid not in ext and bid in bits]
    verdicts: dict[int, BitVerdict] = {}
    for k in range(0, len(todo), 5):
        chunk = todo[k:k + 5]
        on_progress(2, total, f'Autofix "{run.name}": judging performances {k + 1}-{k + len(chunk)} of {len(todo)}…')
        body = "\n\n".join(f'BIT {n} (from "{bits[bid]["sourceFile"]}"):\nTitle: {fix(bits[bid]["title"])}\n'
                           f'{" ".join(fix(bits[bid]["fullText"] or bits[bid]["summary"]).split()[:450])}' for n, bid in chunk)
        try:
            res = await ollama_client.chat_structured(
                system=LOCAL_JUDGE, schema=BitVerdicts, model=model, num_predict=1536,
                user=(f'CENTER:\nPremise: {run.center["premise"]}\nPunchline: {run.center["punchline"]}\n\nANCHOR:\n'
                      f'{" ".join(fix(anchor["fullText"] or anchor["summary"]).split()[:450])}\n\n--- BITS ---\n{body}'))
        except Exception as exc:  # noqa: BLE001 — a failed batch leaves those bits as they were
            activity.emit("step", f"Autofix judge batch failed: {exc}", level="error")
            continue
        wanted = {n for n, _ in chunk}
        verdicts.update({v.bit: v for v in res.bits if v.bit in wanted})
    # The local judge is the weak stage (eval: ~57 % recall): it only removes what it calls
    # unrelated, or related with low confidence; borderline bits stay, graded damned.
    run.apply_parsed({"bits": [{"bit": n, "verdict": "same_bit", "confidence": 100, "reasoning": "Anchor — the center of the joke."} for n in anchors]
                      + [{"bit": n, "verdict": v.verdict, "confidence": v.confidence, "reasoning": v.reasoning,
                          "accepted": _clean_verdict(v.verdict) in KEEP
                          or (_clean_verdict(v.verdict) == "related" and (external_verdicts.pct(v.confidence) or 0) >= 50)}
                         for n, v in verdicts.items()]})
    run.report["unjudged"] = len(todo) - len(verdicts)

    # 3. ideal text from what stayed
    if run.step == "ideal":
        on_progress(3, total, f'Autofix "{run.name}": writing the ideal text…')
        t0 = time.perf_counter()
        try:
            s = await run_synthesize(lambda *a, **k: None, touchstone_id, model)
            run.report["ideal"] = {"applied": True, "status": s.get("status", "")}
            run._record(s.get("status", ""), t0)
        except Exception as exc:  # noqa: BLE001
            run.report["ideal"] = {"applied": False, "status": f"Synthesis failed: {exc}"}
            run._record(f"failed: {exc}", t0)
        run.step = "prune"

    # 4. prune
    if run.step == "prune":
        on_progress(4, total, f'Autofix "{run.name}": pruning…')
        run.run_local_step()

    # 5. overlap, with the cleaned-up joke
    if run.step == "overlap":
        _g, bits, ts, _e = run._fresh()
        mine = "\n".join(f'BIT {n}: "{bits[bid]["title"]}" — {(bits[bid]["summary"] or "")[:200]}'
                         for n, bid in enumerate(run.ids, start=1) if bid in set(ts.get("bitIds") or []) and bid in bits)
        out = []
        for j, oid in enumerate(run.others, start=1):
            other = _find_ts(_g, oid)
            if not other:
                continue
            on_progress(5, total, f'Autofix "{run.name}": comparing with "{other[1].get("name")}"…')
            try:
                ov = await ollama_client.chat_structured(
                    system=LOCAL_OVERLAP, schema=OverlapVerdict, model=model, num_predict=512,
                    user=(f'JOKE A: "{run.name}"\nPremise: {run.center["premise"]}\nPunchline: {run.center["punchline"]}\n'
                          f"A's bits:\n{mine[:3000]}\n\nJOKE B:\n{_describe_other(other[1], bits, 1, 0)}"))
            except Exception as exc:  # noqa: BLE001
                activity.emit("step", f"Autofix overlap check failed: {exc}", level="error")
                continue
            out.append({"touchstone": j, "verdict": ov.verdict, "bits": ov.bits, "reasoning": ov.reasoning})
        run.apply_parsed({"overlaps": out})

    # 6. name: title, keyword, theme tags
    if run.step == "name":
        on_progress(5, total, f'Autofix "{run.name}": naming…')
        _g, bits, ts, _e = run._fresh()
        titles = "\n".join(f'- "{bits[b]["title"]}"' for b in ts.get("bitIds") or [] if b in bits)
        try:
            nm = await ollama_client.chat_structured(
                system=INTRO, schema=NameResult, model=model, num_predict=256,
                user=(f'The joke: premise "{run.center["premise"]}" → punchline "{run.center["punchline"]}".\n'
                      f"Its performances are titled:\n{titles[:3000]}\n\n" + NAME_ASK.format(step=5, vocab=", ".join(run._vocab()))))
            run.apply_parsed(nm.model_dump())
        except Exception as exc:  # noqa: BLE001
            activity.emit("step", f"Autofix naming failed: {exc}", level="error")
            run.step = "done"
    return run.finish()
