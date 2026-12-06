"""End-to-end scenarios (run by run.py on an isolated Stack). Each is `async def name(ctx)`;
`ctx.check(label, ok, detail)` records a result. Scenarios run in order on one snapshot, so
later ones see earlier ones' (test-only) edits.
"""

from __future__ import annotations

import asyncio
import os
import struct
import time

TABS = ["play", "transcripts", "bits", "touchstones", "notes", "sets", "errors", "analytics", "graph", "settings"]
GEN_BTN = 'button[title="Click to toggle generation"]'


class Ctx:
    def __init__(self, stack, browser, out_dir):
        self.stack, self.browser, self.out = stack, browser, out_dir
        self.results: list[tuple[str, str, bool, str]] = []
        self.scenario = ""

    def check(self, label: str, ok: bool, detail="") -> bool:
        detail = "" if detail in (None, "") else str(detail)
        self.results.append((self.scenario, label, bool(ok), detail))
        print(f"  {'PASS' if ok else 'FAIL'}  {label}{'  — ' + detail if detail else ''}", flush=True)
        return bool(ok)

    async def page(self, hash_: str = "bits", settle: int = 8000, **kw):
        pg = await self.browser.new_page(viewport={"width": 1400, "height": 1000}, **kw)
        pg.errors = []  # page errors and failed API calls, for checks
        pg.on("pageerror", lambda e: pg.errors.append(f"pageerror: {e}"))
        pg.on("response", lambda r: ("/api/" in r.url and r.status >= 500) and pg.errors.append(f"{r.status} {r.request.method} {r.url}"))
        # Belt and braces: the browser never reaches a real model during tests
        await pg.route("**/api/ollama/api/{chat,generate,embed,embeddings}",
                       lambda route: route.fulfill(status=503, content_type="application/json", body='{"error":"blocked in e2e"}'))
        await pg.route("**/api/llm/call", lambda route: route.fulfill(status=503, content_type="application/json", body='{"detail":"blocked in e2e"}'))
        await pg.goto(f"{self_web()}/#{hash_}", wait_until="domcontentloaded")
        await pg.wait_for_timeout(settle)
        return pg


def self_web() -> str:
    from stack import WEB
    return WEB


def png_size(path: str) -> tuple[int, int]:
    with open(path, "rb") as f:
        head = f.read(24)
    assert head[:8] == b"\x89PNG\r\n\x1a\n", "not a PNG"
    return struct.unpack(">II", head[16:24])


# ─── scenarios ──────────────────────────────────────────────────────────────────

async def tabs(ctx: Ctx):
    """Every tab renders without page errors or server errors."""
    pg = await ctx.page("play")
    for t in TABS:
        before = len(pg.errors)
        await pg.evaluate(f"location.hash = '#{t}'")
        await pg.wait_for_timeout(2500)
        body = await pg.inner_text("body")
        ctx.check(f"tab {t} renders", len(body.strip()) > 50 and len(pg.errors) == before, "; ".join(pg.errors[before:])[:200])
    await pg.close()


async def graph_png(ctx: Ctx):
    """Graph → Download PNG: the whole graph at high resolution (poster export)."""
    pg = await ctx.page("graph", settle=4000, accept_downloads=True)
    btn = pg.get_by_role("button", name="Download PNG")
    await btn.wait_for(timeout=60000)
    await pg.wait_for_timeout(4000)
    async with pg.expect_download(timeout=30000) as d:
        await btn.click()
    dl = await d.value
    path = os.path.join(ctx.out, dl.suggested_filename or "graph.png")
    await dl.save_as(path)
    w, h = png_size(path)
    ctx.check("graph PNG exported at poster resolution", w >= 2800 and h >= 2000, f"{w}×{h}, {os.path.getsize(path) // 1024} KB")
    await pg.close()


