"""
Tyleax Core - Unified Search

Combines all three of Part 5's layers into one query, and - the whole
point of "deterministic, not AI" - returns *why* each result matched,
not just that it did. Every criterion in a query maps to exactly one
explanation entry tagged with the layer it came from (metadata / manual
tag / computed measurement), mirroring Part 5's own worked example:

    Matched because
    ✓ Luxury            (manual tag)
    ✓ High Contrast      (computed)
    ✓ Condensed          (metadata)

A font must satisfy every criterion in the query (AND across criteria)
to appear in results at all - there's no partial-match ranking or
scoring here, which would reintroduce exactly the kind of "trust the
algorithm" opacity Part 5 rules out. What's returned is a precise,
inspectable match, or no match.

Beyond the raw measurement keys in `computed_measurements`, the query
understands four derived axes (used by Font Manager's chart search) so
that chart ranges map to one canonical number:

  - contrast     -> computed_measurements.strokeContrast
  - proportion   -> fonts.width (the OS/2 usWidthClass)
  - weight       -> fonts.weight (the OS/2 usWeightClass)
  - xHeightRatio -> computed_measurements.xHeight / unitsPerEm
                    (normalized so different upm sizes compare fairly)

Each axis also carries human categories (low/average/high, etc.) with
fixed thresholds, so a chart chip and a range slider produce the exact
same query.
"""

from __future__ import annotations

import json
from typing import Any, Callable

from core.database.db import Database

WEIGHT_NAMES = {
    100: "Thin", 200: "Extra Light", 300: "Light", 400: "Regular",
    500: "Medium", 600: "Semi Bold", 700: "Bold", 800: "Extra Bold", 900: "Black",
}
WIDTH_NAMES = {
    1: "Ultra Condensed", 2: "Extra Condensed", 3: "Condensed", 4: "Semi Condensed",
    5: "Normal", 6: "Semi Expanded", 7: "Expanded", 8: "Extra Expanded", 9: "Ultra Expanded",
}

AXES = ["contrast", "weight", "proportion", "xHeightRatio"]

AXIS_LABELS = {
    "contrast": "Contrast",
    "weight": "Weight",
    "proportion": "Proportion",
    "xHeightRatio": "x-height",
}

# Category thresholds per axis - chips on the chart panel resolve to these
# exact ranges, so a chip and a hand-drawn selection agree by construction.
AXIS_CATEGORIES: dict[str, list[dict[str, Any]]] = {
    "contrast": [
        {"name": "low", "label": "Low contrast", "min": 0.0, "max": 1.2},
        {"name": "average", "label": "Average contrast", "min": 1.2, "max": 1.6},
        {"name": "high", "label": "High contrast", "min": 1.6, "max": None},
    ],
    "weight": [
        {"name": "light", "label": "Light weight", "min": 0.0, "max": 400.0},
        {"name": "normal", "label": "Normal weight", "min": 400.0, "max": 600.0},
        {"name": "heavy", "label": "Heavy weight", "min": 600.0, "max": None},
    ],
    "proportion": [
        {"name": "narrow", "label": "Narrow proportion", "min": 0.0, "max": 5.0},
        {"name": "average", "label": "Average proportion", "min": 5.0, "max": 6.0},
        {"name": "wide", "label": "Wide proportion", "min": 6.0, "max": None},
    ],
    "xHeightRatio": [
        {"name": "small", "label": "Small x-height", "min": 0.0, "max": 0.48},
        {"name": "average", "label": "Average x-height", "min": 0.48, "max": 0.54},
        {"name": "big", "label": "Big x-height", "min": 0.54, "max": None},
    ],
}

# Histogram bucket edges for the distribution charts. Each entry is
# [start, end) except the last, which is [start, ∞).
AXIS_BUCKETS: dict[str, list[float]] = {
    "contrast": [round(1.0 + 0.15 * i, 3) for i in range(20)],      # 1.0 … 4.0
    "weight": [float(w) for w in range(100, 900, 100)],             # 100 … 900
    "proportion": [float(w) for w in range(1, 9)],                  # 1 … 9
    "xHeightRatio": [round(0.35 + 0.02 * i, 4) for i in range(15)],  # 0.35 … 0.65
}


