"""The real backend app with its LLM swapped for a deterministic fake (no Ollama / passthru
generation, no GPU). Run by stack.py:  python fake_llm_server.py  (env: E2E_API_PORT, TOPIX_*)

Replies are keyed on a hash of the prompt, so a scenario sees the same verdicts every run.
"""

from __future__ import annotations

import asyncio
import hashlib
import os
import random

import uvicorn

from app.ml import llm


def _rng(text: str) -> random.Random:
    return random.Random(int(hashlib.md5(text.encode()).hexdigest()[:12], 16))


async def fake_structured(system, user, schema, model=None, **kw):
    await asyncio.sleep(0.2)
    r = _rng(user)
    name = schema.__name__
    if name == "HuntHits":  # hunt / live match: ~30 % of candidates are "the same joke"
        n = user.count("CANDIDATE ")
        return schema(matches=[{"candidate": i, "match_percentage": 96, "relationship": "same_bit", "reason": "e2e"}
                               for i in range(1, n + 1) if r.random() < 0.3])
    if name == "PairVerdict":  # communion / revalidation: keep half, drop half
        keep = r.random() < 0.5
        return schema(match_percentage=92 if keep else 50, relationship="same_bit" if keep else "related", reason="e2e")
    if name == "CommuneVerdict":
        return schema(**r.choice([{"user_criteria_score": 90, "generated_criteria_score": 80, "reasoning": "fits"},
                                  {"generated_criteria_score": 50, "reasoning": "meh"},
                                  {"user_criteria_score": 10, "generated_criteria_score": 20, "reasoning": "nope"}]))
    if name == "Synthesis":
        return schema(idealText="E2E IDEAL TEXT", notes="e2e")
    if name == "BitMeta":
        return schema(title="E2E Title", summary="E2E summary", tags=["e2e-tag"], keywords=["e2e"])
    if name == "TagList":
        return schema(tags=["Dark Humor", "family"])
    if name == "VerifyResult":
        k = user.count("CANDIDATE ")
        # rejects candidate 1 — unless it is the only one (keeps a fresh pair intact)
        return schema(candidates=[{"candidate": i, "accepted": i != 1 or k == 1, "relationship": "evolved", "confidence": 0.81}
                                  for i in range(1, k + 1)], group_reasoning=["E2E reason one", "E2E reason two"])
    if name == "CenterResult":
        return schema(premise="E2E PREMISE", punchline="E2E PUNCHLINE", anchors=[1], reasons=["E2E center reason"])
    if name == "BitVerdicts":  # the last bit of each batch wanders off
        import re
        nums = [int(x) for x in re.findall(r"^BIT (\d+)", user, re.M)]
        return schema(bits=[{"bit": k, "verdict": "unrelated" if k == nums[-1] else "same_bit",
                             "confidence": 15 if k == nums[-1] else 90, "reasoning": "e2e"} for k in nums])
    if name == "NameResult":
        return schema(title="E2E Autofix Title", keyword="e2e-key", themeTags=["dating", "absurdity"])
    if name == "OverlapVerdict":
        return schema(verdict="related", bits=[], reasoning="E2E related joke")
    if name == "MasterTags":
        return schema(canonical=["dating", "family", "self-deprecation", "trans", "drugs", "work"])
    raise RuntimeError(f"fake LLM has no reply for schema {name}")


async def fake_text(system, user, model=None, **kw):
    await asyncio.sleep(0.1)
    return "'E2E Name %d'" % _rng(user).randint(100, 999)


async def fake_embed(texts, model=None, batch_size=32):
    """1024-d vectors: tags/bits mentioning a master's stem point the same way; others hash."""
    out = []
    for t in texts:
        v = [0.0] * 1024
        for i, stem in enumerate(["dat", "famil", "self", "trans", "drug", "work"]):
            if stem in t.lower():
                v[i] = 1.0
                break
        else:
            h = hashlib.md5(t.encode()).digest()
            for i, byte in enumerate(h):
                v[i] = byte / 255 - 0.5
        out.append(v)
    return out


llm.ollama_client.chat_structured = fake_structured
llm.ollama_client.chat_text = fake_text
llm.ollama_client.embed_batch = fake_embed

from app.main import app  # noqa: E402  (after the patch)

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=int(os.environ.get("E2E_API_PORT", "8011")), log_level="warning")
