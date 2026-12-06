# Backend ownership of the vault — target architecture & migration plan

Status: **done** — P0–P5 (Dec 2026). Remaining browser-side computation is listed under P4. Supersedes the "browser computes, server mirrors" model
introduced in `99e5cc2`.

## Where we are

| Concern | Today |
| --- | --- |
| Source of truth | `metadata.ui_vault_snapshot` — one JSON blob (≈9.5 MB) the browser re-sends whole on every save (`POST /state/sync`) |
| Relational tables | A *derived mirror* of the blob (`bits`, `touchstones`, `touchstone_bits`, `matches`), kept exact for the server engine (search, hybrid retrieval, Leiden, calibrator) |
| Mutations | ~110 browser handlers in `src/features/*/use*.js` edit the reducer, then `saveVaultState(...)` the whole collection |
| LLM work | Parsing is server-side. Hunt judging, communion, auto-naming, tag merge, match revalidation and bit ops run in the browser (LLM calls proxied through the backend, serialized by a browser-side queue) |
| Offline/cache | IndexedDB copy of the vault + per-collection "unsynced keys" |
| Safety net | `vault_snapshot_history` (blob versions on shrink / hourly) |

Problems this leaves: whole-vault writes (6–9 MB per save, last-writer-wins between tabs),
business rules split across two languages, browser-held LLM jobs that die with the tab,
two GPU queues (browser + server `_gpu_lock`), and referential integrity only by convention
(94 dangling matches / 299 memberships had accumulated).

## Target

```
React views ── hooks ── vaultStore (normalized cache of server state)
                           │  ▲
            commands (REST)│  │ patches + change feed (SSE)
                           ▼  │
FastAPI ── services (domain rules) ── SQLite (relational, FKs) ── jobs (LLM work, one GPU queue)
```

1. **SQLite relational tables are the only source of truth.** The snapshot blob is retired.
   Foreign keys make dangling references impossible.
2. **Every mutation is a server command.** CRUD on resources plus domain commands
   (`bits/{id}/split`, `touchstones/merge`, `touchstones/{id}/confirm`, …). The browser never
   writes collections.
3. **Commands return a patch envelope** — `{revision, upserted: {bits: [...], ...}, deleted: {matches: [ids], ...}}`
   — so the client cache updates without refetching.
4. **Change feed.** Each write transaction bumps `vault_revision` and records
   `(revision, entity, id, op)` in a `changes` table. `GET /api/v2/vault?since=<rev>`
   returns deltas; `GET /api/v2/events` (SSE) pushes revision bumps and job progress, so
   multiple tabs/browsers stay consistent.
5. **All LLM work is a server job** (`jobs` table + existing `JobManager` SSE): parse, hunt,
   communion, naming, tag merge, revalidation, synthesis. Jobs write their results to the DB
   (emitting changes); the browser only starts and watches them. Survives tab closes;
   one GPU queue (`_gpu_lock`) for everything.
6. **Read model.** `GET /api/v2/vault` returns the client shape the UI already uses
   (`topics`, `touchstones.{confirmed,possible,rejected}` with `instances`, …), computed from
   tables. Derived touchstone fields (`frequency`, `sourceCount`, `crossTranscript`,
   `firstAppearance`, `commonWords`) are computed here, not stored.
7. **Frontend:** domain data moves out of the reducer into a normalized `vaultStore`
   (hydrate from `/vault`, apply patches/deltas). The reducer keeps UI state only
   (selection, filters, progress). IndexedDB becomes an optional read cache; writes are
   online-only (the backend is local — when it's down the UI shows a banner instead of
   accumulating divergent local edits).
8. **Backups:** SQLite online-backup API snapshots of the DB file (before migrations, hourly,
   keep N) replace blob history.

## Field mapping (client → tables)

Measured against the live vault (Dec 4). Unlisted fields already have columns.

