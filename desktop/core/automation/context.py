"""
Tyleax Core - Automation Context Builder (Stage 8)

Turns a trigger event into the flat field dict conditions.evaluate()
compares against. Two layers, always applied in this order:

  1. The triggering event's own payload, flattened in as-is. A
     `library.scanCompleted` event carries {libraryId, added, updated,
     total}; a `job.failed` event carries {jobId, jobType, error}. These
     become condition fields with no per-trigger-type hardcoding, so a
     new event type is automatically usable in a condition the moment
     something emits it - nothing here needs to change.

  2. If the run has a specific font in hand (a font-scoped trigger, or a
     batch trigger like `font.added` iterating one font at a time - see
     engine.py), font-derived fields layered on top, since those are
     what most of Part 12's example conditions actually reference
     ("If Variable Font", "If License = Commercial", "If Health Score
     below 80%").

`healthScore` is a real, deterministic, documented formula - not a
placeholder. It exists only for condition-checking inside Automation;
it is not Part 8's full Font Health Report workspace feature, which
Stage 8 does not build. See _health_score for exactly what it deducts
for and why, since "explainable, no black box" (Part 5's principle,
which Part 12 inherits) means a condition trace should be able to say
*why* a font's score is 65, not just that it is.
"""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database


def _parse_json_list(raw: str | None) -> list[Any]:
    if not raw:
        return []
    try:
        value = json.loads(raw)
    except (json.JSONDecodeError, TypeError):
        return []
    return value if isinstance(value, list) else []


def _health_score(
    font: dict[str, Any], is_duplicate: bool, has_woff2_sibling: bool
) -> tuple[int, list[dict[str, Any]]]:
    """100 minus a fixed deduction for each real, checkable gap. Returns
    the score and the list of deductions applied, so a condition trace
    (and, later, a Font Health workspace) can show the reasoning rather
    than a bare number. Deductions were chosen to mirror what Part 8's
    Font Health Report names (Metadata Quality, Duplicate Status, Format
    Availability, Family Completeness) rather than an arbitrary curve."""
    score = 100
    deductions: list[dict[str, Any]] = []

    if not font.get("designer") and not font.get("foundry"):
        score -= 10
        deductions.append({"reason": "No designer or foundry recorded", "points": 10})
    if not font.get("license"):
        score -= 15
        deductions.append({"reason": "No license recorded", "points": 15})
    if is_duplicate:
        score -= 25
        deductions.append({"reason": "Duplicate file hash within its library", "points": 25})
    if not has_woff2_sibling:
        score -= 10
        deductions.append({"reason": "No WOFF2 sibling in the family (not web-ready)", "points": 10})
    if not _parse_json_list(font.get("language_coverage")):
        score -= 10
        deductions.append({"reason": "Language coverage not analyzed", "points": 10})
    if not font.get("computed_measurements"):
        score -= 10
        deductions.append({"reason": "No computed measurements yet", "points": 10})

    return max(0, min(100, score)), deductions


def build_font_context(db: Database, font_id: str) -> dict[str, Any]:
    """Real fields for a single font, pulled from the tables Stages 1-7
    already populate - no new storage, matching the "read from what
    already exists" approach Stage 7 used repeatedly for Knowledge Base."""
    font = db.query_one(
        """
        SELECT f.*, fam.name AS family_name
        FROM fonts f
        LEFT JOIN families fam ON fam.id = f.family_id
        WHERE f.id = ?
        """,
        (font_id,),
    )
    if font is None:
        return {"fontId": font_id, "fontFound": False}

    font = dict(font)

    is_duplicate = False
    if font.get("file_hash"):
        dup_count = db.query_one(
            "SELECT COUNT(*) AS n FROM fonts WHERE library_id = ? AND file_hash = ?",
            (font["library_id"], font["file_hash"]),
        )
        is_duplicate = bool(dup_count and dup_count["n"] > 1)

    has_woff2_sibling = False
    if font.get("family_id"):
        woff2_row = db.query_one(
            "SELECT 1 FROM fonts WHERE family_id = ? AND format = 'woff2' LIMIT 1",
            (font["family_id"],),
        )
        has_woff2_sibling = woff2_row is not None

    tag_rows = db.query(
        "SELECT t.name FROM font_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.font_id = ?",
        (font_id,),
    )
    tag_names = [row["name"] for row in tag_rows]

    collection_rows = db.query(
        "SELECT collection_id FROM collection_fonts WHERE font_id = ?", (font_id,)
    )
    collection_ids = [row["collection_id"] for row in collection_rows]

    health_score, health_breakdown = _health_score(font, is_duplicate, has_woff2_sibling)

    return {
        "fontId": font["id"],
        "fontFound": True,
        "fileName": font["file_name"],
        "familyId": font.get("family_id"),
        "familyName": font.get("family_name"),
        "format": font["format"],
        "isVariableFont": bool(font["is_variable"]),
        "isItalic": bool(font["is_italic"]),
        "weight": font.get("weight"),
        "width": font.get("width"),
        "license": font.get("license"),
        "designer": font.get("designer"),
        "foundry": font.get("foundry"),
        "languageCoverage": _parse_json_list(font.get("language_coverage")),
        "rating": font.get("rating") or 0,
        "isFavorite": bool(font["is_favorite"]),
        "tagNames": tag_names,
        "collectionIds": collection_ids,
        "isDuplicate": is_duplicate,
        "hasWoff2Sibling": has_woff2_sibling,
        "healthScore": health_score,
        "healthScoreBreakdown": health_breakdown,
    }


def build_context(
    db: Database, trigger_payload: dict[str, Any] | None, font_id: str | None = None
) -> dict[str, Any]:
    """The single entry point engine.py uses to build a run's evaluation
    context: the raw trigger payload, plus font fields layered on top
    when this pass through the workflow concerns one specific font."""
    context: dict[str, Any] = dict(trigger_payload or {})
    if font_id:
        context.update(build_font_context(db, font_id))
    return context
