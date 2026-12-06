"""LLM edits to bits and touchstones as jobs (services/llm_edits.py). Results reach every tab
through the vault change feed; progress on /jobs/{id}/events."""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.jobs.queue import job_manager
from app.services import (
    autofix,
    external_verdicts,
    joke_genres,
    llm_edits,
    note_kinds,
    notes_match,
    reapply,
    touchstone_llm,
)
from app.services.errors import BadRequest
from app.services.reason_refresh import reason_refresher

router = APIRouter(tags=["edits"])


class BitMetadataRequest(BaseModel):
    bit_ids: list[str]
    model: str | None = None
    mode: str = "baptize"  # baptize | split_baptize | join_baptize | retag | phantom
    then_match: bool = False  # live-match the bits afterwards
    delay_s: float = 0  # e.g. 60 after a split, so unwanted pieces can be deleted first


@router.post("/bits/metadata")
async def bit_metadata(req: BitMetadataRequest) -> dict:
    if req.mode not in llm_edits.BAPTIZE_MODES:
        raise BadRequest(f"unknown mode {req.mode}")
    if not req.bit_ids:
        raise BadRequest("no bits given")

    async def _run(on_progress):
        return await llm_edits.run_bit_metadata(on_progress, req.bit_ids, req.model, req.mode, req.then_match,
                                                min(req.delay_s, 600))
    return job_manager.submit("bit_metadata", req.model_dump(), _run)


class ModelRequest(BaseModel):
    model: str | None = None


