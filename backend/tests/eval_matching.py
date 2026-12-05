"""Matching evaluation on a read-only snapshot of the live vault.

Ground truth comes from the user's own decisions:
  positives        — cross-transcript pairs inside a confirmed touchstone
  hard negatives   — a bit the user removed from a touchstone vs that touchstone's members;
                     pairs inside a rejected touchstone
  confusers        — retrieval candidates that belong to a *different* confirmed touchstone
                     (same topic, different joke — the failure the prompts warn about)

Caveat: confirmed touchstones were found by this pipeline, so recall here is recall *of what it
already found*; it favours the configuration that built them. Use it to compare variants and
stages, and the review list (stage D) to look for jokes it never matched.

Stages
  A  retrieval: recall of true co-members among the candidates (several embedding variants,
     written into the snapshot and measured through the real retrieval code)
  B  judge: the hunt's LLM judge (prompt + overlap cap) on labelled pairs   [--judge N]
  C  clustering: Leiden communities vs confirmed touchstones (pair precision / recall)
  D  review list: strongest retrieval pairs with no match and no label     [markdown]

    PYTHONPATH=backend backend/.venv/bin/python backend/tests/eval_matching.py \
        [--variants current,text,text-instruct,text-instruct-4b] [--queries 600] \
        [--judge 30 --model qwen3.5:9b] [--report docs/eval/matching-<date>.md]
"""

from __future__ import annotations

import argparse
import asyncio
import random
import shutil
import sqlite3
import sys
import tempfile
import time
from datetime import date
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
INSTRUCTION = ("Given a transcript of a stand-up comedy bit, retrieve other performances of the same joke "
               "(same premise and punchline), not merely bits on the same topic")
VARIANTS = {
    # name: (text builder, embedding model, add instruction)
    "current": None,  # the vectors already stored (Title + Summary + Text, no instruction)
    "text": ("text", "qwen3-embedding:0.6b", False),
    "text-instruct": ("text", "qwen3-embedding:0.6b", True),
    "text-instruct-4b": ("text", "qwen3-embedding:4b", True),
}


def snapshot() -> tuple[Path, Path]:
    from app.config import settings
    tmp = Path(tempfile.mkdtemp())
    snap = tmp / "snap.db"
    src = sqlite3.connect(f"file:{settings.db_path}?mode=ro", uri=True)
    dst = sqlite3.connect(snap)
    src.backup(dst)
    src.close()
    dst.close()
    settings.db_path = snap
    return tmp, snap


def labels(conn) -> dict:
    bits = {r["id"]: dict(r) for r in conn.execute("SELECT id, title, full_text, source_file FROM bits")}
    def members(cat):
        out: dict[str, list[str]] = {}
        for r in conn.execute("SELECT tb.touchstone_id, tb.bit_id FROM touchstone_bits tb JOIN touchstones t "
                              "ON t.id = tb.touchstone_id WHERE t.category = ? ORDER BY tb.rowid", (cat,)):
            if r[1] in bits:
                out.setdefault(r[0], []).append(r[1])
        return out
    confirmed, rejected = members("confirmed"), members("rejected")
    ts_of: dict[str, set[str]] = {}
    for tid, ms in confirmed.items():
        for b in ms:
            ts_of.setdefault(b, set()).add(tid)
    removed = [(r[0], r[1]) for r in conn.execute("SELECT touchstone_id, bit_id FROM touchstone_removed_bits") if r[1] in bits]
    matched = {":".join(sorted((r[0], r[1]))) for r in conn.execute("SELECT source_id, target_id FROM matches")}
    return {"bits": bits, "confirmed": confirmed, "rejected": rejected, "ts_of": ts_of,
            "removed": removed, "matched": matched}


def same_joke(L, a, b) -> bool:
    return bool(L["ts_of"].get(a, set()) & L["ts_of"].get(b, set()))


def other_joke(L, a, b) -> bool:
    """Both in confirmed touchstones, never the same one."""
    return bool(L["ts_of"].get(a)) and bool(L["ts_of"].get(b)) and not same_joke(L, a, b)


# ─── A. retrieval ───────────────────────────────────────────────────────────────

