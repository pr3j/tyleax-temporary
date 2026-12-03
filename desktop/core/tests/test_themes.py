"""RPC method tests for `theme.marketList` (Stage 10's theme market)."""

from __future__ import annotations

import json

from core.engine.methods import ALL_METHODS
from core.engine.runtime_dirs import data_dir

VALID_COLORS = {
    "base": "#101014",
    "surface": "#1a1a20",
    "elevated": "#24242c",
    "hairline": "#2e2e36",
    "ink": "#e8e6e3",
    "inkMuted": "#8b8a94",
    "accent": "#c9a227",
    "accentSoft": "#e0bd52",
    "success": "#4caf7d",
    "warning": "#d9a441",
    "danger": "#e0645a",
    "info": "#5b9bd5",
}


def _write_theme(name: str, **overrides) -> dict:
    theme = {"id": f"market-{name}", "name": name, "author": "Tester", "mode": "dark", "colors": VALID_COLORS}
    theme.update(overrides)
    folder = data_dir() / "themes"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{name}.json").write_text(json.dumps(theme), encoding="utf-8")
    return theme


def test_empty_market_creates_folder():
    result = ALL_METHODS["theme.marketList"](None, {})
    assert result["themes"] == []
    assert (data_dir() / "themes").is_dir()


def test_market_lists_valid_files():
    _write_theme("alpha")
    _write_theme("beta", mode="light")
    result = ALL_METHODS["theme.marketList"](None, {})
    names = [t["name"] for t in result["themes"]]
    assert names == ["alpha", "beta"]
    assert result["themes"][0]["colors"]["accent"] == "#c9a227"


def test_market_skips_broken_files():
    _write_theme("good")
    (data_dir() / "themes" / "broken.json").write_text("not json", encoding="utf-8")
    (data_dir() / "themes" / "no-name.json").write_text(
        json.dumps({"mode": "dark", "colors": VALID_COLORS}), encoding="utf-8"
    )
    bad_colors = dict(VALID_COLORS)
    bad_colors["ink"] = "not-a-color"
    _write_theme("bad-color", colors=bad_colors)
    result = ALL_METHODS["theme.marketList"](None, {})
    assert [t["name"] for t in result["themes"]] == ["good"]


def test_market_accepts_short_hex():
    short = dict(VALID_COLORS)
    short["accent"] = "#fab"
    _write_theme("short", colors=short)
    result = ALL_METHODS["theme.marketList"](None, {})
    assert result["themes"][0]["colors"]["accent"] == "#fab"
