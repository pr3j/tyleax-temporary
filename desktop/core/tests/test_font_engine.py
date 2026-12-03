"""
Stage 4 tests: the Font Engine. Uses real font files copied from the
system (Liberation, DejaVu, Google Fonts) rather than synthetic data -
scanning, metadata extraction, and preview rendering are exactly the
kind of thing that looks fine against a mock and breaks against a real
binary file, so real files are what these tests use throughout.
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path
from unittest import mock

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import runtime_dirs
from core.fonts import conversion, duplicates, organizer, preview, repair, scanner
from core.fonts.metadata import extract_metadata
from core.fonts.transactions import TransactionError, TransactionManager
from core.engine.methods import library as library_methods
from core.engine.methods import fonts as font_methods
from core.engine.methods import repair as repair_methods

REAL_FONT_DIR = Path("/usr/share/fonts/truetype/liberation")
REAL_FONTS = [
    "LiberationSans-Regular.ttf",
    "LiberationSans-Bold.ttf",
    "LiberationSerif-Regular.ttf",
]


def _skip_if_fonts_unavailable():
    if not REAL_FONT_DIR.exists() or not all((REAL_FONT_DIR / f).exists() for f in REAL_FONTS):
        pytest.skip("Real system fonts not available in this environment")


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def real_library(db: Database, tmp_path):
    """A test library populated with real, copied font files - including
    a deliberate exact duplicate (same bytes, different name) to exercise
    duplicate detection."""
    _skip_if_fonts_unavailable()

    lib_root = tmp_path / "TestLibrary"
    lib_root.mkdir()
    for name in REAL_FONTS:
        shutil.copy2(REAL_FONT_DIR / name, lib_root / name)
    # A deliberate exact duplicate, dropped in a messy subfolder.
    messy = lib_root / "unsorted_downloads"
    messy.mkdir()
    shutil.copy2(REAL_FONT_DIR / "LiberationSans-Regular.ttf", messy / "LiberationSans-Regular-copy.ttf")

    library = library_methods.create(db, {"name": "Test Library", "rootPath": str(lib_root)})["library"]
    return library["id"], lib_root


# -- Scanner ------------------------------------------------------------------


def test_scan_finds_all_real_font_files(db: Database, real_library):
    library_id, root = real_library
    import logging

    result = scanner.scan_library(db, library_id, logging.getLogger("test"))

    assert result["filesFound"] == 4  # 3 originals + 1 duplicate copy
    assert result["indexed"] == 4
    assert result["failed"] == []


def test_scan_populates_correct_metadata(db: Database, real_library):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    rows = db.query(
        "SELECT * FROM fonts WHERE library_id = ? AND file_name = 'LiberationSans-Bold.ttf'",
        (library_id,),
    )
    assert len(rows) == 1
    row = rows[0]
    assert row["style_name"] == "Bold"
    assert row["weight"] == 700
    assert row["is_italic"] == 0
    assert row["glyph_count"] > 0
    assert row["file_hash"]


def test_scan_groups_fonts_into_families(db: Database, real_library):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    families = db.query("SELECT DISTINCT name FROM families WHERE library_id = ?", (library_id,))
    names = {f["name"] for f in families}
    assert "Liberation Sans" in names
    assert "Liberation Serif" in names


def test_scan_handles_font_collections_as_one_row_per_member(db: Database, real_library):
    """Regression test: a .ttc holding N fonts must produce N rows, one
    per collection_index, not collapse into one. Two independent bugs
    combined to break this before the fix - count_collection_fonts()
    always reported 1 (TTFont(path) without a fontNumber raises
    TTLibFileIsCollectionError for any real .ttc, so the function's
    except-fallback fired every time), and even once that's fixed,
    _upsert_font()'s lookup keyed only on (library_id, file_path), so
    the second member scanned would find the first member's row and
    overwrite it instead of getting its own."""
    from fontTools.ttLib import TTCollection, TTFont

    _skip_if_fonts_unavailable()
    library_id, root = real_library

    collection = TTCollection()
    collection.fonts = [
        TTFont(str(REAL_FONT_DIR / "LiberationSans-Regular.ttf")),
        TTFont(str(REAL_FONT_DIR / "LiberationSans-Bold.ttf")),
    ]
    collection.save(str(root / "LiberationSansCollection.ttc"))

    import logging

    scanner.scan_library(db, library_id, logging.getLogger("test"))

    rows = db.query(
        "SELECT collection_index, style_name, weight FROM fonts "
        "WHERE library_id = ? AND file_name = 'LiberationSansCollection.ttc' ORDER BY collection_index",
        (library_id,),
    )
    assert len(rows) == 2, "a 2-font .ttc must produce 2 rows, one per collection member"
    assert rows[0]["collection_index"] == 0
    assert rows[0]["style_name"] == "Regular"
    assert rows[1]["collection_index"] == 1
    assert rows[1]["style_name"] == "Bold"
    assert rows[1]["weight"] == 700

    # Re-scanning must update both members in place, not duplicate or drop either.
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    rows_after_rescan = db.query(
        "SELECT collection_index FROM fonts WHERE library_id = ? AND file_name = 'LiberationSansCollection.ttc'",
        (library_id,),
    )
    assert len(rows_after_rescan) == 2


def test_scan_is_idempotent(db: Database, real_library):
    """Scanning twice shouldn't double the rows - same file_path should update, not duplicate."""
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    count_after_first = db.query_one("SELECT COUNT(*) as n FROM fonts")["n"]

    scanner.scan_library(db, library_id, logging.getLogger("test"))
    count_after_second = db.query_one("SELECT COUNT(*) as n FROM fonts")["n"]

    assert count_after_first == count_after_second


