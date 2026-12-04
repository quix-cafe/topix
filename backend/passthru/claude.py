"""claude.ai driver: one fresh tab per request, prompt in, final answer text out."""

import logging
import random


from browser import mgr

log = logging.getLogger("llm-passthru")

async def send_to_claude(prompt: str) -> str:
    async with mgr._locks["claude"]:
        # Close previous tab
        old_page = mgr._persistent_pages.get("claude")
        if old_page:
            try: await old_page.close()
            except: pass

        page = await mgr.new_page()
        mgr._persistent_pages["claude"] = page

        try:
            await page.goto("https://claude.ai/new", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(random.randint(1500, 2500))

            editor = page.locator('[contenteditable="true"]').last
            await editor.wait_for(state="visible", timeout=15000)
            await editor.click()
            await page.wait_for_timeout(random.randint(200, 500))

            await page.keyboard.press("Control+a")
            await page.wait_for_timeout(100)
            await page.keyboard.press("Backspace")
            await page.wait_for_timeout(200)
            await page.keyboard.insert_text(prompt)
            await page.wait_for_timeout(random.randint(500, 1000))

            send_btn = page.locator('button[aria-label="Send Message"]')
            if await send_btn.count() > 0 and await send_btn.is_enabled():
                await send_btn.click()
            else:
                await page.keyboard.press("Enter")

            # Wait for streaming to start
            for _ in range(30):
                if await page.locator('[data-is-streaming="true"]').count() > 0:
                    break
                await page.wait_for_timeout(500)

            # Wait for streaming to finish (Stop button disappears)
            for _ in range(360):
                if await page.locator('[data-is-streaming="true"]').count() == 0:
                    stop_btn = page.locator('button[aria-label="Stop response"]')
                    if await stop_btn.count() == 0 or not await stop_btn.is_visible():
                        break
                await page.wait_for_timeout(1000)
            await page.wait_for_timeout(300)

            resp = page.locator('.font-claude-response')
            count = await resp.count()
            if count > 0:
                return (await resp.nth(count - 1).inner_text()).strip()
            return "[Could not extract response — check the browser window]"
        except Exception:
            # On error, close immediately so next request starts clean
            mgr._persistent_pages["claude"] = None
            try: await page.close()
            except: pass
            raise
