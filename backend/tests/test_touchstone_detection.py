"""Parity: the server's touchstone assembly + flow relations must equal the browser's.

Runs the Python port (services/touchstone_detection.py) and the reference JS
(tests/reference/touchstoneAssembler.js + src/engine/flowRelations.js, via node) on the live
vault (read-only snapshot) in several scenarios and requires identical output.

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/test_touchstone_detection.py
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
import { assembleAndMergeTouchstones } from "%(ref)s";
import { autoRelateTouchstones } from "%(flow)s";
const D = JSON.parse(fs.readFileSync(process.argv[2]));
const cache = new Map(D.cache);
const findCachedName = (bitIds) => {
  const idSet = new Set(bitIds); const exact = [...bitIds].sort().join(",");
  if (cache.has(exact)) return cache.get(exact);
  let best = null, bestOverlap = 0;
  for (const [key, name] of cache.entries()) {
    const ids = key.split(","); const o = ids.filter((id) => idSet.has(id)).length;
    if (o / Math.max(idSet.size, ids.length) >= 0.5 && o > bestOverlap) { bestOverlap = o; best = name; }
  }
  return best;
};
console.log = () => {};
const out = {};
for (const [name, prev] of Object.entries(D.scen)) {
  const a = assembleAndMergeTouchstones({ detected: D.detected, previousTouchstones: prev, topics: D.topics, matches: D.matches, findCachedName });
  a._unlinkedPairs = prev._unlinkedPairs || [];
  out[name] = autoRelateTouchstones(a, D.topics);
}
process.stdout.write(JSON.stringify(out));
"""


def _canon(x):
    """JSON-equal form: JS writes 1.0 as 1. `rejectedMemory` (what a rejection remembers about its
    bits, so it survives re-parses) is new on the Python side and not part of the JS reference."""
    if isinstance(x, float) and x.is_integer():
        return int(x)
    if isinstance(x, dict):
        return {k: _canon(v) for k, v in x.items() if k != "rejectedMemory"}
    if isinstance(x, list):
        return [_canon(v) for v in x]
    return x


def main() -> int:
    from app.config import settings

    tmp = Path(tempfile.mkdtemp())
    try:
        snap = tmp / "snap.db"
        src = sqlite3.connect(f"file:{settings.db_path}?mode=ro", uri=True)
        dst = sqlite3.connect(snap)
        src.backup(dst)
        src.close()
        dst.close()
        settings.db_path = snap

        from app.db.connection import get_conn
        from app.services.touchstone_detection import assemble_and_merge, auto_relate, leiden_detect
        from app.services.vault_model import read_vault

        with get_conn() as conn:
            v = read_vault(conn)
        topics, matches, ts = v["topics"], v["matches"], v["touchstones"]
        detected = leiden_detect(topics, matches)
        cache = {",".join(sorted(t["bitIds"])): "CACHED " + t["name"] for t in ts["possible"][:40] + ts["confirmed"][:20]}
        for d in detected["possible"][:30]:
            cache[",".join(sorted(d["bitIds"][: max(1, len(d["bitIds"]) - 1)]))] = "PARTIAL " + d["name"]

        def strip(prev, k):
            p = copy.deepcopy(prev)
            for cat in ("confirmed", "possible"):
                for t in p[cat][::3]:
                    drop = set(t["bitIds"][-k:])
                    t["bitIds"] = [i for i in t["bitIds"] if i not in drop]
                    t["instances"] = [i for i in t.get("instances") or [] if i["bitId"] not in drop]
            return p

        scen = {
            "live": ts,
            "members stripped": strip(ts, 2),
            "no previous": {"confirmed": [], "possible": [], "rejected": []},
            "half possibles + rejections": {**copy.deepcopy(ts), "possible": ts["possible"][::2],
                                            "rejected": ts["rejected"] + [{**d, "id": "rej-" + d["id"]} for d in detected["possible"][5:10]]},
        }
        py = {}
        for name, prev in scen.items():
            a = assemble_and_merge(detected, prev, topics, matches, cache)
            a["_unlinkedPairs"] = prev.get("_unlinkedPairs") or []
            py[name] = auto_relate(a, topics)

        data = tmp / "in.json"
        data.write_text(json.dumps({"topics": topics, "matches": matches, "detected": detected,
                                    "cache": list(cache.items()), "scen": scen}))
        script = tmp / "run.mjs"
        script.write_text(JS % {"ref": ROOT / "backend/tests/reference/touchstoneAssembler.js",
                                "flow": ROOT / "src/engine/flowRelations.js"})
        js = json.loads(subprocess.run(["node", str(script), str(data)], check=True, capture_output=True, text=True).stdout)

        ok = True
        for name in scen:
            same = json.dumps(_canon(js[name]), sort_keys=True) == json.dumps(_canon(py[name]), sort_keys=True)
            ok &= same
            counts = "/".join(str(len(py[name].get(c) or [])) for c in ("confirmed", "possible", "rejected"))
            print(f"{name}: {'identical' if same else 'DIFFERENT'} ({counts} c/p/r)")
        return 0 if ok else 1
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