async def live_sync(ctx: Ctx):
    """A note edit in one tab shows in another within seconds; an external set write too."""
    a, b = await ctx.page("notes"), await ctx.page("notes")
    before = await b.locator(GEN_BTN).first.inner_text()
    await a.locator(GEN_BTN).first.click()
    t0 = time.time()
    changed = False
    while time.time() - t0 < 5:
        if await b.locator(GEN_BTN).first.inner_text() != before:
            changed = True
            break
        await asyncio.sleep(0.1)
    ctx.check("note edit reaches the other tab", changed, f"{time.time() - t0:.1f}s")
    await a.locator(GEN_BTN).first.click()  # put it back
    set_id = f"e2e-set-{int(time.time())}"
    ctx.stack.post(f"/vault/sets/{set_id}", {"id": set_id, "name": "E2E LIVE SET", "items": [],
                                             "createdAt": 1, "updatedAt": 1}, method="PUT")
    await b.evaluate("location.hash = '#sets'")
    await b.wait_for_timeout(2500)
    ctx.check("set written elsewhere shows in the tab", await b.get_by_text("E2E LIVE SET").count() > 0)
    await a.close()
    await b.close()


async def bits(ctx: Ctx):
    """UI bit delete cascades its matches on the server; an external rename shows in another
    tab and survives that tab's autosave."""
    v = ctx.stack.get("/state/load")
    pg, other = await ctx.page("bits"), await ctx.page("bits")
    pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
    title = (await pg.locator(".card").first.locator("h3, [class*=title], div").first.inner_text()).split("\n")[0].strip()
    victim = next((x for x in v["topics"] if x["title"] == title), None)
    if not ctx.check("found the first bit card", victim is not None, title):
        return
    await pg.locator(".card").first.click()
    await pg.wait_for_timeout(800)
    await pg.get_by_role("button", name="Delete", exact=True).click()
    await pg.wait_for_timeout(4000)
    v1 = ctx.stack.get("/state/load")
    ctx.check("deleted bit is gone on the server", all(x["id"] != victim["id"] for x in v1["topics"]))
    ctx.check("its matches are gone too", not any(victim["id"] in (m["sourceId"], m["targetId"]) for m in v1["matches"]))
    target = dict(v1["topics"][5])
    target["title"] = "E2E-EXTERNAL-RENAME"
    ctx.stack.post("/vault/batch", {"topics": {"upsert": [target]}})
    await other.get_by_placeholder("Search bits", exact=False).first.fill("E2E-EXTERNAL")
    await other.wait_for_timeout(1500)
    ctx.check("external rename shows in the other tab", await other.get_by_text("E2E-EXTERNAL-RENAME", exact=True).count() > 0)
    await pg.wait_for_timeout(7000)  # both tabs' autosave windows
    after = next(x["title"] for x in ctx.stack.get("/state/load")["topics"] if x["id"] == target["id"])
    ctx.check("rename survives the tabs' autosaves", after == "E2E-EXTERNAL-RENAME", after)
    await pg.close()
    await other.close()


async def communion(ctx: Ctx):
    """Score Bit Fits, Synthesize and Verify Matches run as server jobs and land in the page."""
    v = ctx.stack.get("/state/load")
    ts = next((t for t in v["touchstones"]["confirmed"] if t.get("userReasons") and not t.get("manualIdealText")
               and 4 <= len([i for i in t["instances"] if i.get("communionStatus") != "sainted"]) <= 10), None)
    if not ctx.check("found a touchstone to commune", ts is not None):
        return
    pg = await ctx.page(f"touchstones/{ts['id']}")
    await pg.locator(".tsd-action-row.local").get_by_role("button", name="Score Fits").click()
    deadline = time.time() + 60
    while time.time() < deadline and any(j["status"] in ("queued", "running") for j in ctx.stack.get("/jobs?limit=3")["jobs"]):
        await asyncio.sleep(0.5)
    await pg.wait_for_timeout(1500)
    after = next(t for c in ("confirmed", "possible", "rejected") for t in ctx.stack.get("/state/load")["touchstones"][c] if t["id"] == ts["id"])
    statuses = {i.get("communionStatus") for i in after["instances"]} - {None, "sainted"}
    ctx.check("Score Bit Fits graded the instances", bool(statuses), f"{len(ts['instances'])} → {len(after['instances'])} instances, {sorted(statuses)}")
    await pg.locator(".tsd-action-row.local").get_by_role("button", name="Synthesize", exact=True).click()
    await pg.wait_for_timeout(4000)
    ctx.check("Synthesize shows the new ideal text", await pg.get_by_text("E2E IDEAL TEXT").count() > 0)
    await pg.close()

    counts: dict[str, int] = {}
    for m in v["matches"]:
        for x in (m["sourceId"], m["targetId"]):
            counts[x] = counts.get(x, 0) + 1
    bit = next(x for x in v["topics"] if 4 <= counts.get(x["id"], 0) <= 8 and (x.get("fullText") or "").strip())
    pg = await ctx.page("bits")
    await pg.get_by_placeholder("Search bits", exact=False).first.fill(bit["title"])
    await pg.wait_for_timeout(800)
    await pg.get_by_text(bit["title"], exact=True).first.click()
    await pg.wait_for_timeout(800)
    await pg.get_by_role("button", name="Verify Matches", exact=False).first.click()
    await pg.wait_for_timeout(7000)
    n = sum(1 for m in ctx.stack.get("/state/load")["matches"] if bit["id"] in (m["sourceId"], m["targetId"]))
    ctx.check("Verify Matches re-judged the bit's matches", n < counts[bit["id"]], f"{counts[bit['id']]} → {n}")
    await pg.close()


