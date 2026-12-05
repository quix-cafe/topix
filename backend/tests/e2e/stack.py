"""Isolated test stack: a snapshot of the live vault, the backend with a fake LLM on :8011, and
a second Vite on :5174 proxying to it. The live database and dev servers are never touched.

Processes run in their own session; teardown kills exactly those process groups.
"""

from __future__ import annotations

import json
import os
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BACKEND = ROOT / "backend"
API_PORT = 8011
WEB_PORT = 5174
API = f"http://127.0.0.1:{API_PORT}/api/v2"
WEB = f"http://localhost:{WEB_PORT}"


def _port_busy(port: int) -> bool:
    import socket
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


class Stack:
    def __init__(self, source_db: Path | None = None):
        sys.path.insert(0, str(BACKEND))
        from app.config import settings
        self.source_db = Path(source_db or settings.db_path)
        self.dir = Path(tempfile.mkdtemp(prefix="topix-e2e-"))
        self.db = self.dir / "vault.db"
        self.backups = self.dir / "backups"
        self.procs: dict[str, subprocess.Popen] = {}

    # ── lifecycle ──
    def __enter__(self) -> "Stack":
        for port in (API_PORT, WEB_PORT):
            if _port_busy(port):
                raise RuntimeError(f"port {port} is in use — is another e2e stack still running?")
        src = sqlite3.connect(f"file:{self.source_db}?mode=ro", uri=True)
        dst = sqlite3.connect(self.db)
        src.backup(dst)
        src.close()
        dst.close()
        self.start_backend()
        self.procs["web"] = self._spawn("web", ["npx", "vite", "--config", "vite.e2e.config.js"], cwd=ROOT)
        self.wait_ready()
        return self

    def __exit__(self, *exc) -> None:
        for name in list(self.procs):
            self._kill(name)
        import shutil
        shutil.rmtree(self.dir, ignore_errors=True)

    def _spawn(self, name: str, cmd: list[str], cwd: Path, env: dict | None = None) -> subprocess.Popen:
        log = open(self.dir / f"{name}.log", "w")
        return subprocess.Popen(cmd, cwd=cwd, env={**os.environ, **(env or {})}, stdout=log, stderr=subprocess.STDOUT,
                                start_new_session=True)

    def _kill(self, name: str) -> None:
        p = self.procs.pop(name, None)
        if p and p.poll() is None:
            try:
                os.killpg(p.pid, signal.SIGTERM)
                p.wait(timeout=10)
            except (ProcessLookupError, subprocess.TimeoutExpired):
                try:
                    os.killpg(p.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass

    def start_backend(self) -> None:
        self.procs["api"] = self._spawn(
            "api", [sys.executable, str(Path(__file__).with_name("fake_llm_server.py"))], cwd=BACKEND,
            env={"PYTHONPATH": str(BACKEND), "TOPIX_DB_PATH": str(self.db), "TOPIX_BACKUP_DIR": str(self.backups),
                 "E2E_API_PORT": str(API_PORT)})

    def stop_backend(self) -> None:
        self._kill("api")

    def wait_ready(self, timeout: float = 90) -> None:
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"{WEB}/api/v2/health", timeout=3) as r:
                    if r.status == 200:
                        return
            except (urllib.error.URLError, OSError):
                pass
            time.sleep(1)
        raise RuntimeError("e2e stack did not come up; logs in " + str(self.dir))

    # ── API helpers ──
    def get(self, path: str):
        with urllib.request.urlopen(API + path, timeout=60) as r:
            return json.load(r)

    def post(self, path: str, body=None, method: str = "POST"):
        req = urllib.request.Request(API + path, method=method, data=json.dumps(body or {}).encode(),
                                     headers={"content-type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.load(r)

    def wait_job(self, job_id: str, timeout: float = 120) -> dict:
        deadline = time.time() + timeout
        while time.time() < deadline:
            j = self.get(f"/jobs/{job_id}")
            if j["status"] in ("completed", "failed", "cancelled", "interrupted"):
                return j
            time.sleep(0.5)
        raise TimeoutError(f"job {job_id} still running")
