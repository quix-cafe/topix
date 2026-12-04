"""Runtime configuration for Topix v2 backend."""

from __future__ import annotations

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="TOPIX_", env_file=".env", extra="ignore")

    db_path: Path = REPO_ROOT / "topix_v2.db"
    backup_dir: Path = REPO_ROOT / "backups"  # online-backup copies of db_path
    backup_keep: int = 12  # a full DB copy each (tens of MB); the repo lives in ownCloud — TOPIX_BACKUP_DIR to move

    # Local filesystem sources (override with TOPIX_<NAME> env vars or backend/.env)
    audio_dir: Path = Path("/home/kai/ownCloud/Comedy/Audio")
    vault_dir: Path = Path("/home/kai/ownCloud/Comedy")  # Obsidian vault for joke export
    clickup_csv: Path = Path("/home/kai/ownCloud/Comedy/clickup/data.csv")
    keep_dir: Path = Path("/home/kai/ownCloud/skydown/keep")
    journal_dir: Path = Path("/home/kai/ownCloud/skydown/journals")
    local_config_file: Path = REPO_ROOT / ".topix-config.json"  # API keys, ollama-high model

    # Claude/Gemini web-UI passthrough (backend/passthru/server.py)
    passthru_url: str = "http://127.0.0.1:8899"
    passthru_script: Path = BACKEND_DIR / "passthru" / "server.py"
    passthru_log: Path = REPO_ROOT / "passthru.log"

    ollama_url: str = "http://127.0.0.1:11434"
    llm_model: str = "qwen3.5:9b"
    embed_model: str = "qwen3-embedding:0.6b"
    embed_dim: int = 1024

    # 10 GB VRAM-safe defaults (pair with OLLAMA_FLASH_ATTENTION=1 OLLAMA_KV_CACHE_TYPE=q8_0)
    llm_num_ctx: int = 16384
    llm_num_predict: int = 4096
    llm_timeout_sec: float = 180.0

    # Hybrid retrieval & clustering defaults (tuned by Phase 0 benchmark)
    hybrid_dense_weight: float = 0.55
    hybrid_bm25_weight: float = 0.45
    leiden_resolution: float = 6.0
    leiden_min_edge_score: float = 60.0

    host: str = "127.0.0.1"
    port: int = 8000


settings = Settings()