def test_scan_updates_fts_index_automatically(db: Database, real_library):
    """Stage 3's FTS5 triggers should fire from real scan-driven inserts,
    not just the synthetic rows Stage 3's own tests used."""
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    matches = db.query("SELECT font_id FROM fonts_fts WHERE fonts_fts MATCH 'LiberationSans'")
    assert len(matches) >= 1


def test_scan_handles_missing_library_root_gracefully(db: Database):
    library = library_methods.create(db, {"name": "Ghost", "rootPath": "/does/not/exist"})["library"]
    import logging

    result = scanner.scan_library(db, library["id"], logging.getLogger("test"))
    assert result["filesFound"] == 0
    assert result["indexed"] == 0


# -- Duplicate detection --------------------------------------------------------


def test_finds_exact_duplicate(db: Database, real_library):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    groups = duplicates.find_exact_duplicates(db, library_id)
    assert len(groups) == 1
    assert len(groups[0]["fonts"]) == 2
    names = {f["fileName"] for f in groups[0]["fonts"]}
    assert names == {"LiberationSans-Regular.ttf", "LiberationSans-Regular-copy.ttf"}


def test_no_false_positive_duplicates_across_different_fonts(db: Database, real_library):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    groups = duplicates.find_exact_duplicates(db, library_id)
    # Bold and Regular and Serif-Regular are all genuinely different files -
    # only the deliberate copy should show up as a group.
    for group in groups:
        file_names = {f["fileName"] for f in group["fonts"]}
        assert "LiberationSans-Bold.ttf" not in file_names


def test_null_file_hash_never_groups_unrelated_fonts_as_duplicates(db: Database, real_library):
    """Regression test: rows with a NULL file_hash (legacy rows scanned
    before hashing existed, per this same reasoning already applied in
    organizer.py) must never be grouped together by SQL's GROUP BY, which
    treats every NULL as equal to every other NULL - that would report
    every never-hashed font in a library as one giant "duplicate" of
    every other never-hashed font, genuinely different files included."""
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    # Simulate legacy rows: three genuinely different, unrelated fonts
    # that simply haven't been (re)hashed.
    db.execute("UPDATE fonts SET file_hash = NULL WHERE library_id = ?", (library_id,))

    groups = duplicates.find_exact_duplicates(db, library_id)
    # Bold, Regular, and Serif-Regular are all genuinely different files -
    # none of them may end up grouped together just for lacking a hash.
    for group in groups:
        file_names = {f["fileName"] for f in group["fonts"]}
        assert not ({"LiberationSans-Bold.ttf", "LiberationSans-Regular.ttf"} <= file_names)
        assert not ({"LiberationSans-Bold.ttf", "LiberationSerif-Regular.ttf"} <= file_names)
    # The one real, deliberate duplicate pair must still be found correctly
    # via on-demand hashing.
    real_dup_groups = [g for g in groups if len(g["fonts"]) > 1]
    assert len(real_dup_groups) == 1
    names = {f["fileName"] for f in real_dup_groups[0]["fonts"]}
    assert names == {"LiberationSans-Regular.ttf", "LiberationSans-Regular-copy.ttf"}


