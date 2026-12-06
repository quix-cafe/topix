"""gemini.google.com driver: temporary chat, model/effort picker, and
stop-button detection to know when the answer is complete."""

import logging
import random
import re
import time

from playwright.async_api import Page

from browser import mgr

log = logging.getLogger("llm-passthru")

# ---------------------------------------------------------------------------
# Gemini — Selectors (Desktop + Mobile)
# ---------------------------------------------------------------------------

GEMINI_EDITOR_SELECTORS = [
    'div[contenteditable="true"][role="textbox"][aria-label*="prompt" i]',
    'div[contenteditable="true"][role="textbox"][aria-label*="Ask Gemini" i]',
    'div[contenteditable="true"][role="textbox"][data-placeholder*="Ask Gemini" i]',
    'rich-textarea div.ql-editor[contenteditable="true"]',
    'div[contenteditable="true"][role="textbox"]',
]

GEMINI_RESPONSE_SELECTORS = [
    'message-content .markdown',
    '.model-response-text',
    '[data-message-author="model"]',
    'div[data-message-author-role="model"]',
    'div[role="article"]',
    'div[aria-label*="Gemini response" i]',
]

MODEL_PICKER_SELECTORS = [
    'button[data-test-id="bard-mode-menu-button"]',
    'button[aria-label*="Open mode picker" i]',
]

MENU_CONTAINER_SELECTORS = [
    '[data-test-id="bard-mode-desktop-gem-menu"]',
    '[data-test-id="bard-mode-popover-menu"]',
]

TEMP_CHAT_SELECTORS = [
    'button[aria-label*="temporary chat" i]',
    'temp-chat-button button',
    '[data-test-id="temp-chat-button-container"] button',
]

SEND_BUTTON_SELECTORS = [
    'button[aria-label*="Send" i]',
    'button[aria-label*="Submit" i]',
    'gem-button[aria-label*="Send" i]',
    'button.send-button',
    'button[aria-label*="Send message" i]',
]

# Stop button selectors (indicates generation is in progress)
STOP_BUTTON_SELECTORS = [
    'button[aria-label*="Stop" i]',
    'button[aria-label*="Stop generating" i]',
    'button[aria-label*="Cancel" i]',
]

GEMINI_MODEL_LABELS = {  # human-readable names (logs/test page); matching uses GEMINI_MODEL_PATTERNS
    "auto": "Auto",
    "hydrogen": "Everyday help",
    "everyday": "Everyday help",
    "neon": "Deeper analysis",
    "deeper": "Deeper analysis",
    "carbon": "Code & complex work",
    "code": "Code & complex work",
}
VALID_EFFORTS = {"low", "medium", "high"}

async def _find_editor(page: Page):
    for sel in GEMINI_EDITOR_SELECTORS:
        try:
            el = page.locator(sel).first
            if await el.count() > 0 and await el.is_visible():
                return el
        except Exception:
            continue
    raise RuntimeError("Could not locate the Gemini input box")

async def _find_model_picker(page: Page):
    for sel in MODEL_PICKER_SELECTORS:
        try:
            el = page.locator(sel).first
            if await el.count() > 0 and await el.is_visible():
                return el
        except Exception:
            continue
    return None

async def _find_menu_container(page: Page):
    for sel in MENU_CONTAINER_SELECTORS:
        try:
            el = page.locator(sel).first
            if await el.count() > 0 and await el.is_visible():
                return el
        except Exception:
            continue
    return None

async def _count_responses(page: Page) -> int:
    m = 0
    for sel in GEMINI_RESPONSE_SELECTORS:
        try:
            m = max(m, await page.locator(sel).count())
        except Exception:
            pass
    return m

async def _read_last_response(page: Page) -> str:
    best, best_count = "", -1
    for sel in GEMINI_RESPONSE_SELECTORS:
        try:
            loc = page.locator(sel)
            c = await loc.count()
            if c > 0:
                t = (await loc.last.inner_text()).strip()
                if c > best_count or (c == best_count and len(t) > len(best)):
                    best, best_count = t, c
        except Exception:
            pass
    return best

# ---------------------------------------------------------------------------
# Gemini — Temporary Chat
# ---------------------------------------------------------------------------

