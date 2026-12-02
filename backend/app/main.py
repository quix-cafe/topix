"""Topix v2 FastAPI application entrypoint."""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

import json

from app.config import settings
from app.db.connection import init_db
from app.routes import bits, local_fs, system, touchstones, v2_bridge, workspace


@asynccontextmanager
async def lifespan(_app: FastAPI):
    conn = init_db()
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

# Legacy `/api/*` endpoints (audio registry, Range streaming, ClickUp/Keep/Journals, LLM proxy, Obsidian sync)
app.include_router(local_fs.router, prefix="/api")

# Unified v2 Engine & SQLite API under `/api/v2/*`
app.include_router(v2_bridge.router, prefix="/api/v2")
app.include_router(bits.router, prefix="/api/v2")
app.include_router(touchstones.router, prefix="/api/v2")
app.include_router(workspace.router, prefix="/api/v2")
app.include_router(system.router, prefix="/api/v2")
