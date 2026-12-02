"""Runtime configuration for Topix v2 backend."""

from __future__ import annotations

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="TOPIX_", env_file=".env", extra="ignore")

    db_path: Path = REPO_ROOT / "topix_v2.db"
    audio_dir: Path = Path("/home/kai/ownCloud/Comedy/Audio")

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