def _measurements_of(row) -> dict[str, Any]:
    return json.loads(row["computed_measurements"]) if row["computed_measurements"] else {}


def _axis_value(row, axis: str) -> float | None:
    if axis == "weight":
        return row["weight"]
    if axis == "proportion":
        return row["width"]
    measurements = _measurements_of(row)
    if axis == "contrast":
        return measurements.get("strokeContrast")
    if axis == "xHeightRatio":
        x_height = measurements.get("xHeight")
        upm = measurements.get("unitsPerEm")
        if x_height and upm:
            return round(x_height / upm, 4)
    return None


def _category_name(axis: str, value: float | None) -> str | None:
    if value is None:
        return None
    for category in AXIS_CATEGORIES[axis]:
        if value >= category["min"] and (category["max"] is None or value < category["max"]):
            return category["name"]
    return None


def _axis_value_label(axis: str, row) -> str:
    value = _axis_value(row, axis)
    if value is None:
        return "unmeasured"
    if axis == "weight":
        closest = min(WEIGHT_NAMES, key=lambda w: abs(w - value))
        return f"{WEIGHT_NAMES[closest]} ({int(value)})"
    if axis == "proportion":
        return WIDTH_NAMES.get(int(value), f"width {int(value)}")
    return f"{value}"


def _closest_weight_name(weight: int) -> str:
    closest = min(WEIGHT_NAMES, key=lambda w: abs(w - weight))
    return WEIGHT_NAMES[closest]


def run_search(db: Database, query: dict[str, Any]) -> dict[str, Any]:
    """Returns every font matching `query`, each with its own explanation,
    plus `total` for pagination. See core/engine/methods/search.py for the
    query shape this expects. Result dicts are built only for the requested
    page (offset/limit) - an unfiltered browse of a huge library filters
    and counts everything in SQL/Python but never materializes 80k
    result dicts just to send a page of 100."""
    candidates = _filter_candidates(db, query)
    total = len(candidates)
    # Clamped at 0: a negative offset isn't "before the start", it's
    # Python's slice-from-the-end - candidates[-10:40] on a 30-item list
    # quietly returns the *last* ten items (the wrong page), and
    # candidates[-50:0] returns nothing at all. Both look like a normal
    # response, so nothing downstream could tell it had asked for
    # something nonsensical.
    offset = max(0, query.get("offset") or 0)
    limit = query.get("limit")
    page = candidates[offset : offset + limit] if limit is not None else candidates

    results = []
    for font in page:
        explanation = _explain_match(db, font, query)
        results.append(
            {
                "fontId": font["id"],
                "fileName": font["file_name"],
                "format": font["format"],
                "familyId": font["family_id"],
                "libraryId": font["library_id"],
                "styleName": font["style_name"],
                "weight": font["weight"],
                "width": font["width"],
                "isItalic": bool(font["is_italic"]),
                "isVariable": bool(font["is_variable"]),
                "designer": font["designer"],
                "foundry": font["foundry"],
                "license": font["license"],
                "glyphCount": font["glyph_count"],
                "fileSize": font["file_size"],
                "unicodeCoverage": json.loads(font["unicode_coverage"]) if font["unicode_coverage"] else {},
                "activatedAt": font["activated_at"],
                "activationCount": font["activation_count"] or 0,
                "isFavorite": bool(font["is_favorite"]),
                "matchedBecause": explanation,
            }
        )
    return {"results": results, "total": total}


