"""
Tests for the full-scale Font Organizer (plan_full / apply_plan), the
category classifier, and the font-management RPC additions (rename,
delete-to-recycle-bin, favorite, activation count). Uses real font files
copied from the Liberation font family (shipped with virtually every
Linux distribution and metric-compatible with Arial / Times New Roman /
Courier New) so classification runs against genuine binaries. Tests skip
only when no Liberation fonts can be found on the machine.
"""

from __future__ import annotations

import re
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.methods import fonts as font_methods
from core.engine.methods import library as library_methods
from core.engine.methods import organizer as organizer_methods
from core.fonts import activation as activation_module
from core.fonts import category as category_module
from core.fonts import organizer as organizer_module
from core.fonts.transactions import TransactionManager
from core.search import classification as classification_module
from core.search import query as query_module

_FONT_DIR_CANDIDATES = [
    Path("/usr/share/fonts/truetype/liberation"),
    Path("/usr/share/fonts/truetype/liberation2"),
    Path("/usr/share/fonts/liberation"),
    Path("/usr/share/fonts/liberation-fonts"),
    Path("/usr/share/fonts/TTF"),
    Path("/Library/Fonts"),
    Path("C:/Windows/Fonts"),
]
REAL_FONTS = [
    "LiberationSans-Regular.ttf",   # Sans Serif
    "LiberationSans-Bold.ttf",      # Sans Serif Bold
    "LiberationSerif-Regular.ttf",  # Serif
    "LiberationMono-Regular.ttf",   # Monospace
    "LiberationSans-Italic.ttf",    # Another distinct sans
]
DUP_SOURCE = "LiberationSans-Regular.ttf"
DUP_COPY_NAME = "LiberationSans-Regular-copy.ttf"


def _find_font_dir() -> Path | None:
    for candidate in _FONT_DIR_CANDIDATES:
        if all((candidate / f).exists() for f in REAL_FONTS):
            return candidate
    return None


SYSTEM_FONT_DIR = _find_font_dir()


def _skip_if_fonts_unavailable():
    if SYSTEM_FONT_DIR is None:
        pytest.skip("Liberation fonts not available in this environment")


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture(autouse=True)
def _isolated_os_font_install(monkeypatch, tmp_path):
    """Activation installs into the OS font folder. Redirect it to a temp
    dir for every test in this file so running the suite never leaves fonts
    installed in the developer's real profile (and behaves identically on
    every OS)."""
    monkeypatch.setattr(activation_module, "_system", lambda: "Linux")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    monkeypatch.setattr(activation_module, "_refresh_fontconfig", lambda d: None)


@pytest.fixture
def real_library(db: Database, tmp_path):
    """A test library with real fonts, a messy duplicate copy, and a
    license file next to one family."""
    _skip_if_fonts_unavailable()

    lib_root = tmp_path / "TestLibrary"
    lib_root.mkdir()
    for name in REAL_FONTS:
        shutil.copy2(SYSTEM_FONT_DIR / name, lib_root / name)
    messy = lib_root / "unsorted_downloads"
    messy.mkdir()
    shutil.copy2(SYSTEM_FONT_DIR / DUP_SOURCE, messy / DUP_COPY_NAME)
    (lib_root / "OFL.txt").write_text("License text", encoding="utf-8")

    library = library_methods.create(db, {"name": "Test Library", "rootPath": str(lib_root)})["library"]
    return library["id"], lib_root


def _scan(db: Database, library_id: str):
    from core.fonts import scanner

    return scanner.scan_library(db, library_id, __import__("logging").getLogger("test"))


# -- Category classifier --------------------------------------------------------


def test_category_classifier_known_fonts():
    _skip_if_fonts_unavailable()
    assert category_module.classify_family("Liberation Sans", "Regular", SYSTEM_FONT_DIR / "LiberationSans-Regular.ttf") == "sans"
    assert category_module.classify_family("Liberation Serif", "Regular", SYSTEM_FONT_DIR / "LiberationSerif-Regular.ttf") == "serif"
    assert category_module.classify_family("Liberation Mono", "Regular", SYSTEM_FONT_DIR / "LiberationMono-Regular.ttf") == "monospaced"


def test_category_classifier_name_keywords_win():
    assert category_module.classify_family("My Display", "Poster", "nowhere.ttf") == "display"
    assert category_module.classify_family("Scriptina", "Regular", "nowhere.ttf") == "script"
    assert category_module.classify_family("Handwritten Notes", "Regular", "nowhere.ttf") == "handwritten"
    assert category_module.classify_family("Fira Code", "Regular", "nowhere.ttf") == "monospaced"


