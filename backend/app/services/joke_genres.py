"""Joke genres — the list a touchstone's premise/punchline is classified against.

Classification only runs when you ask for it (Analytics → Premises & Punchlines → Classify), never
during Autofix: the list may change. Each result records the list's version (a hash of the
list), so the table can flag touchstones classified against an older list.
"""

from __future__ import annotations

import hashlib
import re
import time
import uuid

from pydantic import BaseModel, Field

from app.db.connection import get_conn
from app.ml.llm import ollama_client
from app.services import activity, external_safety, genre_history, llm_proxy
from app.services.llm_edits import _read_touchstones, _write_ts
from app.services.touchstone_llm import _entries, _log_reply, _num, parse_json

GENRES_TEXT = """\
I. Structural_Mechanics (Focus: Joke construction and sequencing)

Garden_Path_Misdirect: Sets up a predictable logical premise, then subverts it with an unexpected final word or phrase.
Rule_of_Three: Lists two normal/expected items, followed by a third absurd or escalated item.
Callback: Explicitly references a premise, character, or phrase introduced earlier in the same text.
Brick_Joke: Introduces a seemingly irrelevant detail early on, which becomes the punchline or crucial context much later.
Tag_Stacking: Delivers multiple consecutive punchlines (toppers) building on a single successful premise.
Pull_Back_Reveal: Describes a bizarre scenario seriously, then reveals a mundane context at the end (or vice versa).
Literalism_Trap: Interprets a common idiom, metaphor, or polite phrase strictly literally.
Escalating_Hypothetical: Starts with a minor "what if" scenario and logically escalates it to an extreme or surreal conclusion.
False_Ending_Fakeout: Signals the end of a bit (e.g., "Anyway...", "Thank you"), then immediately adds a final punchline.
Paraprosdokian: A single sentence where the final clause forces a reinterpretation of the first clause.
Mutating_Running_Gag: A recurring premise that returns multiple times, evolving or adding new details with each iteration.
Groaner_Pun: Relies on deliberate, excruciating wordplay or puns where the groan is the intended reaction.

II. Observational_Premise (Focus: Subject matter and framing of reality)

Micro_Observational: Highlights a tiny, universal, unspoken human behavior or minor inconvenience.
Anthropological_Alienation: Describes a normal human ritual from the detached, confused perspective of an outsider/alien.
Historical_Anachronism: Applies modern slang, concepts, or grievances to historical or biblical events.
Topical_Riff: Directly references a recent news headline or current event for a quick punchline.
Cultural_Translation: Explains hyper-specific quirks of a specific family, region, or subculture to a general audience.
Consumer_Grievance: Expresses targeted frustration at mundane systems (e.g., self-checkout, airlines, corporate scripts).
Archetype_Caricature: Invents a detailed fictional character to embody a broader societal flaw or stereotype.
Lexical_Dissection: Analyzes why a specific word, phrase, or name is logically flawed or funny.
Generational_Divide: Contrasts the norms of an older generation with the anxieties/norms of a younger generation.
Mundane_as_Epic: Describes a low-stakes, everyday errand using the dramatic language of a high-stakes scenario.
Empathy_Bait_Switch: Builds sympathy for a character in a story, then reveals a detail that retroactively makes them unsympathetic.
Hyper_Specific_Nostalgia: References a highly niche, shared memory from a specific era to build audience camaraderie.

III. Persona_Delivery (Focus: Tone, attitude, and performative stance)

Weaponized_Self_Deprecation: The speaker actively insults their own appearance, intelligence, or life failures.
Deadpan_Non_Sequitur: Presents a surreal or absurd statement with a flat, emotionless, or bored tone indicator.
Righteous_Rant: Expresses disproportionate, high-energy anger or frustration over a minor issue.
Faux_Arrogant_Heel: The speaker adopts a delusional, narcissistic, or unearned superior persona.
Stoner_Epiphany: Frames a trivial or foolish thought as a profound, world-altering philosophical breakthrough.
Act_Out: Text indicates physical impersonation of a character, animal, or object (e.g., "[does voice]", "[mimics walking]").
Innocent_Psychopath_Juxtaposition: Delivers dark, violent, or taboo content using cheerful, childlike, or polite language.
Whispered_Confession: Text indicates a drop in volume or conspiratorial tone to admit a petty or shameful thought.
High_Status_Snob: Expresses articulate, aristocratic disdain for mundane things or lower-status targets.
Confused_Everyman: The speaker frames themselves as the only rational person reacting to an insane world.
False_Authority: Adopts an academic, expert, or pedantic tone to explain something completely incorrectly.
Strategic_Stumble: Feigns a loss of thought, memory lapse, or technical difficulty to lower guard before a punchline.

IV. Dark_Taboo (Focus: Boundary-pushing and discomfort management)

Gallows_Humor: Makes light of genuine personal grief, illness, trauma, or disaster.
Shock_Value: Violates a sacred social taboo primarily to elicit a nervous or visceral reaction.
Clapter_Gambit: A premise engineered to elicit righteous political/moral applause rather than a traditional laugh.
Devils_Advocate: Defends an objectively terrible or unpopular position using airtight, logical reasoning.
Blue_Comedy: Contains explicit, unapologetic anatomical or sexual vulgarity.
Awkward_Silence_Hold: States something uncomfortable and explicitly notes a pause, refusing to rescue the tension.
Wholesome_to_Tragic_Swerve: Begins with a heartwarming premise and abruptly ends it with a dark or tragic punchline.
Moral_Bankruptcy_Admission: Confesses to a petty, everyday sociopathic thought (e.g., hoping a stranger trips).
Sacred_Cow_Skewering: Directly attacks the hypocrisy of a universally beloved institution, celebrity, or belief.
Complicit_Audience_Trap: Structures a joke so that laughing requires the audience to admit to a shared taboo impulse.
Too_Far_Recovery: Pushes a joke to the edge of acceptability, acknowledges the room's discomfort, and pivots to make the discomfort the joke.
Taboo_Normalization: Discusses a deeply stigmatized topic with casual, mundane, matter-of-fact language.

V. Meta_Avant_Garde (Focus: Breaking the fourth wall and deconstruction)

Anti_Joke: Sets up a standard joke format but deliberately delivers a literal, unfunny, or anticlimactic conclusion.
Meta_Deconstruction: The speaker comments on the joke's structure, hackiness, or the audience's reaction while telling it.
Bomb_Recovery: Explicitly acknowledges a failed joke or silence, and makes the failure itself the new punchline.
Front_Row_Interrogation: Directly questions or mocks a specific audience member's job, relationship, or appearance.
Heckler_Execution: Directly addresses and dismantles an audience member who interrupted the performance.
Shaggy_Dog_Story: A long, overly detailed narrative that builds anticipation but ends in a deliberately pointless or anticlimactic thud.
Absurdist_World_Build: Operates entirely within a bizarre, self-contained dream logic that rejects real-world rules.
Prop_Visual_Aid: Text references the use of a physical object, slide, or instrument to deliver the punchline.
Fourth_Wall_Break: Riffs on the immediate physical environment (venue, acoustics, staff, other patrons).
Post_Ironic_Sincerity: Drops the comedic persona to deliver a moment of raw, unvarnished, serious truth.
Yes_And_Crowd_Work: Takes an audience member's unusual premise and collaboratively builds a surreal, improvised scenario with them.
Format_Breaker: Abruptly shifts the performance medium mid-set (e.g., breaking into song, staged interview, dramatic monologue).
"""

