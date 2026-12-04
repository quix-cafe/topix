"""gemini.google.com driver: temporary chat, model/effort picker, and
stop-button detection to know when the answer is complete."""

import logging
import random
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

GEMINI_MODEL_LABELS = {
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

async def _configure_gemini(page: Page, model: str | None, effort: str | None):
    model_key = (model or "auto").lower()
    target_label = GEMINI_MODEL_LABELS.get(model_key, model or "Auto")
    is_auto = model_key == "auto"
    eff = (effort or "").lower() if effort else None
    if eff not in VALID_EFFORTS:
        eff = None
    if is_auto:
        eff = None

    picker = await _find_model_picker(page)
    if not picker:
        log.warning("Model picker not found, skipping config")
        return

    cur = (await picker.get_attribute("aria-label") or "").lower()
    if eff is None and target_label.lower() in cur:
        log.info("Gemini model already '%s', nothing to configure", target_label)
        return

    log.info("Configuring Gemini: model='%s'%s", target_label, f", effort='{eff}'" if eff else "")
    await picker.click()
    await page.wait_for_timeout(random.randint(800, 1200))

    menu_container = await _find_menu_container(page)
    if menu_container:
        try:
            await menu_container.wait_for(state="visible", timeout=5000)
        except Exception:
            log.warning("Menu container not visible, proceeding with generic selectors")
    else:
        log.warning("No menu container found, proceeding with generic selectors")

    model_selector = (
        f'gem-menu-item[role="menuitemradio"]:has-text("{target_label}"), '
        f'gem-menu-item:has-text("{target_label}")'
    )
    mopt = page.locator(model_selector).first

    try:
        await mopt.wait_for(state="visible", timeout=5000)
        is_disabled = await mopt.get_attribute("disabled")
        if is_disabled == "true" or is_disabled == "":
            log.warning("Model '%s' is locked; keeping current selection", target_label)
            await page.keyboard.press("Escape")
            return

        await mopt.click()
        await page.wait_for_timeout(random.randint(800, 1200))

        # VERIFY selection
        new_cur = (await picker.get_attribute("aria-label") or "").lower()
        if target_label.lower() not in new_cur and "everyday help" not in new_cur and "hydrogen" not in new_cur:
            log.warning("Model selection verification failed (label='%s'). Trying inner div click...", new_cur)
            inner_div = mopt.locator('div').first
            if await inner_div.count() > 0:
                await inner_div.click()
                await page.wait_for_timeout(random.randint(800, 1200))
            else:
                log.warning("No inner div found to click")
        else:
            log.info("Selected model '%s' (verified)", target_label)
    except Exception:
        log.warning("Model option '%s' not found in menu", target_label)
        await page.keyboard.press("Escape")
        return

    if eff:
        tl_trigger = page.locator('gem-menu-item:has-text("Thinking level")').first
        try:
            await tl_trigger.wait_for(state="visible", timeout=2000)
        except Exception:
            log.info("Menu closed after model select, reopening for thinking level")
            await picker.click()
            await page.wait_for_timeout(random.randint(800, 1200))
            await tl_trigger.wait_for(state="visible", timeout=5000)

        await tl_trigger.click()
        await page.wait_for_timeout(random.randint(600, 1000))

        eff_text_map = {"low": "Low", "medium": "Medium", "high": "High"}
        eff_text = eff_text_map.get(eff, eff.capitalize())
        eff_selector = (
            f'gem-menu-item[role="menuitemradio"]:has-text("{eff_text}"), '
            f'gem-menu-item:has-text("{eff_text}")'
        )
        eff_opt = page.locator(eff_selector).first
        try:
            await eff_opt.wait_for(state="visible", timeout=5000)
            await eff_opt.click()
            await page.wait_for_timeout(random.randint(400, 700))
            log.info("Set thinking level to %s", eff.capitalize())
        except Exception as e:
            log.warning("Could not set thinking level: %s", e)

    await page.keyboard.press("Escape")
    await page.wait_for_timeout(random.randint(300, 500))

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

    # WAIT FOR COMPLETION: Stop button must disappear
    log.info("Gemini: waiting for generation to complete (stop button to disappear)...")
    deadline = time.time() + 600 # 10 minutes max for long thinking/generation
    while time.time() < deadline:
        # Check if stop button is visible
        is_stopping = False
        for sel in STOP_BUTTON_SELECTORS:
            try:
                btn = page.locator(sel).first
                if await btn.count() > 0 and await btn.is_visible():
                    is_stopping = True
                    break
            except Exception:
                pass

        if not is_stopping:
            # Double-check after a short delay to ensure it's not a UI flicker
            await page.wait_for_timeout(1500)
            is_stopping = False
            for sel in STOP_BUTTON_SELECTORS:
                try:
                    btn = page.locator(sel).first
                    if await btn.count() > 0 and await btn.is_visible():
                        is_stopping = True
                        break
                except Exception:
                    pass
            if not is_stopping:
                log.info("Gemini generation complete (stop button gone)")
                break

        # Handle retry chips if they appear during generation
        err = page.locator('button:has-text("Retry"), button:has-text("Try again")')
        if await err.count() > 0 and await err.first.is_visible():
            log.warning("Gemini error chip during generation, clicking retry")
            await err.first.click()
            await page.wait_for_timeout(2000)

        await page.wait_for_timeout(1000)
    else:
        log.warning("Gemini generation timed out waiting for stop button to disappear")

    # Extract final text
    final_text = await _read_last_response(page)
    if final_text:
        log.info("Gemini response extracted (%d chars)", len(final_text))
        return final_text
    raise RuntimeError("Gemini did not produce a response")

async def send_to_gemini(prompt: str, gemini_model: str | None = None, thinking_level: str | None = None) -> str:
    async with mgr._locks["gemini"]:
        # 1. Close previous tab if it exists (Deferred Tab Closure)
        old_page = mgr._persistent_pages.get("gemini")
        if old_page:
            log.info("Closing previous Gemini tab")
            try:
                await old_page.close()
            except Exception:
                pass

        # 2. Open new tab and store it for the NEXT request to close
        page = await mgr.new_page()
        mgr._persistent_pages["gemini"] = page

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

            log.info("Gemini attempt 1/1")
            return await _gemini_attempt(page, prompt, gemini_model, thinking_level)
        except Exception:
            # On error, clear the reference so next request doesn't try to close a dead page
            mgr._persistent_pages["gemini"] = None
            try:
                await page.close()
            except Exception:
                pass
            raise