async def _enable_temporary_chat(page: Page):
    btn = None
    for sel in TEMP_CHAT_SELECTORS:
        try:
            el = page.locator(sel).first
            if await el.count() > 0 and await el.is_visible():
                btn = el
                break
        except Exception:
            continue

    if btn is None:
        try:
            btn = page.locator(TEMP_CHAT_SELECTORS[0]).first
            await btn.wait_for(state="visible", timeout=6000)
        except Exception:
            log.warning("Temporary chat button not found; proceeding without it")
            return

    try:
        label = (await btn.get_attribute("aria-label") or "").lower()
        if "turn off" in label:
            log.info("Temporary chat already enabled")
            return
        if "turn on" not in label:
            log.warning("Temporary chat button in unexpected state (label='%s'); clicking anyway", label)
        await btn.click()
        await page.wait_for_timeout(random.randint(700, 1200))

        new_label = (await btn.get_attribute("aria-label") or "").lower()
        if "turn off" in new_label:
            log.info("Enabled temporary chat mode")
        else:
            log.warning("Clicked temporary chat but state unclear (label='%s')", new_label)
    except Exception as e:
        log.warning("Failed to enable temporary chat: %s", e)
        try:
            await page.keyboard.press("Escape")
        except Exception:
            pass

# ---------------------------------------------------------------------------
# Gemini — Ready + Model/Effort config (with verification)
# ---------------------------------------------------------------------------

async def _wait_gemini_ready(page: Page):
    await (await _find_editor(page)).wait_for(state="visible", timeout=15000)
    await page.wait_for_timeout(random.randint(400, 800))

# ── Mode menu (model + thinking level) ─────────────────────────────────────────
# Gemini renders the mode menu in two layouts (verified against the live UI):
#   wide   — picker button[data-test-id="bard-mode-menu-button"], menu
#            [data-test-id="bard-mode-desktop-gem-menu"]; "Thinking level" opens a FLYOUT submenu
#   narrow — picker is a button *inside* [data-test-id="bard-mode-menu-button"], menu
#            [data-test-id="bard-mode-popover-menu"]; "Thinking level" is an inline ACCORDION
#            (clicking it again collapses it)
# In both, options are gem-menu-item[role="menuitemradio"] with aria-checked; model options
# carry data-test-id="bard-mode-option-…", thinking-level options don't. Hidden copies of
# closed menus linger in the DOM, so every lookup is restricted to visible elements, and an
# option is never clicked when it's already checked (re-clicking a model can change effort).
MENU_ROOTS = '[data-test-id="bard-mode-desktop-gem-menu"], [data-test-id="bard-mode-popover-menu"]'
MODEL_OPTION = 'gem-menu-item[role="menuitemradio"][data-test-id^="bard-mode-option-"]'
EFFORT_OPTION = 'gem-menu-item[role="menuitemradio"]:not([data-test-id^="bard-mode-option-"])'
THINKING_TRIGGER = 'gem-menu-item[role="menuitem"]'
VISIBLE = " >> visible=true"

# has_text matches raw textContent, where badges run into words ("…4NeonNew"), so no \b
# word boundaries: the codenames / level names are unique substrings within their menus.
GEMINI_MODEL_PATTERNS = {
    "auto": r"^\s*Auto",
    "hydrogen": r"Hydrogen", "everyday": r"Hydrogen",
    "neon": r"Neon", "deeper": r"Neon",
    "carbon": r"Carbon", "code": r"Carbon",
}
EFFORT_PATTERNS = {"low": r"^\s*Low", "medium": r"^\s*Medium", "high": r"^\s*High"}


async def _visible_picker(page: Page):
    for sel in ('button[data-test-id="bard-mode-menu-button"]',
                '[data-test-id="bard-mode-menu-button"] button',
                'button[aria-label*="Open mode picker" i]'):
        loc = page.locator(sel + VISIBLE).first
        if await loc.count():
            return loc
    return None


def _menu_root(page: Page):
    return page.locator(MENU_ROOTS + VISIBLE).first


async def _menu_open(page: Page) -> bool:
    # Both layouts remove the menu from the DOM once it has closed (verified). While the
    # close animation runs it's still attached, so "open" means attached AND visible.
    return await page.locator(MENU_ROOTS + VISIBLE).count() > 0


async def _open_menu(page: Page, picker) -> None:
    if await _menu_open(page):
        return
    try:  # a menu that is still animating closed would swallow the click
        await page.locator(MENU_ROOTS).first.wait_for(state="detached", timeout=3000)
    except Exception:
        pass
    await picker.click(timeout=5000)
    await page.locator(MENU_ROOTS).first.wait_for(state="visible", timeout=5000)
    await page.wait_for_timeout(random.randint(400, 600))