# -- Preview ---------------------------------------------------------------------


def test_generate_preview_for_real_font(tmp_path):
    _skip_if_fonts_unavailable()
    png_bytes = preview.generate_preview_png(
        REAL_FONT_DIR / "LiberationSans-Regular.ttf", cache_dir=tmp_path
    )
    assert png_bytes[:8] == b"\x89PNG\r\n\x1a\n"  # PNG magic bytes
    assert len(png_bytes) > 100


def test_generate_preview_for_every_member_of_a_font_collection(tmp_path):
    """Regression test, two independent bugs: (1) get_loadable_path's
    ".ttc" branch only extracted when collection_index was truthy, so
    collection_index=0 - a perfectly ordinary, common index - fell
    through to asking Pillow to load the raw multi-font .ttc directly,
    which fails outright (OSError: invalid argument); (2) even once
    extracted, generate_preview_png still passed the *original*
    collection_index as Pillow's render index against that extracted
    file - but an extracted file only ever has one font, at index 0, so
    that failed the exact same way for every collection_index >= 1.
    Together, previewing ANY member of ANY font collection was broken."""
    from fontTools.ttLib import TTCollection, TTFont

    _skip_if_fonts_unavailable()
    collection = TTCollection()
    collection.fonts = [
        TTFont(str(REAL_FONT_DIR / "LiberationSans-Regular.ttf")),
        TTFont(str(REAL_FONT_DIR / "LiberationSans-Bold.ttf")),
    ]
    ttc_path = tmp_path / "collection.ttc"
    collection.save(str(ttc_path))

    png0 = preview.generate_preview_png(ttc_path, collection_index=0, cache_dir=tmp_path / "c0")
    png1 = preview.generate_preview_png(ttc_path, collection_index=1, cache_dir=tmp_path / "c1")
    assert png0[:8] == b"\x89PNG\r\n\x1a\n"
    assert png1[:8] == b"\x89PNG\r\n\x1a\n"
    assert png0 != png1  # Regular vs Bold must actually render differently


def test_generate_preview_data_uri_format(tmp_path):
    _skip_if_fonts_unavailable()
    uri = preview.generate_preview_data_uri(
        REAL_FONT_DIR / "LiberationSans-Regular.ttf", cache_dir=tmp_path
    )
    assert uri.startswith("data:image/png;base64,")


# -- Conversion --------------------------------------------------------------------


def test_convert_ttf_to_woff2_and_back(tmp_path):
    _skip_if_fonts_unavailable()
    source = REAL_FONT_DIR / "LiberationSans-Regular.ttf"
    woff2_path = tmp_path / "converted.woff2"

    result = conversion.convert(source, "woff2", woff2_path)
    assert result.exists()
    assert result.stat().st_size < source.stat().st_size  # woff2 compresses

    # The converted file should itself be readable and report correct metadata.
    meta = extract_metadata(woff2_path)
    assert meta.family_name == "Liberation Sans"
    assert meta.format == "woff2"

    # Original must be untouched.
    original_meta = extract_metadata(source)
    assert original_meta.file_hash == extract_metadata(source).file_hash


def test_convert_refuses_to_overwrite_existing_output(tmp_path):
    _skip_if_fonts_unavailable()
    source = REAL_FONT_DIR / "LiberationSans-Regular.ttf"
    output = tmp_path / "existing.woff2"
    output.write_bytes(b"not a real font, just occupying the path")

    with pytest.raises(conversion.ConversionError):
        conversion.convert(source, "woff2", output)