def _filter_candidates(db: Database, query: dict[str, Any]) -> list[Any]:
    """The actual SQL filtering - every criterion here must be reflected
    in _explain_match() too, so results and explanations never drift
    apart."""
    sql = "SELECT * FROM fonts WHERE 1=1"
    args: list[Any] = []

    if query.get("libraryId"):
        sql += " AND library_id = ?"
        args.append(query["libraryId"])
    if query.get("familyId"):
        sql += " AND family_id = ?"
        args.append(query["familyId"])
    if query.get("activatedOnly"):
        sql += " AND activated_at IS NOT NULL"
    if query.get("isVariable") is not None:
        sql += " AND is_variable = ?"
        args.append(1 if query["isVariable"] else 0)
    if query.get("isItalic") is not None:
        sql += " AND is_italic = ?"
        args.append(1 if query["isItalic"] else 0)
    if query.get("weightMin") is not None:
        sql += " AND weight >= ?"
        args.append(query["weightMin"])
    if query.get("weightMax") is not None:
        sql += " AND weight <= ?"
        args.append(query["weightMax"])

    text = query.get("text")
    if text:
        matching_ids = {
            r["font_id"]
            for r in db.query("SELECT font_id FROM fonts_fts WHERE fonts_fts MATCH ?", (f'"{text}"*',))
        }
        if not matching_ids:
            return []
        sql += f" AND id IN ({','.join('?' for _ in matching_ids)})"
        args.extend(matching_ids)

    tag_ids = query.get("tagIds") or []
    if tag_ids:
        matching_ids = {
            r["font_id"]
            for r in db.query(
                f"SELECT font_id FROM font_tags WHERE tag_id IN ({','.join('?' for _ in tag_ids)})",
                tag_ids,
            )
        }
        if not matching_ids:
            return []
        sql += f" AND id IN ({','.join('?' for _ in matching_ids)})"
        args.extend(matching_ids)

    rows = db.query(sql, args)

    # Criteria that can't be expressed as plain SQL (tags by name, scripts,
    # and measurement/axis ranges live in JSON/junction tables) filter the
    # SQL results further, in Python - still exact, still deterministic,
    # just not expressible as a single WHERE clause.
    tags = query.get("tags") or []
    if tags:
        rows = [r for r in rows if _font_has_all_tags(db, r["id"], tags)]

    scripts = query.get("scripts") or []
    if scripts:
        rows = [r for r in rows if _font_supports_scripts(r, scripts)]

    ranges = query.get("ranges") or {}
    if ranges:
        rows = [r for r in rows if _font_matches_ranges(r, ranges)]

    measurement_ranges = query.get("measurementRanges") or {}
    if measurement_ranges:
        rows = [r for r in rows if _font_matches_measurement_ranges(r, measurement_ranges)]

    return _sort_candidates(rows, query.get("sortBy"))


def _sort_candidates(rows: list[Any], sort_by: str | None) -> list[Any]:
    """Deterministic ordering for Font Manager's sort dropdown. `name` is
    the default; every other key is stable - ties break by name so page
    boundaries never shuffle between requests."""
    if sort_by == "date":
        return sorted(rows, key=lambda r: r["created_at"] or "", reverse=True)
    if sort_by == "mostUsed":
        return sorted(rows, key=lambda r: (r["activation_count"] or 0, (r["file_name"] or "").lower()), reverse=True)
    if sort_by == "liked":
        return sorted(
            rows,
            key=lambda r: ((0 if r["is_favorite"] else 1), (r["file_name"] or "").lower()),
        )
    if sort_by == "activated":
        return sorted(
            rows,
            key=lambda r: (r["activated_at"] or "0000-00-00T00:00:00.000Z"),
            reverse=True,
        )
    return sorted(rows, key=lambda r: (r["file_name"] or "").lower())


def _font_has_all_tags(db: Database, font_id: str, tag_names: list[str]) -> bool:
    rows = db.query(
        "SELECT t.name FROM tags t JOIN font_tags ft ON ft.tag_id = t.id WHERE ft.font_id = ?",
        (font_id,),
    )
    font_tag_names = {r["name"] for r in rows}
    return all(name in font_tag_names for name in tag_names)


def _font_supports_scripts(font_row, scripts: list[str]) -> bool:
    coverage = json.loads(font_row["unicode_coverage"]) if font_row["unicode_coverage"] else {}
    return all(coverage.get(script) for script in scripts)


def _font_matches_ranges(font_row, ranges: dict[str, dict[str, float]]) -> bool:
    for key, bounds in ranges.items():
        if key in AXES:
            value = _axis_value(font_row, key)
        else:
            value = _measurements_of(font_row).get(key)
        if value is None:
            return False
        if "min" in bounds and value < bounds["min"]:
            return False
        if "max" in bounds and value > bounds["max"]:
            return False
    return True