| Entity | Client fields without a column | Plan |
| --- | --- | --- |
| bits | `noteSource`, `noteDate`, `noteGeneration`, `noteCategory` (5 bits promoted from notes) | `extra_json` |
| matches | `_priorMatchPercentage`, `_priorRelationship`, `_textOverlap` (revalidation audit) | `extra_json` |
| notes | `importedAt`, `syncHash`, `matchedTouchstoneId`, `matchScore`, `noteCategory`, `hearted` | columns for `matched_touchstone_id`, `hearted`, `sync_hash`; rest `extra_json` |
| sets | `timestamp` | use `updated_at` |
| touchstones | `bitIds`, `instances`, `coreBitIds` | rows in `touchstone_bits` (`relationship`, `confidence`, `match_percentage`, `instance_number`, `is_core`, `communion_*`, per-instance extras → `extra_json`) |
| | `removedBitIds` | `touchstone_removed_bits` |
| | `relatedTouchstoneIds` | `related_ids_json` |
| | `frequency`, `sourceCount`, `crossTranscript`, `firstAppearance`, `commonWords` | `extra_json` for now; computed in the read model once touchstone logic moves server-side (P3) |
| | `highEndVerifyResults`, `lastNamedBitCount`, `manual`, `bitTags` | `extra_json` |
| vault side data | `noteListMeta`, `removedJournals`, `_unlinkedPairs` | `metadata` rows `vault:<key>` (small JSON); promote to tables when they get commands (P2) |
| | `universalCorrections` | full objects in `metadata` `vault:universalCorrections` (order + flags); from/to mirrored to `universal_corrections` for transcription |

Rule for the import: **lossless** — anything not mapped to a column lands in the row's
`extra_json` and comes back out of the read model, so `read_model(import(snapshot)) == snapshot`
(modulo derived fields and dangling references) is a testable invariant.

## Migration (strangler — every step ships with the app working)

**P0 — Lossless relational model. ✅ Done.** `app/services/vault_model.py`:
`import_vault()` (client shape → tables, exact per collection, FK-safe) and `read_vault()`
(tables → client shape). Touchstone memberships keep, per bit, which of
`bitIds`/`instances`/`coreBitIds` it appears in and its position, so all three lists rebuild
exactly (the live data has 5 touchstones where they disagree). `tests/test_vault_model.py`
proves `read_vault(import_vault(live)) == live` (2.5 s import / 0.16 s read for ~10k rows).
`/state/sync` and snapshot restore write through `import_vault`; the blob is still stored
as the fallback until P1.

**P1 — Serve from tables. ✅ Done.** One-time startup migration moved the blob into the
tables (backup first; verified identical; blob kept as `legacy:ui_vault_snapshot` until P4).
`/state/load` serves `read_vault()` + `revision`. Imports skip unchanged rows (an unchanged
full sync went from ~5 s to <0.5 s) and log real changes per revision in `vault_changes`:
`GET /vault/changes?since=`, SSE `GET /vault/events`. Whole-DB backups (online-backup API:
before sharp shrinks, hourly, manual; `/state/backups`, restore) replaced blob history.
Frontend: `useVaultLiveSync` merges other writers' changes live (except into collections
with local unsaved/unacknowledged edits); autosave sends only collections that changed, and
`saveVaultState` no longer touches collections it isn't given. Remaining P1-era limit:
writes are still whole collections, so two writers editing *the same collection* at once
is last-writer-wins until P2's per-entity commands.

**P2 — Commands, one collection at a time** (simplest first): sets → notes (+ list meta,
removed journals) → corrections → transcripts (rename/delete/registry sync) → bits
(edit/split/join/boundary/delete) → touchstones (confirm/reject/rename/merge/membership/
relate/ideal text). As each collection moves, its `saveVaultState` paths are deleted and
`/state/sync` stops accepting it. Frontend `vaultStore` + patch application land with the
first collection.

*P2 progress:*
- ✅ **sets**, **notes** (+ `noteListMeta`, `removedJournals`): per-entity commands —
  `PUT/DELETE /api/v2/vault/{entity}/{id}`, `POST …/{entity}/batch`, `PUT /vault/meta/{key}`
  (`routes/vault_commands.py`, `vault_model.apply_commands`); serialized per entity id
  (`api/vault.js`), live updates skip ids with commands in flight.
- ✅ **transcripts, bits, matches, touchstones, corrections, unlinked pairs**: entity-level
  writes via `POST /api/v2/vault/batch` (`vault_model.apply_vault_batch`: one transaction,
  FK order transcripts → bits → touchstones → matches, deletes reversed; matches pointing at
  missing bits are reported as `skipped`). The browser keeps a *server shadow* of each
  collection (load, own batches, live merges) and `saveVaultState` diffs against it, so the
  ~100 existing handlers send only changed/removed entities without being rewritten.
  Batches run one at a time; newer saves coalesce into the next.