async def tags(ctx: Ctx):
    """Merge Similar Tags proposes without changing anything; Apply rewrites bits' tags."""
    pg = await ctx.page("analytics")
    before = ctx.stack.get("/state/load")["topics"]
    await pg.get_by_role("button", name="Merge Similar Tags").click()
    await pg.get_by_role("button", name="Apply Merges").wait_for(timeout=60000)
    ctx.check("preview leaves the server untouched", ctx.stack.get("/state/load")["topics"] == before)
    await pg.get_by_role("button", name="Apply Merges").click()
    await pg.wait_for_timeout(3000)
    after = ctx.stack.get("/state/load")["topics"]
    changed = sum(1 for x, y in zip(before, after) if x.get("tags") != y.get("tags"))
    ctx.check("Apply Merges rewrote bits' tags", changed > 0, f"{changed} bits")
    await pg.close()


async def detection(ctx: Ctx):
    """A new strong match → touchstone detection → a new auto-named possible in both tabs."""
    v = ctx.stack.get("/state/load")
    members = {x for c in ("confirmed", "possible") for t in v["touchstones"][c] for x in t["bitIds"]}
    orphans = [x for x in v["topics"] if x["id"] not in members]
    a = orphans[0]
    b = next(x for x in orphans if x["sourceFile"] != a["sourceFile"])
    pages = [await ctx.page("touchstones"), await ctx.page("touchstones")]
    ctx.stack.post("/vault/batch", {"matches": {"upsert": [{"id": "e2edet01", "sourceId": a["id"], "targetId": b["id"],
                                                           "confidence": .97, "matchPercentage": 97, "relationship": "same_bit",
                                                           "reason": "e2e", "timestamp": 1}]}})
    new = []
    deadline = time.time() + 30
    while time.time() < deadline and not (new and new[0].get("autoNamed")):
        await asyncio.sleep(1)
        new = [t for t in ctx.stack.get("/state/load")["touchstones"]["possible"] if a["id"] in t["bitIds"]]
    if not ctx.check("detection created a possible touchstone", bool(new)):
        return
    ctx.check("naming job named it", bool(new[0].get("autoNamed")), new[0]["name"])
    # Grow it 2 → 3 bits (≥ 25 %): the next detection has the server refresh "why matched" on its own
    c = next(x for x in orphans if x["id"] not in (a["id"], b["id"]))
    ctx.stack.post("/vault/batch", {"matches": {"upsert": [{"id": "e2edet02", "sourceId": b["id"], "targetId": c["id"],
                                                           "confidence": .97, "matchPercentage": 97, "relationship": "same_bit",
                                                           "reason": "e2e", "timestamp": 1}]}})
    deadline = time.time() + 40
    reasons = []
    while time.time() < deadline and reasons[:1] != ["E2E reason one"]:
        await asyncio.sleep(1)
        t = next((t for cat in ("confirmed", "possible") for t in ctx.stack.get("/state/load")["touchstones"][cat]
                  if a["id"] in t["bitIds"]), None)
        reasons = ((t or {}).get("matchInfo") or {}).get("reasons") or []
    ctx.check("after it grew, the server refreshed its why-matched reasons on its own",
              reasons[:1] == ["E2E reason one"], reasons)
    await pages[0].wait_for_timeout(1500)
    for i, pg in enumerate(pages):
        ctx.check(f"tab {i + 1} shows it", await pg.get_by_text(new[0]["name"], exact=False).count() > 0)
        await pg.close()