@router.post("/bits/{bit_id}/reparse-tags")
async def reparse_tags(bit_id: str, req: ModelRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_reparse_tags(on_progress, bit_id, req.model)
    return job_manager.submit("reparse_tags", {"bit_id": bit_id, **req.model_dump()}, _run)


@router.post("/touchstones/{touchstone_id}/refresh-reasons")
async def refresh_reasons(touchstone_id: str, req: ModelRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_refresh_reasons(on_progress, touchstone_id, req.model)
    return job_manager.submit("refresh_reasons", {"touchstone_id": touchstone_id, **req.model_dump()}, _run)


class ConsiderReasonsRequest(BaseModel):
    touchstone_ids: list[str]
    model: str | None = None


@router.post("/touchstones/reasons/consider")
def consider_reasons(req: ConsiderReasonsRequest) -> dict:
    """After a bit was added by hand: refresh the touchstones' reasons if they qualify (no reasons
    yet, or ≥ 25 % growth; 2-minute cooldown). Returns the refresh job id, or null."""
    return {"job": reason_refresher.consider_ids(job_manager, req.touchstone_ids, req.model)}


@router.post("/transcripts/{transcript_id}/reapply-touchstones")
def reapply_touchstones(transcript_id: str) -> dict:
    """After a re-transcription: put the recorded touchstone links back on the matching new bits."""
    return reapply.reapply(transcript_id)


class QuickCentersRequest(BaseModel):
    touchstone_ids: list[str] | None = None  # omitted = every touchstone without a premise/punchline
    provider: str = "local"
    gemini_model: str | None = None
    thinking_level: str | None = None
    model: str | None = None


@router.post("/touchstones/centers/generate")
async def generate_centers(req: QuickCentersRequest) -> dict:
    """Premise & punchline only (Autofix's center step) for touchstones that have none."""
    async def _run(on_progress):
        return await autofix.run_quick_centers(on_progress, req.touchstone_ids, req.provider, req.gemini_model,
                                               req.thinking_level, req.model)
    return job_manager.submit("quick_centers", req.model_dump(), _run)


@router.delete("/touchstones/{touchstone_id}/autofix/checkpoint")
def discard_autofix_checkpoint(touchstone_id: str) -> dict:
    """Forget an interrupted Autofix (what it already applied stays)."""
    llm_edits._write_ts(touchstone_id, lambda t: {**t, "autofixResume": None})
    return {"discarded": True}


@router.get("/genres/history")
def genres_history() -> dict:
    """Every genre classification recorded (notes and touchstones, every provider), oldest first."""
    from app.db.connection import get_conn
    from app.services import genre_history
    with get_conn() as conn:
        return genre_history.history(conn)


@router.get("/genres")
def genres() -> dict:
    """The joke-genre list ({version, categories: [{id, name, blurb, genres: [{id, name, description}]}]})."""
    return joke_genres.describe()


class ClassifyGenresRequest(BaseModel):
    touchstone_ids: list[str] | None = None  # omitted = every touchstone with a premise/punchline
    only_missing: bool = True  # skip ones already classified against the current list
    provider: str = "local"  # local | gemini | claude | ollama-high
    gemini_model: str | None = None
    thinking_level: str | None = None
    model: str | None = None  # local model


@router.post("/touchstones/genres/classify")
async def classify_genres(req: ClassifyGenresRequest) -> dict:
    """Classify each touchstone's premise/punchline against the genre list. Manual only."""
    async def _run(on_progress):
        return await joke_genres.run_classify(on_progress, req.touchstone_ids, req.only_missing, req.provider,
                                              req.gemini_model, req.thinking_level, req.model)
    return job_manager.submit("classify_genres", req.model_dump(), _run)


class ClassifyNotesRequest(BaseModel):
    note_ids: list[str] | None = None  # omitted = every note
    only_missing: bool = True
    provider: str = "local"
    gemini_model: str | None = None
    thinking_level: str | None = None
    model: str | None = None


@router.post("/notes/kinds/classify")
async def classify_note_kinds(req: ClassifyNotesRequest) -> dict:
    """Sort notes into Fragment / Premise / One-Liner / Bit / List / null (not comedy)."""
    async def _run(on_progress):
        return await note_kinds.run_classify(on_progress, req.note_ids, req.only_missing, req.provider,
                                             req.gemini_model, req.thinking_level, req.model)
    return job_manager.submit("classify_note_kinds", {**req.model_dump(), "note_ids": len(req.note_ids or [])}, _run)


@router.post("/notes/genres/classify")
async def classify_note_genres(req: ClassifyNotesRequest) -> dict:
    """Joke genres for notes (skips notes of kind null)."""
    async def _run(on_progress):
        return await joke_genres.run_classify_notes(on_progress, req.note_ids, req.only_missing, req.provider,
                                                    req.gemini_model, req.thinking_level, req.model)
    return job_manager.submit("classify_note_genres", {**req.model_dump(), "note_ids": len(req.note_ids or [])}, _run)


class MatchNotesRequest(BaseModel):
    note_ids: list[str] | None = None  # omitted = every note not linked yet
    threshold: float = 0.65


@router.post("/notes/match")
async def match_notes(req: MatchNotesRequest) -> dict:
    """Link notes to touchstones by embedding similarity (each note embedded once, then cached)."""
    async def _run(on_progress):
        return await notes_match.run_match(on_progress, req.note_ids, req.threshold)
    return job_manager.submit("match_notes", req.model_dump(), _run)


class ExternalVerdictRequest(BaseModel):
    kind: str  # commune | verify ("why matched")
    provider: str = "external"
    results: list[dict] | None = None  # commune: [{bitId, userScore, generatedScore, score?, reasoning}]
    candidates: list[dict] | None = None  # verify: [{bitId, accepted, relationship, confidence}]
    reasons: list[str] | None = None  # verify: group reasoning


@router.post("/touchstones/{touchstone_id}/external-verdict")
def external_verdict(touchstone_id: str, req: ExternalVerdictRequest) -> dict:
    """Apply an external LLM's Commune / Why Matched reply as ground truth: grades, confidences,
    removals and reasons (services/external_verdicts.py)."""
    r = external_verdicts.apply(touchstone_id, req.kind, req.provider, req.model_dump(exclude={"kind", "provider"}))
    r.pop("touchstone", None)
    return r


# ── Careful evaluation: autofix (local) and external tasks (passthru / copy-paste) ──

@router.post("/touchstones/{touchstone_id}/autofix")
async def autofix_local(touchstone_id: str, req: ModelRequest) -> dict:
    """Local model: center → judge every performance → overlap check → ideal text → prune."""
    async def _run(on_progress):
        return await autofix.run_local(on_progress, touchstone_id, req.model)
    return job_manager.submit("autofix", {"touchstone_id": touchstone_id, "engine": "local", **req.model_dump()}, _run)


def _task(task: str) -> str:
    if task not in (*touchstone_llm.TASKS, "autofix"):
        raise BadRequest(f"unknown task {task!r} (one of {', '.join(touchstone_llm.TASKS)}, autofix)")
    return task


@router.get("/touchstones/{touchstone_id}/external/{task}/prompt")
def external_prompt(touchstone_id: str, task: str) -> dict:
    """The prompt for copy-paste use; send the `layout` back with the pasted reply. Autofix is a
    conversation: this returns its first step, and each pasted reply returns the next one."""
    if _task(task) == "autofix":
        return autofix.manual_start(touchstone_id)
    p = touchstone_llm.build_prompt(task, touchstone_id)
    return {**p, "text": f"{p['system']}\n\n---\n\n{p['user']}"}


class ExternalRequest(BaseModel):
    provider: str  # gemini | claude | ollama-high
    gemini_model: str | None = None
    thinking_level: str | None = None
    resume: bool = False  # autofix: continue an interrupted run from its last checkpoint


@router.post("/touchstones/{touchstone_id}/external/{task}")
async def external_task(touchstone_id: str, task: str, req: ExternalRequest) -> dict:
    """Send the task to an external LLM, apply its reply as ground truth; the job result is a report."""
    _task(task)

    async def _run(on_progress):
        if task == "autofix":
            return await autofix.run_external(on_progress, touchstone_id, req.provider, req.gemini_model, req.thinking_level,
                                              resume=req.resume)
        return await touchstone_llm.run_external(on_progress, task, touchstone_id, req.provider, req.gemini_model, req.thinking_level)
    return job_manager.submit(f"external_{task}", {"touchstone_id": touchstone_id, **req.model_dump()}, _run)


class PastedReply(BaseModel):
    text: str
    layout: dict


@router.post("/touchstones/{touchstone_id}/external/{task}/reply")
def external_reply(touchstone_id: str, task: str, req: PastedReply) -> dict:
    """A reply pasted from an external LLM, for a prompt from …/prompt."""
    if _task(task) == "autofix":
        return autofix.manual_reply(req.layout, req.text)
    return touchstone_llm.apply_pasted(task, touchstone_id, req.text, req.layout)


class ThemeTagsRequest(BaseModel):
    model: str | None = None
    touchstone_ids: list[str] | None = None  # omitted = every untagged confirmed/possible touchstone


@router.post("/touchstones/theme-tags")
async def theme_tags(req: ThemeTagsRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_theme_tags(on_progress, req.touchstone_ids, req.model)
    return job_manager.submit("theme_tags", req.model_dump(), _run)


@router.post("/touchstones/modernize-titles")
async def modernize_titles(req: ModelRequest) -> dict:
    async def _run(on_progress):
        return await llm_edits.run_modernize_titles(on_progress, req.model)
    return job_manager.submit("modernize_titles", req.model_dump(), _run)


class MergeRequest(BaseModel):
    source_id: str
    target_id: str
    model: str | None = None
    trusted: bool = False  # skip the local check (an external LLM already said "same joke")
    by: str | None = None


@router.post("/touchstones/merge")
async def merge(req: MergeRequest) -> dict:
    if req.source_id == req.target_id:
        raise BadRequest("source and target are the same touchstone")

    async def _run(on_progress):
        if req.trusted:  # an external LLM already called them the same joke
            return llm_edits.merge_trusted(req.source_id, req.target_id, req.by or "external")
        return await llm_edits.run_merge(on_progress, req.source_id, req.target_id, req.model)
    return job_manager.submit("merge_touchstones", req.model_dump(), _run)


# ─── text-based maintenance (instant commands, no LLM) ───────────────────────────

class PruneRequest(BaseModel):
    touchstone_id: str | None = None  # omitted = every touchstone


@router.post("/maintenance/prune")
def prune(req: PruneRequest) -> dict:
    """Cap internal match scores by text overlap and prune bits the text doesn't support."""
    from app.services import maintenance
    return maintenance.prune(req.touchstone_id)


class RecalcRequest(BaseModel):
    bit_id: str | None = None  # omitted = every match


@router.post("/maintenance/recalc")
def recalc(req: RecalcRequest) -> dict:
    """Cap match scores by text overlap and rebuild touchstone match info."""
    from app.services import maintenance
    return maintenance.recalc(req.bit_id)