- `/state/sync` now refuses (409) every collection once the tables are authoritative — only
  an outdated tab would send one; it keeps the edits pending and re-sends them as entity
  diffs after a reload. It remains only for seeding an empty server.
- SSE streams end after 25 s (clients reconnect) so open tabs can't block uvicorn's
  graceful shutdown / `--reload`.

Remaining in P2: domain operations (split/join/boundary, touchstone confirm/reject/merge/
membership) still *compute* in the browser and persist as entity diffs; they become server
commands together with their LLM work in P3. Concurrent edits are now last-writer-wins per
*entity*, not per collection.

**P3 — LLM work as jobs:** hunt → communion → naming → tag merge → revalidation →
synthesis; parsing becomes a job that writes bits. Browser generation queue removed.

*P3 progress:*
- ✅ **Hunt** (`services/hunt.py`, `POST /api/v2/hunt`, `GET /hunt/active`): a faithful port
  of the browser loop — same prompt, candidates (hybrid + confirmed-touchstone anchors,
  cross-transcript, 5 per batch), the user's selected model (Ollama or passthru), word-overlap
  score caps (`recalc_match_scores`, verified identical to the JS on 800 real matches) and both
  absorption rules. Each batch commits through the vault model → change feed → every tab.
  Candidate planning (~40 ms/bit, over a minute for a whole-vault hunt) runs in a worker
  thread so the server stays responsive. Survives closing the tab; a reloaded tab re-attaches;
  Stop / Hard stop cancel the job. One hunt at a time (409). `engine/huntRunner.js` deleted.
- Jobs: progress events carry a `detail` dict (last prompt/response, recent matches) kept in
  memory for re-attaching watchers; job SSE streams are bounded (25 s) like `/vault/events`;
  jobs left running by a restart are marked `interrupted` at startup.
- Live sync now protects local edits *per entity*: for a collection with unsaved edits only
  the entities this tab changed (local object ≠ server shadow) are held back, so server jobs'
  results keep merging while you edit.
- ✅ **Live matching** of new/edited bits (after parse, split, join, baptize):
  `POST /api/v2/match-bits` {bits, model} saves the given bits through the vault model, embeds
  them, and judges each against its top-10 cross-transcript candidates (≥ 15 words) in one
  call; ≥ 85 % matches absorb into touchstones (confirmed: via core/sainted/blessed members).
  A parse sends all its new bits as one job (was one LLM call per bit from the browser).
