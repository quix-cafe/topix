# Topix v2

Your full Topix UI (`src/` — Play, Bits, Analytics, Graph, Errors, Touchstones, Transcripts/Mix, Notes, Sets, Settings) powered under the hood by the **Topix v2 Python FastAPI + SQLite (`FTS5` + `sqlite-vec`) + Hybrid Retrieval + Leiden Clustering + Single-Pass Structured Parser** engine, tuned for **10 GB VRAM** GPUs.

## What Changed from v1

| Area | v1 | v2 |
| --- | --- | --- |
| **Storage & Jobs** | Browser IndexedDB + React hook loops | Local SQLite (`topix_v2.db`) with `FTS5` + `sqlite-vec` + SSE background job queue (runs even if you close the tab) |
| **Embeddings** | `mxbai-embed-large` (512-token / 2k-char cap) | `qwen3-embedding:0.6b` (32K context, 0.6 GB VRAM, full bit text) + confirmed touchstone centroids |
| **Candidate Retrieval** | Dense cosine only (79.4% Hit@1, 0.699 Hard-Neg AUC) | **Hybrid `qwen3-embedding:0.6b` + SQLite `FTS5` BM25** (**90.9% Hit@1**, **0.809 Hard-Neg AUC**) |
| **LLM Matching** | Prompt-only JSON + 4 regex repair hacks | Ollama native JSON Schema (`format`) with `qwen3.5:9b` + borderline `think: true` verification |
| **Clustering** | Union-Find (29.7% Pair F1, mega-cluster chaining) | **Leiden community detection** (`res=6.0`, **72.9% Pair F1**) + per-touchstone manual exclusions |
| **Parsing** | Multi-pass verbatim text re-emission + fuzzy matcher | **Single-pass sentence-indexed segmentation** (exact verbatim offsets, 0 overlaps, `fine`/`standard`/`broad`) |
| **Transcription** | Stock `openai-whisper` | `faster-whisper` (INT8 CTranslate2) with word/segment timestamps + automatic `universal_corrections` |

## Quick Start

```bash
# 1. Pull required Ollama models
ollama pull qwen3.5:9b
ollama pull qwen3-embedding:0.6b

# 2. Install backend + frontend dependencies
uv sync --directory backend --extra asr
npm install

# 3. (Optional) Import a Topix v1 JSON backup into topix_v2.db
PYTHONPATH=backend backend/.venv/bin/python -m app.db.migrate_v1 \
  --backup topix-backup-2026-12-02.json --overwrite

# 4. Run full UI (:5173) + Node audio server (:3001) + Python v2 engine (:8000)
npm run dev:v2
```

- **App UI:** `http://localhost:5173/`
- **API Docs (Swagger):** `http://127.0.0.1:8000/docs`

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
