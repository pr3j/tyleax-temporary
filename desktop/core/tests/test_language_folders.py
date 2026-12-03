"""
The Organizer's Language folder.

It used to be the FIRST script (Persian, Arabic, Hebrew, Devanagari, Thai,
Cyrillic, Greek, CJK, Latin - Latin last) for which a font had even one of
two probe glyphs. Almost every large Latin font has a Hebrew aleph, a
Cyrillic A or a Greek alpha, so on a real set of 188 installed fonts only 5
(2.6%) were filed under "Latin": 106 went to Greek, 24 to Hebrew, 17 to
Cyrillic, 10 - DejaVu Sans among them - to Persian.

The language is now the script the font is *for*, counted from its
character coverage (core/fonts/metadata.py::dominant_script_from_codepoints).
The thresholds were tuned on real fonts; the table below is the measured
character counts of those fonts, so the rule is pinned against reality
without shipping the font files.
"""

from __future__ import annotations

import logging
import shutil
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import CURRENT_SCHEMA_VERSION, Database
from core.engine.methods import library as library_methods
from core.fonts import metadata as md
from core.fonts import organizer as organizer_module
from core.fonts import scanner

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
PERSIAN_ONLY = set(md.SCRIPT_PROBES["persian"])


def _codepoints(*, latin=0, cyrillic=0, greek=0, arabic=0, hebrew=0, devanagari=0, thai=0, cjk=0, persian_letters=False):
    """A codepoint set with (about) that many characters per script."""
    wanted = dict(latin=latin, cyrillic=cyrillic, greek=greek, arabic=arabic, hebrew=hebrew,
                  devanagari=devanagari, thai=thai, cjk=cjk)
    out: set[int] = set()
    for script, n in wanted.items():
        pool = [cp for lo, hi in md.SCRIPT_BLOCKS[script] for cp in range(lo, hi + 1)]
        if script == "arabic":
            pool = [cp for cp in pool if cp not in PERSIAN_ONLY]
        out.update(pool[:n])
    if persian_letters:
        out |= PERSIAN_ONLY
    return out


# name -> (measured counts, script the font is for)
REAL_FONTS = {
    # Persian / Arabic fonts (Persian-only letters present)
    "Vazirmatn":                  (dict(latin=262, arabic=357, persian_letters=True), "persian"),
    "Lalezar (Persian display)":  (dict(latin=392, arabic=379, persian_letters=True), "persian"),
    "Sahel":                      (dict(latin=52, greek=1, arabic=278, persian_letters=True), "persian"),
    "Samim":                      (dict(latin=52, greek=1, arabic=276, persian_letters=True), "persian"),
    "Shabnam":                    (dict(latin=52, greek=2, arabic=276, persian_letters=True), "persian"),
    "Noto Naskh Arabic":          (dict(arabic=1172, persian_letters=True), "persian"),
    # Single-script fonts
    "Noto Sans Hebrew":           (dict(hebrew=134), "hebrew"),
    "Noto Sans Devanagari":       (dict(latin=2, devanagari=128), "devanagari"),
    "Noto Sans Thai":             (dict(thai=87), "thai"),
    "Loma (Thai + small Latin)":  (dict(latin=120, thai=87), "thai"),
    "GFS Baskerville (Greek)":    (dict(greek=308), "greek"),
    "IPAGothic (Japanese)":       (dict(latin=210, cyrillic=66, greek=53, cjk=10022), "cjk"),
    # Latin fonts that merely ALSO cover other scripts - the ones the old rule scattered
    "Liberation Sans":            (dict(latin=727, cyrillic=280, greek=360, hebrew=133), "latin"),
    "Roboto":                     (dict(latin=363, cyrillic=275, greek=76), "latin"),
    "Open Sans":                  (dict(latin=369, cyrillic=275, greek=77, hebrew=74), "latin"),
    "Carlito (Calibri clone)":    (dict(latin=718, cyrillic=274, greek=359), "latin"),
    "Lora":                       (dict(latin=368, cyrillic=242, greek=6), "latin"),
    "Poppins (Latin + Devanagari)": (dict(latin=243, devanagari=94), "latin"),
    "Mukta (Latin + Devanagari)": (dict(latin=291, devanagari=127), "latin"),
    "DejaVu Sans Mono (+Arabic)": (dict(latin=637, cyrillic=186, greek=349, arabic=312, persian_letters=True), "latin"),
    # Pan-script fonts (Arial / Tahoma / Segoe class): two or more extra scripts
    "DejaVu Sans (pan-script)":   (dict(latin=812, cyrillic=327, greek=368, arabic=414, hebrew=100, persian_letters=True), "latin"),
    "FreeSerif (pan-script)":     (dict(latin=887, cyrillic=441, greek=368, arabic=718, hebrew=133, devanagari=128, thai=87, persian_letters=True), "latin"),
    "Unifont (everything)":       (dict(latin=964, cyrillic=448, greek=400, arabic=1232, hebrew=163, devanagari=128, thai=128, cjk=39824, persian_letters=True), "latin"),
}


