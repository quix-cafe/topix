"""Topix v2 FastAPI application entrypoint."""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

import json

from app.config import settings
from app.db.connection import init_db
from app.routes import (
    audio_analysis,
    audio_files,
    bits,
    calibrator,
    edits,
    engine,
    llm,
    notes_import,
    obsidian,
    ollama_proxy,
    search,
    state,
    system,
    touchstones,
    vault_commands,
    workspace,
)
from app.jobs.queue import job_manager
from app.services import vault_events
from app.services.errors import ServiceError
from app.services.vault_migration import migrate_blob_to_tables


@asynccontextmanager
async def lifespan(_app: FastAPI):
    vault_events.bind_loop(asyncio.get_running_loop())
    conn = init_db()
    migrate_blob_to_tables(conn)  # one-time: legacy snapshot blob → relational tables
    job_manager.mark_interrupted()
    # Restore any user-saved runtime settings from SQLite metadata
    row = conn.execute("SELECT value_json FROM metadata WHERE key = 'runtime_settings'").fetchone()
    if row:
        for k, v in json.loads(row["value_json"]).items():
            if hasattr(settings, k):
                setattr(settings, k, v)
    conn.close()
    yield


app = FastAPI(
    title="Topix v2 API",
    version="2.0.0",
    description="Comedy transcript parser, hybrid bit matcher, and Leiden touchstone engine",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)



@app.exception_handler(ServiceError)
async def service_error_handler(_request: Request, exc: ServiceError) -> JSONResponse:
    return JSONResponse(status_code=exc.status_code, content={"detail": str(exc)})


# Local machine endpoints under `/api/*` (ported from the legacy Node server.js contract)
for local_router in (audio_files.router, notes_import.router, llm.router, obsidian.router, ollama_proxy.router):
    app.include_router(local_router, prefix="/api")

# v2 engine + SQLite API under `/api/v2/*`
for v2_router in (
    engine.router,
    state.router,
    vault_commands.router,
    edits.router,
    calibrator.router,
    search.router,
    audio_analysis.router,
    bits.router,
    touchstones.router,
    workspace.router,
    system.router,
):
    app.include_router(v2_router, prefix="/api/v2")
