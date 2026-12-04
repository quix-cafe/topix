"""/api LLM plumbing: Ollama health/restart, LLM config, Claude/Gemini passthru, /llm/call proxy."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter
from fastapi.responses import JSONResponse

from app.services import llm_proxy, local_config, ollama_control

router = APIRouter(tags=["llm"])


@router.get("/health")
async def ollama_health():
    """Ollama liveness (503 when down). The v2 engine health lives at /api/v2/health."""
    healthy = await ollama_control.ollama_healthy()
    return JSONResponse(
        status_code=200 if healthy else 503,
        content={"healthy": healthy, "status": "ok" if healthy else "down", "engine": "fastapi-v2"},
    )


@router.post("/restart-ollama")
async def restart_ollama():
    try:
        message = await ollama_control.restart_ollama()
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "message": str(exc)})
    return {"success": True, "message": message}


@router.get("/llm/config")
async def get_llm_config():
    return local_config.public_llm_config()


@router.post("/llm/config")
async def set_llm_config(body: dict[str, Any]):
    local_config.update_llm_config(body)
    return {"success": True}


@router.get("/passthru/health")
async def passthru_health():
    return {"healthy": await llm_proxy.passthru_healthy()}


@router.post("/passthru/start")
async def start_passthru():
    return {"status": await llm_proxy.ensure_passthru()}


@router.post("/passthru/restart")
async def restart_passthru():
    pid = await llm_proxy.restart_passthru()
    return {"status": "restarted", "pid": pid}


@router.post("/llm/call")
async def llm_call(body: dict[str, Any]):
    result = await llm_proxy.call(
        body.get("provider"),
        body.get("system") or "",
        body.get("user") or "",
        gemini_model=body.get("gemini_model"),
        thinking_level=body.get("thinking_level"),
    )
    return {"result": result}