@pytest.mark.parametrize("name", sorted(REAL_FONTS))
def test_script_is_the_one_the_font_is_for(name):
    counts, expected = REAL_FONTS[name]
    assert md.dominant_script_from_codepoints(_codepoints(**counts)) == expected


def test_arabic_script_without_the_persian_only_letters_is_arabic_not_persian():
    assert md.dominant_script_from_codepoints(_codepoints(arabic=900)) == "arabic"
    assert md.dominant_script_from_codepoints(_codepoints(arabic=900, persian_letters=True)) == "persian"


def test_symbol_and_emoji_fonts_have_no_dominant_script():
    assert md.dominant_script_from_codepoints(set()) == md.OTHER_SCRIPT
    assert md.dominant_script_from_codepoints(_codepoints(latin=11, greek=55)) == md.OTHER_SCRIPT  # OpenSymbol
    assert md.dominant_script_from_codepoints({0x1F600, 0x1F601}) == md.OTHER_SCRIPT


def test_the_old_rule_really_did_misfile_these_fonts():
    """Guards the premise: the first-probe-wins rule gave a wrong answer for
    every 'Latin font that also covers X' above, so this is not a cosmetic
    change."""
    wrong = 0
    for counts, expected in REAL_FONTS.values():
        cps = _codepoints(**counts)
        coverage = {sc: any(cp in cps for cp in probes) for sc, probes in md.SCRIPT_PROBES.items()}
        old = next((sc for sc in organizer_module.LANGUAGE_PRIORITY if coverage.get(sc)), "latin")
        wrong += old != expected
    assert wrong >= 12


# -- Real files, scanner storage, and the Organizer ------------------------------------

