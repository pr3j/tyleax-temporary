"""RPC methods under the `relationship.*` namespace - the "graph
relationships" objective: free-form connections between fonts (pairs
well with, similar to, alternative for, ...).

Nothing populates this yet since no fonts exist until Stage 4 scans a
library, but the mechanism is real and tested against synthetic font
rows - see core/tests/test_knowledge.py.
"""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine.errors import InvalidParamsError


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "fontIdA": row["font_id_a"],
        "fontIdB": row["font_id_b"],
        "relationshipType": row["relationship_type"],
        "notes": row["notes"],
        "createdAt": row["created_at"],
    }


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id_a = params.get("fontIdA")
    font_id_b = params.get("fontIdB")
    relationship_type = (params.get("relationshipType") or "").strip()

    if not font_id_a or not font_id_b:
        raise InvalidParamsError("relationship.create", '"fontIdA" and "fontIdB" are required')
    if font_id_a == font_id_b:
        raise InvalidParamsError("relationship.create", "a font cannot relate to itself")
    if not relationship_type:
        raise InvalidParamsError("relationship.create", '"relationshipType" is required')

    rel_id = Database.new_id()
    db.execute(
        "INSERT INTO font_relationships (id, font_id_a, font_id_b, relationship_type, notes) "
        "VALUES (?, ?, ?, ?, ?)",
        (rel_id, font_id_a, font_id_b, relationship_type, params.get("notes")),
    )
    row = db.query_one("SELECT * FROM font_relationships WHERE id = ?", (rel_id,))
    return {"relationship": _row_to_dict(row)}


def list_for_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    if not font_id:
        raise InvalidParamsError("relationship.listForFont", '"fontId" is required')
    rows = db.query(
        "SELECT * FROM font_relationships WHERE font_id_a = ? OR font_id_b = ? "
        "ORDER BY created_at DESC",
        (font_id, font_id),
    )
    return {"relationships": [_row_to_dict(r) for r in rows]}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rel_id = params.get("id")
    if not rel_id:
        raise InvalidParamsError("relationship.delete", '"id" is required')
    db.execute("DELETE FROM font_relationships WHERE id = ?", (rel_id,))
    return {"id": rel_id}


METHODS = {
    "relationship.create": create,
    "relationship.listForFont": list_for_font,
    "relationship.delete": delete,
}
