"""Parity: services/maintenance.py (prune / recalc) vs the browser's touchstoneDetector.js +
useCommunion handler logic, on a read-only snapshot of the live vault.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_maintenance.py
"""

from __future__ import annotations

import copy
import json
import shutil
import sqlite3
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

JS = r"""
import fs from "fs";
import { pruneWeakBits, rebuildMatchInfo, recalcMatchScores } from "%(det)s";
const D = JSON.parse(fs.readFileSync(process.argv[2]));
const CATS = ["confirmed", "possible", "rejected"];
console.log = () => {};
// = useCommunion.handlePruneTouchstone / handleMassPrune (a dissolved touchstone is dropped;
//   the hook crashed on that case)
function prune(v, tid) {
  let matches = [...v.matches];
  const after = {};
  for (const cat of CATS) {
    after[cat] = [];
    for (const ts of v.touchstones[cat] || []) {
      if (tid && ts.id !== tid) { after[cat].push(ts); continue; }
      const ids = new Set(ts.bitIds);
      const inside = matches.filter(m => ids.has(m.sourceId) && ids.has(m.targetId));
      const outside = matches.filter(m => !(ids.has(m.sourceId) && ids.has(m.targetId)));
      const { updated } = recalcMatchScores(inside, v.topics);
      matches = [...outside, ...updated];
      const { pruned } = pruneWeakBits(rebuildMatchInfo(ts, updated), matches, v.topics);
      if (!pruned) continue;
      const keep = new Set(pruned.bitIds);
      after[cat].push(rebuildMatchInfo(pruned, matches.filter(m => keep.has(m.sourceId) && keep.has(m.targetId))));
    }
  }
  return { matches, touchstones: after };
}
// = handleRecalcScores / handleRecalcBitConnections
function recalc(v, bitId) {
  let matches;
  let touched = () => true;
  if (bitId) {
    const mine = v.matches.filter(m => m.sourceId === bitId || m.targetId === bitId);
    const others = v.matches.filter(m => m.sourceId !== bitId && m.targetId !== bitId);
    matches = [...others, ...recalcMatchScores(mine, v.topics).updated];
    touched = (t) => t.bitIds.includes(bitId);
  } else {
    matches = recalcMatchScores(v.matches, v.topics).updated;
  }
  const touchstones = {};
  for (const cat of CATS) touchstones[cat] = (v.touchstones[cat] || []).map(t => touched(t) ? rebuildMatchInfo(t, matches) : t);
  return { matches, touchstones };
}
const out = {};
for (const [name, c] of Object.entries(D.cases)) {
  const v = D.vaults[c.vault];
  out[name] = c.kind === "prune" ? prune(v, c.arg) : recalc(v, c.arg);
}
process.stdout.write(JSON.stringify(out));
"""


def canon(x):
    if isinstance(x, float) and x.is_integer():
        return int(x)
    if isinstance(x, dict):
        return {k: canon(v) for k, v in x.items()}
    if isinstance(x, list):
        return [canon(v) for v in x]
    return x


def main() -> int:
    from app.config import settings
    tmp = Path(tempfile.mkdtemp())
    try:
        src = sqlite3.connect(f"file:{settings.db_path}?mode=ro", uri=True)
        dst = sqlite3.connect(tmp / "snap.db")
        src.backup(dst)
        src.close()
        dst.close()
        settings.db_path = tmp / "snap.db"
        from app.db.connection import get_conn
        from app.services.maintenance import compute_prune, compute_recalc
        from app.services.vault_model import read_vault

        with get_conn() as conn:
            live = read_vault(conn)
        # A variant that forces pruning: strip core bits so anchors come from the strongest pair
        stripped = copy.deepcopy(live)
        for t in stripped["touchstones"]["confirmed"][::4]:
            t["coreBitIds"] = []
            for i in t.get("instances") or []:
                i.pop("communionStatus", None)
        vaults = {"live": live, "stripped": stripped}
        busiest = max(live["touchstones"]["confirmed"], key=lambda t: len(t["bitIds"]))
        counts: dict[str, int] = {}
        for m in live["matches"]:
            for x in (m["sourceId"], m["targetId"]):
                counts[x] = counts.get(x, 0) + 1
        bit = max(counts, key=counts.get)
        cases = {
            "mass prune (live)": {"vault": "live", "kind": "prune", "arg": None},
            "mass prune (cores stripped)": {"vault": "stripped", "kind": "prune", "arg": None},
            "prune one touchstone": {"vault": "stripped", "kind": "prune", "arg": stripped["touchstones"]["confirmed"][0]["id"]},
            "prune the biggest touchstone": {"vault": "live", "kind": "prune", "arg": busiest["id"]},
            "recalc all matches": {"vault": "live", "kind": "recalc", "arg": None},
            "recalc one bit's connections": {"vault": "live", "kind": "recalc", "arg": bit},
        }
        data = tmp / "in.json"
        data.write_text(json.dumps({"vaults": vaults, "cases": cases}))
        script = tmp / "run.mjs"
        script.write_text(JS % {"det": ROOT / "src/engine/touchstoneDetector.js"})
        js = json.loads(subprocess.run(["node", str(script), str(data)], check=True, capture_output=True, text=True).stdout)

        ok = True
        for name, c in cases.items():
            v = vaults[c["vault"]]
            bits = {b["id"]: b for b in v["topics"]}
            if c["kind"] == "prune":
                matches, after, st = compute_prune(v, bits, c["arg"])
                detail = f"{st['removedBits']} bits pruned, {st['capped']} scores capped"
            else:
                matches, after, st, n = compute_recalc(v, bits, c["arg"])
                detail = f"{st['capped']} capped of {n}"
            after = {k: after[k] for k in ("confirmed", "possible", "rejected")}
            same_m = canon({m["id"]: m for m in matches}) == canon({m["id"]: m for m in js[name]["matches"]})
            # rejected touchstones are memories, never pruned (the JS reference predates that): they
            # must come out exactly as they went in; the rest must match the reference
            same_t = (all(canon(after[c]) == canon(js[name]["touchstones"][c]) for c in ("confirmed", "possible"))
                      and canon(after["rejected"]) == canon(v["touchstones"].get("rejected") or [] if c["kind"] == "prune"
                                                            else js[name]["touchstones"]["rejected"]))
            ok &= same_m and same_t
            if not same_t:
                for cat in ("confirmed", "possible"):
                    J, P = js[name]["touchstones"][cat], after[cat]
                    if len(J) != len(P):
                        print("   ", cat, "count", len(J), len(P)); break
                    diff = next(((a, b) for a, b in zip(J, P) if canon(a) != canon(b)), None)
                    if diff:
                        a, b = canon(diff[0]), canon(diff[1])
                        keys = [k for k in set(a) | set(b) if a.get(k) != b.get(k)]
                        print("   ", cat, a.get("name"), "differs in", keys)
                        for k in keys[:2]:
                            if k == "instances":
                                for x, y in zip(a[k], b[k]):
                                    if x != y: print("      js", x, "\n      py", y); break
                            elif k == "matchInfo":
                                print("      ", {kk: (a[k].get(kk), b[k].get(kk)) for kk in set(a[k]) | set(b[k]) if a[k].get(kk) != b[k].get(kk)})
                            else:
                                print("      js", str(a.get(k))[:150], "\n      py", str(b.get(k))[:150])
                        break
            print(f"{'identical' if same_m and same_t else 'DIFFERENT'}  {name}: matches {'=' if same_m else '≠'}, "
                  f"touchstones {'=' if same_t else '≠'}  ({detail})")
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