needs_liberation = pytest.mark.skipif(
    not (LIBERATION / "LiberationSans-Regular.ttf").exists(), reason="Liberation fonts not available"
)


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _library(db, tmp_path):
    root = tmp_path / "Fonts"
    root.mkdir()
    for name in ("LiberationSans-Regular.ttf", "LiberationSerif-Regular.ttf", "LiberationMono-Regular.ttf"):
        shutil.copy2(LIBERATION / name, root / name)
    library_id = library_methods.create(db, {"name": "L", "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    return library_id, root


@needs_liberation
def test_font_primary_script_reads_a_real_file():
    assert md.font_primary_script(LIBERATION / "LiberationSans-Regular.ttf") == "latin"
    assert md.font_primary_script(Path("/definitely/not/here.ttf")) is None


@needs_liberation
def test_the_scanner_stores_each_fonts_primary_script(db, tmp_path):
    library_id, _ = _library(db, tmp_path)
    scripts = {r["primary_script"] for r in db.query("SELECT primary_script FROM fonts WHERE library_id = ?", (library_id,))}
    assert scripts == {"latin"}


@needs_liberation
def test_plan_files_ordinary_latin_fonts_under_latin(db, tmp_path):
    library_id, root = _library(db, tmp_path)  # Liberation also covers Hebrew, Greek and Cyrillic
    plan = organizer_module.plan_full(db, library_id, {"duplicates": {"enabled": False}, "conversion": {"enabled": False}})
    assert plan["proposedMoves"]
    for move in plan["proposedMoves"]:
        assert Path(move["to"]).relative_to(root).parts[0] == "Latin", move["to"]


@needs_liberation
def test_libraries_scanned_before_the_column_existed_are_filled_in_on_demand(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    db.execute("UPDATE fonts SET primary_script = NULL WHERE library_id = ?", (library_id,))

    plan = organizer_module.plan_full(db, library_id, {"duplicates": {"enabled": False}, "conversion": {"enabled": False}})

    for move in plan["proposedMoves"]:
        assert Path(move["to"]).relative_to(root).parts[0] == "Latin"
    stored = {r["primary_script"] for r in db.query("SELECT primary_script FROM fonts WHERE library_id = ?", (library_id,))}
    assert stored == {"latin"}  # cached, so the next plan doesn't re-read every file


@needs_liberation
def test_an_unreadable_font_falls_back_instead_of_breaking_the_plan(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    db.execute("UPDATE fonts SET primary_script = NULL WHERE library_id = ?", (library_id,))
    (root / "LiberationMono-Regular.ttf").unlink()  # file vanished since the scan

    plan = organizer_module.plan_full(db, library_id, {"duplicates": {"enabled": False}, "conversion": {"enabled": False}})

    assert len(plan["proposedMoves"]) == 3  # every font still planned, the vanished one via the old guess


# -- Migration v14 ------------------------------------------------------------------------


def test_schema_version_is_14_and_the_column_exists_on_a_fresh_database(db):
    assert CURRENT_SCHEMA_VERSION == "17"
    assert "primary_script" in {r["name"] for r in db.query("PRAGMA table_info(fonts)")}


def test_an_older_database_gains_the_column_without_losing_rows(tmp_path):
    path = tmp_path / "old_v13.db"
    conn = sqlite3.connect(str(path))
    conn.execute("CREATE TABLE libraries (id TEXT PRIMARY KEY, name TEXT, root_path TEXT, library_type TEXT DEFAULT 'personal', created_at TEXT, last_scanned_at TEXT)")
    conn.execute(
        "CREATE TABLE fonts (id TEXT PRIMARY KEY, library_id TEXT, family_id TEXT, "
        "file_path TEXT, file_name TEXT, format TEXT, collection_index INTEGER, "
        "style_name TEXT, weight INTEGER, width INTEGER, is_italic INTEGER, "
        "is_variable INTEGER, variable_axes TEXT, version TEXT, designer TEXT, "
        "foundry TEXT, license TEXT, language_coverage TEXT, unicode_coverage TEXT, "
        "opentype_features TEXT, glyph_count INTEGER, file_size INTEGER, file_hash TEXT, "
        "created_at TEXT, modified_at TEXT, indexed_at TEXT, is_favorite INTEGER, "
        "rating INTEGER, user_notes TEXT, manual_classification TEXT, "
        "computed_measurements TEXT, activated_at TEXT, activation_count INTEGER NOT NULL DEFAULT 0)"
    )
    conn.execute("CREATE UNIQUE INDEX idx_fonts_path ON fonts(library_id, file_path, collection_index)")
    conn.execute("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    conn.execute("INSERT INTO schema_meta (key, value) VALUES ('schema_version', '13')")
    conn.execute("INSERT INTO libraries (id, name, root_path) VALUES ('lib-1', 'L', '/tmp')")
    conn.execute("INSERT INTO fonts (id, library_id, file_path, file_name, format) VALUES ('f1', 'lib-1', '/tmp/a.ttf', 'a.ttf', 'ttf')")
    conn.commit()
    conn.close()

    migrated = Database(path)
    try:
        assert migrated.schema_version() == "17"
        row = migrated.query_one("SELECT file_name, primary_script FROM fonts WHERE id = 'f1'")
        assert row["file_name"] == "a.ttf" and row["primary_script"] is None  # kept, and "not computed yet"
        # v17: the widened format CHECK accepts .woff on the migrated database.
        migrated.execute(
            "INSERT INTO fonts (id, library_id, file_path, file_name, format) VALUES ('f2', 'lib-1', '/tmp/b.woff', 'b.woff', 'woff')"
        )
        assert migrated.query_one("SELECT COUNT(*) AS n FROM fonts")["n"] == 2
    finally:
        migrated.close()