BATCH = 12
IDEAL_IN_BATCH = 2000   # bulk runs: ideal text per joke inside a batch
IDEAL_SINGLE = 12000    # a selection: one joke per message, with (practically) all of its ideal text

SYSTEM = """You classify the genre of jokes by the comedian Kai (she/her), using ONLY the genre list given (by id, e.g. "IV.5"). A joke can use more than one: give its 1-3 strongest genres, strongest first, each with a weight 0-1, and one short sentence why. Judge from the premise and punchline (the title and ideal text are context).
Respond with JSON only: {"touchstones": [{"n": 1, "genres": [{"id": "I.1", "weight": 0.7}, {"id": "IV.5", "weight": 0.3}], "why": "..."}]}"""


def catalog() -> list[dict]:
    """[{id, name, blurb, genres: [{id, name, description}]}] parsed from GENRES_TEXT, line by line:
    a section header is "IV. Name (Focus: blurb)" (or "IV. Name" with the blurb on the next line);
    every "Name: description" line after it is a genre. Underscores read as spaces."""
    cats: list[dict] = []
    pending_blurb = False
    for raw in GENRES_TEXT.splitlines():
        line = raw.strip()
        if not line:
            continue
        m = re.match(r"^([IVXL]+)\.\s+(.+?)\s*(?:\((?:Focus:\s*)?(.*)\))?$", line)
        if m and ":" not in line.split("(")[0]:
            cats.append({"id": m.group(1), "name": m.group(2).replace("_", " ").strip(), "blurb": (m.group(3) or "").strip(), "genres": []})
            pending_blurb = not m.group(3)
            continue
        if not cats:
            continue
        name, sep, desc = line.partition(": ")
        if not sep:
            if pending_blurb:
                cats[-1]["blurb"] = line
                pending_blurb = False
            continue
        pending_blurb = False
        cat = cats[-1]
        cat["genres"].append({"id": f"{cat['id']}.{len(cat['genres']) + 1}", "name": name.replace("_", " ").strip(),
                              "description": desc.strip()})
    return cats


