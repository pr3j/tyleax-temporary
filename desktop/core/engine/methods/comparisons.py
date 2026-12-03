"""RPC methods under the `comparison.*` namespace - Comparison Studio.

Part 6's "Synchronization" system (which typography controls sync across
cards vs. vary per-card) lives in `comparisons.settings`; whatever a
card overrides when NOT synced lives in `comparison_fonts.overrides`.
Both are free-form JSON rather than normalized columns, since the exact
set of controllable properties (size, weight, color, spacing, line
height) is exactly the kind of thing Part 6 keeps adding to.
"""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError

VALID_MODES = {"side_by_side", "overlay", "multi"}


def _comparison_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "projectId": row["project_id"],
        "mode": row["mode"],
        "sampleText": row["sample_text"],
        "settings": json.loads(row["settings"]) if row["settings"] else {},
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _fonts_for(db: Database, comparison_id: str) -> list[dict[str, Any]]:
    rows = db.query(
        """SELECT cf.id as card_id, cf.font_id, cf.position, cf.overrides,
                  f.file_name, f.style_name, f.weight, f.width, f.is_italic, f.is_variable
           FROM comparison_fonts cf JOIN fonts f ON f.id = cf.font_id
           WHERE cf.comparison_id = ? ORDER BY cf.position""",
        (comparison_id,),
    )
    return [
        {
            "cardId": r["card_id"],
            "fontId": r["font_id"],
            "position": r["position"],
            "overrides": json.loads(r["overrides"]) if r["overrides"] else {},
            "fileName": r["file_name"],
            "styleName": r["style_name"],
            "weight": r["weight"],
            "width": r["width"],
            "isItalic": bool(r["is_italic"]),
            "isVariable": bool(r["is_variable"]),
        }
        for r in rows
    ]


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    mode = params.get("mode", "side_by_side")
    if not name:
        raise InvalidParamsError("comparison.create", '"name" is required')
    if mode not in VALID_MODES:
        raise InvalidParamsError("comparison.create", f'"mode" must be one of {sorted(VALID_MODES)}')

    comparison_id = Database.new_id()
    db.execute(
        "INSERT INTO comparisons (id, name, project_id, mode, settings) VALUES (?, ?, ?, ?, ?)",
        (comparison_id, name, params.get("projectId"), mode, json.dumps(params.get("settings") or {})),
    )
    row = db.query_one("SELECT * FROM comparisons WHERE id = ?", (comparison_id,))
    events.emit(db, "comparison.created", {"id": comparison_id, "name": name})
    return {"comparison": _comparison_row_to_dict(row), "fonts": []}


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    comparison_id = params.get("id")
    if not comparison_id:
        raise InvalidParamsError("comparison.get", '"id" is required')
    row = db.query_one("SELECT * FROM comparisons WHERE id = ?", (comparison_id,))
    if row is None:
        raise NotFoundError("Comparison", comparison_id)
    return {"comparison": _comparison_row_to_dict(row), "fonts": _fonts_for(db, comparison_id)}


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM comparisons ORDER BY updated_at DESC")
    return {"comparisons": [_comparison_row_to_dict(r) for r in rows]}


def update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    comparison_id = params.get("id")
    if not comparison_id:
        raise InvalidParamsError("comparison.update", '"id" is required')
    existing = db.query_one("SELECT * FROM comparisons WHERE id = ?", (comparison_id,))
    if existing is None:
        raise NotFoundError("Comparison", comparison_id)

    name = params.get("name", existing["name"])
    mode = params.get("mode", existing["mode"])
    sample_text = params.get("sampleText", existing["sample_text"])
    settings = params.get("settings")
    settings_json = json.dumps(settings) if settings is not None else existing["settings"]

    if mode not in VALID_MODES:
        raise InvalidParamsError("comparison.update", f'"mode" must be one of {sorted(VALID_MODES)}')

    db.execute(
        "UPDATE comparisons SET name = ?, mode = ?, sample_text = ?, settings = ?, "
        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        (name, mode, sample_text, settings_json, comparison_id),
    )
    row = db.query_one("SELECT * FROM comparisons WHERE id = ?", (comparison_id,))
    return {"comparison": _comparison_row_to_dict(row)}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    comparison_id = params.get("id")
    if not comparison_id:
        raise InvalidParamsError("comparison.delete", '"id" is required')
    db.execute("DELETE FROM comparisons WHERE id = ?", (comparison_id,))
    return {"id": comparison_id}


def add_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    comparison_id = params.get("comparisonId")
    font_id = params.get("fontId")
    if not comparison_id or not font_id:
        raise InvalidParamsError("comparison.addFont", '"comparisonId" and "fontId" are required')

    # No hard cap here - Part 6 is explicit that card count is unlimited
    # ("Two cards... Ten cards... Hundreds of cards. There is no fixed
    # limit"). The frontend defaults its layout for a comfortable 3-8
    # range, but the backend never rejects an addFont call for count
    # alone.
    #
    # Existence is checked up front - a since-deleted comparison or font
    # would otherwise escape as a raw FOREIGN KEY IntegrityError instead
    # of a proper NotFoundError (same reasoning as collection.addFont).
    if db.query_one("SELECT id FROM comparisons WHERE id = ?", (comparison_id,)) is None:
        raise NotFoundError("Comparison", comparison_id)
    if db.query_one("SELECT id FROM fonts WHERE id = ?", (font_id,)) is None:
        raise NotFoundError("Font", font_id)

    # The next position is one past the highest existing one, not the
    # row count: remove_font() just deletes a card without renumbering
    # the rest, so after removing one from the middle, COUNT(*) handed
    # out a position an existing card already held (measured: positions
    # [0, 2, 3, 3, 4]). Nothing visibly misordered only because SQLite
    # happens to break ORDER BY ties in scan order - which it doesn't
    # promise to keep doing.
    next_position = db.query_one(
        "SELECT COALESCE(MAX(position), -1) + 1 AS n FROM comparison_fonts WHERE comparison_id = ?",
        (comparison_id,),
    )["n"]

    card_id = Database.new_id()
    db.execute(
        "INSERT INTO comparison_fonts (id, comparison_id, font_id, position) VALUES (?, ?, ?, ?)",
        (card_id, comparison_id, font_id, next_position),
    )
    return {"cardId": card_id, "fonts": _fonts_for(db, comparison_id)}


def remove_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    card_id = params.get("cardId")
    if not card_id:
        raise InvalidParamsError("comparison.removeFont", '"cardId" is required')
    row = db.query_one("SELECT comparison_id FROM comparison_fonts WHERE id = ?", (card_id,))
    if row is None:
        raise NotFoundError("Comparison card", card_id)
    db.execute("DELETE FROM comparison_fonts WHERE id = ?", (card_id,))
    return {"fonts": _fonts_for(db, row["comparison_id"])}


def set_overrides(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    card_id = params.get("cardId")
    overrides = params.get("overrides")
    if not card_id or overrides is None:
        raise InvalidParamsError("comparison.setOverrides", '"cardId" and "overrides" are required')
    db.execute(
        "UPDATE comparison_fonts SET overrides = ? WHERE id = ?", (json.dumps(overrides), card_id)
    )
    return {"cardId": card_id, "overrides": overrides}


METHODS = {
    "comparison.create": create,
    "comparison.get": get,
    "comparison.list": list_,
    "comparison.update": update,
    "comparison.delete": delete,
    "comparison.addFont": add_font,
    "comparison.removeFont": remove_font,
    "comparison.setOverrides": set_overrides,
}