async def edits(ctx: Ctx):
    """LLM edits run as server jobs from the real buttons: Match Touchstones (baptize) and
    Reparse on a bit; AI Tag, Refresh (why matched) and Modernize Titles on touchstones."""
    v = ctx.stack.get("/state/load")
    bit = next(x for x in v["topics"] if len((x.get("fullText") or "").split()) > 40)
    pg = await ctx.page("bits")
    await pg.get_by_placeholder("Search bits", exact=False).first.fill(bit["title"])
    await pg.wait_for_timeout(800)
    await pg.get_by_text(bit["title"], exact=True).first.click()
    await pg.wait_for_timeout(800)
    await pg.get_by_role("button", name="Match Touchstones").click()
    await pg.get_by_role("button", name="Match Touchstones").wait_for(timeout=60000)  # back from "Matching..."
    await pg.wait_for_timeout(1500)
    now = next(x for x in ctx.stack.get("/state/load")["topics"] if x["id"] == bit["id"])
    ctx.check("Match Touchstones baptized the bit on the server", now["title"] == "E2E Title" and now["tags"] == ["e2e-tag"])
    ctx.check("the open detail panel shows the new title", await pg.get_by_text("E2E Title").count() > 0)
    await pg.get_by_role("button", name="Reparse").click()
    deadline = time.time() + 30
    while time.time() < deadline:
        now = next(x for x in ctx.stack.get("/state/load")["topics"] if x["id"] == bit["id"])
        if now["tags"] == ["dark-humor", "family"]:
            break
        await asyncio.sleep(0.5)
    ctx.check("Reparse rewrote the bit's tags", now["tags"] == ["dark-humor", "family"], now["tags"])
    await pg.close()

    ts = next(t for t in v["touchstones"]["confirmed"] if len(t.get("instances") or []) >= 3)
    pg = await ctx.page(f"touchstones/{ts['id']}")
    await pg.get_by_role("button", name="AI Tag").click()
    await pg.wait_for_timeout(4000)
    t = next(x for x in ctx.stack.get("/state/load")["touchstones"]["confirmed"] if x["id"] == ts["id"])
    ctx.check("AI Tag set theme tags", t.get("themeTags") == ["dark humor", "family"], t.get("themeTags"))
    await pg.locator(".tsd-action-row.local").get_by_role("button", name="Why Matched").click()
    await pg.wait_for_timeout(5000)
    t = next(x for c in ("confirmed", "possible", "rejected") for x in ctx.stack.get("/state/load")["touchstones"][c] if x["id"] == ts["id"])
    ctx.check("Refresh replaced the why-matched reasons", (t.get("matchInfo") or {}).get("reasons", [None])[0] == "E2E reason one")
    ctx.check("…and the page shows them", await pg.get_by_text("E2E reason one").count() > 0)
    # Local Autofix: center → judge → overlap → ideal → prune, with a report of what happened
    before = len(t["instances"])
    await pg.locator(".tsd-action-row.local").get_by_role("button", name="✦ Autofix").click()
    await pg.locator(".tsd-panel.report").wait_for(timeout=120000)
    t = next(x for c in ("confirmed", "possible", "rejected") for x in ctx.stack.get("/state/load")["touchstones"][c] if x["id"] == ts["id"])
    ctx.check("Autofix set the center and removed the wandering bits", (t.get("center") or {}).get("premise") == "E2E PREMISE"
              and len(t["instances"]) < before, f"{before} → {len(t['instances'])}")
    ctx.check("…and reports what happened", "Autofix (local)" in await pg.locator(".tsd-panel.report").inner_text())
    await pg.close()

    pg = await ctx.page("touchstones")
    pg.on("dialog", lambda d: asyncio.ensure_future(d.accept()))
    await pg.get_by_role("button", name="Modernize Titles", exact=False).click()
    deadline = time.time() + 120
    while time.time() < deadline and any(j["type"] == "modernize_titles" and j["status"] in ("queued", "running")
                                         for j in ctx.stack.get("/jobs?limit=5")["jobs"]):
        await asyncio.sleep(1)
    names = [x["name"] for c in ("confirmed", "possible") for x in ctx.stack.get("/state/load")["touchstones"][c] if not x.get("manualName")]
    ctx.check("Modernize Titles renamed the auto-named touchstones", names and all(n.startswith("E2E Name") for n in names),
              f"{sum(n.startswith('E2E Name') for n in names)}/{len(names)}")
    await pg.close()


