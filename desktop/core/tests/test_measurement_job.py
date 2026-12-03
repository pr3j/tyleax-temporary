"""
Tests for the measurement pipeline at scale: the job handler's skip-
already-measured behavior, its per-font error isolation, and its
process-pool parallelism. All fonts are built on the fly with
fontTools.fontBuilder - a real, renderable TTF that Pillow/FreeType can
rasterize, so these tests run on any platform (the older Layer 3 tests
in test_search_engine.py need Linux system fonts and skip elsewhere).

The regression at the heart of this file: FreeType can raise a raw
OSError ("execution context too long") for a font with pathological
glyph programs. Before the fix, that escaped compute_measurements
unwrapped and killed the entire 83k-font job on a user's library; it
must surface as MeasurementError instead so the job skips the font and
keeps going.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import runtime_dirs
from core.jobs import handlers as job_handlers
from core.search import measurements as measurements_module


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    runtime_dirs.set_data_dir(tmp_path)
    yield database
    database.close()


def _build_ttf(path: Path) -> None:
    """A minimal but genuinely renderable TrueType font (rectangular
    glyphs, sans-serif PANOSE, Latin cmap)."""
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    from fontTools.ttLib.tables import O_S_2f_2  # noqa: N812 - lazy-loaded OS/2 table module

    glyph_order = [".notdef", "space", "O", "m", "n", "o", "r", "s", "u", "v", "w", "x", "z"]
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(
        {0x20: "space", 0x4F: "O", 0x6D: "m", 0x6E: "n", 0x6F: "o", 0x72: "r", 0x73: "s",
         0x75: "u", 0x76: "v", 0x77: "w", 0x78: "x", 0x7A: "z"}
    )

    def box_glyph() -> object:
        pen = TTGlyphPen(None)
        pen.moveTo((50, 0))
        pen.lineTo((50, 700))
        pen.lineTo((650, 700))
        pen.lineTo((650, 0))
        pen.closePath()
        return pen.glyph()

    glyf = {".notdef": box_glyph()}
    for name in ["O", "m", "n", "o", "r", "s", "u", "v", "w", "x", "z"]:
        glyf[name] = box_glyph()
    glyf["space"] = TTGlyphPen(None).glyph()
    fb.setupGlyf(glyf)

    fb.setupHorizontalMetrics({name: (600 if name == "space" else 700, 0) for name in glyph_order})
    fb.setupHorizontalHeader(ascent=800, descent=-200)

    panose = O_S_2f_2.Panose()
    panose.bFamilyType = 2  # Latin Text
    panose.bSerifStyle = 11  # sans-serif
    fb.setupOS2(
        sTypoAscender=800,
        sTypoDescender=-200,
        sCapHeight=700,
        sxHeight=500,
        panose=panose,
    )
    fb.setupNameTable(
        {"familyName": "Test", "styleName": "Regular", "uniqueFontIdentifier": "Test",
         "fullName": "Test Regular", "psName": "Test-Regular", "version": "1.0"}
    )
    fb.setupPost()
    fb.save(path)


def _insert_font(db: Database, *, font_id: str, file_path: str, measured: bool, library_id: str = "lib-1") -> None:
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        db.execute(
            "INSERT INTO libraries (id, name, root_path) VALUES (?, ?, ?)",
            (library_id, "Test Lib", "C:\\libs\\test"),
        )
    db.execute(
        "INSERT INTO fonts (id, library_id, file_path, file_name, format, style_name, weight, width, "
        "is_italic, is_variable, unicode_coverage, computed_measurements, activated_at) "
        "VALUES (?, ?, ?, ?, 'ttf', 'Regular', 400, 5, 0, 0, ?, ?, NULL)",
        (
            font_id,
            library_id,
            file_path,
            Path(file_path).name,
            json.dumps({"latin": True}),
            json.dumps({"strokeContrast": 1.3, "xHeight": 500, "unitsPerEm": 1000}) if measured else None,
        ),
    )


def _noop_progress(progress: int, total: int, message: str) -> None:
    pass


# -- Synthetic-font sanity (the fixture itself must measure cleanly) -----------


def test_synthetic_font_measures_cleanly(tmp_path):
    font = tmp_path / "synthetic.ttf"
    _build_ttf(font)
    result = measurements_module.compute_measurements(font, cache_dir=tmp_path)
    assert result["isSerif"] is False  # PANOSE says sans
    assert result["capHeight"] == 700
    assert result["xHeight"] == 500
    assert result["strokeContrast"] is not None and result["strokeContrast"] >= 1.0
    assert result["blackPercentage"] is not None


def test_measurements_work_for_every_member_of_a_font_collection(tmp_path):
    """Regression test: compute_measurements() passed collection_index
    straight through as the render index against whatever
    get_loadable_path() returned - but for a .ttc, that function hands
    back a freshly extracted *single-font* file (only one font, always
    at index 0 internally), not the original multi-font file. Passing
    the original collection_index through unchanged asked Pillow for
    "member N" of a file that only has one member: confirmed to fail
    with OSError ("invalid argument") for every collection_index >= 1,
    not just index 0 (index 0 had its own separate, already-fixed bug in
    get_loadable_path itself - this test's real job is proving index 1
    onward, which that other fix alone wouldn't have caught)."""
    from fontTools.ttLib import TTCollection, TTFont

    font_a = tmp_path / "a.ttf"
    font_b = tmp_path / "b.ttf"
    _build_ttf(font_a)
    _build_ttf(font_b)

    collection = TTCollection()
    collection.fonts = [TTFont(str(font_a)), TTFont(str(font_b))]
    ttc_path = tmp_path / "collection.ttc"
    collection.save(str(ttc_path))

    for idx in (0, 1):
        cache_dir = tmp_path / f"cache_{idx}"
        cache_dir.mkdir()
        result = measurements_module.compute_measurements(ttc_path, collection_index=idx, cache_dir=cache_dir)
        assert result["capHeight"] == 700
        assert result["strokeContrast"] is not None and result["strokeContrast"] >= 1.0


# -- The regression: FreeType's raw OSError must become MeasurementError -------


def test_render_oserror_becomes_measurement_error(tmp_path, monkeypatch):
    font = tmp_path / "pathological.ttf"
    _build_ttf(font)

    def explode(face, text):  # noqa: ARG001 - what FreeType does on bad bytecode
        raise OSError("execution context too long")

    monkeypatch.setattr(measurements_module, "_render_glyph_mask", explode)
    with pytest.raises(measurements_module.MeasurementError, match="execution context too long"):
        measurements_module.compute_measurements(font, cache_dir=tmp_path)


def test_measure_one_font_returns_error_tuple_never_raises(tmp_path):
    corrupt = tmp_path / "corrupt.ttf"
    corrupt.write_bytes(b"this is not a font file at all")
    row = {"id": "bad-1", "file_path": str(corrupt), "collection_index": None, "file_name": "corrupt.ttf"}
    font_id, outcome = job_handlers._measure_one_font(row)
    assert font_id == "bad-1"
    assert "error" in outcome and "result" not in outcome


# -- Job handler: skip already-measured, keep going past failures ---------------


def test_job_skips_already_measured_fonts(db: Database, tmp_path):
    import shutil

    good = tmp_path / "good.ttf"
    _build_ttf(good)
    same_font_again = tmp_path / "good-copy.ttf"
    shutil.copy2(good, same_font_again)
    _insert_font(db, font_id="done", file_path=str(good), measured=True)
    _insert_font(db, font_id="todo", file_path=str(same_font_again), measured=False)

    result = job_handlers.compute_measurements_job(db, {"libraryId": "lib-1", "workers": 1}, _noop_progress)
    assert result["analyzed"] == 1
    assert result["skipped"] == 1
    assert result["failed"] == []
    assert json.loads(db.query_one("SELECT computed_measurements FROM fonts WHERE id = 'done'")[0]) == {
        "strokeContrast": 1.3, "xHeight": 500, "unitsPerEm": 1000,
    }
    assert "strokeContrast" in json.loads(db.query_one("SELECT computed_measurements FROM fonts WHERE id = 'todo'")[0])


def test_job_continues_past_failing_font(db: Database, tmp_path):
    good = tmp_path / "good.ttf"
    _build_ttf(good)
    corrupt = tmp_path / "corrupt.ttf"
    corrupt.write_bytes(b"not a font")
    _insert_font(db, font_id="fine", file_path=str(good), measured=False)
    _insert_font(db, font_id="broken", file_path=str(corrupt), measured=False)

    result = job_handlers.compute_measurements_job(db, {"libraryId": "lib-1", "workers": 1}, _noop_progress)
    assert result["analyzed"] == 1
    assert result["skipped"] == 0  # neither font was measured before this run
    assert len(result["failed"]) == 1
    assert result["failed"][0]["fontId"] == "broken"
    assert "corrupt" in result["failed"][0]["reason"]
    assert json.loads(db.query_one("SELECT computed_measurements FROM fonts WHERE id = 'fine'")[0])


def test_job_nothing_to_do_when_everything_measured(db: Database, tmp_path):
    good = tmp_path / "good.ttf"
    _build_ttf(good)
    _insert_font(db, font_id="done", file_path=str(good), measured=True)
    result = job_handlers.compute_measurements_job(db, {"libraryId": "lib-1", "workers": 1}, _noop_progress)
    assert result["analyzed"] == 0
    assert result["skipped"] == 1  # the already-measured font was skipped
    assert result["failed"] == []


# -- Process-pool parallelism ---------------------------------------------------


def test_job_parallel_measures_all_fonts(db: Database, tmp_path):
    for i in range(4):
        font = tmp_path / f"font-{i}.ttf"
        _build_ttf(font)
        _insert_font(db, font_id=f"f{i}", file_path=str(font), measured=False)

    seen = []
    result = job_handlers.compute_measurements_job(
        db, {"libraryId": "lib-1", "workers": 2},
        lambda progress, total, message: seen.append((progress, total)),
    )
    assert result["analyzed"] == 4
    assert result["failed"] == []
    for i in range(4):
        assert "strokeContrast" in json.loads(db.query_one("SELECT computed_measurements FROM fonts WHERE id = ?", (f"f{i}",))[0])
    assert seen and seen[-1] == (4, 4)