def _font_matches_measurement_ranges(font_row, ranges: dict[str, dict[str, float]]) -> bool:
    measurements = _measurements_of(font_row)
    for key, bounds in ranges.items():
        value = measurements.get(key)
        if value is None:
            return False
        if "min" in bounds and value < bounds["min"]:
            return False
        if "max" in bounds and value > bounds["max"]:
            return False
    return True


def _explain_match(db: Database, font_row, query: dict[str, Any]) -> list[dict[str, str]]:
    explanation = []

    if query.get("text"):
        explanation.append(
            {"label": f'Name matches "{query["text"]}"', "layer": "metadata"}
        )
    if query.get("activatedOnly"):
        explanation.append({"label": "Activated font", "layer": "metadata"})
    if query.get("isVariable") is not None:
        explanation.append(
            {"label": "Variable font" if query["isVariable"] else "Static font", "layer": "metadata"}
        )
    if query.get("isItalic") is not None:
        explanation.append(
            {"label": "Italic" if query["isItalic"] else "Upright", "layer": "metadata"}
        )
    if query.get("weightMin") is not None or query.get("weightMax") is not None:
        explanation.append(
            {"label": f"Weight: {_closest_weight_name(font_row['weight'])} ({font_row['weight']})", "layer": "metadata"}
        )

    tag_ids = query.get("tagIds") or []
    if tag_ids:
        placeholders = ",".join("?" for _ in tag_ids)
        for row in db.query(f"SELECT id, name FROM tags WHERE id IN ({placeholders})", tag_ids):
            explanation.append({"label": f"Tagged: {row['name']}", "layer": "manual"})

    for tag_name in query.get("tags") or []:
        explanation.append({"label": f"Tagged: {tag_name}", "layer": "manual"})

    for script in query.get("scripts") or []:
        explanation.append({"label": f"Supports {script.capitalize()}", "layer": "metadata"})

    ranges = query.get("ranges") or {}
    for key, bounds in ranges.items():
        if key in AXES:
            category = _category_name(key, _axis_value(font_row, key))
            label = f"{AXIS_LABELS[key]}: {_axis_value_label(key, font_row)}"
            if category:
                label += f" ({category})"
            explanation.append({"label": label, "layer": "computed"})
        else:
            value = _measurements_of(font_row).get(key)
            explanation.append(
                {"label": f"{key}: {value} (within requested range)", "layer": "computed"}
            )

    for key, bounds in (query.get("measurementRanges") or {}).items():
        value = _measurements_of(font_row).get(key)
        explanation.append(
            {"label": f"{key}: {value} (within requested range)", "layer": "computed"}
        )

    return explanation


def compute_distributions(db: Database, library_id: str | None = None) -> dict[str, Any]:
    """Histogram data for the chart search panel, computed over every font
    (optionally scoped to one library). Each axis reports how many fonts
    carry a measurable value (`measured`) out of `total`, plus bucket
    counts and the category thresholds the frontend chips use - so the
    charts always reflect the real library, and a chip click never uses a
    threshold the chart doesn't show."""
    sql = "SELECT weight, width, computed_measurements FROM fonts"
    args: list[Any] = []
    if library_id:
        sql += " WHERE library_id = ?"
        args.append(library_id)
    rows = db.query(sql, args)
    total = len(rows)

    axes: dict[str, Any] = {}
    for axis in AXES:
        buckets: list[dict[str, Any]] = []
        edges = AXIS_BUCKETS[axis]
        counts = [0] * len(edges)
        measured = 0
        for row in rows:
            value = _axis_value(row, axis)
            if value is None:
                continue
            measured += 1
            for i, edge in enumerate(edges):
                if value >= edge and (i + 1 == len(edges) or value < edges[i + 1]):
                    counts[i] += 1
                    break
        for i, edge in enumerate(edges):
            upper = edges[i + 1] if i + 1 < len(edges) else None
            buckets.append({"min": edge, "max": upper, "count": counts[i]})
        axes[axis] = {
            "label": AXIS_LABELS[axis],
            "total": total,
            "measured": measured,
            "buckets": buckets,
            "categories": AXIS_CATEGORIES[axis],
        }
    return {"axes": axes}
