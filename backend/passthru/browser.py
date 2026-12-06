"""Chrome lifecycle for the passthru: connect over CDP to a logged-in Chrome
(launching one with a copied debug profile if needed) and hand out fresh tabs."""

import asyncio
import logging
import shutil
import subprocess
from pathlib import Path

from playwright.async_api import async_playwright, Page, Browser

log = logging.getLogger("llm-passthru")

CDP_PORT = 9222
DEFAULT_CDP_URL = f"http://127.0.0.1:{CDP_PORT}"
CHROME_BIN = "/usr/bin/google-chrome-stable"
CHROME_DEBUG_PROFILE = Path.home() / ".config" / "google-chrome-debug"
CHROME_DEFAULT_PROFILE = Path.home() / ".config" / "google-chrome"

# ---------------------------------------------------------------------------
# Browser management
# ---------------------------------------------------------------------------

def _ensure_debug_profile():
    if not CHROME_DEBUG_PROFILE.exists():
        if CHROME_DEFAULT_PROFILE.exists():
            log.info("Copying Chrome profile to %s (one-time)...", CHROME_DEBUG_PROFILE)
            shutil.copytree(CHROME_DEFAULT_PROFILE, CHROME_DEBUG_PROFILE)
        else:
            CHROME_DEBUG_PROFILE.mkdir(parents=True)

def _launch_chrome():
    _ensure_debug_profile()
    proc = subprocess.Popen(
        [CHROME_BIN, f"--remote-debugging-port={CDP_PORT}", f"--user-data-dir={CHROME_DEBUG_PROFILE}"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    log.info("Launched Chrome (pid=%d) with debug port %d", proc.pid, CDP_PORT)
    return proc

class BrowserManager:
    def __init__(self, cdp_url: str = DEFAULT_CDP_URL):
        self.cdp_url = cdp_url
        self.pw = None
        self.browser: Browser | None = None
        self.chrome_proc = None
        self._locks = {"claude": asyncio.Lock(), "gemini": asyncio.Lock()}
        # Store pages here so we can close them at the START of the next request
        self._persistent_pages = {"claude": None, "gemini": None}

    async def _connect(self, attempts: int = 1, delay: float = 1.0) -> bool:
        for i in range(attempts):
            try:
                self.browser = await self.pw.chromium.connect_over_cdp(self.cdp_url)
                if self.browser.contexts:
                    return True
            except Exception:
                pass
            if i < attempts - 1:
                await asyncio.sleep(delay)
        return False

    async def _connect_or_launch(self) -> None:
        """Attach to Chrome on the debug port; if none answers, launch the debug-profile Chrome
        (again, if the one we started has exited — e.g. after a Chrome update restart)."""
        if await self._connect():
            log.info("Connected to Chrome at %s", self.cdp_url)
            return
        if self.chrome_proc and self.chrome_proc.poll() is None:
            # Ours is still starting up (or hung): give it a moment before launching another
            if await self._connect(attempts=5, delay=1):
                return
        log.info("No Chrome answering at %s, launching...", self.cdp_url)
        self.chrome_proc = _launch_chrome()
        await asyncio.sleep(3)
        if not await self._connect(attempts=15, delay=1):
            raise RuntimeError(
                f"Launched Chrome but its debug port {self.cdp_url} never answered. Close any Chrome using the "
                f"{CHROME_DEBUG_PROFILE} profile and try again."
            )
        log.info("Connected to Chrome via CDP at %s", self.cdp_url)

    async def start(self):
        self.pw = await async_playwright().start()
        try:
            await self._connect_or_launch()
        except Exception:
            await self.pw.stop()
            raise

    async def stop(self):
        if self.browser:
            await self.browser.close()
        if self.pw:
            await self.pw.stop()

    async def new_page(self) -> Page:
        try:
            alive = bool(self.browser and self.browser.is_connected() and self.browser.contexts)
        except Exception:
            alive = False
        if not alive:
            log.warning("Lost the Chrome connection; reconnecting (relaunching Chrome if it exited)...")
            await self._connect_or_launch()
        return await self.browser.contexts[0].new_page()

mgr = BrowserManager()
