"""/api/ollama/* — streaming pass-through to the local Ollama daemon.

The browser never talks to :11434 directly; every LLM/embedding call goes through the
backend (one origin, one place to queue/log/limit later). Only inference/read endpoints
are forwarded — model management (pull/delete/create/push/copy) is not exposed.
A client disconnect closes the upstream request, so Ollama stops generating.
"""

from __future__ import annotations

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from app.config import settings

router = APIRouter(tags=["ollama-proxy"])

ALLOWED = {
    ("POST", "api/chat"),
    ("POST", "api/generate"),
    ("POST", "api/embed"),
    ("POST", "api/embeddings"),
    ("POST", "api/show"),
    ("GET", "api/tags"),
    ("GET", "api/ps"),
    ("GET", "api/version"),
}


@router.api_route("/ollama/{path:path}", methods=["GET", "POST"])
async def ollama_proxy(path: str, request: Request):
    if (request.method, path) not in ALLOWED:
        return JSONResponse(status_code=404, content={"detail": f"Ollama endpoint not proxied: {request.method} /{path}"})

    client = httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=None, write=60.0, pool=5.0))
    upstream_req = client.build_request(
        request.method,
        f"{settings.ollama_url}/{path}",
        params=request.query_params,
        content=await request.body(),
        headers={"content-type": request.headers.get("content-type", "application/json")},
    )
    try:
        upstream = await client.send(upstream_req, stream=True)
    except httpx.HTTPError as exc:
        await client.aclose()
        return JSONResponse(status_code=502, content={"detail": f"Ollama unreachable at {settings.ollama_url}: {exc}"})

    async def relay():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        relay(),
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type", "application/json"),
    )