def version() -> str:
    return hashlib.sha1(GENRES_TEXT.encode()).hexdigest()[:10]


def _by_id() -> dict[str, dict]:
    return {g["id"]: {**g, "category": c["name"]} for c in catalog() for g in c["genres"]}


def _list_block() -> str:
    out = []
    for c in catalog():
        out.append(f"{c['id']}. {c['name']} — {c['blurb']}")
        out += [f"  {g['id']} {g['name']}: {g['description']}" for g in c["genres"]]
    return "\n".join(out)


def _targets(touchstone_ids: list[str] | None, only_missing: bool) -> list[dict]:
    with get_conn() as conn:
        g = _read_touchstones(conn)
    cur = version()
    out = []
    for t in (t for c in ("confirmed", "possible") for t in g.get(c) or []):
        c = t.get("center") or {}
        if not (c.get("premise") or c.get("punchline")):
            continue
        if touchstone_ids is not None and t["id"] not in touchstone_ids:
            continue
        if only_missing and t.get("genres") and t.get("genresVersion") == cur:
            continue
        out.append(t)
    return out


def _joke_block(n: int, t: dict, ideal_limit: int = IDEAL_IN_BATCH) -> str:
    c = t.get("center") or {}
    ideal = (t.get("idealText") or "").strip().replace("\n", " ")
    return (f'TOUCHSTONE {n}: "{t.get("name")}"\nPremise: {c.get("premise", "")}\nPunchline: {c.get("punchline", "")}'
            + (f"\nIdeal text (the full joke): {ideal[:ideal_limit]}" if ideal else ""))


def _parse_genres(e: dict, known: dict) -> list[dict]:
    genres = []
    for gx in e.get("genres") or []:
        gid = (gx.get("id") if isinstance(gx, dict) else str(gx)).strip().rstrip(".")
        if gid not in known:
            continue
        w = gx.get("weight") if isinstance(gx, dict) else None
        genres.append({"id": gid, "name": known[gid]["name"], "category": known[gid]["category"],
                       "weight": float(w) if isinstance(w, (int, float)) else None})
    return genres[:3]


