"""
LLM Web UI Passthrough Server (Stop-Button Detection + Deferred Tab Closure)

Per-request flow:
    close previous tab (if exists) -> open new tab -> load -> dismiss popups
    -> enable temporary chat -> configure model/effort -> insert prompt
    -> click send (or Enter) -> wait for Stop button to disappear -> extract text.
"""

import argparse
import asyncio
import logging
import os
import signal
import time
import uuid
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel

from browser import mgr
from claude import send_to_claude
from gemini import _enable_temporary_chat, _find_model_picker, _wait_gemini_ready, send_to_gemini

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("llm-passthru")

PROVIDERS = {"claude": send_to_claude, "gemini": send_to_gemini}

# ---------------------------------------------------------------------------
# API models
# ---------------------------------------------------------------------------

class SimpleRequest(BaseModel):
    provider: str = "claude"
    prompt: str
    gemini_model: str | None = None
    thinking_level: str | None = None
    session: str | None = None  # Gemini: continue the chat opened by the last request with this session

class ChatMessage(BaseModel):
    role: str
    content: str

class ChatCompletionRequest(BaseModel):
    model: str = "claude"
    messages: list[ChatMessage]
    stream: bool = False

# ---------------------------------------------------------------------------
# FastAPI app
# ---------------------------------------------------------------------------

@asynccontextmanager
async def lifespan(app: FastAPI):
    await mgr.start()
    yield
    await mgr.stop()

app = FastAPI(title="LLM Web UI Passthrough", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
WEB_DIR = Path(__file__).parent

@app.get("/")
async def index():
    return FileResponse(WEB_DIR / "test.html")

@app.post("/ask")
async def ask(req: SimpleRequest):
    provider = req.provider.lower()
    if provider not in PROVIDERS:
        raise HTTPException(400, f"Unknown provider: {provider}. Use: {list(PROVIDERS.keys())}")
    log.info("Request to %s: %s", provider, req.prompt[:80])
    try:
        if provider == "gemini":
            response = await send_to_gemini(req.prompt, gemini_model=req.gemini_model, thinking_level=req.thinking_level,
                                            session=req.session)
        else:
            response = await PROVIDERS[provider](req.prompt)
    except Exception as e:
        log.exception("Error from %s", provider)
        raise HTTPException(500, f"Browser automation error: {e}")
    return {"provider": provider, "response": response}

@app.post("/v1/chat/completions")
async def chat_completions(req: ChatCompletionRequest):
    provider = req.model.lower().split("/")[0]
    if provider not in PROVIDERS:
        provider = "claude"
    parts = []
    for msg in req.messages:
        if msg.role == "system":
            parts.append(f"[System instruction: {msg.content}]\n")
        elif msg.role == "user":
            parts.append(msg.content)
        elif msg.role == "assistant":
            parts.append(f"[Previous assistant response: {msg.content}]\n")
    prompt = "\n\n".join(parts)
    log.info("Chat completion via %s: %s", provider, prompt[:80])
    try:
        response = await PROVIDERS[provider](prompt)
    except Exception as e:
        log.exception("Error from %s", provider)
        raise HTTPException(500, f"Browser automation error: {e}")
    return {
        "id": f"chatcmpl-{uuid.uuid4().hex[:8]}",
        "object": "chat.completion",
        "created": int(time.time()),
        "model": provider,
        "choices": [{"index": 0, "message": {"role": "assistant", "content": response}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": 0, "completion_tokens": 0, "total_tokens": 0},
    }

@app.get("/health")
async def health():
    return {"status": "ok", "providers": list(PROVIDERS.keys())}

@app.post("/shutdown")
async def shutdown():
    """Graceful self-termination (used by the Topix backend's /api/passthru/restart).
    SIGTERM lets uvicorn run the lifespan teardown, which disconnects from Chrome
    without closing it — the logged-in browser session survives restarts."""
    asyncio.get_running_loop().call_later(0.3, os.kill, os.getpid(), signal.SIGTERM)
    return {"status": "shutting_down"}

@app.get("/debug_menu")
async def debug_menu():
    async with mgr._locks["gemini"]:
        page = await mgr.new_page()
        try:
            await page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(2000)
            await _enable_temporary_chat(page)
            await _wait_gemini_ready(page)

            picker = await _find_model_picker(page)
            if not picker:
                return JSONResponse({"error": "Model picker not found"})
            await picker.click()
            await page.wait_for_timeout(900)
            js = """() => {
                const grab = () => Array.from(document.querySelectorAll('gem-menu-item, [role="menuitem"], div[mat-menu-item], button, div'))
                    .filter(e => e.offsetParent !== null &&
                        /Auto|Everyday|Deeper|Code|Thinking|Hydrogen|Neon|Carbon|Low|Medium|High/i.test(e.innerText||''))
                    .map(e => ({tag: e.tagName.toLowerCase(), role: e.getAttribute('role'),
                        text: (e.innerText||'').replace(/\\s+/g,' ').slice(0,120),
                        dtid: e.getAttribute('data-test-id'), aria: e.getAttribute('aria-label'),
                        disabled: e.getAttribute('aria-disabled')}));
                return {main: grab()};
            }"""
            out = await page.evaluate(js)
            tl = page.locator('gem-menu-item:has-text("Thinking level")').first
            if await tl.count() > 0 and await tl.is_visible():
                await tl.click()
                await page.wait_for_timeout(800)
                out["thinking"] = await page.evaluate(js)
            await page.keyboard.press("Escape")
            return JSONResponse(out)
        finally:
            try:
                await page.close()
            except Exception:
                pass

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="LLM Web UI Passthrough Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8899)
    parser.add_argument("--cdp", default=mgr.cdp_url, help="Chrome DevTools Protocol URL")
    args = parser.parse_args()
    mgr.cdp_url = args.cdp
    import uvicorn
    uvicorn.run(app, host=args.host, port=args.port)
