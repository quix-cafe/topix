"""End-to-end suite: the real UI against an isolated backend (fake LLM, snapshot of the vault).

    npm run test:e2e                      # every scenario
    npm run test:e2e -- hunt restore      # just these

Uses your installed Google Chrome headless with a throwaway profile (falls back to Playwright's
Chromium if Chrome isn't there). Needs ports 8011 and 5174 free. Exit code 1 if anything fails.
"""

from __future__ import annotations

import asyncio
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

from playwright.async_api import async_playwright  # noqa: E402

import scenarios  # noqa: E402
from stack import Stack  # noqa: E402


async def main(selected: list[str]) -> int:
    chosen = [s for s in scenarios.ALL if not selected or s.__name__ in selected]
    unknown = set(selected) - {s.__name__ for s in scenarios.ALL}
    if unknown:
        print("unknown scenario(s):", ", ".join(sorted(unknown)), "— choose from", ", ".join(s.__name__ for s in scenarios.ALL))
        return 2
    t0 = time.time()
    with Stack() as stack, tempfile.TemporaryDirectory(prefix="topix-e2e-out-") as out:
        async with async_playwright() as p:
            try:
                browser = await p.chromium.launch(channel="chrome", args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            except Exception:
                browser = await p.chromium.launch(args=["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])
            ctx = scenarios.Ctx(stack, browser, out)
            for scenario in chosen:
                ctx.scenario = scenario.__name__
                print(f"\n▶ {scenario.__name__}: {(scenario.__doc__ or '').strip().splitlines()[0]}", flush=True)
                try:
                    await asyncio.wait_for(scenario(ctx), timeout=300)
                except Exception as exc:  # a crashed scenario is a failure, the rest still run
                    ctx.check("scenario ran to completion", False, f"{type(exc).__name__}: {exc}"[:300])
            await browser.close()
    failed = [r for r in ctx.results if not r[2]]
    print(f"\n{len(ctx.results) - len(failed)}/{len(ctx.results)} checks passed in {time.time() - t0:.0f}s")
    for scen, label, _, detail in failed:
        print(f"  FAIL [{scen}] {label}{'  — ' + detail if detail else ''}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