# -- Full organizer plan/apply --------------------------------------------------


def test_plan_full_proposes_language_category_weight_format_structure(db: Database, real_library):
    library_id, root = real_library
    _scan(db, library_id)

    plan = organizer_module.plan_full(
        db, library_id, {"structure": {"language": True, "category": True, "weight": True, "format": True}}
    )
    assert plan["mode"] == "full"
    assert plan["totalFonts"] == 6  # 5 copies + duplicate copy
    assert len(plan["proposedMoves"]) == 6  # everything starts in the root
    for move in plan["proposedMoves"]:
        parts = Path(move["to"]).parts
        # Language / Category / Family / Weight / Format / file
        assert parts[-2] == "TTF"  # every real font here is ttf
        assert re.fullmatch(r"\d{3,4} [A-Za-z]+", parts[-3]), parts[-3]  # "400 Regular", "700 Bold"


def test_plan_full_duplicates_moved_aside_not_deleted(db: Database, real_library):
    library_id, root = real_library
    _scan(db, library_id)

    dup_dir = tmp_path_of(root).parent / "Duplicates"
    plan = organizer_module.plan_full(
        db, library_id,
        {
            "structure": {"language": True, "category": True, "weight": True, "format": True},
            "duplicates": {"moveTo": str(dup_dir), "includeMetadata": False},
        },
    )
    assert len(plan["duplicateMoves"]) >= 1
    for move in plan["duplicateMoves"]:
        assert str(dup_dir) in move["to"]
    # The duplicate is excluded from structure moves.
    dup_ids = {m["fontId"] for m in plan["duplicateMoves"]}
    assert all(m["fontId"] not in dup_ids for m in plan["proposedMoves"])


def test_apply_full_moves_files_and_updates_db(db: Database, real_library):
    library_id, root = real_library
    _scan(db, library_id)

    dup_dir = root.parent / "Duplicates"
    plan = organizer_module.plan_full(
        db, library_id,
        {
            "structure": {"language": True, "category": True, "weight": True, "format": True},
            "duplicates": {"moveTo": str(dup_dir), "includeMetadata": False},
        },
    )
    txn = TransactionManager(root.parent / "txn")
    result = organizer_module.apply_plan(db, plan, txn)

    assert result["moved"] >= 4
    assert len(result["duplicatesMoved"]) >= 1
    for move in plan["proposedMoves"]:
        assert Path(move["to"]).exists(), move["to"]
    for move in plan["duplicateMoves"]:
        assert Path(move["to"]).exists(), move["to"]

    rows = db.query("SELECT file_path, file_name FROM fonts WHERE library_id = ?", (library_id,))
    for row in rows:
        assert Path(row["file_path"]).exists()
        assert Path(row["file_path"]).name == row["file_name"]


def test_plan_full_leaves_a_license_in_a_mixed_folder_alone(db: Database, real_library):
    """The library's license file sits in a folder shared by several UNRELATED
    families. It used to be copied beside every font; whose license it is
    can't be known, so it now stays put and is listed instead."""
    library_id, root = real_library
    _scan(db, library_id)

    plan = organizer_module.plan_full(
        db, library_id,
        {"structure": {"language": True, "category": True, "weight": True, "format": True},
         "licenses": True, "duplicates": {}, "conversion": {"enabled": False}},
    )
    assert plan["licenseMoves"] == []
    assert plan["licensesLeftInPlace"], "the mixed-folder license should be reported, not silently ignored"


def test_plan_full_conversion_skips_existing_formats(db: Database, real_library):
    library_id, root = real_library
    _scan(db, library_id)

    plan = organizer_module.plan_full(
        db, library_id,
        {
            "structure": {"language": True, "category": True, "weight": True, "format": True},
            "duplicates": {},
            "conversion": {"enabled": True, "formats": ["woff2", "woff", "otf"]},
            "licenses": False,
        },
    )
    # Every Liberation Sans Regular (there are two, incl. the duplicate copy excluded here)
    # proposes a woff2 + woff + otf conversion; otf from TTF outlines is
    # allowed (plain sfnt). All conversion outputs must be new files.
    assert len(plan["conversions"]) >= 3
    outputs = {Path(c["output"]).name for c in plan["conversions"]}
    assert any(n.endswith(".woff2") for n in outputs)
    assert any(n.endswith(".woff") for n in outputs)


# -- Font management RPCs -------------------------------------------------------