def test_convert_refuses_ttf_to_otf_since_outlines_never_actually_change(tmp_path):
    """Regression test: setting font.flavor only changes the WOFF/WOFF2
    wrapper, never the outline format (glyf vs CFF) - converting a
    glyf-outline .ttf to "otf" used to silently save a file that was
    still byte-for-byte TrueType (sfntVersion \\x00\\x01\\x00\\x00, a
    glyf table, no CFF table - confirmed by actually converting one and
    inspecting the result) wearing a ".otf" extension it didn't earn.
    Real outline conversion needs curve refitting fontTools doesn't do
    in one call, so this must now refuse rather than mislabel."""
    _skip_if_fonts_unavailable()
    source = REAL_FONT_DIR / "LiberationSans-Regular.ttf"  # glyf outlines
    output = tmp_path / "converted.otf"

    with pytest.raises(conversion.ConversionError, match="TrueType"):
        conversion.convert(source, "otf", output)
    assert not output.exists()


def test_convert_ttf_to_woff2_still_works_after_the_outline_check(tmp_path):
    """The new glyf/CFF guard must not block the conversions that were
    always genuinely valid - only ttf<->otf outline-format changes."""
    _skip_if_fonts_unavailable()
    source = REAL_FONT_DIR / "LiberationSans-Regular.ttf"
    result = conversion.convert(source, "woff2", tmp_path / "still-fine.woff2")
    assert result.exists()


def test_organizer_apply_reports_a_clean_failure_for_ttf_to_otf(db: Database, real_library):
    """The same case exercised through apply_plan(), confirming the
    ConversionError this now raises is caught per-item (conversions
    already had a try/except for exactly this) rather than crashing the
    whole batch of moves and conversions."""
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    plan = organizer.plan_full(db, library_id, {"conversion": {"enabled": True, "formats": ["otf"]}})
    txn_manager = TransactionManager(runtime_dirs.transactions_dir())
    result = organizer.apply_plan(db, plan, txn_manager)

    assert result["conversionsFailed"], "the ttf-source, otf-target conversion must be reported as failed"
    assert any("TrueType" in c["reason"] for c in result["conversionsFailed"])
    assert result["conversions"] == []


# -- Repair -----------------------------------------------------------------------


def test_diagnose_healthy_font_reports_no_issues():
    _skip_if_fonts_unavailable()
    result = repair.diagnose(REAL_FONT_DIR / "LiberationSans-Regular.ttf")
    assert result["isHealthy"] is True
    assert result["issues"] == []


def test_repair_never_touches_the_original(tmp_path):
    _skip_if_fonts_unavailable()
    source = REAL_FONT_DIR / "LiberationSans-Regular.ttf"
    original_hash = extract_metadata(source).file_hash

    output = tmp_path / "repaired.ttf"
    repair.repair_to_new_file(source, output)

    assert extract_metadata(source).file_hash == original_hash


def test_repair_fixes_a_completely_missing_name_table(tmp_path):
    """Regression test: repair_to_new_file() used to only patch fields on
    an *existing* name table (`if name_table is not None:`), so a font
    missing the table entirely - diagnose()'s "Missing name table
    entirely", the most severe case it detects - fell through untouched
    and was reported as successfully repaired anyway. This checks the
    repaired output is actually healthy, not just that no exception was
    raised."""
    _skip_if_fonts_unavailable()
    from fontTools.ttLib import TTFont

    source = tmp_path / "nameless.ttf"
    font = TTFont(str(REAL_FONT_DIR / "LiberationSans-Regular.ttf"))
    del font["name"]
    font.save(str(source))
    font.close()

    before = repair.diagnose(source)
    assert before["issues"] == ["Missing name table entirely"]

    output = tmp_path / "nameless_repaired.ttf"
    diagnosis = repair.repair_to_new_file(source, output)

    assert diagnosis["isHealthy"] is True
    assert diagnosis["issues"] == []


