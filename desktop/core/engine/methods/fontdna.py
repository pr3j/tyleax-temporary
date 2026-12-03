"""RPC methods under the `fontdna.*` namespace - a font's characterized
identity. `manualTraits` is usable today (a person can describe a font's
character by hand); `computedTraits` stays empty until Stage 4/5 can
actually analyze a real font file.
"""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine.errors import InvalidParamsError

import json


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "fontId": row["font_id"],
        "computedTraits": json.loads(row["computed_traits"]) if row["computed_traits"] else {},
        "manualTraits": json.loads(row["manual_traits"]) if row["manual_traits"] else {},
        "updatedAt": row["updated_at"],
    }


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    if not font_id:
        raise InvalidParamsError("fontdna.get", '"fontId" is required')
    row = db.query_one("SELECT * FROM font_dna WHERE font_id = ?", (font_id,))
    if row is None:
        return {"fontId": font_id, "computedTraits": {}, "manualTraits": {}, "updatedAt": None}
    return _row_to_dict(row)


def set_manual_traits(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    manual_traits = params.get("manualTraits")
    if not font_id:
        raise InvalidParamsError("fontdna.setManualTraits", '"fontId" is required')
    if not isinstance(manual_traits, dict):
        raise InvalidParamsError("fontdna.setManualTraits", '"manualTraits" must be an object')

    db.execute(
        "INSERT INTO font_dna (font_id, manual_traits) VALUES (?, ?) "
        "ON CONFLICT(font_id) DO UPDATE SET manual_traits = excluded.manual_traits, "
        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        (font_id, json.dumps(manual_traits)),
    )
    row = db.query_one("SELECT * FROM font_dna WHERE font_id = ?", (font_id,))
    return _row_to_dict(row)


METHODS = {
    "fontdna.get": get,
    "fontdna.setManualTraits": set_manual_traits,
}
