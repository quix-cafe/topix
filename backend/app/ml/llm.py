"""Ollama structured-output LLM client with single-GPU serialization."""

from __future__ import annotations

import asyncio
import json
import re
from typing import TypeVar

import httpx
from pydantic import BaseModel

from app.config import settings
from app.services import activity

T = TypeVar("T", bound=BaseModel)

# Serialize GPU calls across concurrent requests so Ollama never contends on 10 GB VRAM.
_gpu_lock = asyncio.Lock()


PASSTHRU_MODEL_RE = re.compile(r"^(claude|gemini)(?:[:/](.+))?$", re.IGNORECASE)


def parse_passthru_model(model: str | None) -> tuple[str, str | None, str | None] | None:
    """'gemini:neon-high' → ('gemini', 'neon', 'high'); 'claude' → ('claude', None, None); Ollama names → None."""
    m = PASSTHRU_MODEL_RE.match((model or "").strip())
    if not m:
        return None
    provider, variant = m.group(1).lower(), m.group(2)
    if provider != "gemini" or not variant:
        return provider, None, None
    gemini_model, _, effort = variant.partition("-")
    return provider, gemini_model or None, effort or None


def extract_json_object(raw: str) -> str:
    """Pull the JSON object out of a chat reply (think blocks, markdown fences, prose)."""
    text = re.sub(r"<think>[\s\S]*?</think>", "", raw or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text).strip()
    start, end = text.find("{"), text.rfind("}")
    return text[start : end + 1] if start != -1 and end > start else text


async def _passthru_structured(spec: tuple[str, str | None, str | None], system: str, user: str, schema: type[T]) -> T:
    from app.services import (
        llm_proxy,  # local import: services → ml is the normal direction
    )

    provider, gemini_model, effort = spec
    schema_json = json.dumps(schema.model_json_schema())
    system_with_schema = (
        f"{system}\n\nRespond with ONLY a single JSON object that validates against this JSON Schema "
        f"(no prose, no markdown fences):\n{schema_json}"
    )
    raw = await llm_proxy.call(provider, system_with_schema, user, gemini_model=gemini_model, thinking_level=effort)
    return schema.model_validate_json(extract_json_object(raw))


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
        Structured completion validated against `schema`.

        Ollama models use native JSON Schema grammar enforcement (`format`). Passthru
        models (`claude`, `gemini`, `gemini:<model>-<effort>`, e.g. `gemini:neon-high`) go
        through the web-UI passthru with the schema embedded in the prompt.
        """
        spec = parse_passthru_model(model)
        if spec:
            return await _passthru_structured(spec, system, user, schema)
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

        mdl = payload["model"]
        with activity.timed() as t:
            try:
                async with _gpu_lock:
                    async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                        resp = await client.post(f"{self.base_url}/api/chat", json=payload)
                        resp.raise_for_status()
                        data = resp.json()
            except Exception as exc:
                activity.emit("llm", f"{mdl} · {schema.__name__} failed: {exc}", level="error",
                              model=mdl, schema=schema.__name__, system=system, user=user)
                raise

        raw = (data.get("message") or {}).get("content") or ""
        cleaned = re.sub(r"<think>[\s\S]*?</think>", "", raw).strip()
        cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", cleaned).strip()
        try:
            out = schema.model_validate_json(cleaned)
        except Exception as exc:
            activity.emit("llm", f"{mdl} · {schema.__name__}: reply didn't fit the schema", level="error",
                          duration_ms=t.ms, model=mdl, schema=schema.__name__, system=system, user=user, reply=raw, error=str(exc))
            raise
        activity.emit("llm", f"{mdl} · {schema.__name__} ({len(user)} → {len(raw)} chars)", duration_ms=t.ms,
                      model=mdl, schema=schema.__name__, system=system, user=user, reply=raw,
                      tokens={"prompt": data.get("prompt_eval_count"), "reply": data.get("eval_count")})
        return out

    async def chat_text(
        self,
        system: str,
        user: str,
        model: str | None = None,
        num_ctx: int | None = None,
        num_predict: int | None = None,
        temperature: float = 0.1,
    ) -> str:
        """Plain-text completion (Ollama, or a passthru model). <think> blocks are stripped."""
        spec = parse_passthru_model(model)
        if spec:
            from app.services import llm_proxy

            provider, gemini_model, effort = spec
            raw = await llm_proxy.call(provider, system, user, gemini_model=gemini_model, thinking_level=effort)
        else:
            payload = {
                "model": model or self.default_model,
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
                "stream": False,
                "think": False,
                "options": {
                    "temperature": temperature,
                    "num_ctx": num_ctx or settings.llm_num_ctx,
                    "num_predict": num_predict or settings.llm_num_predict,
                },
            }
            with activity.timed() as t:
                try:
                    async with _gpu_lock:
                        async with httpx.AsyncClient(timeout=self.timeout_sec) as client:
                            resp = await client.post(f"{self.base_url}/api/chat", json=payload)
                            resp.raise_for_status()
                            raw = (resp.json().get("message") or {}).get("content") or ""
                except Exception as exc:
                    activity.emit("llm", f"{payload['model']} · text failed: {exc}", level="error",
                                  model=payload["model"], system=system, user=user)
                    raise
            activity.emit("llm", f"{payload['model']} · text ({len(user)} → {len(raw)} chars)", duration_ms=t.ms,
                          model=payload["model"], system=system, user=user, reply=raw)
        return re.sub(r"<think>[\s\S]*?</think>", "", raw or "").strip()

    async def embed_batch(
        self,
        texts: list[str],
        model: str | None = None,
        batch_size: int = 32,
    ) -> list[list[float]]:
        """Embed texts via Ollama /api/embed in GPU-safe batches."""
        emb_model = model or settings.embed_model
        results: list[list[float]] = []
        t = activity.timed().__enter__()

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
        t.__exit__(None, None, None)
        activity.emit("llm", f"{emb_model} · embedded {len(texts)} text(s)", duration_ms=t.ms, model=emb_model,
                      sample=(texts[0][:300] if texts else None))
        return results


ollama_client = OllamaClient()