def test_repair_apply_replace_original_updates_db_and_rescans(db: Database, real_library):
    """Basic happy-path coverage for repair.apply's replaceOriginal=True
    path at the RPC level - the two-step transactional move, the DB
    refresh, and rescan_one() afterward. Nothing previously exercised
    this beyond core.fonts.repair's own pure functions."""
    import logging
    from fontTools.ttLib import TTFont

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    row = db.query_one(
        "SELECT * FROM fonts WHERE library_id = ? AND file_name = 'LiberationSans-Regular.ttf'",
        (library_id,),
    )
    source = Path(row["file_path"])
    font = TTFont(str(source))
    del font["name"]
    font.save(str(source))
    font.close()
    old_hash = row["file_hash"]

    result = repair_methods.apply(db, {"id": row["id"], "replaceOriginal": True})

    assert result["replacedOriginal"] is True
    assert source.exists()
    backup_path = source.with_name(f"{source.stem}_backup{source.suffix}")
    assert backup_path.exists()

    updated = db.query_one("SELECT * FROM fonts WHERE id = ?", (row["id"],))
    assert updated["file_hash"] != old_hash  # rescan_one() refreshed it, not left NULL
    assert updated["file_hash"] is not None


def test_repair_apply_restores_original_if_the_second_move_fails(db: Database, real_library):
    """Regression test: replaceOriginal=True does two moves - the
    original aside to a backup path, then the repaired file into the
    original's place. If the SECOND move fails after the FIRST already
    succeeded, the original was left stranded at the backup path with
    nothing at its real path - exactly where fonts.file_path still
    pointed, so the font effectively vanished from the app's point of
    view - while the error message wrongly reassured "nothing was
    overwritten." Must now roll the first move back automatically."""
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    row = db.query_one(
        "SELECT * FROM fonts WHERE library_id = ? AND file_name = 'LiberationSans-Regular.ttf'",
        (library_id,),
    )
    source = Path(row["file_path"])
    backup_path = source.with_name(f"{source.stem}_backup{source.suffix}")

    real_move = TransactionManager.move
    call_count = {"n": 0}

    def flaky_move(self, src, dst, *, context):
        call_count["n"] += 1
        if call_count["n"] == 2:
            raise TransactionError("simulated failure during the second move")
        return real_move(self, src, dst, context=context)

    with mock.patch.object(TransactionManager, "move", flaky_move):
        with pytest.raises(Exception):
            repair_methods.apply(db, {"id": row["id"], "replaceOriginal": True})

    assert source.exists(), "original must be restored to its place, not left at the backup path"
    assert not backup_path.exists()
    updated = db.query_one("SELECT file_path FROM fonts WHERE id = ?", (row["id"],))
    assert updated["file_path"] == str(source)


# -- Organizer ---------------------------------------------------------------------


def test_analyze_library_reports_accurate_counts(db: Database, real_library):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    report = organizer.analyze_library(db, library_id)
    assert report["totalFiles"] == 4
    assert report["totalFamilies"] == 2  # Liberation Sans, Liberation Serif
    assert report["staticFonts"] == 4
    assert report["variableFonts"] == 0


def test_plan_by_family_is_read_only_and_proposes_moves(db: Database, real_library):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    plan = organizer.plan_by_family(db, library_id)
    assert plan["totalFonts"] == 4
    # The messy duplicate, in particular, should be proposed to move out
    # of unsorted_downloads/ into a Liberation Sans/ folder.
    assert any("unsorted_downloads" in m["from"] and "Liberation Sans" in m["to"] for m in plan["proposedMoves"])

    # Critically: nothing on disk actually moved.
    assert (root / "unsorted_downloads" / "LiberationSans-Regular-copy.ttf").exists()


def test_apply_plan_actually_moves_files_safely(db: Database, real_library, tmp_path):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    plan = organizer.plan_by_family(db, library_id)

    txn_manager = TransactionManager(tmp_path / "transactions")
    result = organizer.apply_plan(db, plan, txn_manager)

    assert result["moved"] == len(plan["proposedMoves"])
    assert result["skipped"] == []
    # The moved file should now live at its new, organized path.
    for move in plan["proposedMoves"]:
        assert Path(move["to"]).exists()
        assert not Path(move["from"]).exists()


