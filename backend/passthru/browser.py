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

    async def start(self):
        self.pw = await async_playwright().start()
        try:
            self.browser = await self.pw.chromium.connect_over_cdp(self.cdp_url)
            log.info("Connected to existing Chrome at %s", self.cdp_url)
        except Exception:
            log.info("No Chrome running at %s, launching...", self.cdp_url)
            self.chrome_proc = _launch_chrome()
            await asyncio.sleep(3)
            for i in range(15):
                try:
                    self.browser = await self.pw.chromium.connect_over_cdp(self.cdp_url)
                    log.info("Connected to Chrome via CDP at %s", self.cdp_url)
                    break
                except Exception:
                    if i == 14:
                        await self.pw.stop()
                        raise RuntimeError(f"Chrome launched but CDP not available at {self.cdp_url} after 15s.")
                    await asyncio.sleep(1)

    async def stop(self):
        if self.browser:
            await self.browser.close()
        if self.pw:
            await self.pw.stop()

    async def new_page(self) -> Page:
        if not self.browser or not self.browser.contexts:
            log.warning("Browser context lost. Attempting to reconnect to CDP...")
            for i in range(5):
                try:
                    self.browser = await self.pw.chromium.connect_over_cdp(self.cdp_url)
                    if self.browser and self.browser.contexts:
                        log.info("Reconnected to Chrome successfully.")
                        break
                except Exception:
                    await asyncio.sleep(2)
            else:
                raise RuntimeError(
                    f"Lost connection to Chrome at {self.cdp_url} and could not reconnect. "
                    "Please ensure Chrome is still running with --remote-debugging-port=9222"
                )
        return await self.browser.contexts[0].new_page()

mgr = BrowserManager()
