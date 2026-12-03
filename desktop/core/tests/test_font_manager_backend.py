"""
Backend behaviour behind the Font Manager.

  * Brand roles: the "Add to…" menu's Brand Systems tab lets a font be
    Primary, Secondary or Accent of a brand. Only the requested column used
    to be written, so switching Primary -> Secondary left the font holding
    BOTH roles while the menu (which can show only one) reported the old
    one when reopened. A font now has at most one role per brand, and an
    unknown role name is refused instead of silently clearing every role.
  * The Font Manager now shows "All libraries" by default (it used to be
    pinned to the first library with no way to change it), so the
    measurement job behind the chart panel must work without a libraryId.
"""

from __future__ import annotations

import logging
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import InvalidParamsError
from core.engine.methods import brandsystems as brand_methods
from core.engine.methods import library as library_methods
from core.fonts import scanner
from core.jobs import handlers as job_handlers

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
needs_fonts = pytest.mark.skipif(
    not (LIBERATION / "LiberationSans-Regular.ttf").exists(), reason="Liberation fonts not available"
)


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _library_with_font(db, tmp_path, name: str, font_file: str) -> str:
    root = tmp_path / name
    root.mkdir()
    shutil.copy2(LIBERATION / font_file, root / font_file)
    library_id = library_methods.create(db, {"name": name, "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    return library_id


def _roles(db, brand_id):
    row = db.query_one(
        "SELECT primary_font_id AS p, secondary_font_id AS s, accent_font_id AS a FROM brand_systems WHERE id = ?",
        (brand_id,),
    )
    return row["p"], row["s"], row["a"]


@pytest.fixture
def brand_and_fonts(db, tmp_path):
    root = tmp_path / "F"
    root.mkdir()
    for name in ("LiberationSans-Regular.ttf", "LiberationSerif-Regular.ttf"):
        shutil.copy2(LIBERATION / name, root / name)
    library_id = library_methods.create(db, {"name": "L", "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    ids = [r["id"] for r in db.query("SELECT id FROM fonts ORDER BY file_name")]
    brand_id = brand_methods.METHODS["brandsystem.create"](db, {"name": "Acme"})["brandSystem"]["id"]
    return brand_id, ids[0], ids[1]


def _set(db, brand_id, font_id, role):
    return brand_methods.METHODS["brandsystem.setFontRole"](db, {"id": brand_id, "fontId": font_id, "role": role})


@needs_fonts
def test_switching_a_fonts_role_replaces_it_instead_of_adding_a_second(db, brand_and_fonts):
    brand_id, font, _ = brand_and_fonts
    _set(db, brand_id, font, "primary")
    _set(db, brand_id, font, "secondary")

    assert _roles(db, brand_id) == (None, font, None)  # was (font, font, None)
    roles = brand_methods.METHODS["brandsystem.getSystemsForFont"](db, {"fontId": font})["roles"]
    assert roles == {brand_id: "secondary"}  # what the menu shows now matches what was chosen


@needs_fonts
def test_each_role_can_still_be_held_by_a_different_font(db, brand_and_fonts):
    brand_id, sans, serif = brand_and_fonts
    _set(db, brand_id, sans, "primary")
    _set(db, brand_id, serif, "secondary")
    assert _roles(db, brand_id) == (sans, serif, None)


@needs_fonts
def test_giving_a_role_to_another_font_leaves_the_first_fonts_other_roles_alone(db, brand_and_fonts):
    brand_id, sans, serif = brand_and_fonts
    _set(db, brand_id, sans, "primary")
    _set(db, brand_id, serif, "primary")  # serif takes over Primary
    assert _roles(db, brand_id) == (serif, None, None)


@needs_fonts
def test_an_empty_role_clears_the_font_and_nothing_else(db, brand_and_fonts):
    brand_id, sans, serif = brand_and_fonts
    _set(db, brand_id, sans, "primary")
    _set(db, brand_id, serif, "accent")
    _set(db, brand_id, sans, "")
    assert _roles(db, brand_id) == (None, None, serif)


@needs_fonts
def test_an_unknown_role_is_refused_and_changes_nothing(db, brand_and_fonts):
    brand_id, font, _ = brand_and_fonts
    _set(db, brand_id, font, "primary")
    with pytest.raises(InvalidParamsError):
        _set(db, brand_id, font, "prmary")  # a typo used to clear the font's roles
    assert _roles(db, brand_id) == (font, None, None)


@needs_fonts
def test_measurements_without_a_library_cover_every_library(db, tmp_path):
    lib_a = _library_with_font(db, tmp_path, "A", "LiberationSans-Regular.ttf")
    lib_b = _library_with_font(db, tmp_path, "B", "LiberationSerif-Regular.ttf")

    result = job_handlers.compute_measurements_job(db, {"workers": 1}, lambda *a: None)

    assert result["libraryId"] is None
    assert result["analyzed"] == 2 and result["failed"] == []
    for library_id in (lib_a, lib_b):
        row = db.query_one("SELECT computed_measurements AS m FROM fonts WHERE library_id = ?", (library_id,))
        assert row["m"] and row["m"] != "{}"


@needs_fonts
def test_measurements_with_a_library_still_cover_only_that_library(db, tmp_path):
    lib_a = _library_with_font(db, tmp_path, "A", "LiberationSans-Regular.ttf")
    lib_b = _library_with_font(db, tmp_path, "B", "LiberationSerif-Regular.ttf")

    result = job_handlers.compute_measurements_job(db, {"libraryId": lib_a, "workers": 1}, lambda *a: None)

    assert result["libraryId"] == lib_a and result["analyzed"] == 1
    untouched = db.query_one("SELECT computed_measurements AS m FROM fonts WHERE library_id = ?", (lib_b,))
    assert not untouched["m"] or untouched["m"] == "{}"