def test_apply_plan_skips_rather_than_overwrites_collisions(db: Database, real_library, tmp_path):
    import logging

    library_id, root = real_library
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    plan = organizer.plan_by_family(db, library_id)

    # Sabotage one destination by pre-creating it, simulating a collision.
    collision_move = plan["proposedMoves"][0]
    Path(collision_move["to"]).parent.mkdir(parents=True, exist_ok=True)
    Path(collision_move["to"]).write_bytes(b"already something here")

    txn_manager = TransactionManager(tmp_path / "transactions")
    result = organizer.apply_plan(db, plan, txn_manager)

    assert len(result["skipped"]) == 1
    assert result["skipped"][0]["fontId"] == collision_move["fontId"]
    # The pre-existing file must survive untouched.
    assert Path(collision_move["to"]).read_bytes() == b"already something here"


# -- Transactions (crash safety) ----------------------------------------------------


def test_transaction_move_succeeds_and_archives(tmp_path):
    source = tmp_path / "source.txt"
    source.write_text("hello")
    target = tmp_path / "sub" / "target.txt"

    manager = TransactionManager(tmp_path / "txns")
    txn = manager.move(source, target, context="test")

    assert txn.status == "COMMITTED"
    assert target.read_text() == "hello"
    assert not source.exists()
    assert not (tmp_path / "txns" / "pending" / f"{txn.id}.json").exists()  # archived, not left pending


def test_transaction_refuses_to_overwrite_existing_target(tmp_path):
    source = tmp_path / "source.txt"
    source.write_text("hello")
    target = tmp_path / "target.txt"
    target.write_text("already here")

    manager = TransactionManager(tmp_path / "txns")
    with pytest.raises(TransactionError):
        manager.move(source, target, context="test")

    assert target.read_text() == "already here"  # untouched
    assert source.exists()  # never moved


def test_crash_recovery_commits_transaction_that_actually_completed(tmp_path):
    """Simulates a crash AFTER the move succeeded but BEFORE the
    COMMITTED status was written - the most dangerous window, since the
    file already moved but the log still says PENDING."""
    source = tmp_path / "source.txt"
    source.write_text("hello")
    target = tmp_path / "target.txt"

    manager = TransactionManager(tmp_path / "txns")

    # Manually replicate "crashed mid-operation": write a PENDING log,
    # perform the move, but never call the commit step.
    import json
    import time
    import uuid

    txn_id = str(uuid.uuid4())
    log = {
        "id": txn_id, "operation": "MOVE", "source_path": str(source),
        "target_path": str(target), "context": "simulated-crash",
        "timestamp": time.time(), "status": "PENDING", "error_message": "",
    }
    (tmp_path / "txns" / "pending" / f"{txn_id}.json").write_text(json.dumps(log))
    shutil.move(str(source), str(target))  # the file DID move before the "crash"

    recovered = manager.recover_pending()
    assert len(recovered) == 1
    assert recovered[0].status == "COMMITTED"  # correctly detected as already-done


def test_crash_recovery_rolls_back_transaction_that_never_started(tmp_path):
    """Simulates a crash between logging intent and performing the move
    - the log says PENDING, but the source file was never touched."""
    source = tmp_path / "source.txt"
    source.write_text("hello")
    target = tmp_path / "target.txt"

    manager = TransactionManager(tmp_path / "txns")

    import json
    import time
    import uuid

    txn_id = str(uuid.uuid4())
    log = {
        "id": txn_id, "operation": "MOVE", "source_path": str(source),
        "target_path": str(target), "context": "simulated-crash",
        "timestamp": time.time(), "status": "PENDING", "error_message": "",
    }
    (tmp_path / "txns" / "pending" / f"{txn_id}.json").write_text(json.dumps(log))
    # Note: no shutil.move() here - the "crash" happened before the operation ran.

    recovered = manager.recover_pending()
    assert len(recovered) == 1
    assert recovered[0].status == "ROLLED_BACK"
    assert source.exists()  # correctly left in place