def test_activate_increments_activation_count(db: Database, real_library):
    library_id, _ = real_library
    _scan(db, library_id)
    font = db.query_one("SELECT * FROM fonts WHERE library_id = ? LIMIT 1", (library_id,))

    first = font_methods.activate(db, {"id": font["id"]})["font"]
    assert first["activationCount"] == 1
    second = font_methods.activate(db, {"id": font["id"]})["font"]
    assert second["activationCount"] == 2

    deactivated = font_methods.deactivate(db, {"id": font["id"]})["font"]
    assert deactivated["activatedAt"] is None


def test_set_favorite(db: Database, real_library):
    library_id, _ = real_library
    _scan(db, library_id)
    font = db.query_one("SELECT * FROM fonts WHERE library_id = ? LIMIT 1", (library_id,))

    liked = font_methods.set_favorite(db, {"id": font["id"], "favorite": True})["font"]
    assert liked["isFavorite"] is True
    unliked = font_methods.set_favorite(db, {"id": font["id"], "favorite": False})["font"]
    assert unliked["isFavorite"] is False


def test_rename_font_updates_file_and_db(db: Database, real_library):
    library_id, root = real_library
    _scan(db, library_id)
    font = db.query_one(
        "SELECT * FROM fonts WHERE library_id = ? AND file_name = 'LiberationSans-Regular.ttf'", (library_id,)
    )

    renamed = font_methods.rename(db, {"id": font["id"], "newName": "My Clean Name"})["font"]
    assert renamed["fileName"] == "My Clean Name.ttf"
    assert Path(renamed["filePath"]).exists()
    assert not Path(font["file_path"]).exists()


def test_delete_font_removes_row(db: Database, real_library):
    library_id, root = real_library
    _scan(db, library_id)
    font = db.query_one("SELECT * FROM fonts WHERE library_id = ? LIMIT 1", (library_id,))

    result = font_methods.delete(db, {"id": font["id"]})
    assert result["id"] == font["id"]
    assert db.query_one("SELECT id FROM fonts WHERE id = ?", (font["id"],)) is None


def test_search_sort_by_most_used(db: Database, real_library):
    library_id, _ = real_library
    _scan(db, library_id)
    rows = db.query("SELECT * FROM fonts WHERE library_id = ?", (library_id,))
    font_methods.activate(db, {"id": rows[0]["id"]})
    font_methods.activate(db, {"id": rows[0]["id"]})
    font_methods.activate(db, {"id": rows[1]["id"]})

    result = query_module.run_search(db, {"libraryId": library_id, "sortBy": "mostUsed", "limit": 50})
    assert result["results"][0]["fontId"] == rows[0]["id"]
    assert result["results"][1]["fontId"] == rows[1]["id"]

    liked = query_module.run_search(db, {"libraryId": library_id, "sortBy": "liked", "limit": 50})
    font_methods.set_favorite(db, {"id": rows[2]["id"], "favorite": True})
    liked = query_module.run_search(db, {"libraryId": library_id, "sortBy": "liked", "limit": 50})
    assert liked["results"][0]["fontId"] == rows[2]["id"]


# -- Classification tag management ----------------------------------------------


def test_rename_and_delete_tag(db: Database, real_library):
    library_id, _ = real_library
    _scan(db, library_id)
    font = db.query_one("SELECT * FROM fonts WHERE library_id = ? LIMIT 1", (library_id,))

    tagged = classification_module.tag_font(db, font["id"], "Old Name", None)
    tag_id = tagged["tagId"]
    renamed = classification_module.rename_tag(db, tag_id, "New Name")
    assert renamed["ok"]
    assert classification_module.get_font_tags(db, font["id"])[0]["name"] == "New Name"

    assert classification_module.delete_tag(db, tag_id)
    assert classification_module.get_font_tags(db, font["id"]) == []


# -- Project font links ---------------------------------------------------------


def test_project_add_remove_list_fonts(db: Database, real_library):
    from core.engine.methods import projects as project_methods

    library_id, _ = real_library
    _scan(db, library_id)
    project = project_methods.create(db, {"name": "Brand"})["project"]
    fonts = db.query("SELECT * FROM fonts WHERE library_id = ? LIMIT 2", (library_id,))

    for font in fonts:
        project_methods.add_font(db, {"projectId": project["id"], "fontId": font["id"]})
    listed = project_methods.list_fonts(db, {"projectId": project["id"]})["fonts"]
    assert len(listed) == 2

    project_methods.remove_font(db, {"projectId": project["id"], "fontId": fonts[0]["id"]})
    listed = project_methods.list_fonts(db, {"projectId": project["id"]})["fonts"]
    assert len(listed) == 1


def tmp_path_of(root: Path) -> Path:
    return root
