"""RPC methods under the `template.*` namespace.

Part 7 describes eight template types across every workspace. This ships
the one with an immediately concrete use: saving a Comparison Studio
setup (mode, sample text, settings, and which fonts) and creating a new
comparison from it later. `data` is a full snapshot, not a live
reference - deleting the original comparison never breaks a template
built from it. `template_type` stays open so moodboard/brand templates
can follow the same shape without a schema change.
"""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "templateType": row["template_type"],
        "data": json.loads(row["data"]),
        "createdAt": row["created_at"],
    }


def save_from_comparison(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    comparison_id = params.get("comparisonId")
    if not name or not comparison_id:
        raise InvalidParamsError("template.saveFromComparison", '"name" and "comparisonId" are required')

    comparison = db.query_one("SELECT * FROM comparisons WHERE id = ?", (comparison_id,))
    if comparison is None:
        raise NotFoundError("Comparison", comparison_id)

    cards = db.query(
        "SELECT font_id, position, overrides FROM comparison_fonts WHERE comparison_id = ? ORDER BY position",
        (comparison_id,),
    )
    snapshot = {
        "mode": comparison["mode"],
        "sampleText": comparison["sample_text"],
        "settings": json.loads(comparison["settings"]) if comparison["settings"] else {},
        "fonts": [
            {"fontId": c["font_id"], "overrides": json.loads(c["overrides"]) if c["overrides"] else {}}
            for c in cards
        ],
    }

    template_id = Database.new_id()
    db.execute(
        "INSERT INTO templates (id, name, template_type, data) VALUES (?, ?, 'comparison', ?)",
        (template_id, name, json.dumps(snapshot)),
    )
    row = db.query_one("SELECT * FROM templates WHERE id = ?", (template_id,))
    return {"template": _row_to_dict(row)}


def apply_comparison_template(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Creates a brand-new comparison from a saved template - fonts that
    no longer exist in the library (deleted since the template was
    saved) are skipped rather than failing the whole operation."""
    template_id = params.get("templateId")
    new_name = (params.get("name") or "").strip()
    if not template_id or not new_name:
        raise InvalidParamsError("template.applyComparison", '"templateId" and "name" are required')

    row = db.query_one("SELECT * FROM templates WHERE id = ? AND template_type = 'comparison'", (template_id,))
    if row is None:
        raise NotFoundError("Comparison template", template_id)
    snapshot = json.loads(row["data"])

    comparison_id = Database.new_id()
    db.execute(
        "INSERT INTO comparisons (id, name, mode, sample_text, settings) VALUES (?, ?, ?, ?, ?)",
        (comparison_id, new_name, snapshot["mode"], snapshot["sampleText"], json.dumps(snapshot["settings"])),
    )

    skipped = []
    for i, font_entry in enumerate(snapshot["fonts"]):
        if db.query_one("SELECT id FROM fonts WHERE id = ?", (font_entry["fontId"],)) is None:
            skipped.append(font_entry["fontId"])
            continue
        db.execute(
            "INSERT INTO comparison_fonts (id, comparison_id, font_id, position, overrides) "
            "VALUES (?, ?, ?, ?, ?)",
            (Database.new_id(), comparison_id, font_entry["fontId"], i, json.dumps(font_entry["overrides"])),
        )

    return {"comparisonId": comparison_id, "skippedFonts": skipped}


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    template_type = params.get("templateType")
    if template_type:
        rows = db.query("SELECT * FROM templates WHERE template_type = ? ORDER BY created_at DESC", (template_type,))
    else:
        rows = db.query("SELECT * FROM templates ORDER BY created_at DESC")
    return {"templates": [_row_to_dict(r) for r in rows]}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    template_id = params.get("id")
    if not template_id:
        raise InvalidParamsError("template.delete", '"id" is required')
    db.execute("DELETE FROM templates WHERE id = ?", (template_id,))
    return {"id": template_id}


METHODS = {
    "template.saveFromComparison": save_from_comparison,
    "template.applyComparison": apply_comparison_template,
    "template.list": list_,
    "template.delete": delete,
}