def _apply(batch: list[dict], parsed, by: str, run_id: str | None = None, model: str | None = None) -> int:
    known = _by_id()
    recorded: dict[str, dict] = {}
    cur = version()
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    done = 0
    for e in _entries(parsed, "touchstones", "results", "jokes"):
        if not isinstance(e, dict):
            continue
        n = _num(e.get("n") or e.get("touchstone") or e.get("id"))
        if not n or not 1 <= n <= len(batch):
            continue
        genres = _parse_genres(e, known)
        if not genres:
            continue
        why = e.get("why") or e.get("reasoning") or ""
        fields = {"genres": genres, "genresWhy": why, "genresBy": by, "genresAt": now, "genresVersion": cur}
        if _write_ts(batch[n - 1]["id"], lambda t, fields=fields: {**t, **fields}) is not None:
            recorded[batch[n - 1]["id"]] = fields
            done += 1
    if recorded:
        with get_conn() as conn:
            genre_history.record(conn, "touchstone", recorded, run_id, model)
    return done


class _Genre(BaseModel):
    id: str
    weight: float = 0.5


class _Item(BaseModel):
    n: int
    genres: list[_Genre] = Field(default_factory=list)
    why: str = ""


class _Reply(BaseModel):
    touchstones: list[_Item] = Field(default_factory=list)


async def run_classify(on_progress, touchstone_ids: list[str] | None = None, only_missing: bool = True,
                       provider: str = "local", gemini_model: str | None = None, thinking_level: str | None = None,
                       model: str | None = None) -> dict:
    run_id, model_label = genre_history.start_run(provider, model, gemini_model, thinking_level)
    targets = _targets(touchstone_ids, only_missing)
    if not targets:
        return {"classified": 0, "status": "Nothing to classify — every touchstone with a premise/punchline is up to date."}
    local = provider == "local"
    targets, held = external_safety.split_sendable(targets, provider, lambda t: "\n".join(
        [t.get("name") or "", (t.get("center") or {}).get("premise") or "", (t.get("center") or {}).get("punchline") or "", t.get("idealText") or ""]))
    refused: list[list[dict]] = []  # parts the provider would not answer
    # A selection is classified one touchstone per message, with its whole ideal text — the joke
    # itself matters most for the genre. Bulk runs batch several to keep the number of calls down.
    single = touchstone_ids is not None
    batch_size = 1 if single else (5 if local else BATCH)
    ideal_limit = IDEAL_SINGLE if single else IDEAL_IN_BATCH
    session = None if local else f"genres-{uuid.uuid4().hex[:8]}"
    done = 0
    batches = [targets[i:i + batch_size] for i in range(0, len(targets), batch_size)]
    for k, batch in enumerate(batches, start=1):
        on_progress(k - 1, len(batches), (f'Classifying genres: "{batch[0].get("name")}" ({k} of {len(batches)}, {provider})…' if single
                                          else f"Classifying genres: batch {k} of {len(batches)} ({provider})…"))
        try:
            if local:
                jokes = "\n\n".join(_joke_block(n, t, ideal_limit) for n, t in enumerate(batch, start=1))
                res = await ollama_client.chat_structured(system=SYSTEM, schema=_Reply, model=model, num_predict=2048,
                                                          user=f"GENRES:\n{_list_block()}\n\n--- JOKES ---\n{jokes}")
                answered = [(batch, res.model_dump())]
            else:
                # Gemini keeps the chat: the genre list goes in the first message only
                async def ask(sub, full, k=k):
                    jokes = "\n\n".join(_joke_block(n, t, ideal_limit) for n, t in enumerate(sub, start=1))
                    first = full or k == 1 or provider != "gemini"
                    msg = ((f"{SYSTEM}\n\nGENRES:\n{_list_block()}\n\n" if first else
                            "Same task, same genre list, same JSON format — the next jokes:\n\n") + f"--- JOKES ---\n{jokes}")
                    text = await llm_proxy.call(provider, "", msg, gemini_model=gemini_model, thinking_level=thinking_level, session=session)
                    _log_reply("-", "genres", provider, text)
                    return text
                replies = await external_safety.ask_splitting(batch, ask, refused.append)
                answered = [(sub, parse_json(text)) for sub, text in replies]
        except Exception as exc:  # noqa: BLE001 — a failed batch is skipped; the rest go on
            activity.emit("step", f"Genre batch {k} failed: {exc}", level="error")
            continue
        for sub, parsed in answered:
            if parsed is not None:
                done += _apply(sub, parsed, "local" if local else provider, run_id, model_label)
    n_refused = sum(len(p) for p in refused)
    activity.emit("step", f"Genres: classified {done} of {len(targets)} touchstone(s) ({provider})")
    return {"classified": done, "total": len(targets), "version": version(),
            "status": f"Classified {done} of {len(targets)} touchstone(s) by genre ({provider})." + _held_note(provider, held, n_refused, refused)}


