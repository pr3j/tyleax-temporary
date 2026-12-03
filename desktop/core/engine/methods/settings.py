"""RPC methods under the `settings.*` namespace - a simple local KV store."""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine.errors import InvalidParamsError


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    key = params.get("key")
    if not key:
        raise InvalidParamsError("settings.get", '"key" is required')
    row = db.query_one("SELECT value FROM settings WHERE key = ?", (key,))
    return {"key": key, "value": row["value"] if row else None}


def set_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    key = params.get("key")
    value = params.get("value")
    if not key:
        raise InvalidParamsError("settings.set", '"key" is required')
    db.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, value),
    )
    return {"key": key, "value": value}


def get_all(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT key, value FROM settings")
    return {row["key"]: row["value"] for row in rows}


METHODS = {
    "settings.get": get,
    "settings.set": set_,
    "settings.getAll": get_all,
}
