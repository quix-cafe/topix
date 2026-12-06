"""Keeping explicit material away from external models that refuse it (Gemini, …).

A whole batch is refused when one note in it trips the provider's filter, so:
- notes matching EXPLICIT are never sent to an external provider;
- a refused batch is asked again as four parts, and a part refused again once more as four
  parts: no text is sent more than MAX_TRIES times (resending refused text risks the chat being
  locked). What is still refused is skipped for this run only; later runs send it again.
Local runs are unaffected.
"""

from __future__ import annotations

import re
from typing import Awaitable, Callable, TypeVar

# Words that get a batch refused. Extend as more turn up.
EXPLICIT = re.compile(r"\brap(e|ed|es|ing|ist|ists|ey)\b", re.I)
REFUSAL = re.compile(r"go against my guidelines|try something else\?|can't help with (that|this)|cannot help with (that|this)"
                     r"|I'm not able to help with|isn't something I can help", re.I)

T = TypeVar("T")


def is_refusal(text: str | None) -> bool:
    """A short reply that declines instead of answering."""
    t = (text or "").strip()
    return bool(t) and len(t) < 600 and "{" not in t and bool(REFUSAL.search(t))


def split_sendable(items: list[dict], provider: str, text_of: Callable[[dict], str]) -> tuple[list[dict], list[dict]]:
    """(send, held back) — held back: explicit. Local sends all."""
    if provider == "local":
        return items, []
    send, held = [], []
    for it in items:
        (held if EXPLICIT.search(text_of(it) or "") else send).append(it)
    return send, held


SPLIT = 4      # a refused batch is asked again as this many parts
MAX_TRIES = 3  # no text is sent more often than this: the batch, a quarter of it, a quarter of that


async def ask_splitting(batch: list[T], ask: Callable[[list[T], bool], Awaitable[str]],
                        on_refused: Callable[[list[T]], None], tries: int = MAX_TRIES,
                        full: bool = False) -> list[tuple[list[T], str]]:
    """Ask for a batch; if the provider refuses, ask again in SPLIT parts (with the full
    instructions — the refused message may not count as context), and so on until a text has
    been sent `tries` times. A part still refused then goes to `on_refused`, for this run only.
    Returns (part, reply) pairs for everything answered."""
    text = await ask(batch, full)
    if not is_refusal(text):
        return [(batch, text)]
    if tries <= 1 or len(batch) == 1:  # out of tries, or a lone note: resending it changes nothing
        on_refused(batch)
        return []
    size = -(-len(batch) // SPLIT)
    out: list[tuple[list[T], str]] = []
    for part in (batch[i:i + size] for i in range(0, len(batch), size)):
        out += await ask_splitting(part, ask, on_refused, tries - 1, True)
    return out
