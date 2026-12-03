"""RPC methods under the `plugin.*` namespace - Stage 8's Plugin SDK.
Discovery, loading, and permission enforcement live in
core/automation/plugins.py; this module is the RPC-facing surface
over it, the same split methods/jobs.py keeps with core/jobs/manager.py."""

from __future__ import annotations

import json
from typing import Any

from core.automation import plugins as plugin_module
from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "slug": row["slug"],
        "name": row["name"],
        "version": row["version"],
        "author": row["author"],
        "description": row["description"],
        "permissionsRequested": json.loads(row["permissions_requested"]) if row["permissions_requested"] else [],
        "permissionsGranted": json.loads(row["permissions_granted"]) if row["permissions_granted"] else [],
        "enabled": bool(row["enabled"]),
        "loadError": row["load_error"],
        "installedAt": row["installed_at"],
    }


def discover(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Backs the Plugin Manager's "Scan for plugins" button. discover()
    itself only syncs manifest metadata into the DB (by design - see
    its docstring), so on its own a rescan would never pick up edits
    to an already-enabled, already-granted plugin's code: the old
    module object, and whatever handlers its register() returned,
    would keep sitting in _loaded_actions untouched. Following it with
    load_enabled() re-execs every enabled plugin's entry file fresh,
    the same way toggling enabled/granted state already does below -
    so "scan again" actually means what a developer editing their own
    plugin would expect it to."""
    discovered = plugin_module.discover(db)
    plugin_module.load_enabled(db)
    return {"discovered": discovered}


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM plugins ORDER BY installed_at DESC")
    return {"plugins": [_row_to_dict(r) for r in rows]}


def set_permissions(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Sets the complete granted-permission list, not an incremental
    patch - anything requested but left out of `permissions` here is
    revoked. That keeps this call always the full, current answer to
    "what can this plugin do," never something a caller has to track
    deltas against."""
    slug = params.get("slug")
    permissions = params.get("permissions")
    if not slug or permissions is None:
        raise InvalidParamsError("plugin.setPermissions", '"slug" and "permissions" are required')
    row = db.query_one("SELECT * FROM plugins WHERE slug = ?", (slug,))
    if row is None:
        raise NotFoundError("Plugin", slug)

    requested = json.loads(row["permissions_requested"]) if row["permissions_requested"] else []
    granted = [p for p in permissions if p in requested]
    db.execute("UPDATE plugins SET permissions_granted = ? WHERE slug = ?", (json.dumps(granted), slug))
    plugin_module.load_enabled(db)
    return _row_to_dict(db.query_one("SELECT * FROM plugins WHERE slug = ?", (slug,)))


def set_enabled(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    slug = params.get("slug")
    enabled = params.get("enabled")
    if not slug or enabled is None:
        raise InvalidParamsError("plugin.setEnabled", '"slug" and "enabled" are required')
    if db.query_one("SELECT id FROM plugins WHERE slug = ?", (slug,)) is None:
        raise NotFoundError("Plugin", slug)
    db.execute("UPDATE plugins SET enabled = ? WHERE slug = ?", (int(bool(enabled)), slug))
    plugin_module.load_enabled(db)
    return _row_to_dict(db.query_one("SELECT * FROM plugins WHERE slug = ?", (slug,)))


def run_action(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Manual invocation for testing a plugin action outside a
    workflow - the same path automation's `plugin.run` action uses
    internally, so what you test here is exactly what a workflow
    would get."""
    slug = params.get("slug")
    action = params.get("action")
    if not slug or not action:
        raise InvalidParamsError("plugin.runAction", '"slug" and "action" are required')
    return plugin_module.run_plugin_action(db, slug, action, params.get("params") or {})


METHODS = {
    "plugin.discover": discover,
    "plugin.list": list_,
    "plugin.setPermissions": set_permissions,
    "plugin.setEnabled": set_enabled,
    "plugin.runAction": run_action,
}
