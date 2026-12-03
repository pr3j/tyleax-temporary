"""
RPC methods under the `library.*` namespace.

Stage 1 scope only: registering a named library root and listing what's
registered. This intentionally does NOT scan any folder or read any font
file yet - that's the Font Engine's job starting in Stage 4. What it does
prove is the full round trip: React calls the bridge, Rust forwards it,
Python writes to SQLite, and the row comes back out the same path.
"""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError

VALID_TYPES = {
    "personal", "purchased", "client",
    "google_fonts", "adobe_fonts", "archived", "temporary",
}


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "rootPath": row["root_path"],
        "libraryType": row["library_type"],
        "createdAt": row["created_at"],
        "lastScannedAt": row["last_scanned_at"],
    }


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM libraries ORDER BY created_at DESC")
    return {"libraries": [_row_to_dict(r) for r in rows]}


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    root_path = (params.get("rootPath") or "").strip()
    library_type = params.get("libraryType", "personal")

    if not name:
        raise InvalidParamsError("library.create", '"name" is required')
    if not root_path:
        raise InvalidParamsError("library.create", '"rootPath" is required')
    if library_type not in VALID_TYPES:
        raise InvalidParamsError(
            "library.create", f'"libraryType" must be one of {sorted(VALID_TYPES)}'
        )

    library_id = Database.new_id()
    db.execute(
        "INSERT INTO libraries (id, name, root_path, library_type) VALUES (?, ?, ?, ?)",
        (library_id, name, root_path, library_type),
    )
    row = db.query_one("SELECT * FROM libraries WHERE id = ?", (library_id,))
    events.emit(db, "library.created", {"id": library_id, "name": name})
    return {"library": _row_to_dict(row)}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    library_id = params.get("id")
    if not library_id:
        raise InvalidParamsError("library.delete", '"id" is required')
    db.execute("DELETE FROM libraries WHERE id = ?", (library_id,))
    events.emit(db, "library.deleted", {"id": library_id})
    return {"id": library_id}


def update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Renames a library or changes its type. The root folder itself is
    deliberately NOT changeable here: every indexed font stores an absolute
    file path, so pointing the library elsewhere would orphan those rows -
    register a new library for a new folder instead."""
    library_id = params.get("id")
    if not library_id:
        raise InvalidParamsError("library.update", '"id" is required')
    row = db.query_one("SELECT * FROM libraries WHERE id = ?", (library_id,))
    if row is None:
        from core.engine.errors import NotFoundError

        raise NotFoundError("Library", library_id)

    name = params.get("name")
    library_type = params.get("libraryType")
    updates: dict[str, Any] = {}
    if name is not None:
        name = name.strip()
        if not name:
            raise InvalidParamsError("library.update", '"name" must not be empty')
        updates["name"] = name
    if library_type is not None:
        if library_type not in VALID_TYPES:
            raise InvalidParamsError(
                "library.update", f'"libraryType" must be one of {sorted(VALID_TYPES)}'
            )
        updates["library_type"] = library_type
    if not updates:
        raise InvalidParamsError("library.update", 'nothing to update - pass "name" and/or "libraryType"')

    db.execute(
        "UPDATE libraries SET {} WHERE id = ?".format(
            ", ".join(f"{col} = ?" for col in updates)
        ),
        tuple(updates.values()) + (library_id,),
    )
    updated = db.query_one("SELECT * FROM libraries WHERE id = ?", (library_id,))
    events.emit(db, "library.updated", {"id": library_id})
    return {"library": _row_to_dict(updated)}


METHODS = {
    "library.list": list_,
    "library.create": create,
    "library.delete": delete,
    "library.update": update,
}
