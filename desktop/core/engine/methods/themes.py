"""RPC methods under the `theme.*` namespace - the theme market.

Themes themselves are pure frontend concepts (named JSON color sets
stored in the settings KV store, applied as CSS custom properties), so
the only backend piece is the market: standalone `.json` theme files
dropped into `<data_dir>/themes/`, which this scans, validates, and
hands to the UI for preview + one-click install.

Everything else - create, edit, delete, apply, import from file,
export to file - is done by the frontend through the ordinary
settings.* KV store (`theme.customThemes` / `theme.activeCustom`).
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from core.database.db import Database
from core.engine.runtime_dirs import data_dir

_COLOR_KEYS = (
    "base",
    "surface",
    "elevated",
    "hairline",
    "ink",
    "inkMuted",
    "accent",
    "accentSoft",
    "success",
    "warning",
    "danger",
    "info",
)


def _valid_hex(value: Any) -> bool:
    return (
        isinstance(value, str)
        and len(value) in (4, 7)
        and value.startswith("#")
        and all(c in "0123456789abcdefABCDEF" for c in value[1:])
    )


def _parse_theme_file(path: Path) -> dict[str, Any] | None:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    name = data.get("name")
    mode = data.get("mode")
    colors = data.get("colors")
    if not isinstance(name, str) or not name.strip():
        return None
    if mode not in ("dark", "light"):
        return None
    if not isinstance(colors, dict):
        return None
    clean: dict[str, str] = {}
    for key in _COLOR_KEYS:
        if not _valid_hex(colors.get(key)):
            return None
        clean[key] = colors[key]
    return {
        "id": data.get("id") or f"market-{path.stem}",
        "name": name.strip(),
        "author": data.get("author") or "",
        "mode": mode,
        "colors": clean,
    }


def market_list(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    folder = data_dir() / "themes"
    folder.mkdir(parents=True, exist_ok=True)
    themes: list[dict[str, Any]] = []
    for path in sorted(folder.glob("*.json")):
        theme = _parse_theme_file(path)
        if theme is not None:
            themes.append(theme)
    return {"themes": themes, "folder": str(folder)}


METHODS = {
    "theme.marketList": market_list,
}