def _held_note(provider: str, held: list, n_refused: int, parts: list) -> str:
    from app.services.note_kinds import _refused_note
    return (f" {len(held)} not sent to {provider} (explicit words)." if held else "") + _refused_note(provider, n_refused, parts)


def describe() -> dict:
    return {"version": version(), "categories": catalog()}


# ─── notes ──────────────────────────────────────────────────────────────────────
# The same genre list, run on notes (a subset you pick on the Notes tab). Notes of kind "null"
# (not about comedy) are skipped. Results go on the note: genres, genresWhy, genresBy, genresVersion.

NOTES_SYSTEM = SYSTEM.replace("the genre of jokes by", "the genre of the joke notes of").replace(
    "Judge from the premise and punchline (the title and ideal text are context).",
    "Each note is a joke idea at some stage (a premise, a one-liner, a worked-out bit…): judge what kind of joke it is or is becoming.").replace(
    '{"touchstones": [{"n": 1,', '{"notes": [{"n": 1,')
NOTE_TEXT = 3000
NOTE_BATCH_CHARS = {"local": 6000, "external": 20000}


def _note_targets(note_ids: list[str] | None, only_missing: bool) -> list[dict]:
    from app.services.vault_model import _read_simple
    with get_conn() as conn:
        ids = [r[0] for r in conn.execute("SELECT id FROM notes")]
        notes = _read_simple(conn, "notes", ids)
    cur = version()
    wanted = set(note_ids) if note_ids is not None else None
    return [n for n in notes
            if (n.get("text") or "").strip() and n.get("kind") != "null"
            and (wanted is None or n["id"] in wanted)
            and not (only_missing and n.get("genres") and n.get("genresVersion") == cur)]


def _note_block(i: int, n: dict) -> str:
    text = (n.get("text") or "").strip()
    kind = f" ({n['kind']})" if n.get("kind") else ""
    return f"NOTE {i}{kind}:\n{text[:NOTE_TEXT]}" + (" […cut]" if len(text) > NOTE_TEXT else "")


def _apply_notes(batch: list[dict], parsed, by: str, run_id: str | None = None, model: str | None = None) -> int:
    from app.services import vault_events
    from app.services.vault_model import (
        ChangeLog,
        _read_simple,
        _record_changes,
        _upsert_simple,
    )
    known, cur = _by_id(), version()
    now = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    results = {}
    for e in _entries(parsed, "notes", "results", "jokes", "touchstones"):
        if not isinstance(e, dict):
            continue
        n = _num(e.get("n") or e.get("note") or e.get("id"))
        genres = _parse_genres(e, known) if n and 1 <= n <= len(batch) else []
        if genres:
            results[batch[n - 1]["id"]] = {"genres": genres, "genresWhy": e.get("why") or e.get("reasoning") or "",
                                           "genresBy": by, "genresAt": now, "genresVersion": cur}
    if not results:
        return 0
    stamp = int(time.time() * 1000)
    change = ChangeLog()
    with get_conn() as conn:
        for note in _read_simple(conn, "notes", list(results)):
            _upsert_simple(conn, "notes", {**note, **results[note["id"]]}, stamp, change)
        genre_history.record(conn, "note", results, run_id, model)
        revision = _record_changes(conn, change, stamp)
        conn.commit()
    if len(change):
        vault_events.publish({"revision": revision})
    return len(results)