- ✅ **Auto-assign** (`POST /touchstones/absorb-unmatched`): server command; counts only real
  joins (the browser counted attempts and then ignored the bit's other matches).
- Absorption rules live in one place (`hunt.Absorber`) for hunt, live matching and
  auto-assign. `/engine/hybrid-candidates` (which wrote bits around the change feed) and the
  browser hunt prompt are gone.
- ✅ **Communion & synthesis** (`services/communion.py`): pair communion for one bit or all
  (`POST /communion/bits`), touchstone communion for one or all
  (`POST /communion/touchstones`), ideal-text synthesis (`POST /touchstones/{id}/synthesize`,
  replacing an unused route that wrote around the change feed). Same prompts and rules;
  each verdict commits as it's produced, applied to the touchstone as it is *then*.
  Prune / recalc stay browser-side for now (no LLM; pure computation).
- ✅ **Revalidation** after boundary edits (`POST /matches/revalidate`, `communion.run_revalidate`;
  the 30 s debounce stays client-side).
- ✅ **Tag merge** (`services/tags.py`): proposals as a read-only job (`POST /tags/merge-proposals`),
  apply as a command (`POST /tags/merge`). The browser version could no longer run at all
  (`callOllama` was called with the model in the status-callback slot → "onStatus is not a
  function").
- ✅ **Touchstone detection + naming** (`services/touchstone_detection.py`, `POST /touchstones/detect`):
  Leiden → assembly with the existing touchstones → flow relations in one short transaction
  (~0.3 s, worker thread), writing only touchstones that changed (idempotent: a repeat pass
  writes nothing); auto-naming follows as its own job, cancelled by the next detection. The
  name cache lives in `metadata` (`touchstones:nameCache`) instead of browser memory.
  Requests from several tabs coalesce. The browser keeps the trigger (debounced, on bit/match
  count changes) and the reason-refresh bookkeeping (fed from the job's summary).
  The assembler/relations port is checked against the JS originals by
  `tests/test_touchstone_detection.py` (reference copy in `tests/reference/`).
- Still in the browser: reason refresh ("why matched"), "Send to…" helpers, and non-LLM
  touchstone edits (confirm/reject/merge/membership/prune/recalc — they persist as entity diffs).

**P4 — Cleanup** (in progress)
- ✅ Retired v2 routes that wrote vault tables around the change feed (transcripts create/parse,
  bits patch/join/split/delete, touchstones confirm/reject/patch/merge/membership, notes/sets/
  corrections writes, audio rate/transcribe) and their dead helpers; read-only GETs stay.
- ✅ `POST /matches/cull-weak` deletes through the vault model.
- ✅ One GPU queue: the `/api/ollama` proxy takes the server's `_gpu_lock` for chat/generate/embed.
- ✅ Browser storage: the vault is loaded from the server only and every edit goes out as an
  entity diff (or command); IndexedDB no longer holds vault data or unsynced-edit markers
  (it keeps only the browser embedding cache). Backend down at load → the app says so and
  pauses saving. Closing a tab warns only while edits are unsent. `/state/sync` is gone;
  restoring a JSON backup is `POST /vault/import` (DB backup first, all tabs reload).
  Bulk deletes (≥ 50 entities in one batch) take a DB backup first; otherwise hourly.
- ✅ Remaining LLM edits are server jobs (`services/llm_edits.py`, `routes/edits.py`): bit
  baptize / split- and join-naming (+ live match; the split's 60 s grace period now runs on
  the server) / re-tag after boundary edits / phantom-bit naming / tag reparse; touchstone
  refresh-reasons, theme tags, title modernizing, LLM-verified merge. Four of these never
  worked in the browser (`callOllama` got the model in its status-callback slot). Baptize
  now uses a single-bit metadata prompt; a merge into a *possible* target keeps its accepted
  bits (the browser dropped them).
- ✅ Prune / recalc are instant server commands (`services/maintenance.py`, `POST
  /maintenance/prune|recalc`), checked against the JS by `tests/test_maintenance.py`.
- ✅ Automatic "why matched" refresh runs on the server (`services/reason_refresh.py`): each
  detection queues touchstones seen without reasons or grown ≥ 25 % (2-min cooldown, failure
  back-off) into one `auto_refresh_reasons` job; a manual add-to-touchstone asks via `POST
  /touchstones/reasons/consider`. Like the manual Refresh, it can remove bits the model
  rejects (into `removedBitIds`). Baselines live in the server process.
- ✅ External LLM work on a touchstone runs on the server (`services/touchstone_llm.py`): prompts
  are built there, the passthru is called as a job, replies are parsed leniently, applied as
  ground truth (`services/external_verdicts.py`) and reported per bit; raw replies go to
  `llm-replies.log`. Copy & paste uses the same prompts and parser (`…/external/{task}/prompt`,
  `…/reply`). Autofix (`services/autofix.py`) is a step-by-step conversation: center → judge →
  ideal text → prune → overlap (merge / move / link suggestions). Gemini keeps one chat per run
  (passthru `session`), copy & paste goes one step at a time, local uses structured calls.
  External no-matches are graded damned (marked for pruning); Prune removes damned performances.
- ✅ Activity log (`services/activity.py`, `/activity`, `/activity/events`): jobs and progress,
  local / browser / external LLM calls with prompts and replies, autofix steps, prunes, vault
  changes, API writes — shown live in the DEBUG panel.
- What the browser still computes: bit boundary math (split/join/adjust), transcript
  validation, analytics stats, the notes/analytics embedding cache, and suggestion-only LLM
  calls (bit/touchstone title suggestions).

**P5 — Checks.** ✅ `npm run test:backend` (vault model round-trip + commands + batch,
detection and maintenance parity with the JS, LLM-edit service, smoke) and `npm run test:e2e`
(the real UI on an isolated fake-LLM stack: 13 scenarios, 55 checks, ~6 min).

## Testing

`backend/tests/` grows a pytest suite: round-trip invariant on a fixture snapshot, every
command (happy path + FK/validation failures + patch envelope), jobs with a fake LLM client,
and the change feed. The browser smoke scripts (headless, sync-blocked) keep covering the UI.