async def maintenance(ctx: Ctx):
    """Recalc Scores and Prune Bad Fits are server commands; the page shows the outcome and
    the server's touchstones change accordingly."""
    pg = await ctx.page("touchstones")
    before = ctx.stack.get("/state/load")
    await pg.get_by_role("button", name="Recalc Scores").click()
    await pg.wait_for_timeout(4000)
    bar = pg.locator(".status-bar")
    text = (await bar.inner_text()) if await bar.count() else ""
    ctx.check("Recalc Scores reports its result", "Recalculated match scores" in text, text[:100])
    await pg.get_by_role("button", name="Prune Bad Fits").first.click()
    await pg.wait_for_timeout(4000)
    text = (await bar.inner_text()) if await bar.count() else ""
    after = ctx.stack.get("/state/load")
    members = lambda v: sum(len(t["bitIds"]) for c in ("confirmed", "possible", "rejected") for t in v["touchstones"][c])  # noqa: E731
    ctx.check("Prune Bad Fits ran on the server", "Mass prune" in text or "nothing to prune" in text, text[:100])
    ctx.check("pruning only ever removes members", members(after) <= members(before), f"{members(before)} → {members(after)}")
    await pg.close()


async def hunt(ctx: Ctx):
    """A hunt runs on the server: a newly opened tab re-attaches, both tabs receive every match
    live and write nothing back; Find Matches starts one and cancelling shows Stopped."""
    v = ctx.stack.get("/state/load")
    by_file: dict[str, int] = {}
    for x in v["topics"]:
        by_file[x["sourceFile"]] = by_file.get(x["sourceFile"], 0) + 1
    tr = next(t for t in v["transcripts"] if 5 <= by_file.get(t["name"], 0) <= 15)
    pages = []
    got: dict[int, set] = {0: set(), 1: set()}
    writes: dict[int, list] = {0: [], 1: []}
    for i in range(2):
        pg = await ctx.page("touchstones")

        async def on_resp(r, i=i):
            if "/vault/changes" in r.url:
                try:
                    got[i].update(m["id"] for m in ((await r.json()).get("upserted") or {}).get("matches", []))
                except Exception:
                    pass
        pg.on("response", lambda r, f=on_resp: asyncio.ensure_future(f(r)))
        pg.on("request", lambda r, i=i: (r.method != "GET" and "/api/v2/vault/" in r.url) and writes[i].append(r.url))
        pages.append(pg)
    before = {m["id"] for m in v["matches"]}
    job = ctx.stack.post("/hunt", {"model": "e2e", "transcript": {"id": tr["id"], "name": tr["name"]}})
    late = await ctx.page("touchstones", settle=3000)
    attached = await late.get_by_text("matches found", exact=False).count() > 0 or \
        await late.get_by_role("button", name="Finding Matches", exact=False).count() > 0
    ctx.check("a tab opened mid-hunt re-attaches", attached)
    final = ctx.stack.wait_job(job["id"], timeout=180)
    ctx.check("transcript hunt completes", final["status"] == "completed", (final.get("result") or {}).get("status", final.get("error", "")))
    await asyncio.sleep(3)
    new = {m["id"] for m in ctx.stack.get("/state/load")["matches"]} - before
    for i in range(2):
        ctx.check(f"tab {i + 1} received all {len(new)} new matches live", new <= got[i], f"{len(new & got[i])}/{len(new)}")
        ctx.check(f"tab {i + 1} wrote nothing back", not writes[i], ", ".join(writes[i][:3]))
    await late.close()
    pg = pages[0]
    await pg.get_by_role("button", name="Find Matches").first.click()
    await pg.wait_for_timeout(2000)
    active = ctx.stack.get("/hunt/active")["job"]
    ctx.check("Find Matches starts a server hunt", active is not None)
    if active:
        ctx.stack.post(f"/jobs/{active['id']}/cancel")
        await pg.wait_for_timeout(2500)
        ctx.check("cancelling shows Stopped.", await pg.get_by_text("Stopped.", exact=True).count() > 0)
    for p in pages:
        await p.close()


