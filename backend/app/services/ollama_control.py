"""Ollama daemon liveness and restart (systemd, system-level then user-level)."""

from __future__ import annotations

import asyncio

import httpx

from app.config import settings
from app.services.errors import ServiceError


async def ollama_healthy() -> bool:
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            r = await client.get(f"{settings.ollama_url}/api/tags")
            return r.status_code == 200
    except Exception:
        return False


async def restart_ollama() -> str:
    """Restart via systemctl and wait up to 30s for /api/tags. Returns a status message."""
    strategies = [
        (["systemctl", "restart", "ollama"], "system-level systemctl"),
        (["systemctl", "--user", "restart", "ollama"], "user-level systemctl"),
    ]
    for cmd, label in strategies:
        proc = await asyncio.create_subprocess_exec(
            *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )
        await proc.communicate()
        if proc.returncode != 0:
            continue
        for attempt in range(1, 31):
            await asyncio.sleep(1.0)
            if await ollama_healthy():
                return f"Ollama restarted via {label} ({attempt}s)"
    raise ServiceError("All restart strategies failed (tried system and user systemctl)")
