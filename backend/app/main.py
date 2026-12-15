"""Topix v2 FastAPI application entrypoint."""

from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import settings
from app.db.connection import init_db
from app.jobs.queue import job_manager
from app.routes import (
    activity as activity_routes,
)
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
from app.services import activity, vault_events
from app.services.errors import ServiceError
from app.services.vault_migration import migrate_blob_to_tables


@asynccontextmanager
async def lifespan(_app: FastAPI):
    vault_events.bind_loop(asyncio.get_running_loop())
    activity.bind_loop(asyncio.get_running_loop())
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
    allow_origin_regex=(
        r"^https?://(localhost|127\.0\.0\.1"
        r"|10\.\d+\.\d+\.\d+"
        r"|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+"
        r"|192\.168\.\d+\.\d+"
        r"|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+"
        r"|[\w.-]+\.(local|lan|ts\.net))(:\d+)?$"
    ),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)



@app.middleware("http")
async def log_writes(request: Request, call_next):
    """Every API write (and its status / timing) goes to the activity log."""
    if request.method in ("GET", "HEAD", "OPTIONS") or request.url.path.endswith("/activity"):
        return await call_next(request)
    with activity.timed() as t:
        response = await call_next(request)
    activity.emit("api", f"{request.method} {request.url.path} → {response.status_code}", duration_ms=t.ms,
                  level="error" if response.status_code >= 500 else "warn" if response.status_code >= 400 else "info")
    return response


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
    activity_routes.router,
):
    app.include_router(v2_router, prefix="/api/v2")