async def write_variant(conn, L, spec) -> float:
    from app.db.connection import serialize_f32
    from app.ml.llm import ollama_client
    _, model, instruct = spec
    ids = list(L["bits"])
    texts = []
    for i in ids:
        t = (L["bits"][i]["full_text"] or "").strip() or (L["bits"][i]["title"] or "")
        texts.append(f"Instruct: {INSTRUCTION}\nQuery:{t}" if instruct else t)
    t0 = time.time()
    vecs = await ollama_client.embed_batch(texts, model=model, batch_size=16)
    took = time.time() - t0
    conn.execute("DELETE FROM bits_vec")
    for i, v in zip(ids, vecs):
        v = np.asarray(v, dtype=np.float32)[:1024]  # Qwen3-Embedding is Matryoshka-trained: truncation is supported
        v = v / (np.linalg.norm(v) or 1.0)
        conn.execute("INSERT INTO bits_vec (bit_id, embedding) VALUES (?, ?)", (i, serialize_f32(v.tolist())))
    conn.commit()
    return took


def eval_retrieval(conn, L, queries) -> dict:
    from app.ml.retrieval import find_hybrid_bit_candidates
    out = {}
    for label, kw in (("hybrid", {}), ("dense", {"dense_weight": 1.0, "bm25_weight": 0.0})):
        acc = {k: [0, 0] for k in (16, 32, 50)}
        any16 = n = 0
        confusers = shown = 0
        for b in queries:
            gold = {m for t in L["ts_of"][b] for m in L["confirmed"][t]
                    if m != b and L["bits"][m]["source_file"] != L["bits"][b]["source_file"]}
            if not gold:
                continue
            n += 1
            got = [c.bit_id for c in find_hybrid_bit_candidates(conn, source_bit_id=b, top_k=50,
                                                                cross_transcript_only=True, min_hybrid_score=0.0, **kw)]
            for k in acc:
                acc[k][0] += len(gold & set(got[:k]))
                acc[k][1] += min(len(gold), k)
            any16 += bool(gold & set(got[:16]))
            top = got[:16]
            confusers += sum(1 for c in top if other_joke(L, b, c))
            shown += len(top)
        out[label] = {**{f"recall@{k}": acc[k][0] / max(1, acc[k][1]) for k in acc},
                      "any@16": any16 / max(1, n), "confusers@16": confusers / max(1, shown), "queries": n}
    return out


# ─── B. judge ───────────────────────────────────────────────────────────────────

def judge_batches(conn, L, n_batches: int, rng: random.Random) -> list[tuple[str, list[tuple[str, str]]]]:
    """[(source bit, [(candidate, label)])] mixing positives, removed-bit, rejected and confuser negatives."""
    from app.ml.retrieval import find_hybrid_bit_candidates
    bits = L["bits"]
    sources = [b for b in L["ts_of"] if (bits[b]["full_text"] or "").strip()]
    rng.shuffle(sources)
    removed_by_ts: dict[str, list[str]] = {}
    for tid, bid in L["removed"]:
        removed_by_ts.setdefault(tid, []).append(bid)
    batches = []
    for b in sources:
        if len(batches) >= n_batches:
            break
        sf = bits[b]["source_file"]
        tids = list(L["ts_of"][b])
        pos = [m for t in tids for m in L["confirmed"][t] if m != b and bits[m]["source_file"] != sf]
        rem = [r for t in tids for r in removed_by_ts.get(t, []) if bits[r]["source_file"] != sf]
        conf = [c.bit_id for c in find_hybrid_bit_candidates(conn, source_bit_id=b, top_k=16, cross_transcript_only=True,
                                                            min_hybrid_score=0.0) if other_joke(L, b, c.bit_id)]
        cands = [(c, "positive") for c in rng.sample(pos, min(2, len(pos)))]
        cands += [(c, "removed") for c in rng.sample(rem, min(1, len(rem)))]
        cands += [(c, "confuser") for c in conf[: 5 - len(cands)]]
        if not any(l == "positive" for _, l in cands) or len(cands) < 3:
            continue
        rng.shuffle(cands)
        batches.append((b, cands))
    for tid, ms in L["rejected"].items():  # a few rejected-touchstone pairs too
        if len(batches) >= n_batches + 5 or len(ms) < 2:
            continue
        cands = [(m, "rejected") for m in ms[1:6] if bits[m]["source_file"] != bits[ms[0]]["source_file"]]
        if cands:
            batches.append((ms[0], cands))
    return batches