async def restore(ctx: Ctx):
    """Restoring a JSON backup backs up the DB, replaces the vault, and open tabs reload;
    a bulk delete backs up first."""
    pg = await ctx.page("bits")
    backup = ctx.stack.get("/state/load")
    backup.pop("revision", None)
    backup.pop("hasSnapshot", None)
    bit = backup["topics"][7]
    bit["title"] = "E2E-RESTORED"
    gone = backup["notes"].pop(0)["id"]
    r = ctx.stack.post("/vault/import", backup)
    await pg.wait_for_timeout(4000)
    after = ctx.stack.get("/state/load")
    ctx.check("restore took a DB backup", "before-import" in (r.get("backup") or ""), r.get("backup", ""))
    ctx.check("restore replaced the vault", next(x["title"] for x in after["topics"] if x["id"] == bit["id"]) == "E2E-RESTORED"
              and all(n["id"] != gone for n in after["notes"]))
    await pg.get_by_placeholder("Search bits", exact=False).first.fill("E2E-RESTORED")
    await pg.wait_for_timeout(1000)
    ctx.check("the open tab reloaded the restored vault", await pg.get_by_text("E2E-RESTORED", exact=True).count() > 0)
    await pg.close()
    names = set(os.listdir(ctx.stack.backups))
    ctx.stack.post("/vault/batch", {"matches": {"upsert": [], "delete": [m["id"] for m in after["matches"][:60]]}})
    ctx.check("a 60-match delete backs up first", any("before-bulk-delete" in n for n in set(os.listdir(ctx.stack.backups)) - names))


UNLOAD_PROBE = ("() => { const e = new Event('beforeunload', {cancelable: true}); "
                "window.dispatchEvent(e); return e.defaultPrevented; }")


async def unload(ctx: Ctx):
    """Closing a tab asks to stay only while an edit hasn't reached the server. (Checked via
    the beforeunload handler's verdict: headless Chrome doesn't surface the dialog itself.)"""
    pg = await ctx.page("notes")
    ctx.check("no prompt when everything is saved", not await pg.evaluate(UNLOAD_PROBE))
    held = []
    await pg.route("**/api/v2/vault/notes/**", lambda route: held.append(route))  # the save never arrives
    await pg.locator(GEN_BTN).first.click()
    await asyncio.sleep(0.5)
    ctx.check("prompt while an edit is unsent", await pg.evaluate(UNLOAD_PROBE), f"{len(held)} save request(s) held")
    for route in held:
        await route.continue_()
    await asyncio.sleep(1.5)
    ctx.check("no prompt once the save lands", not await pg.evaluate(UNLOAD_PROBE))
    await pg.locator(GEN_BTN).first.click()  # put it back
    await asyncio.sleep(1)
    await pg.close()


async def backend_down(ctx: Ctx):
    """With the backend down the app says so and sends no writes (runs last: stops the backend)."""
    ctx.stack.stop_backend()
    pg = await ctx.browser.new_page()
    writes = []
    pg.on("request", lambda r: (r.method != "GET" and "/api/v2/" in r.url) and writes.append(r.url))
    await pg.goto(f"{self_web()}/#bits", wait_until="domcontentloaded")
    await pg.wait_for_timeout(8000)
    bar = pg.locator(".status-bar")
    text = (await bar.inner_text()) if await bar.count() else ""
    ctx.check("load failure is shown", "Could not load your vault" in text, text[:120])
    ctx.check("no writes while the backend is down", not writes, ", ".join(writes[:3]))
    await pg.close()


ALL = [tabs, graph_png, live_sync, bits, communion, tags, detection, edits, maintenance, hunt, restore, unload, backend_down]
