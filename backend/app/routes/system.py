"""System health, database stats, embedding sync, and background job SSE routes."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.config import settings
from app.db.connection import get_conn
from app.jobs.queue import job_manager
from app.ml.embeddings import rebuild_touchstone_centroids, sync_bit_embeddings
from app.ml.llm import ollama_client

router = APIRouter(tags=["system"])


@router.get("/health")
async def health() -> dict:
    ollama = await ollama_client.health()
    with get_conn() as conn:
        stats = {
            "transcripts": conn.execute("SELECT COUNT(*) FROM transcripts").fetchone()[0],
            "bits": conn.execute("SELECT COUNT(*) FROM bits").fetchone()[0],
            "embedded_bits": conn.execute("SELECT COUNT(*) FROM bit_embedding_meta").fetchone()[0],
            "matches": conn.execute("SELECT COUNT(*) FROM matches").fetchone()[0],
            "touchstones_confirmed": conn.execute(
                "SELECT COUNT(*) FROM touchstones WHERE category = 'confirmed'"
            ).fetchone()[0],
            "touchstones_possible": conn.execute(
                "SELECT COUNT(*) FROM touchstones WHERE category = 'possible'"
            ).fetchone()[0],
            "touchstones_rejected": conn.execute(
                "SELECT COUNT(*) FROM touchstones WHERE category = 'rejected'"
            ).fetchone()[0],
            "touchstone_centroids": conn.execute(
                "SELECT COUNT(*) FROM touchstone_embedding_meta"
            ).fetchone()[0],
            "notes": conn.execute("SELECT COUNT(*) FROM notes").fetchone()[0],
            "sets": conn.execute("SELECT COUNT(*) FROM sets").fetchone()[0],
        }
    return {
        "status": "ok",
        "ok": True,
        "engine": "topix-v2",
        "version": "2.0.0",
        "ollama_healthy": ollama["healthy"],
        "db_path": str(settings.db_path),
        "config": {
            "llm_model": settings.llm_model,
            "embed_model": settings.embed_model,
            "leiden_resolution": settings.leiden_resolution,
        },
        "ollama": ollama,
        "stats": stats,
    }


@router.get("/jobs")
async def list_jobs(limit: int = 30) -> dict:
    return {"jobs": job_manager.list_jobs(limit=limit)}


@router.get("/jobs/active")
def list_active_jobs() -> dict:
    """Running/queued jobs only, light (the header polls this). Sync: runs off the event loop."""
    return {"jobs": job_manager.list_active()}


@router.get("/jobs/{job_id}")
async def get_job(job_id: str) -> dict:
    job = job_manager.get_job(job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found")
    return job


@router.post("/jobs/{job_id}/cancel")
async def cancel_job(job_id: str) -> dict:
    cancelled = job_manager.cancel(job_id)
    return {"job_id": job_id, "cancelled": cancelled}


@router.get("/jobs/{job_id}/events")
async def stream_job_events(job_id: str) -> StreamingResponse:
    return StreamingResponse(
        job_manager.stream_events(job_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class EmbedSyncRequest(BaseModel):
    model: str | None = None
    bit_ids: list[str] | None = None
    rebuild_centroids: bool = True


@router.post("/embeddings/sync")
async def trigger_embedding_sync(req: EmbedSyncRequest) -> dict:
    async def _run(on_progress):
        with get_conn() as conn:
            res = await sync_bit_embeddings(
                conn, model=req.model, bit_ids=req.bit_ids, on_progress=on_progress
            )
            if req.rebuild_centroids:
                res["centroids_rebuilt"] = rebuild_touchstone_centroids(conn, model=req.model)
            return res

    return job_manager.submit("embed_sync", req.model_dump(), _run)
