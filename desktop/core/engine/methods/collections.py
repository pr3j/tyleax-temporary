"""RPC methods under the `collection.*` namespace.

The `collections`/`collection_fonts` tables shipped in Stage 1's schema
with no caller. Stage 3 (Database) is where Collections' data layer is
listed as an objective, so the CRUD arrives now - but the full workspace
experience (drag-and-drop, visual grids) is Stage 6's "Design Workspaces"
objective, so there's deliberately no dedicated UI for this yet, the same
way Recovery Center and Brand Systems stay stubs until their stage.
"""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "createdAt": row["created_at"],
    }


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM collections ORDER BY created_at DESC")
    return {"collections": [_row_to_dict(r) for r in rows]}


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    if not name:
        raise InvalidParamsError("collection.create", '"name" is required')

    collection_id = Database.new_id()
    db.execute(
        "INSERT INTO collections (id, name, description) VALUES (?, ?, ?)",
        (collection_id, name, params.get("description") or ""),
    )
    row = db.query_one("SELECT * FROM collections WHERE id = ?", (collection_id,))
    events.emit(db, "collection.created", {"id": collection_id, "name": name})
    return {"collection": _row_to_dict(row)}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    collection_id = params.get("id")
    if not collection_id:
        raise InvalidParamsError("collection.delete", '"id" is required')
    db.execute("DELETE FROM collections WHERE id = ?", (collection_id,))
    events.emit(db, "collection.deleted", {"id": collection_id})
    return {"id": collection_id}


def add_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    collection_id = params.get("collectionId")
    font_id = params.get("fontId")
    if not collection_id or not font_id:
        raise InvalidParamsError("collection.addFont", '"collectionId" and "fontId" are required')
    # INSERT OR IGNORE only covers UNIQUE/PK conflicts (the "already in
    # this collection" case) - SQLite's ON CONFLICT clause explicitly
    # doesn't apply to FOREIGN KEY violations, so a collection or font
    # that no longer exists used to escape as a raw IntegrityError:
    # a generic "unexpected error" over RPC, and inside an automation
    # run the cryptic "IntegrityError: FOREIGN KEY constraint failed"
    # (easy to hit - a scheduled workflow whose target collection was
    # deleted since). Checked up front, same as project.addFont, so it's
    # a proper NotFoundError either way.
    if db.query_one("SELECT id FROM collections WHERE id = ?", (collection_id,)) is None:
        raise NotFoundError("Collection", collection_id)
    if db.query_one("SELECT id FROM fonts WHERE id = ?", (font_id,)) is None:
        raise NotFoundError("Font", font_id)
    db.execute(
        "INSERT OR IGNORE INTO collection_fonts (collection_id, font_id) VALUES (?, ?)",
        (collection_id, font_id),
    )
    return {"collectionId": collection_id, "fontId": font_id}


def remove_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    collection_id = params.get("collectionId")
    font_id = params.get("fontId")
    if not collection_id or not font_id:
        raise InvalidParamsError("collection.removeFont", '"collectionId" and "fontId" are required')
    db.execute(
        "DELETE FROM collection_fonts WHERE collection_id = ? AND font_id = ?",
        (collection_id, font_id),
    )
    return {"collectionId": collection_id, "fontId": font_id}


def list_for_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Returns all collection IDs that contain the given font."""
    font_id = params.get("fontId")
    if not font_id:
        raise InvalidParamsError("collection.listForFont", '"fontId" is required')
    rows = db.query(
        "SELECT c.id, c.name FROM collections c "
        "JOIN collection_fonts cf ON cf.collection_id = c.id "
        "WHERE cf.font_id = ? ORDER BY c.name",
        (font_id,),
    )
    return {"collections": [{"id": r["id"], "name": r["name"]} for r in rows]}


def list_fonts(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    collection_id = params.get("collectionId")
    if not collection_id:
        raise InvalidParamsError("collection.listFonts", '"collectionId" is required')
    rows = db.query(
        """SELECT f.* FROM fonts f
           JOIN collection_fonts cf ON cf.font_id = f.id
           WHERE cf.collection_id = ?
           ORDER BY f.file_name""",
        (collection_id,),
    )
    return {"fonts": [dict(r) for r in rows]}


METHODS = {
    "collection.list": list_,
    "collection.create": create,
    "collection.delete": delete,
    "collection.addFont": add_font,
    "collection.removeFont": remove_font,
    "collection.listFonts": list_fonts,
    "collection.listForFont": list_for_font,
}
