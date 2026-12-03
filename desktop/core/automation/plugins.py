"""
Tyleax Core - Plugin SDK Loader (Stage 8)

Discovers plugins under <repo>/plugins/<slug>/ (a manifest.json plus an
entry .py file), records them in the `plugins` table, and - only for
plugins the user has explicitly enabled and granted every requested
permission to - loads their code and exposes whatever automation
actions they register through actions.py's `plugin.run`.

Honest scope limit, matching Part 12's own "(future)" tag on Digital
Signature: plugin code runs in-process, with the same OS-level access
as the rest of the core engine. The permission system here gates what
Tyleax *hands the plugin* (a PluginContext restricted to granted
permissions) - it is not a sandbox, and doesn't claim to be one. A
real process-isolated plugin runtime is future work; faking one with a
thin wrapper that wouldn't actually contain a misbehaving plugin would
be worse than being upfront about the gap.
"""

from __future__ import annotations

import json
import logging
import types
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from core.database.db import Database
from core.engine.errors import NotFoundError, PluginPermissionError

PLUGINS_DIR = Path(__file__).resolve().parent.parent.parent / "plugins"
KNOWN_PERMISSIONS = {"automation.actions", "database.read", "database.write"}

_logger = logging.getLogger("tyleax.plugins")

# slug -> {action_name: handler(params) -> dict}, for every currently
# loaded, enabled plugin. Rebuilt by load_enabled(), not mutated
# incrementally, so it can never hold a stale handler from a plugin
# that was since disabled or had a permission revoked.
_loaded_actions: dict[str, dict[str, Callable[[dict[str, Any]], dict[str, Any]]]] = {}


@dataclass
class PluginContext:
    """What a plugin's register() function receives - scoped to
    exactly its granted permissions. Every plugin gets `logger`
    regardless; it's read-only observability, not a capability."""

    slug: str
    db: Database | None  # present only with database.read or database.write granted
    can_write: bool
    logger: logging.Logger


def discover(db: Database) -> list[str]:
    """Scans plugins/ for manifest.json files and upserts a `plugins`
    row for each. New plugins start enabled=0 with no granted
    permissions (Part 12: permission approval is explicit, never
    assumed from installation alone). Re-scanning an already-known
    plugin refreshes its descriptive fields and *requested* permissions
    from the manifest, but never touches enabled/granted state - those
    are the user's decisions, not the plugin author's, and a manifest
    update shouldn't silently re-grant something the user turned off."""
    found: list[str] = []
    if not PLUGINS_DIR.is_dir():
        return found

    for entry in sorted(PLUGINS_DIR.iterdir()):
        manifest_path = entry / "manifest.json"
        if not entry.is_dir() or not manifest_path.is_file():
            continue
        try:
            manifest = json.loads(manifest_path.read_text())
        except (json.JSONDecodeError, OSError) as exc:
            _logger.warning("Could not read plugin manifest at %s: %s", manifest_path, exc)
            continue

        slug = manifest.get("slug") or entry.name
        entry_path = str(entry / manifest.get("entry", "plugin.py"))
        permissions_requested = json.dumps(
            [p for p in manifest.get("permissions", []) if p in KNOWN_PERMISSIONS]
        )

        existing = db.query_one("SELECT id FROM plugins WHERE slug = ?", (slug,))
        if existing is None:
            db.execute(
                """
                INSERT INTO plugins
                    (id, slug, name, version, author, description, entry_path,
                     permissions_requested, permissions_granted, enabled)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', 0)
                """,
                (
                    Database.new_id(), slug, manifest.get("name", slug),
                    manifest.get("version", "0.0.0"), manifest.get("author"),
                    manifest.get("description"), entry_path, permissions_requested,
                ),
            )
        else:
            db.execute(
                """
                UPDATE plugins
                SET name = ?, version = ?, author = ?, description = ?,
                    entry_path = ?, permissions_requested = ?
                WHERE slug = ?
                """,
                (
                    manifest.get("name", slug), manifest.get("version", "0.0.0"),
                    manifest.get("author"), manifest.get("description"),
                    entry_path, permissions_requested, slug,
                ),
            )
        found.append(slug)
    return found


