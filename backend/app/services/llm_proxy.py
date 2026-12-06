"""Server-side LLM calls on behalf of the browser: Claude/Gemini through the web-UI
passthru process (backend/passthru/server.py) and the user's "ollama-high" model.

The passthru is spawned on demand with *this* interpreter (backend/.venv, which needs
the `passthru` extra for playwright) and logs to passthru.log.
"""

from __future__ import annotations

import asyncio
import importlib.util
import os
import subprocess
import sys
from typing import Any

import httpx

from app.config import settings
from app.services import activity
from app.services.errors import ServiceError
from app.services.local_config import load_config

PASSTHRU_PROVIDERS = ("gemini", "claude")


# ── Passthru process lifecycle ───────────────────────────────────────

def _log_tail(lines: int = 8) -> str:
    try:
        with open(settings.passthru_log, "rb") as f:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - 4096))
            return "\n".join(f.read().decode(errors="replace").splitlines()[-lines:])
    except OSError:
        return ""


def _spawn() -> subprocess.Popen:
    if importlib.util.find_spec("playwright") is None:
        raise ServiceError(
            "playwright is not installed in the backend environment. "
            "Run: uv sync --directory backend --extra asr --extra passthru"
        )
    log_f = open(settings.passthru_log, "a")
    return subprocess.Popen(
        [sys.executable, "-u", str(settings.passthru_script)],
        cwd=str(settings.passthru_script.parent),
        stdin=subprocess.DEVNULL,
        stdout=log_f,
        stderr=log_f,
        start_new_session=True,
    )


async def passthru_healthy(timeout: float = 2.0) -> bool:
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            r = await client.get(f"{settings.passthru_url}/health")
            return r.status_code == 200
    except Exception:
        return False


async def _wait_healthy(proc: subprocess.Popen, seconds: int = 25) -> None:
    """Wait for a freshly spawned passthru to answer /health; fail fast if it crashes."""
    for _ in range(seconds):
        await asyncio.sleep(1.0)
        if await passthru_healthy():
            return
        if proc.poll() is not None:
            raise ServiceError(f"Passthru server exited with code {proc.returncode}:\n{_log_tail()}")
    raise ServiceError(f"Passthru server did not become healthy in {seconds}s:\n{_log_tail()}")


async def ensure_passthru() -> str:
    if await passthru_healthy(timeout=3.0):
        return "already_running"
    await _wait_healthy(_spawn())
    return "started"


async def restart_passthru() -> int:
    """Gracefully stop (POST /shutdown, then pkill as a fallback) and respawn. Returns the pid."""
    if await passthru_healthy():
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                await client.post(f"{settings.passthru_url}/shutdown")
        except Exception:
            pass
        for _ in range(10):
            await asyncio.sleep(0.5)
            if not await passthru_healthy(timeout=1.0):
                break
    if await passthru_healthy(timeout=1.0):
        subprocess.run(["pkill", "-f", r"passthru/server\.py"], check=False)
        await asyncio.sleep(1.0)
    proc = _spawn()
    await _wait_healthy(proc)
    return proc.pid


# ── Calls ────────────────────────────────────────────────────────────

async def _call_passthru(provider: str, prompt: str, gemini_model: str | None, thinking_level: str | None,
                         session: str | None = None) -> str:
    await ensure_passthru()
    payload: dict[str, Any] = {"provider": provider, "prompt": prompt}
    if session:
        payload["session"] = session
    if gemini_model:
        payload["gemini_model"] = gemini_model
    if thinking_level:
        payload["thinking_level"] = thinking_level
    label = provider + (f" {gemini_model}@{thinking_level}" if gemini_model else "") + (f" · session {session}" if session else "")
    activity.emit("external", f"→ {label}: sending {len(prompt)} chars", provider=provider, model=gemini_model,
                  effort=thinking_level, session=session, prompt=prompt)
    with activity.timed() as t:
        async with httpx.AsyncClient(timeout=900.0) as client:
            res = await client.post(f"{settings.passthru_url}/ask", json=payload)
    if res.status_code != 200:
        activity.emit("external", f"✕ {label}: error {res.status_code}", level="error", duration_ms=t.ms, reply=res.text)
        raise ServiceError(f"Passthru {provider} error {res.status_code}: {res.text}")
    text = res.json().get("response", "")
    activity.emit("external", f"← {label}: {len(text)} chars in {round(t.ms / 1000)}s", duration_ms=t.ms,
                  provider=provider, session=session, reply=text)
    return text


async def _call_ollama_high(system: str, user: str) -> str:
    model = load_config().get("ollamaHighModel")
    if not model:
        raise ServiceError("No high-end Ollama model configured")
    async with httpx.AsyncClient(timeout=300.0) as client:
        res = await client.post(
            f"{settings.ollama_url}/api/chat",
            json={
                "model": model,
                "messages": [
                    {"role": "system", "content": system},
                    {"role": "user", "content": user},
                ],
                "stream": False,
                "think": False,
                "options": {"num_predict": 8192, "num_ctx": 32768},
            },
        )
    if res.status_code != 200:
        raise ServiceError(f"Ollama API {res.status_code}: {res.text}")
    return res.json().get("message", {}).get("content", "")


async def call(
    provider: str | None,
    system: str,
    user: str,
    gemini_model: str | None = None,
    thinking_level: str | None = None,
    session: str | None = None,
) -> str:
    """`session`: Gemini continues the chat that the last call with the same session opened."""
    try:
        if provider in PASSTHRU_PROVIDERS:
            # Web UIs have no system role — prepend it to the prompt
            prompt = f"{system}\n\n{user}" if system else user
            return await _call_passthru(provider, prompt, gemini_model, thinking_level, session)
        if provider == "ollama-high":
            return await _call_ollama_high(system, user)
    except ServiceError:
        raise
    except Exception as exc:
        raise ServiceError(str(exc)) from exc
    # Previously surfaced as a 500; keep the status so existing callers behave the same
    raise ServiceError(f"Unknown provider: {provider}")