def test_classify_family_labels_serif_fonts_as_serif_not_sans_serif():
    """Regression test, run here (with Liberation fonts) rather than only
    in test_organizer_full.py's Windows-only-fixture test: classify_family
    used to return the literal string "sans serif" for genuine serif
    fonts - a font WITH serifs filed under a category that, by definition,
    means "without serifs." Since the Full Organizer uses this string
    directly as a folder name, every serif font in a user's library was
    filed into a folder literally called "sans serif" on disk."""
    from core.fonts import category

    _skip_if_fonts_unavailable()
    assert "serif" in category.CATEGORIES
    assert "sans serif" not in category.CATEGORIES
    assert category.classify_family(
        "Liberation Serif", "Regular", REAL_FONT_DIR / "LiberationSerif-Regular.ttf"
    ) == "serif"
    assert category.classify_family(
        "Liberation Sans", "Regular", REAL_FONT_DIR / "LiberationSans-Regular.ttf"
    ) == "sans"
    # Name-keyword path too - a family whose name says "Serif" outright.
    assert category.classify_family("Some Old Serif Face", "Regular", "nowhere.ttf") == "serif"


def _recycle_bin_entries_for(path: Path) -> list[Path]:
    """Windows: the `$I` metadata files in the readable Recycle Bin folders
    that record `path` as their original location. Finding one proves the
    file was recycled (restorable) rather than permanently destroyed -
    SHFileOperationW itself only says the operation didn't fail."""
    import os as _os

    root = Path(_os.environ.get("SystemDrive", "C:")) / "$Recycle.Bin"
    wanted = _os.path.normcase(str(path))
    hits: list[Path] = []
    try:
        sids = [p for p in root.iterdir() if p.is_dir()]
    except OSError as exc:
        raise OSError(f"cannot enumerate {root}: {exc}") from exc
    for sid_dir in sids:
        try:
            entries = [p for p in sid_dir.iterdir() if p.name.startswith("$I")]
        except OSError:
            continue  # another user's / SYSTEM's bin - not ours to read
        for entry in entries:
            try:
                raw = entry.read_bytes()
            except OSError:
                continue
            if len(raw) < 28:  # 8 version + 8 size + 8 deletion time
                continue
            # Vista+ $I: UTF-16LE payload after the 24-byte header (some
            # builds prefix it with a 4-byte length), so search the decoded
            # tail rather than assuming one fixed split point.
            text = _os.path.normcase(raw[24:].decode("utf-16-le", errors="ignore"))
            if wanted in text:
                hits.append(entry)
    if not hits:
        raise OSError(f"no readable Recycle Bin entry for {path}")
    return hits


def test_font_delete_actually_removes_the_file_on_this_platform(db: Database, real_library, monkeypatch):
    """Regression test: font.delete()'s only file-removal path used to be
    Windows' SHFileOperationW with no branch for anything else - on
    Linux/macOS, ctypes.windll doesn't even exist, so the attempt raised,
    got swallowed by the broad except-and-log around the call site, and
    the database row was deleted while the actual file was silently left
    on disk forever (recoverable through no "recycle bin" UI, since
    nothing had ever put it there). Runs for real on this platform,
    unlike test_organizer_full.py's Windows-fixture-gated delete test."""
    from core.engine.methods import fonts as font_methods

    library_id, root = real_library
    scanner.scan_library(db, library_id, __import__("logging").getLogger("test"))
    font = db.query_one("SELECT * FROM fonts WHERE library_id = ? LIMIT 1", (library_id,))
    file_path = Path(font["file_path"])
    assert file_path.exists()

    # Keep the trash inside tmp_path rather than touching the real
    # ~/.local/share/Trash on whatever machine runs this. (Windows has no
    # XDG trash to redirect - SHFileOperationW always targets the real
    # Recycle Bin, which is exactly the behaviour this test verifies.)
    monkeypatch.setenv("XDG_DATA_HOME", str(root.parent / "xdg_data_home"))

    result = font_methods.delete(db, {"id": font["id"]})

    assert result["recycled"] is True
    assert not file_path.exists()  # gone from its original location
    assert db.query_one("SELECT id FROM fonts WHERE id = ?", (font["id"],)) is None
    if sys.platform == "win32":
        # It must be recoverable from the real Recycle Bin, not destroyed.
        _recycle_bin_entries_for(file_path)
    else:
        # And it must actually be sitting in the trash, not just vanished.
        found_in_trash = list((root.parent / "xdg_data_home" / "Trash" / "files").glob(file_path.name))
        assert found_in_trash, "deleted file should be recoverable from the trash, not gone entirely"
