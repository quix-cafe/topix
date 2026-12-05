"""Edge weighting for Leiden touchstone clustering (services/touchstone_detection.py)."""

from __future__ import annotations


def edge_score(relationship: str, match_percentage: int) -> float:
    rel_weight = {"same_bit": 1.0, "evolved": 0.8}.get(relationship, 0.0)
    return float(match_percentage) * rel_weight