async def _close_menu(page: Page) -> None:
    """Escape only (one closes the menu in both layouts; a second covers an open submenu).
    Never click the picker to close it: repeated presses on it open Gemini's 'periodic
    table' popup."""
    for _ in range(3):
        if not await _menu_open(page):
            return
        await page.keyboard.press("Escape")
        await page.wait_for_timeout(500)
    log.warning("Gemini mode menu still open after Escape")


async def _blocking_popup(page: Page) -> str | None:
    """Describe any visible popup that isn't the mode menu itself — notably the "Periodic
    Table of Gemini" easter egg that repeated presses on the mode menu summon — or None."""
    if await page.get_by_text(re.compile(r"periodic table", re.I)).locator("visible=true").count():
        return "Periodic Table of Gemini"
    for sel in ('[role="dialog"]', '[role="alertdialog"]', '[aria-modal="true"]', "mat-dialog-container"):
        if await page.locator(sel + VISIBLE).count():
            return sel
    if not await _menu_open(page) and await page.locator(".cdk-overlay-pane" + VISIBLE).count():
        return "unknown overlay"
    return None


async def _clear_popups(page: Page) -> bool:
    """Dismiss a blocking popup with a single Escape. Returns False if it's still there —
    callers then leave the model alone rather than pressing the menu again."""
    popup = await _blocking_popup(page)
    if not popup:
        return True
    log.warning("Gemini popup in the way (%s) — pressing Escape once", popup)
    await page.keyboard.press("Escape")
    await page.wait_for_timeout(600)
    popup = await _blocking_popup(page)
    if popup:
        log.warning("Gemini popup (%s) still open — skipping model/effort configuration", popup)
        return False
    return True


def _model_option(page: Page, pattern: str):
    return _menu_root(page).locator(MODEL_OPTION + VISIBLE).filter(has_text=re.compile(pattern)).first


def _effort_option(page: Page, pattern: str):
    # wide layout: the flyout lives in its own overlay, outside the menu root
    return page.locator(EFFORT_OPTION + VISIBLE).filter(has_text=re.compile(pattern)).first


async def _show_effort_options(page: Page) -> None:
    """Make the thinking-level options visible: open the flyout (wide) or expand the
    accordion (narrow) — but never click when they're already showing (would collapse)."""
    if await page.locator(EFFORT_OPTION + VISIBLE).count():
        return
    trigger = _menu_root(page).locator(THINKING_TRIGGER + VISIBLE).filter(has_text=re.compile(r"^\s*Thinking level")).first
    await trigger.click(timeout=5000)
    await page.locator(EFFORT_OPTION + VISIBLE).first.wait_for(state="attached", timeout=4000)
    await page.wait_for_timeout(random.randint(300, 500))


async def _is_checked(item) -> bool:
    return (await item.get_attribute("aria-checked")) == "true"


MODEL_CODENAMES = {"auto": "auto", "hydrogen": "hydrogen", "everyday": "hydrogen", "neon": "neon",
                   "deeper": "neon", "carbon": "carbon", "code": "carbon"}


async def _picker_state(page: Page) -> tuple[str | None, str]:
    """(model codename, effort) from the picker's aria-label — the cheapest reliable readout:
    "Open mode picker, currently [Gemini ]Hydrogen[ Medium|High]" (Low is not shown)."""
    picker = await _visible_picker(page)
    label = ((await picker.get_attribute("aria-label")) if picker else "") or ""
    current = label.lower().split("currently", 1)[-1]
    model = next((c for c in ("hydrogen", "neon", "carbon", "auto") if c in current), None)
    effort = "high" if "high" in current else "medium" if "medium" in current else "low"
    return model, effort