def _load_module(entry_path: Path):
    """Reads and execs the plugin's entry file fresh on every call -
    deliberately bypassing Python's normal __pycache__ bytecode cache
    rather than going through importlib.util.spec_from_file_location's
    default source-file loader. That loader validates its cached .pyc
    against the source's mtime, and a plugin's source can easily be
    edited and reloaded (e.g. via a Plugin Manager rescan) faster than
    a filesystem's mtime resolution can tell apart - which lets it
    silently keep serving bytecode compiled from the *previous*
    version of the file. compile()/exec() straight from the source
    text has no such cache to go stale, so a rescan always runs
    whatever is on disk right now."""
    try:
        source = entry_path.read_text()
    except OSError as exc:
        raise ImportError(f"Could not read plugin entry point at {entry_path}") from exc
    module = types.ModuleType(f"tyleax_plugin_{entry_path.stem}")
    module.__file__ = str(entry_path)
    code = compile(source, str(entry_path), "exec")
    exec(code, module.__dict__)
    return module


def load_enabled(db: Database) -> None:
    """(Re)loads every enabled plugin's code and rebuilds
    _loaded_actions. Call after startup discovery and again whenever
    Plugin Manager changes an enabled/granted state. A plugin whose
    code raises on import is recorded via load_error and simply
    contributes no actions - it never stops other plugins from
    loading."""
    _loaded_actions.clear()
    rows = db.query("SELECT * FROM plugins WHERE enabled = 1")
    for row in rows:
        slug = row["slug"]
        granted = json.loads(row["permissions_granted"]) if row["permissions_granted"] else []
        requested = json.loads(row["permissions_requested"]) if row["permissions_requested"] else []
        missing = [p for p in requested if p not in granted]
        if missing:
            db.execute(
                "UPDATE plugins SET load_error = ? WHERE slug = ?",
                (f"Missing granted permission(s): {', '.join(missing)}", slug),
            )
            continue

        try:
            module = _load_module(Path(row["entry_path"]))
            context = PluginContext(
                slug=slug,
                db=db if ("database.read" in granted or "database.write" in granted) else None,
                can_write="database.write" in granted,
                logger=logging.getLogger(f"tyleax.plugins.{slug}"),
            )
            registered = module.register(context) if hasattr(module, "register") else {}
            _loaded_actions[slug] = registered if "automation.actions" in granted else {}
            db.execute("UPDATE plugins SET load_error = NULL WHERE slug = ?", (slug,))
        except Exception as exc:  # noqa: BLE001 - one broken plugin must not break the rest
            _logger.error("Plugin %s failed to load: %s", slug, exc)
            db.execute("UPDATE plugins SET load_error = ? WHERE slug = ?", (str(exc), slug))


def available_actions(db: Database) -> dict[str, list[str]]:
    """slug -> [action names] for every currently loaded plugin - the
    Workflow Builder's action picker uses this to list plugin-provided
    actions alongside the built-in ones."""
    return {slug: sorted(handlers.keys()) for slug, handlers in _loaded_actions.items()}


def run_plugin_action(
    db: Database, slug: str, action: str, params: dict[str, Any], entity_id: str | None = None
) -> dict[str, Any]:
    row = db.query_one("SELECT * FROM plugins WHERE slug = ?", (slug,))
    if row is None:
        raise NotFoundError("Plugin", slug)

    granted = json.loads(row["permissions_granted"]) if row["permissions_granted"] else []
    requested = json.loads(row["permissions_requested"]) if row["permissions_requested"] else []
    missing = [p for p in requested if p not in granted]

    # Both cases go through PluginPermissionError, not just "disabled" -
    # a plugin that's enabled but still missing a requested permission
    # (granted a subset, or never fully reviewed) is exactly the same
    # "needs approval first" situation from the caller's point of view.
    if not row["enabled"] or missing:
        raise PluginPermissionError(row["name"], missing or ["enabled"])

    handler = (_loaded_actions.get(slug) or {}).get(action)
    if handler is None:
        raise NotFoundError("Plugin action", f"{slug}.{action}")

    call_params = dict(params)
    if entity_id is not None:
        call_params.setdefault("fontId", entity_id)
    return handler(call_params)
