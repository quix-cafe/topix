"""Ollama structured-output LLM client with single-GPU serialization."""

from __future__ import annotations

import asyncio
import json
import re
from typing import TypeVar

import httpx
from pydantic import BaseModel

from app.config import settings

T = TypeVar("T", bound=BaseModel)

# Serialize GPU calls across concurrent requests so Ollama never contends on 10 GB VRAM.
_gpu_lock = asyncio.Lock()


class OllamaClient:
    def __init__(
        self,
        base_url: str | None = None,
        default_model: str | None = None,
        timeout_sec: float | None = None,
    ):
        self.base_url = (base_url or settings.ollama_url).rstrip("/")
        self.default_model = default_model or settings.llm_model
        self.timeout_sec = timeout_sec or settings.llm_timeout_sec

    async def health(self) -> dict:
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                resp = await client.get(f"{self.base_url}/api/tags")
                resp.raise_for_status()
                models = [m["name"] for m in resp.json().get("models", [])]
                return {"healthy": True, "models": models}
        except Exception as exc:
            return {"healthy": False, "error": str(exc), "models": []}

    async def chat_structured(
        self,
        system: str,
        user: str,
        schema: type[T],
        model: str | None = None,
        think: bool = False,
        num_ctx: int | None = None,
        num_predict: int | None = None,
        temperature: float = 0.1,
    ) -> T:
        """
        Call Ollama /api/chat with native JSON Schema grammar enforcement (`format`).
        Returns a validated Pydantic model instance.
        """
        payload = {
            "model": model or self.default_model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "stream": False,
            "think": think,
            "format": schema.model_json_schema(),
            "options": {
                "temperature": temperature,
                "num_ctx": num_ctx or settings.llm_num_ctx,
                "num_predict": num_predict or settings.llm_num_predict,
            },
        }

        async with _gpu_lock:
            async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                resp = await client.post(f"{self.base_url}/api/chat", json=payload)
                resp.raise_for_status()
                data = resp.json()

        raw = (data.get("message") or {}).get("content") or ""
        cleaned = re.sub(r"<think>[\s\S]*?</think>", "", raw).strip()
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned).strip()
        return schema.model_validate_json(cleaned)

    async def embed_batch(
        self,
        texts: list[str],
        model: str | None = None,
        batch_size: int = 32,
    ) -> list[list[float]]:
        """Embed texts via Ollama /api/embed in GPU-safe batches."""
        emb_model = model or settings.embed_model
        results: list[list[float]] = []

        async with _gpu_lock:
            async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                for i in range(0, len(texts), batch_size):
                    batch = texts[i : i + batch_size]
                    resp = await client.post(
                        f"{self.base_url}/api/embed",
                        json={"model": emb_model, "input": batch},
                    )
                    resp.raise_for_status()
                    embs = resp.json().get("embeddings") or []
                    if len(embs) != len(batch):
                        raise RuntimeError(
                            f"Expected {len(batch)} embeddings, got {len(embs)}"
                        )
                    results.extend(embs)
        return results


ollama_client = OllamaClient()