async def _wait_picker(page: Page, ok, timeout_ms: int = 4000) -> bool:
    for _ in range(max(1, timeout_ms // 250)):
        if ok(await _picker_state(page)):
            return True
        await page.wait_for_timeout(250)
    return False


async def _pick_once(page: Page, find, what: str, prepare=None) -> None:
    """Open the menu (one picker press), click the option unless it's already checked, close.
    Does nothing if a popup is blocking the page and one Escape doesn't clear it."""
    if not await _clear_popups(page):
        return
    picker = await _visible_picker(page)
    try:
        await _open_menu(page, picker)
        if prepare:
            await prepare()
        item = find()
        if not await item.count():
            log.warning("%s option not found (menu layout: %s)", what, await _layout(page))
            return
        if await item.get_attribute("disabled") in ("true", ""):
            log.warning("%s option is locked; keeping current selection", what)
            return
        if not await _is_checked(item):
            await item.click(timeout=5000)
            await page.wait_for_timeout(random.randint(500, 800))
    finally:
        await _close_menu(page)


async def _layout(page: Page) -> str:
    if await page.locator('[data-test-id="bard-mode-desktop-gem-menu"]' + VISIBLE).count():
        return "wide"
    if await page.locator('[data-test-id="bard-mode-popover-menu"]' + VISIBLE).count():
        return "narrow"
    return "closed"


async def _configure_gemini(page: Page, model: str | None, effort: str | None):
    """Select model + thinking level with as few menu interactions as possible: each step is
    skipped when the picker label already shows the target, takes one menu open + one click
    otherwise, and is verified from the picker label (no re-opening to check)."""
    model_key = (model or "auto").lower()
    codename = MODEL_CODENAMES.get(model_key, model_key)
    eff = (effort or "").lower() or None
    if eff not in EFFORT_PATTERNS or codename == "auto":
        eff = None

    if not await _visible_picker(page):
        log.warning("Model picker not found, skipping config")
        return
    cur_model, cur_eff = await _picker_state(page)
    log.info("Configuring Gemini: %s%s (currently %s %s)", codename, f" @ {eff}" if eff else "", cur_model, cur_eff)
    try:
        await _apply_model_and_effort(page, model, model_key, codename, eff, cur_model)
    except Exception as exc:  # a menu hiccup shouldn't fail the prompt — send on the current model
        log.warning("Gemini model/effort configuration failed (%s); continuing with %s", exc, await _picker_state(page))
        await _close_menu(page)


async def _apply_model_and_effort(page: Page, model, model_key: str, codename: str, eff, cur_model) -> None:
    if cur_model != codename:
        pattern = GEMINI_MODEL_PATTERNS.get(model_key, re.escape(model or "Auto"))
        await _pick_once(page, lambda: _model_option(page, pattern), f"model '{codename}'")
        if not await _wait_picker(page, lambda st: st[0] == codename):
            log.warning("Model is still %s after selecting %s", (await _picker_state(page))[0], codename)
            return

    if eff and (await _picker_state(page))[1] != eff:
        await _pick_once(page, lambda: _effort_option(page, EFFORT_PATTERNS[eff]),
                         f"thinking level '{eff}'", prepare=lambda: _show_effort_options(page))
        if not await _wait_picker(page, lambda st: st[1] == eff):
            log.warning("Thinking level is still %s after selecting %s", (await _picker_state(page))[1], eff)
            return
    log.info("Gemini configured: %s", await _picker_state(page))

# ---------------------------------------------------------------------------
# Gemini — Core Attempt (Stop-Button Detection)
# ---------------------------------------------------------------------------

async def _gemini_attempt(page: Page, prompt: str, model: str | None, effort: str | None) -> str:
    await _configure_gemini(page, model, effort)

    editor = await _find_editor(page)
    await editor.click()
    await page.wait_for_timeout(random.randint(300, 600))

    await page.keyboard.press("Control+a")
    await page.wait_for_timeout(100)
    await page.keyboard.press("Backspace")
    await page.wait_for_timeout(random.randint(200, 400))

    await page.keyboard.insert_text(prompt)

    old_response_text = await _read_last_response(page)
    resp_before = await _count_responses(page)

    await page.wait_for_timeout(random.randint(400, 800))
    log.info("Gemini: submitting (old_response_len=%d, resp_before=%d)", len(old_response_text), resp_before)

    # ROBUST SUBMISSION
    send_clicked = False
    for sel in SEND_BUTTON_SELECTORS:
        try:
            btn = page.locator(sel).first
            if await btn.count() > 0 and await btn.is_visible() and await btn.is_enabled():
                await btn.click()
                send_clicked = True
                log.info("Clicked send button: %s", sel)
                break
        except Exception:
            continue

    if not send_clicked:
        log.info("No send button found, pressing Enter")
        await page.keyboard.press("Enter")

    # Wait for editor to clear
    cleared = False
    for _ in range(15):
        txt = (await editor.inner_text()).strip()
        if not txt or txt in ("\n", "\u200b", "\u00a0"):
            cleared = True
            break
        await page.wait_for_timeout(500)

    if not cleared:
        log.warning("Input did not clear after first attempt. Trying alternate submission...")
        if send_clicked:
            await page.keyboard.press("Enter")
        else:
            for sel in SEND_BUTTON_SELECTORS:
                try:
                    btn = page.locator(sel).first
                    if await btn.count() > 0 and await btn.is_visible() and await btn.is_enabled():
                        await btn.click()
                        break
                except Exception:
                    continue
        for _ in range(15):
            txt = (await editor.inner_text()).strip()
            if not txt or txt in ("\n", "\u200b", "\u00a0"):
                cleared = True
                break
            await page.wait_for_timeout(500)

    if not cleared:
        raise RuntimeError("Failed to submit prompt: input box did not clear after 15s")

    # Wait for a NEW response to start
    log.info("Gemini: waiting for new response to appear...")
    new_deadline = time.time() + 90
    while time.time() < new_deadline:
        current_text = await _read_last_response(page)
        current_count = await _count_responses(page)
        if (current_text and current_text != old_response_text) or (current_count > resp_before):
            log.info("Gemini: new response detected")
            break
        err = page.locator('button:has-text("Retry"), button:has-text("Try again")')
        if await err.count() > 0 and await err.first.is_visible():
            await err.first.click()
            await page.wait_for_timeout(1500)
        await page.wait_for_timeout(1000)
    else:
        raise RuntimeError("Gemini never produced a new response (text didn't change within 90s)")

    # WAIT FOR COMPLETION: the stop button must be gone AND the text must stop changing. The stop
    # button alone flickers off mid-stream, which truncated long replies.
    log.info("Gemini: waiting for generation to complete (stop button gone + text stable)...")
    deadline = time.time() + 600  # 10 minutes max for long thinking/generation
    last_text, stable_since = None, None
    while time.time() < deadline:
        is_stopping = False
        for sel in STOP_BUTTON_SELECTORS:
            try:
                btn = page.locator(sel).first
                if await btn.count() > 0 and await btn.is_visible():
                    is_stopping = True
                    break
            except Exception:
                pass
        text = await _read_last_response(page)
        if text != last_text:
            last_text, stable_since = text, time.time()
        if not is_stopping and text and time.time() - stable_since >= 4:
            log.info("Gemini generation complete (stop button gone, text stable for 4s, %d chars)", len(text))
            break

        # Handle retry chips if they appear during generation
        err = page.locator('button:has-text("Retry"), button:has-text("Try again")')
        if await err.count() > 0 and await err.first.is_visible():
            log.warning("Gemini error chip during generation, clicking retry")
            await err.first.click()
            await page.wait_for_timeout(2000)

        await page.wait_for_timeout(1000)
    else:
        log.warning("Gemini generation timed out waiting for completion")

    # Extract final text
    final_text = await _read_last_response(page)
    if final_text:
        log.info("Gemini response extracted (%d chars)", len(final_text))
        return final_text
    raise RuntimeError("Gemini did not produce a response")

async def send_to_gemini(prompt: str, gemini_model: str | None = None, thinking_level: str | None = None,
                         session: str | None = None) -> str:
    """One prompt in a fresh temporary chat — or, with `session`, a follow-up in the chat that the
    previous request with the same session opened (so the model keeps the earlier context)."""
    async with mgr._locks["gemini"]:
        old_page = mgr._persistent_pages.get("gemini")
        if session and old_page and getattr(mgr, "gemini_session", None) == session:
            try:
                if not old_page.is_closed():
                    log.info("Gemini: continuing session %s in the open chat", session)
                    return await _gemini_attempt(old_page, prompt, gemini_model, thinking_level)
            except Exception:
                mgr._persistent_pages["gemini"] = None
                mgr.gemini_session = None
                raise

        # 1. Close previous tab if it exists (Deferred Tab Closure)
        if old_page:
            log.info("Closing previous Gemini tab")
            try:
                await old_page.close()
            except Exception:
                pass

        # 2. Open new tab and store it for the NEXT request to close (or continue)
        page = await mgr.new_page()
        mgr._persistent_pages["gemini"] = page
        mgr.gemini_session = session

        try:
            await page.goto("https://gemini.google.com/app", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(random.randint(1500, 2500))

            try:
                dismiss = page.locator('button:has-text("Got it"), button:has-text("Dismiss"), button:has-text("Close"), button:has-text("I agree")')
                if await dismiss.count() > 0 and await dismiss.first.is_visible():
                    await dismiss.first.click()
                    await page.wait_for_timeout(random.randint(500, 1000))
            except Exception:
                pass

            await _enable_temporary_chat(page)
            await _wait_gemini_ready(page)

            log.info("Gemini attempt 1/1%s", f" (session {session})" if session else "")
            return await _gemini_attempt(page, prompt, gemini_model, thinking_level)
        except Exception:
            # On error, clear the reference so next request doesn't try to close a dead page
            mgr._persistent_pages["gemini"] = None
            mgr.gemini_session = None
            try:
                await page.close()
            except Exception:
                pass
            raise
