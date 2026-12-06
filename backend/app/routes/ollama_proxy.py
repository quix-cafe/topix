"""/api/ollama/* — streaming pass-through to the local Ollama daemon.

The browser never talks to :11434 directly; every LLM/embedding call goes through the
backend (one origin, one place to queue/log/limit later). Only inference/read endpoints
are forwarded — model management (pull/delete/create/push/copy) is not exposed.
A client disconnect closes the upstream request, so Ollama stops generating.

Generation and embedding calls take the same GPU lock as server jobs (app.ml.llm._gpu_lock),
so browser calls and jobs queue instead of contending for VRAM.
"""

from __future__ import annotations

import asyncio
import json
import time

import httpx
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse, StreamingResponse

from app.config import settings
from app.ml.llm import _gpu_lock
from app.services import activity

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
GPU_PATHS = {"api/chat", "api/generate", "api/embed", "api/embeddings"}


class _Release:
    """Release a held lock exactly once (end of response, error, or the backstop timer)."""

    def __init__(self, lock: asyncio.Lock | None):
        self.lock = lock
        self.done = lock is None

    def __call__(self) -> None:
        if not self.done:
            self.done = True
            self.lock.release()


@router.api_route("/ollama/{path:path}", methods=["GET", "POST"])
async def ollama_proxy(path: str, request: Request):
    if (request.method, path) not in ALLOWED:
        return JSONResponse(status_code=404, content={"detail": f"Ollama endpoint not proxied: {request.method} /{path}"})

    # GPU work queues behind server jobs. Released when the response ends; the backstop covers a
    # client that disconnects before streaming starts (the relay's finally never runs then).
    release = _Release(_gpu_lock if path in GPU_PATHS else None)
    if release.lock:
        await release.lock.acquire()
        asyncio.get_running_loop().call_later(settings.llm_timeout_sec * 2, release)

    body = await request.body()
    info = _describe(path, body)
    t0 = time.perf_counter()
    client = httpx.AsyncClient(timeout=httpx.Timeout(connect=5.0, read=None, write=60.0, pool=5.0))
    upstream_req = client.build_request(
        request.method,
        f"{settings.ollama_url}/{path}",
        params=request.query_params,
        content=body,
        headers={"content-type": request.headers.get("content-type", "application/json")},
    )
    try:
        upstream = await client.send(upstream_req, stream=True)
    except httpx.HTTPError as exc:
        await client.aclose()
        release()
        return JSONResponse(status_code=502, content={"detail": f"Ollama unreachable at {settings.ollama_url}: {exc}"})

    async def relay():
        got = bytearray()
        try:
            async for chunk in upstream.aiter_raw():
                if info and len(got) < 200_000:
                    got.extend(chunk)
                yield chunk
        finally:
            if info:
                _log(info, bytes(got), round((time.perf_counter() - t0) * 1000), upstream.status_code)
            await upstream.aclose()
            await client.aclose()
            release()

    return StreamingResponse(
        relay(),
        status_code=upstream.status_code,
        media_type=upstream.headers.get("content-type", "application/json"),
    )


def _describe(path: str, body: bytes) -> dict | None:
    """What a browser LLM call asked for (chat/generate/embed), for the activity log."""
    if path not in GPU_PATHS:
        return None
    try:
        req = json.loads(body or b"{}")
    except ValueError:
        return {"path": path}
    if path in ("api/embed", "api/embeddings"):
        inp = req.get("input") or req.get("prompt") or []
        return {"path": path, "model": req.get("model"), "count": len(inp) if isinstance(inp, list) else 1}
    msgs = req.get("messages") or []
    system = next((m.get("content") for m in msgs if m.get("role") == "system"), req.get("system"))
    user = "\n\n".join(m.get("content") or "" for m in msgs if m.get("role") == "user") or req.get("prompt")
    return {"path": path, "model": req.get("model"), "system": system, "user": user}


def _log(info: dict, raw: bytes, ms: int, status: int) -> None:
    model = info.get("model") or "?"
    if "count" in info:
        activity.emit("llm", f"browser · {model} · embed {info['count']} text(s)", duration_ms=ms, level="info" if status < 400 else "error")
        return
    text = raw.decode("utf-8", "replace")
    reply = []
    for line in text.splitlines():  # streamed NDJSON, or one JSON object
        try:
            obj = json.loads(line)
        except ValueError:
            continue
        reply.append((obj.get("message") or {}).get("content") or obj.get("response") or "")
    reply_text = "".join(reply) or text[:4000]
    activity.emit("llm", f"browser · {model} · {info['path'].split('/')[-1]} ({len(info.get('user') or '')} → {len(reply_text)} chars)",
                  duration_ms=ms, level="info" if status < 400 else "error",
                  model=model, system=info.get("system"), user=info.get("user"), reply=reply_text)
