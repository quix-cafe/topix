# Topix

Comedy transcript parser that identifies repeated jokes across performances. Transcribe
sets, extract bits with a local LLM, and build a searchable database of recurring touchstones.

## Stack

- **Frontend:** React 19 SPA (Vite, no TypeScript), Sigma.js v4 WebGL graph — `src/`
- **Backend:** Python FastAPI on `:8000` — SQLite (`topix_v2.db`, FTS5 + `sqlite-vec`),
  hybrid retrieval, Leiden clustering, faster-whisper, YAMNet laugh detection — `backend/`
- **LLMs:** [Ollama](https://ollama.com) (`qwen3.5:9b`, `qwen3-embedding:0.6b`), plus optional
  Claude/Gemini through the web-UI passthru (`backend/passthru/`)

## Quick Start

```bash
# 1. Pull required Ollama models
ollama pull qwen3.5:9b
ollama pull qwen3-embedding:0.6b

# 2. Install backend + frontend dependencies
#    (`uv sync` removes anything not listed — always pass every extra you use;
#     add `--extra eval` for the benchmark)
uv sync --directory backend --extra asr --extra passthru
npm install

# 3. (Optional) Import a Topix v1 JSON backup into topix_v2.db
PYTHONPATH=backend backend/.venv/bin/python -m app.db.migrate_v1 \
  --backup topix-backup-2026-12-02.json --overwrite

# 4. Run UI (:5173, proxies /api → :8000) + backend (:8000)
npm run dev
```

- **App UI:** `http://localhost:5173/`
- **API docs (Swagger):** `http://127.0.0.1:8000/docs`

Local paths (audio dir, Obsidian vault, ClickUp/Keep/journal sources) default to this
machine's layout in `backend/app/config.py`; override any of them with `TOPIX_*` env vars
(e.g. `TOPIX_AUDIO_DIR=/path/to/audio`) or `backend/.env`.

### Multi-machine setup (local repo + ownCloud data)

Keep the git repo outside ownCloud (e.g. `~/Code/topix`) so `.venv`, `node_modules`, and `.git` stay local, and sync only `topix_v2.db`, `backups/`, `.topix-config.json`, and `Audio/` via ownCloud:

```bash
# 1. Clone locally and install dependencies
git clone https://github.com/quix-cafe/topix.git ~/Code/topix
cd ~/Code/topix
npm ci
uv sync --directory backend --extra asr --extra passthru  # add --extra eval for benchmarks
```

2. Create `backend/.env` (gitignored) pointing at your ownCloud paths:

```env
TOPIX_DB_PATH=/path/to/ownCloud/Comedy/topix-data/topix_v2.db
TOPIX_BACKUP_DIR=/path/to/ownCloud/Comedy/topix-data/backups
TOPIX_LOCAL_CONFIG_FILE=/path/to/ownCloud/Comedy/topix-data/.topix-config.json

# Override these too if your ownCloud path isn't /home/kai/ownCloud/...
# TOPIX_AUDIO_DIR=/path/to/ownCloud/Comedy/Audio
# TOPIX_VAULT_DIR=/path/to/ownCloud/Comedy
# TOPIX_CLICKUP_CSV=/path/to/ownCloud/Comedy/clickup/data.csv
# TOPIX_KEEP_DIR=/path/to/ownCloud/skydown/keep
# TOPIX_JOURNAL_DIR=/path/to/ownCloud/skydown/journals
```

3. If you use laugh detection, copy `backend/vendor/yamnet/yamnet.onnx` into the new clone.
4. **Before switching machines:** stop the backend so SQLite flushes its `-wal` file cleanly into `topix_v2.db` before ownCloud syncs it, and sync code with `git push` / `git pull`.

### Claude / Gemini passthru

`backend/passthru/` drives the claude.ai / gemini.google.com web UIs in your own Chrome over
CDP (`:9222`). The backend spawns it on demand (`:8899`, log in `passthru.log`) the first time
a `claude`/`gemini` model is used; the browser only talks to `/api/passthru/*` and
`/api/llm/call`. Its standalone test page is `http://127.0.0.1:8899/`.

```bash
# run it by hand instead (e.g. to watch logs live)
backend/.venv/bin/python -u backend/passthru/server.py
```

## How It Works

1. **Upload** comedy transcripts as plain text files
2. **Parse** — LLM extracts discrete bits (title, summary, fullText, tags, keywords, character positions)
3. **Hunt** — cross-transcript batch matching finds the same joke across performances
4. **Touchstones** — recurring jokes are clustered with union-find and surfaced for confirmation
5. **Mix** — join, split, and adjust bit boundaries within transcripts without re-parsing
6. **Play** — browse and rate audio recordings synced to transcript bits
7. **Export** — generate an Obsidian vault or JSON backup of the full database

## Key Concepts

- **Bit**: A discrete comedy unit extracted from a transcript — setup, punchline, and all follow-up riffs on the same premise, stored with exact character positions in the source text.
- **Touchstone**: A recurring joke identified across multiple performances — same premise, same punchline. Clustered automatically and confirmed by the user.
- **Match**: An LLM-detected relationship between two bits:
  - `same_bit` (90%+) — forms touchstone clusters
  - `evolved` (70–89%) — forms touchstone clusters
  - `related` / `callback` — informational only, does not cluster
- **Root Bit**: The canonical representative of a touchstone cluster, used as the merge target for deduplication.

## Matching Philosophy

Touchstones represent the **same joke**, not the same topic. Two bits about dating with different punchlines are NOT a touchstone. The test: would a comedy fan say "she's doing that bit again"?

## v2 vs v1 engine

| Area | v1 | v2 |
| --- | --- | --- |
| **Storage & Jobs** | Browser IndexedDB + React hook loops | Local SQLite (`topix_v2.db`) with `FTS5` + `sqlite-vec` + SSE background job queue (runs even if you close the tab) |
| **Embeddings** | `mxbai-embed-large` (512-token / 2k-char cap) | `qwen3-embedding:0.6b` (32K context, 0.6 GB VRAM, full bit text) + confirmed touchstone centroids |
| **Candidate Retrieval** | Dense cosine only (79.4% Hit@1, 0.699 Hard-Neg AUC) | **Hybrid `qwen3-embedding:0.6b` + SQLite `FTS5` BM25** (**90.9% Hit@1**, **0.809 Hard-Neg AUC**) |
| **LLM Matching** | Prompt-only JSON + 4 regex repair hacks | Ollama native JSON Schema (`format`) with `qwen3.5:9b` + borderline `think: true` verification |
| **Clustering** | Union-Find (29.7% Pair F1, mega-cluster chaining) | **Leiden community detection** (`res=6.0`, **72.9% Pair F1**) + per-touchstone manual exclusions |
| **Parsing** | Multi-pass verbatim text re-emission + fuzzy matcher | **Single-pass sentence-indexed segmentation** (exact verbatim offsets, 0 overlaps, `fine`/`standard`/`broad`) |
| **Transcription** | Stock `openai-whisper` | `faster-whisper` (INT8 CTranslate2) with word/segment timestamps + automatic `universal_corrections` |

## Backend Layout

```
backend/
├── app/
│   ├── main.py            App, router mounting, ServiceError → HTTP mapping
│   ├── config.py          Settings (TOPIX_* env vars): DB, paths, models, tuning
│   ├── routes/            Thin HTTP handlers only
│   │   ├── audio_files.py     /api/transcripts, /api/audio, /api/files/*, /api/transcribe (SSE)
│   │   ├── notes_import.py    /api/notes/{clickup,keep,journals}
│   │   ├── llm.py             /api/health, /api/restart-ollama, /api/llm/*, /api/passthru/*
│   │   ├── obsidian.py        /api/export/obsidian*
│   │   ├── engine.py          /api/v2/parse, hybrid-candidates, leiden-detect, embeddings/coords
│   │   ├── state.py           /api/v2/state/{sync,load}  (IndexedDB mirror — being replaced)
│   │   ├── calibrator.py      /api/v2/calibrator/*, /api/v2/matches/cull-weak
│   │   ├── search.py          /api/v2/search/hybrid  (Cmd+K)
│   │   ├── audio_analysis.py  /api/v2/audio/{analyze-laughs,laughs,timeline}
│   │   ├── bits.py · touchstones.py · workspace.py · system.py   server-owned REST
│   ├── services/          Business logic, framework-free (raise services.errors.*)
│   ├── ml/                Parser, matcher, retrieval, clustering, embeddings, ASR, laughs
│   ├── db/                SQLite connection/schema, v1 backup migration
│   └── jobs/              Background job queue (SSE progress)
├── passthru/              Claude/Gemini web-UI driver: server.py · browser.py · claude.py · gemini.py
├── tests/test_smoke.py
└── eval/benchmark.py
```

## Recommended Ollama Systemd Config (10 GB VRAM)

Add to `/etc/systemd/system/ollama.service.d/override.conf` (keeps KV cache compact on 10 GB cards and binds Ollama to localhost only):

```ini
[Service]
Environment="OLLAMA_HOST=127.0.0.1:11434"
Environment="OLLAMA_FLASH_ATTENTION=1"
Environment="OLLAMA_KV_CACHE_TYPE=q8_0"
```

Then reload:

```bash
sudo systemctl daemon-reload && sudo systemctl restart ollama
```

## Benchmarks & Smoke Tests

```bash
# Offline API + hybrid retrieval + Leiden smoke test
PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_smoke.py

# Live Ollama structured parse + match test
PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_smoke.py --live

# Phase 0 retrieval + clustering benchmark (requires --extra eval)
backend/.venv/bin/python backend/eval/benchmark.py --skip-reranker
```