async def run_classify_notes(on_progress, note_ids: list[str] | None = None, only_missing: bool = True,
                             provider: str = "local", gemini_model: str | None = None, thinking_level: str | None = None,
                             model: str | None = None) -> dict:
    run_id, model_label = genre_history.start_run(provider, model, gemini_model, thinking_level)
    targets = _note_targets(note_ids, only_missing)
    if not targets:
        return {"classified": 0, "status": "Nothing to classify — those notes are done (or not comedy)."}
    local = provider == "local"
    targets, held = external_safety.split_sendable(targets, provider, lambda n: n.get("text") or "")
    refused: list[list[dict]] = []  # parts the provider would not answer
    budget = NOTE_BATCH_CHARS["local" if local else "external"]
    batches, cur_b, size = [], [], 0
    for n in targets:  # batch by size: a long bit travels with fewer companions, never cut short
        ln = min(len(n.get("text") or ""), NOTE_TEXT) + 200  # text + room for its answer; by length only
        if cur_b and size + ln > budget:
            batches.append(cur_b)
            cur_b, size = [], 0
        cur_b.append(n)
        size += ln
    if cur_b:
        batches.append(cur_b)
    session = None if local else f"notegenres-{uuid.uuid4().hex[:8]}"
    done = 0
    for k, batch in enumerate(batches, start=1):
        on_progress(k - 1, len(batches), f"Classifying note genres: batch {k} of {len(batches)} ({provider})…")
        try:
            if local:
                block = "\n\n".join(_note_block(i, n) for i, n in enumerate(batch, start=1))
                res = await ollama_client.chat_structured(system=NOTES_SYSTEM, schema=_NoteReply, model=model, num_predict=4096,
                                                          user=f"GENRES:\n{_list_block()}\n\n--- NOTES ---\n{block}")
                answered = [(batch, res.model_dump())]
            else:
                async def ask(sub, full, k=k):
                    block = "\n\n".join(_note_block(i, n) for i, n in enumerate(sub, start=1))
                    first = full or k == 1 or provider != "gemini"
                    msg = ((f"{NOTES_SYSTEM}\n\nGENRES:\n{_list_block()}\n\n" if first else
                            "Same task, same genre list, same JSON format — the next notes:\n\n") + f"--- NOTES ---\n{block}")
                    text = await llm_proxy.call(provider, "", msg, gemini_model=gemini_model, thinking_level=thinking_level, session=session)
                    _log_reply("-", "note-genres", provider, text)
                    return text
                replies = await external_safety.ask_splitting(batch, ask, refused.append)
                answered = [(sub, parse_json(text)) for sub, text in replies]
        except Exception as exc:  # noqa: BLE001 — a failed batch is skipped; the rest go on
            activity.emit("step", f"Note genre batch {k} failed: {exc}", level="error")
            continue
        for sub, parsed in answered:
            if parsed is not None:
                done += _apply_notes(sub, parsed, "local" if local else provider, run_id, model_label)
    n_refused = sum(len(p) for p in refused)
    activity.emit("step", f"Note genres: classified {done} of {len(targets)} note(s) ({provider})")
    return {"classified": done, "total": len(targets), "version": version(),
            "status": f"Classified {done} of {len(targets)} note(s) by genre ({provider})." + _held_note(provider, held, n_refused, refused)}


class _NoteReply(BaseModel):
    notes: list[_Item] = Field(default_factory=list)
