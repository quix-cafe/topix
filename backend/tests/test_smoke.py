"""End-to-end smoke test for Topix v2 API, hybrid retrieval, Leiden clustering, and optional live Ollama."""

from __future__ import annotations

import argparse
import asyncio
import time

import httpx

from app.db.connection import get_conn
from app.main import app
from app.ml.matcher import judge_bit_candidates
from app.ml.parser import parse_transcript_indexed
from app.ml.retrieval import find_hybrid_bit_candidates


def run_unit_checks() -> None:
    from app.ml.llm import extract_json_object, parse_passthru_model
    from app.ml.parser import uncovered_gaps

    assert parse_passthru_model("qwen3.5:9b") is None
    assert parse_passthru_model("gemini:neon-high") == ("gemini", "neon", "high")
    assert parse_passthru_model("claude") == ("claude", None, None)
    assert extract_json_object('<think>x</think>```json\n{"a": 1}\n``` ok') == '{"a": 1}'
    text = "# heading line\n\n" + "joke " * 20 + "\n\n[[audio.m4a]]\n"
    start = text.index("joke")
    assert uncovered_gaps(text, [(start, start + 100)]) == []          # only scaffolding left
    assert uncovered_gaps(text, []) == [(0, len(text.rstrip()))]
    print("UNIT CHECKS: ok")


async def run_offline_smoke() -> str:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        r = await client.get("/api/v2/health")
        assert r.status_code == 200, r.text
        h = r.json()
        print("HEALTH STATS:", h["stats"])
        assert h["stats"]["bits"] > 0, "empty topix_v2.db — import a backup first"
        assert 0 < h["stats"]["embedded_bits"] <= h["stats"]["bits"]
        # Merged health: system stats + the v2 engine fields the frontend probes
        assert h["engine"] == "topix-v2" and "ollama_healthy" in h

        t0 = time.perf_counter()
        r = await client.get("/api/v2/bits/search", params={"q": "bathroom bouncer", "limit": 5})
        assert r.status_code == 200
        sr = r.json()
        titles = [x["title"] for x in sr["results"][:3]]
        print(f"FTS5 SEARCH ({(time.perf_counter()-t0)*1000:.1f}ms): {sr['count']} hits -> {titles}")

        ub = (await client.get("/api/v2/bits", params={"unassigned_only": True, "limit": 5})).json()["bits"]
        sample_bit_id = ub[0]["id"]
        print(f"Unassigned bits sample: first={sample_bit_id} ({ub[0]['title']})")

        t0 = time.perf_counter()
        cands = (await client.get(f"/api/v2/bits/{sample_bit_id}/candidates")).json()
        dt_ms = (time.perf_counter() - t0) * 1000
        print(f"HYBRID CANDIDATES ({dt_ms:.1f}ms) for {cands['title']!r}:")
        print(
            "  Nearest touchstones:",
            [(t["name"], t["cosine_score"]) for t in cands["nearest_touchstones"][:3]],
        )
        print(
            "  Top hybrid bits:",
            [
                (b["title"], b["hybrid_score"], b["dense_score"], b["bm25_score"])
                for b in cands["hybrid_bit_candidates"][:3]
            ],
        )

        t0 = time.perf_counter()
        det = (await client.post("/api/v2/touchstones/detect", json={"persist_possible": False})).json()
        dt_ms = (time.perf_counter() - t0) * 1000
        print(
            f"LEIDEN DETECT ({dt_ms:.1f}ms): "
            f"{len(det['confirmed_additions'])} confirmed_additions, "
            f"{len(det['possible_clusters'])} possible_clusters"
        )
        for a in det["confirmed_additions"][:3]:
            print(
                f"  + confirmed addition: {a['bit_title']!r} -> {a['touchstone_name']!r} "
                f"(edges={a['supporting_edges']}, best={a['best_score']})"
            )
        for c in det["possible_clusters"][:3]:
            print(
                f"  + possible cluster: {c['suggested_name']!r} "
                f"(size={c['size']}, sources={c['source_count']}, avg_conf={c['avg_confidence']})"
            )
        return sample_bit_id


async def run_live_ollama_smoke(sample_bit_id: str) -> None:
    print("\n--- LIVE OLLAMA STRUCTURED TESTS (qwen3.5:9b + native JSON Schema) ---")
    with get_conn() as conn:
        # 1. Single-pass sentence-indexed parse on a real ~5k-7k char transcript
        tr = conn.execute(
            "SELECT id, name, text FROM transcripts WHERE LENGTH(text) BETWEEN 4500 AND 7500 LIMIT 1"
        ).fetchone()
        assert tr is not None
        t0 = time.perf_counter()
        utts, bits = await parse_transcript_indexed(
            transcript_text=tr["text"],
            transcript_id=tr["id"],
            source_file=tr["name"],
        )
        dt = time.perf_counter() - t0
        covered = sum(b["end_char"] - b["start_char"] for b in bits)
        overlaps = sum(
            1 for i in range(1, len(bits)) if bits[i]["start_char"] < bits[i - 1]["end_char"]
        )
        print(
            f"SINGLE-PASS PARSE: {tr['name']!r} ({len(tr['text'])} chars, {len(utts)} utterances) "
            f"-> {len(bits)} bits in {dt:.1f}s | overlaps={overlaps} | char_span={covered}/{len(tr['text'])}"
        )
        for b in bits[:5]:
            print(
                f"  [{b['start_utterance_idx']}..{b['end_utterance_idx']}] "
                f"({b['start_char']}:{b['end_char']}) {b['title']!r} | tags={b['tags'][:4]}"
            )

        # 2. Structured LLM match judge on a real bit vs top 4 hybrid candidates
        src = dict(
            conn.execute(
                "SELECT id, title, full_text, source_file FROM bits WHERE id = ?",
                (sample_bit_id,),
            ).fetchone()
        )
        cands = find_hybrid_bit_candidates(conn, sample_bit_id, top_k=4, cross_transcript_only=True)
        t0 = time.perf_counter()
        hits = await judge_bit_candidates(src, cands, verify_borderline=True)
        dt = time.perf_counter() - t0
        print(
            f"\nSTRUCTURED MATCH JUDGE ({dt:.1f}s): {src['title']!r} vs {len(cands)} hybrid candidates -> {len(hits)} match(es)"
        )
        for h in hits:
            print(
                f"  MATCH {h['match_percentage']}% ({h['relationship']}): "
                f"punchline={h['shared_punchline']!r} | reason={h['reason']}"
            )


async def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--live", action="store_true", help="Also run live Ollama structured parse & match test")
    args = parser.parse_args()
    run_unit_checks()
    sample_bit_id = await run_offline_smoke()
    if args.live:
        await run_live_ollama_smoke(sample_bit_id)


if __name__ == "__main__":
    asyncio.run(main())