async def eval_judge(conn, L, n_batches: int, model: str | None) -> dict:
    from app.services.hunt import batch_prompt, judge_batch, recalc_match_scores
    rng = random.Random(7)
    batches = judge_batches(conn, L, n_batches, rng)
    tally = {"raw": {}, "capped": {}}
    seconds = []
    for src, cands in batches:
        bs = L["bits"]
        s = {"id": src, "title": bs[src]["title"] or "", "fullText": bs[src]["full_text"] or ""}
        cs = [{"id": c, "title": bs[c]["title"] or "", "fullText": bs[c]["full_text"] or ""} for c, _ in cands]
        t0 = time.time()
        try:
            raw, _ = await judge_batch(s, cs, model, batch_prompt(s, cs))
        except Exception as exc:
            print("  judge error:", exc)
            continue
        seconds.append(time.time() - t0)
        capped = recalc_match_scores(raw, {x["id"]: x["fullText"] for x in (s, *cs)})
        for name, found in (("raw", raw), ("capped", capped)):
            hit = {m["targetId"] for m in found}
            for c, lab in cands:
                t = tally[name].setdefault(lab, [0, 0])
                t[0] += c in hit
                t[1] += 1
    res = {"batches": len(seconds), "sec_per_batch": sum(seconds) / max(1, len(seconds))}
    for name, t in tally.items():
        tp, npos = t.get("positive", [0, 0])
        fp = sum(v[0] for k, v in t.items() if k != "positive")
        res[name] = {"recall": tp / max(1, npos), "precision": tp / max(1, tp + fp),
                     **{f"fp_rate_{k}": v[0] / max(1, v[1]) for k, v in t.items() if k != "positive"},
                     "counts": {k: f"{v[0]}/{v[1]}" for k, v in t.items()}}
    return res


# ─── C. clustering ──────────────────────────────────────────────────────────────

def eval_clustering(conn, L) -> dict:
    from app.services.touchstone_detection import leiden_detect
    from app.services.vault_model import read_vault
    v = read_vault(conn)
    det = leiden_detect(v["topics"], v["matches"])
    in_conf = set(L["ts_of"])
    pred = set()
    for c in det["possible"]:
        ms = [b for b in c["bitIds"] if b in in_conf]
        pred |= {(a, b) if a < b else (b, a) for i, a in enumerate(ms) for b in ms[i + 1:]}
    gold = set()
    for ms in L["confirmed"].values():
        gold |= {(a, b) if a < b else (b, a) for i, a in enumerate(ms) for b in ms[i + 1:]}
    tp = len(pred & gold)
    p, r = tp / max(1, len(pred)), tp / max(1, len(gold))
    return {"clusters": len(det["possible"]), "pair_precision": p, "pair_recall": r,
            "pair_f1": 2 * p * r / max(1e-9, p + r)}


# ─── D. review list ─────────────────────────────────────────────────────────────

def review_list(conn, L, n: int = 30) -> list[dict]:
    from app.ml.retrieval import find_hybrid_bit_candidates
    neg = set()
    for tid, bid in L["removed"]:
        for m in L["confirmed"].get(tid, []):
            neg.add(":".join(sorted((m, bid))))
    seen, rows = set(), []
    for b, info in L["bits"].items():
        if len((info["full_text"] or "").split()) < 40:
            continue
        for c in find_hybrid_bit_candidates(conn, source_bit_id=b, top_k=3, cross_transcript_only=True, min_hybrid_score=0.0):
            key = ":".join(sorted((b, c.bit_id)))
            if key in seen or key in L["matched"] or key in neg or same_joke(L, b, c.bit_id):
                continue
            seen.add(key)
            rows.append({"a": b, "b": c.bit_id, "score": c.hybrid_score, "dense": c.dense_score, "bm25": c.bm25_score})
    rows.sort(key=lambda r: -r["score"])
    return rows[:n]


# ─── report ─────────────────────────────────────────────────────────────────────

def pct(x: float) -> str:
    return f"{x * 100:.1f}%"


