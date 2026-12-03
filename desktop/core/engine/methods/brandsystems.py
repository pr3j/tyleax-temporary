"""RPC methods under the `brandsystem.*` namespace.

A scoped slice of Part 7's full Identity Builder - typography roles, a
color palette, and brand voice fields, exportable as design tokens.
Logo storage and motion/iconography systems need an asset pipeline that
doesn't exist yet; left out rather than half-built.
"""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "projectId": row["project_id"],
        "primaryFontId": row["primary_font_id"],
        "secondaryFontId": row["secondary_font_id"],
        "accentFontId": row["accent_font_id"],
        "colors": json.loads(row["colors"]) if row["colors"] else {},
        "voice": json.loads(row["voice"]) if row["voice"] else {},
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    if not name:
        raise InvalidParamsError("brandsystem.create", '"name" is required')

    brand_id = Database.new_id()
    db.execute(
        "INSERT INTO brand_systems (id, name, project_id) VALUES (?, ?, ?)",
        (brand_id, name, params.get("projectId")),
    )
    row = db.query_one("SELECT * FROM brand_systems WHERE id = ?", (brand_id,))
    events.emit(db, "brandsystem.created", {"id": brand_id, "name": name})
    return {"brandSystem": _row_to_dict(row)}


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    brand_id = params.get("id")
    if not brand_id:
        raise InvalidParamsError("brandsystem.get", '"id" is required')
    row = db.query_one("SELECT * FROM brand_systems WHERE id = ?", (brand_id,))
    if row is None:
        raise NotFoundError("Brand system", brand_id)
    return {"brandSystem": _row_to_dict(row)}


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM brand_systems ORDER BY updated_at DESC")
    return {"brandSystems": [_row_to_dict(r) for r in rows]}


def update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    brand_id = params.get("id")
    if not brand_id:
        raise InvalidParamsError("brandsystem.update", '"id" is required')
    existing = db.query_one("SELECT * FROM brand_systems WHERE id = ?", (brand_id,))
    if existing is None:
        raise NotFoundError("Brand system", brand_id)

    fields = {
        "name": params.get("name", existing["name"]),
        "primary_font_id": params.get("primaryFontId", existing["primary_font_id"]),
        "secondary_font_id": params.get("secondaryFontId", existing["secondary_font_id"]),
        "accent_font_id": params.get("accentFontId", existing["accent_font_id"]),
        "colors": json.dumps(params["colors"]) if "colors" in params else existing["colors"],
        "voice": json.dumps(params["voice"]) if "voice" in params else existing["voice"],
    }
    db.execute(
        """UPDATE brand_systems SET name = ?, primary_font_id = ?, secondary_font_id = ?,
           accent_font_id = ?, colors = ?, voice = ?,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?""",
        (*fields.values(), brand_id),
    )
    row = db.query_one("SELECT * FROM brand_systems WHERE id = ?", (brand_id,))
    return {"brandSystem": _row_to_dict(row)}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    brand_id = params.get("id")
    if not brand_id:
        raise InvalidParamsError("brandsystem.delete", '"id" is required')
    db.execute("DELETE FROM brand_systems WHERE id = ?", (brand_id,))
    return {"id": brand_id}


def get_systems_for_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Returns a map of brand system ID → role name for the given font."""
    font_id = params.get("fontId")
    if not font_id:
        raise InvalidParamsError("brandsystem.getSystemsForFont", '"fontId" is required')
    rows = db.query(
        "SELECT id, primary_font_id, secondary_font_id, accent_font_id FROM brand_systems",
    )
    roles: dict[str, str | None] = {}
    for row in rows:
        if row["primary_font_id"] == font_id:
            roles[row["id"]] = "primary"
        elif row["secondary_font_id"] == font_id:
            roles[row["id"]] = "secondary"
        elif row["accent_font_id"] == font_id:
            roles[row["id"]] = "accent"
        else:
            roles[row["id"]] = None
    return {"roles": roles}


def set_font_role(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    brand_id = params.get("id")
    font_id = params.get("fontId")
    role = params.get("role", "")
    if not brand_id or not font_id:
        raise InvalidParamsError("brandsystem.setFontRole", '"id" and "fontId" are required')
    existing = db.query_one("SELECT * FROM brand_systems WHERE id = ?", (brand_id,))
    if existing is None:
        raise NotFoundError("Brand system", brand_id)

    if role not in ("primary", "secondary", "accent", ""):
        # Anything else used to fall into the "clear every role" branch, so a
        # typo silently wiped the font's roles.
        raise InvalidParamsError(
            "brandsystem.setFontRole", '"role" must be "primary", "secondary", "accent", or "" to clear'
        )

    # A font holds at most ONE role in a brand system. Setting a new role
    # replaces the old one; before, only the requested column was written, so
    # switching Primary -> Secondary left the font as both, and the Font
    # Manager menu (which can only show one) then reported the old role.
    roles = {"primary": "primary_font_id", "secondary": "secondary_font_id", "accent": "accent_font_id"}
    changes: dict[str, str | None] = {col: None for col in roles.values() if existing[col] == font_id}
    if role:
        changes[roles[role]] = font_id
    if changes:
        assignments = ", ".join(f"{col} = ?" for col in changes)
        db.execute(f"UPDATE brand_systems SET {assignments} WHERE id = ?", (*changes.values(), brand_id))
    return {"id": brand_id, "fontId": font_id, "role": role}


def export_tokens(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Part 7's 'Design Tokens' export - Typography/Colors as reusable
    values, in both a generic JSON shape and ready-to-paste CSS custom
    properties."""
    brand_id = params.get("id")
    if not brand_id:
        raise InvalidParamsError("brandsystem.exportTokens", '"id" is required')
    row = db.query_one("SELECT * FROM brand_systems WHERE id = ?", (brand_id,))
    if row is None:
        raise NotFoundError("Brand system", brand_id)

    colors = json.loads(row["colors"]) if row["colors"] else {}

    def font_name(font_id):
        if not font_id:
            return None
        font_row = db.query_one("SELECT file_name, style_name FROM fonts WHERE id = ?", (font_id,))
        return font_row["file_name"] if font_row else None

    tokens = {
        "typography": {
            "primary": font_name(row["primary_font_id"]),
            "secondary": font_name(row["secondary_font_id"]),
            "accent": font_name(row["accent_font_id"]),
        },
        "colors": colors,
    }

    css_lines = [":root {"]
    for role, names in colors.items():
        for i, hex_value in enumerate(names if isinstance(names, list) else [names]):
            css_lines.append(f"  --color-{role}-{i + 1}: {hex_value};")
    css_lines.append("}")

    return {"json": tokens, "css": "\n".join(css_lines)}


METHODS = {
    "brandsystem.create": create,
    "brandsystem.get": get,
    "brandsystem.list": list_,
    "brandsystem.update": update,
    "brandsystem.delete": delete,
    "brandsystem.exportTokens": export_tokens,
    "brandsystem.getSystemsForFont": get_systems_for_font,
    "brandsystem.setFontRole": set_font_role,
}
