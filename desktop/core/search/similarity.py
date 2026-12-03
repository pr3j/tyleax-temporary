"""
Tyleax Core - Similarity Engine & Typography Graph

Part 5's philosophy applies here as much as to search: similarity has to
be explainable, so this is a weighted comparison across the same Layer 1
metadata + Layer 3 measurements every font already has - not a learned
embedding. Every similarity score comes with the specific dimensions
that drove it, in plain language, the same way search results do.

The Typography Graph (font_relationships, Stage 3's schema) is fed by
two sources: this engine's own high-scoring pairs (computed, not
persisted unless a caller chooses to save one via relationship.create -
see core/engine/methods/relationships.py) and whatever a person adds by
hand. `get_related()` merges both when answering "what's connected to
this font."
"""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database

# Weight each dimension contributes to the overall score (sums to 1.0).
# Chosen to favor palpable structural traits (serif/sans, contrast,
# roundness) over metadata that correlates less with visual similarity.
DIMENSION_WEIGHTS = {
    "isSerif": 0.25,
    "strokeContrast": 0.20,
    "roundness": 0.20,
    "counterSize": 0.15,
    "blackPercentage": 0.10,
    "widthCategory": 0.10,
}


def _measurements_of(font_row) -> dict[str, Any]:
    return json.loads(font_row["computed_measurements"]) if font_row["computed_measurements"] else {}


def _tags_of(db: Database, font_id: str) -> set[str]:
    rows = db.query(
        "SELECT t.name FROM tags t JOIN font_tags ft ON ft.tag_id = t.id WHERE ft.font_id = ?",
        (font_id,),
    )
    return {r["name"] for r in rows}


def _dimension_similarity(key: str, a: Any, b: Any) -> float | None:
    """Returns 0-1 for how close two values are on one dimension, or None
    if either side is missing that measurement (excluded from scoring
    rather than penalized, since "unmeasured" isn't "different")."""
    if a is None or b is None:
        return None

    if key == "isSerif":
        return 1.0 if a == b else 0.0

    if key == "widthCategory":
        return 1.0 if a == b else max(0.0, 1 - abs(a - b) / 8)  # width classes run 1-9

    # Numeric measurements: closeness relative to a reasonable spread for
    # that dimension. Ratios like strokeContrast can range roughly 1-4;
    # percentages (roundness, counterSize, blackPercentage) run 0-1.
    spread = 3.0 if key == "strokeContrast" else 1.0
    return max(0.0, 1 - abs(a - b) / spread)


def _dimension_values(font_row) -> dict[str, Any]:
    """The values one font contributes to the comparison, read once per font."""
    measurements = _measurements_of(font_row)
    return {
        "isSerif": measurements.get("isSerif"),
        "strokeContrast": measurements.get("strokeContrast"),
        "roundness": measurements.get("roundness"),
        "counterSize": measurements.get("counterSize"),
        "blackPercentage": measurements.get("blackPercentage"),
        "widthCategory": font_row["width"],
    }


def _score(
    values_a: dict[str, Any], tags_a: set[str] | frozenset[str],
    values_b: dict[str, Any], tags_b: set[str] | frozenset[str],
) -> dict[str, Any]:
    """The comparison itself, on data already read: no database access, so a caller comparing one font against
    thousands reads the target once instead of once per candidate."""
    reasons = []
    weighted_total, weight_used = 0.0, 0.0
    for key, weight in DIMENSION_WEIGHTS.items():
        dim_score = _dimension_similarity(key, values_a[key], values_b[key])
        if dim_score is None:
            continue
        weighted_total += dim_score * weight
        weight_used += weight
        if dim_score > 0.8:
            reasons.append(f"Similar {key} ({values_a[key]} vs {values_b[key]})")

    shared_tags = tags_a & tags_b
    for tag in sorted(shared_tags):  # sorted: the order must not depend on set hashing
        reasons.append(f'Both tagged "{tag}"')

    # Re-normalize by the weight actually usable (some dimensions may be
    # unmeasured on one or both fonts) so a partial profile isn't
    # penalized as "dissimilar" just for having fewer data points.
    measurement_score = (weighted_total / weight_used) if weight_used > 0 else 0.0
    tag_bonus = min(0.15, len(shared_tags) * 0.05)
    final_score = round(min(1.0, measurement_score * 0.85 + tag_bonus) * 100)

    return {"score": final_score, "reasons": reasons}


def compare_fonts(db: Database, font_a_row, font_b_row) -> dict[str, Any]:
    """The core deterministic comparison - every score is reconstructable
    by hand from the two fonts' own stored data."""
    return _score(
        _dimension_values(font_a_row), _tags_of(db, font_a_row["id"]),
        _dimension_values(font_b_row), _tags_of(db, font_b_row["id"]),
    )


def find_similar(db: Database, font_id: str, limit: int = 10) -> list[dict[str, Any]]:
    """The fonts most like `font_id`, best first. A fixed number of queries however large the library is (the target
    is read once; every other font's tags that matter - those it could share with the target - arrive in one query)."""
    target = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if target is None:
        return []

    target_values = _dimension_values(target)
    target_tags = _tags_of(db, font_id)

    # Only a tag the target also has can ever be shared, so only those are fetched for the other fonts.
    tags_by_font: dict[str, set[str]] = {}
    if target_tags:
        rows = db.query(
            "SELECT ft.font_id AS font_id, t.name AS name FROM font_tags ft JOIN tags t ON t.id = ft.tag_id "
            "WHERE t.name IN (SELECT t2.name FROM tags t2 JOIN font_tags f2 ON f2.tag_id = t2.id WHERE f2.font_id = ?)",
            (font_id,),
        )
        for row in rows:
            tags_by_font.setdefault(row["font_id"], set()).add(row["name"])

    scored = []
    for other in db.query(
        "SELECT id, file_name, width, computed_measurements FROM fonts WHERE id != ? ORDER BY rowid", (font_id,)
    ):
        comparison = _score(target_values, target_tags, _dimension_values(other), tags_by_font.get(other["id"], set()))
        if comparison["score"] > 0:
            scored.append(
                {
                    "fontId": other["id"],
                    "fileName": other["file_name"],
                    "score": comparison["score"],
                    "reasons": comparison["reasons"],
                }
            )

    scored.sort(key=lambda r: r["score"], reverse=True)
    return scored[:limit]


def get_related(db: Database, font_id: str, similarity_threshold: int = 60) -> dict[str, Any]:
    """Merges the Typography Graph's two sources: relationships a person
    explicitly created (font_relationships), and computed similarity
    above a threshold - both feed the same "what's connected to this
    font" view, tagged so the caller can tell which is which."""
    manual = db.query(
        "SELECT * FROM font_relationships WHERE font_id_a = ? OR font_id_b = ?",
        (font_id, font_id),
    )
    manual_edges = [
        {
            "fontId": row["font_id_b"] if row["font_id_a"] == font_id else row["font_id_a"],
            "relationshipType": row["relationship_type"],
            "notes": row["notes"],
            "source": "manual",
        }
        for row in manual
    ]

    computed = find_similar(db, font_id, limit=20)
    computed_edges = [
        {
            "fontId": c["fontId"],
            "relationshipType": "computed_similar",
            "score": c["score"],
            "reasons": c["reasons"],
            "source": "computed",
        }
        for c in computed
        if c["score"] >= similarity_threshold
    ]

    return {"fontId": font_id, "manual": manual_edges, "computed": computed_edges}