async def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--variants", default="current,text,text-instruct,text-instruct-4b")
    ap.add_argument("--queries", type=int, default=600)
    ap.add_argument("--judge", type=int, default=0, help="LLM judge batches (0 = skip)")
    ap.add_argument("--model", default=None)
    ap.add_argument("--report", default=str(ROOT / f"docs/eval/matching-{date.today()}.md"))
    args = ap.parse_args()

    tmp, _ = snapshot()
    try:
        from app.db.connection import get_conn
        lines = [f"# Matching evaluation — {date.today()}", "",
                 "Snapshot of the live vault; labels = confirmed / rejected touchstones and removed bits. "
                 "Recall is recall of what the pipeline already found (see `backend/tests/eval_matching.py`).", ""]
        with get_conn() as conn:
            L = labels(conn)
            rng = random.Random(1)
            queries = [b for b in L["ts_of"]]
            rng.shuffle(queries)
            queries = queries[: args.queries]
            lines += [f"{len(L['confirmed'])} confirmed touchstones, {sum(map(len, L['confirmed'].values()))} memberships, "
                      f"{len(L['removed'])} removed bits, {len(L['rejected'])} rejected touchstones; {len(queries)} query bits.", ""]

            # C and D on the stored vectors first
            c = eval_clustering(conn, L)
            print("C clustering:", {k: (round(v, 3) if isinstance(v, float) else v) for k, v in c.items()})
            review = review_list(conn, L)
            judge_lines: list[str] = []
            # B runs on the stored vectors (stage A overwrites them in the snapshot)
            if args.judge:
                print(f"B judge: {args.judge} batches with {args.model or 'default model'}…", flush=True)
                j = await eval_judge(conn, L, args.judge, args.model)
                print("B", j)
                judge_lines = ["", "## B. Judge (hunt prompt)", "",
                          f"{j['batches']} batches, {j['sec_per_batch']:.1f}s per batch, model `{args.model or 'default'}`. "
                          "*raw* = LLM verdicts (≥ 75 % same_bit/evolved); *capped* = after the word-overlap cap.", "",
                          "| | precision | recall | FP removed-bit | FP rejected | FP confuser | counts (hit/total) |",
                          "|---|---|---|---|---|---|---|"]
                for name in ("raw", "capped"):
                    m = j[name]
                    judge_lines.append(f"| {name} | {pct(m['precision'])} | {pct(m['recall'])} | "
                                 f"{pct(m.get('fp_rate_removed', 0))} | {pct(m.get('fp_rate_rejected', 0))} | "
                                 f"{pct(m.get('fp_rate_confuser', 0))} | {m['counts']} |")


            lines += ["## A. Retrieval", "",
                      "Recall@k is capped at k per query (a 40-member touchstone can't fit in 16 slots). "
                      "*any@16* = a true co-member is among the 16 the judge sees. "
                      "*confusers@16* = share of those 16 that belong to a different confirmed touchstone (lower is better).", "",
                      "| variant | mode | recall@16 | recall@32 | recall@50 | any@16 | confusers@16 | embed time |",
                      "|---|---|---|---|---|---|---|---|"]
            for name in args.variants.split(","):
                spec = VARIANTS[name]
                took = 0.0
                if spec is not None:
                    print(f"A embedding variant {name}…", flush=True)
                    took = await write_variant(conn, L, spec)
                r = eval_retrieval(conn, L, queries)
                for mode, m in r.items():
                    print(f"A {name:18s} {mode:6s} " + "  ".join(f"{k} {pct(v) if isinstance(v, float) else v}" for k, v in m.items()))
                    lines.append(f"| {name} | {mode} | {pct(m['recall@16'])} | {pct(m['recall@32'])} | {pct(m['recall@50'])} | "
                                 f"{pct(m['any@16'])} | {pct(m['confusers@16'])} | {f'{took:.0f}s' if took else '—'} |")

            lines += judge_lines
            lines += ["", "## C. Clustering (Leiden on current matches vs confirmed touchstones)", "",
                      f"{c['clusters']} clusters · pair precision {pct(c['pair_precision'])} · pair recall "
                      f"{pct(c['pair_recall'])} · F1 {pct(c['pair_f1'])}", "",
                      "## D. Review list — strongest unmatched, unlabelled pairs (stored vectors)", "",
                      "Same joke or not? Hand-check these to estimate what the pipeline misses.", ""]
            for i, r in enumerate(review, 1):
                a, b = L["bits"][r["a"]], L["bits"][r["b"]]
                snip = lambda t: " ".join((t or "").split()[:45])
                lines += [f"{i}. **{a['title']}** ↔ **{b['title']}** (hybrid {r['score']:.2f}, dense {r['dense']:.2f}, bm25 {r['bm25']:.2f})",
                          f"   - A ({a['source_file']}): {snip(a['full_text'])}…",
                          f"   - B ({b['source_file']}): {snip(b['full_text'])}…"]
        out = Path(args.report)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text("\n".join(lines) + "\n")
        print("report:", out)
        return 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
