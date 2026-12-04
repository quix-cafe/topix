"""User-local settings file (.topix-config.json): API keys and the ollama-high model."""

from __future__ import annotations

import json
from typing import Any

from app.config import settings

MASK = "••••"


def load_config() -> dict[str, Any]:
    try:
        return json.loads(settings.local_config_file.read_text(encoding="utf-8"))
    except Exception:
        return {}


def save_config(cfg: dict[str, Any]) -> None:
    settings.local_config_file.write_text(json.dumps(cfg, indent=2), encoding="utf-8")


def public_llm_config() -> dict[str, str]:
    """LLM config with keys masked to their last 4 chars (safe to send to the browser)."""
    cfg = load_config()
    return {
        "geminiKey": f"{MASK}{cfg['geminiKey'][-4:]}" if cfg.get("geminiKey") else "",
        "claudeKey": f"{MASK}{cfg['claudeKey'][-4:]}" if cfg.get("claudeKey") else "",
        "ollamaHighModel": cfg.get("ollamaHighModel") or "",
    }


def update_llm_config(body: dict[str, Any]) -> None:
    """Apply a partial update; masked key values echoed back by the UI are ignored."""
    cfg = load_config()
    for key in ("geminiKey", "claudeKey"):
        if key in body and not str(body[key]).startswith(MASK):
            cfg[key] = body[key]
    if "ollamaHighModel" in body:
        cfg["ollamaHighModel"] = body["ollamaHighModel"]
    save_config(cfg)
