"""
Stage 7 tests: Knowledge. Uses a real scanned library plus data across
several Stage 3-6 tables (tags, journal, comparisons, collections, brand
systems, moodboards) to prove knowledge.getFontProfile genuinely
aggregates from all of them, not just a couple. Time Machine tests focus
on the undo safety guarantees - the whole reason it exists.
"""

from __future__ import annotations

import logging
import shutil
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import runtime_dirs
from core.engine.errors import CoreError, NotFoundError
from core.engine.methods import brandsystems as brandsystem_methods
from core.engine.methods import collections as collection_methods
from core.engine.methods import comparisons as comparison_methods
from core.engine.methods import journal as journal_methods
from core.engine.methods import knowledge as knowledge_methods
from core.engine.methods import library as library_methods
from core.engine.methods import measurements as measurement_methods
from core.engine.methods import moodboards as moodboard_methods
from core.engine.methods import relationships as relationship_methods
from core.engine.methods import timemachine as timemachine_methods
from core.fonts import scanner
from core.fonts.transactions import TransactionError, TransactionManager
from core.search import classification

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
FONT_FILES = ["LiberationSans-Regular.ttf", "LiberationSerif-Regular.ttf"]


def _skip_if_unavailable():
    if not all((LIBERATION / f).exists() for f in FONT_FILES):
        pytest.skip("Real system fonts not available in this environment")


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def scanned_fonts(db: Database, tmp_path):
    _skip_if_unavailable()
    lib_root = tmp_path / "lib"
    lib_root.mkdir()
    for name in FONT_FILES:
        shutil.copy2(LIBERATION / name, lib_root / name)

    library = library_methods.create(db, {"name": "Test", "rootPath": str(lib_root)})["library"]
    scanner.scan_library(db, library["id"], logging.getLogger("test"))
    return {
        r["file_name"]: r["id"]
        for r in db.query("SELECT id, file_name FROM fonts WHERE library_id = ?", (library["id"],))
    }


# -- Journal <-> font linking -----------------------------------------------------


def test_link_and_list_journal_entries_for_font(db: Database, scanned_fonts):
    font_id = scanned_fonts["LiberationSans-Regular.ttf"]
    entry = journal_methods.create(db, {"title": "First impressions", "body": "Clean grotesque."})["entry"]

    journal_methods.link_font(db, {"entryId": entry["id"], "fontId": font_id})
    linked = journal_methods.list_for_font(db, {"fontId": font_id})["entries"]
    assert len(linked) == 1
    assert linked[0]["title"] == "First impressions"


def test_unlink_font_removes_association_not_entry(db: Database, scanned_fonts):
    font_id = scanned_fonts["LiberationSans-Regular.ttf"]
    entry = journal_methods.create(db, {"title": "X"})["entry"]
    journal_methods.link_font(db, {"entryId": entry["id"], "fontId": font_id})

    journal_methods.unlink_font(db, {"entryId": entry["id"], "fontId": font_id})
    assert journal_methods.list_for_font(db, {"fontId": font_id})["entries"] == []
    assert journal_methods.get(db, {"id": entry["id"]})["entry"]["title"] == "X"


def test_linking_same_font_twice_does_not_duplicate(db: Database, scanned_fonts):
    font_id = scanned_fonts["LiberationSans-Regular.ttf"]
    entry = journal_methods.create(db, {"title": "X"})["entry"]
    journal_methods.link_font(db, {"entryId": entry["id"], "fontId": font_id})
    journal_methods.link_font(db, {"entryId": entry["id"], "fontId": font_id})

    assert len(journal_methods.list_for_font(db, {"fontId": font_id})["entries"]) == 1


def test_link_font_to_a_missing_entry_or_font_is_a_clean_not_found(db: Database, scanned_fonts):
    """Regression test: INSERT OR IGNORE doesn't cover FOREIGN KEY
    violations, so a since-deleted entry or font used to escape link_font
    as a raw IntegrityError instead of a proper NotFoundError."""
    font_id = scanned_fonts["LiberationSans-Regular.ttf"]
    entry = journal_methods.create(db, {"title": "X"})["entry"]

    with pytest.raises(NotFoundError):
        journal_methods.link_font(db, {"entryId": entry["id"], "fontId": "no-such-font"})
    with pytest.raises(NotFoundError):
        journal_methods.link_font(db, {"entryId": "no-such-entry", "fontId": font_id})


def test_list_fonts_for_entry_is_the_reverse_lookup(db: Database, scanned_fonts):
    sans_id = scanned_fonts["LiberationSans-Regular.ttf"]
    serif_id = scanned_fonts["LiberationSerif-Regular.ttf"]
    entry = journal_methods.create(db, {"title": "Pairing notes"})["entry"]
    journal_methods.link_font(db, {"entryId": entry["id"], "fontId": sans_id})
    journal_methods.link_font(db, {"entryId": entry["id"], "fontId": serif_id})

    linked = journal_methods.list_fonts_for_entry(db, {"entryId": entry["id"]})["fonts"]
    assert {f["id"] for f in linked} == {sans_id, serif_id}


# -- Knowledge Base: the aggregation ------------------------------------------------


def test_font_profile_aggregates_across_every_source(db: Database, scanned_fonts):
    """The real test of knowledge.getFontProfile: touch every table it's
    supposed to read from, then confirm the profile reflects all of them
    together, not just whichever was implemented first."""
    sans_id = scanned_fonts["LiberationSans-Regular.ttf"]
    serif_id = scanned_fonts["LiberationSerif-Regular.ttf"]

    classification.tag_font(db, sans_id, "Modern", "mood", importance=4)
    measurement_methods.compute(db, {"id": sans_id})

    entry = journal_methods.create(db, {"title": "Notes", "body": "..."})["entry"]
    journal_methods.link_font(db, {"entryId": entry["id"], "fontId": sans_id})

    relationship_methods.create(
        db, {"fontIdA": sans_id, "fontIdB": serif_id, "relationshipType": "pairs_well_with"}
    )
    measurement_methods.compute(db, {"id": serif_id})

    comparison = comparison_methods.create(db, {"name": "C1"})["comparison"]
    comparison_methods.add_font(db, {"comparisonId": comparison["id"], "fontId": sans_id})

    collection = collection_methods.create(db, {"name": "Faves"})["collection"]
    collection_methods.add_font(db, {"collectionId": collection["id"], "fontId": sans_id})

    brand = brandsystem_methods.create(db, {"name": "Acme"})["brandSystem"]
    brandsystem_methods.update(db, {"id": brand["id"], "primaryFontId": sans_id})

    board = moodboard_methods.create_board(db, {"name": "Direction"})["board"]
    moodboard_methods.add_item(
        db, {"boardId": board["id"], "itemType": "font_sample", "content": {"fontId": sans_id, "text": "Aa"}}
    )

    profile = knowledge_methods.get_font_profile(db, {"fontId": sans_id})

    assert profile["fileName"] == "LiberationSans-Regular.ttf"
    assert any(t["name"] == "Modern" for t in profile["tags"])
    assert profile["dna"]["computedMeasurements"]["isSerif"] is False
    assert len(profile["journalEntries"]) == 1
    assert profile["journalEntries"][0]["title"] == "Notes"
    assert len(profile["relationships"]["manual"]) == 1
    assert profile["relationships"]["manual"][0]["relatedFontId"] == serif_id
    assert len(profile["relationships"]["computedSimilar"]) >= 1
    assert len(profile["usedIn"]["comparisons"]) == 1
    assert profile["usedIn"]["comparisons"][0]["name"] == "C1"
    assert len(profile["usedIn"]["collections"]) == 1
    assert len(profile["usedIn"]["brandSystems"]) == 1
    assert profile["usedIn"]["brandSystems"][0]["name"] == "Acme"
    assert len(profile["usedIn"]["moodboards"]) == 1
    assert profile["usedIn"]["moodboards"][0]["name"] == "Direction"


def test_font_profile_for_font_with_no_knowledge_yet_returns_empty_shape(db: Database, scanned_fonts):
    font_id = scanned_fonts["LiberationSerif-Regular.ttf"]
    profile = knowledge_methods.get_font_profile(db, {"fontId": font_id})
    assert profile["tags"] == []
    assert profile["journalEntries"] == []
    assert profile["relationships"]["manual"] == []
    assert profile["usedIn"]["comparisons"] == []


def test_font_profile_moodboard_lookup_only_matches_this_font(db: Database, scanned_fonts):
    sans_id = scanned_fonts["LiberationSans-Regular.ttf"]
    serif_id = scanned_fonts["LiberationSerif-Regular.ttf"]
    board = moodboard_methods.create_board(db, {"name": "X"})["board"]
    moodboard_methods.add_item(
        db, {"boardId": board["id"], "itemType": "font_sample", "content": {"fontId": serif_id}}
    )

    profile = knowledge_methods.get_font_profile(db, {"fontId": sans_id})
    assert profile["usedIn"]["moodboards"] == []


# -- Time Machine: undo safety -------------------------------------------------------


def test_undo_reverses_a_committed_move(tmp_path):
    source = tmp_path / "a.txt"
    source.write_text("hello")
    target = tmp_path / "sub" / "a.txt"

    manager = TransactionManager(tmp_path / "txns")
    txn = manager.move(source, target, context="test")
    assert target.exists()

    manager.undo(txn.id)
    assert source.exists()
    assert not target.exists()


def test_undo_refuses_if_target_no_longer_has_the_file(tmp_path):
    source = tmp_path / "a.txt"
    source.write_text("hello")
    target = tmp_path / "a_moved.txt"

    manager = TransactionManager(tmp_path / "txns")
    txn = manager.move(source, target, context="test")
    target.rename(tmp_path / "a_moved_again.txt")

    with pytest.raises(TransactionError):
        manager.undo(txn.id)


def test_undo_refuses_if_source_location_now_occupied(tmp_path):
    source = tmp_path / "a.txt"
    source.write_text("hello")
    target = tmp_path / "a_moved.txt"

    manager = TransactionManager(tmp_path / "txns")
    txn = manager.move(source, target, context="test")
    source.write_text("a different file entirely")

    with pytest.raises(TransactionError):
        manager.undo(txn.id)
    assert source.read_text() == "a different file entirely"


def test_undo_of_undo_moves_the_file_back_again(tmp_path):
    source = tmp_path / "a.txt"
    source.write_text("hello")
    target = tmp_path / "sub" / "a.txt"

    manager = TransactionManager(tmp_path / "txns")
    original_txn = manager.move(source, target, context="test")
    undo_txn = manager.undo(original_txn.id)
    manager.undo(undo_txn.id)

    assert target.exists()
    assert not source.exists()


def test_timemachine_undo_rpc_keeps_fonts_file_path_in_sync(db: Database, scanned_fonts, tmp_path):
    """Regression test: TransactionManager itself has zero knowledge of
    the fonts table - it only moves bytes on disk. timemachine.undo()'s
    RPC layer used to move the file back without ever touching
    fonts.file_path, so after undoing an "organize" move, the database
    kept pointing at the now-vacated post-move location while the real
    file sat, fully disconnected from the app, back at its original
    path - Font Manager would show the font as missing even though the
    undo had, from the file system's point of view, worked perfectly."""
    font_id = scanned_fonts["LiberationSans-Regular.ttf"]
    original_path = Path(db.query_one("SELECT file_path FROM fonts WHERE id = ?", (font_id,))["file_path"])

    organized_path = original_path.parent / "organized" / original_path.name
    manager = TransactionManager(runtime_dirs.transactions_dir())
    txn = manager.move(original_path, organized_path, context=f"organize:{font_id}")
    db.execute("UPDATE fonts SET file_path = ? WHERE id = ?", (str(organized_path), font_id))
    assert organized_path.exists()

    timemachine_methods.undo(db, {"id": txn.id})

    assert original_path.exists()
    assert not organized_path.exists()
    row = db.query_one("SELECT file_path FROM fonts WHERE id = ?", (font_id,))
    assert row["file_path"] == str(original_path)


def test_timemachine_undo_rpc_updates_file_name_too_for_a_rename(db: Database, scanned_fonts):
    """A rename changes both file_path and file_name (fonts.py's rename
    updates both on the forward move) - undoing one must restore both,
    not just the path."""
    font_id = scanned_fonts["LiberationSans-Regular.ttf"]
    original_path = Path(db.query_one("SELECT file_path FROM fonts WHERE id = ?", (font_id,))["file_path"])
    renamed_path = original_path.with_name("MyRenamedFont.ttf")

    manager = TransactionManager(runtime_dirs.transactions_dir())
    txn = manager.move(original_path, renamed_path, context=f"rename:{font_id}")
    db.execute(
        "UPDATE fonts SET file_path = ?, file_name = ? WHERE id = ?",
        (str(renamed_path), renamed_path.name, font_id),
    )

    timemachine_methods.undo(db, {"id": txn.id})

    row = db.query_one("SELECT file_path, file_name FROM fonts WHERE id = ?", (font_id,))
    assert row["file_path"] == str(original_path)
    assert row["file_name"] == original_path.name


def test_list_history_returns_only_committed_most_recent_first(tmp_path):
    manager = TransactionManager(tmp_path / "txns")

    first = tmp_path / "first.txt"
    first.write_text("1")
    manager.move(first, tmp_path / "first_moved.txt", context="first")
    time.sleep(0.01)

    second = tmp_path / "second.txt"
    second.write_text("2")
    manager.move(second, tmp_path / "second_moved.txt", context="second")

    third = tmp_path / "third.txt"
    third.write_text("3")
    blocked_target = tmp_path / "blocked.txt"
    blocked_target.write_text("already here")
    try:
        manager.move(third, blocked_target, context="third")
    except TransactionError:
        pass

    history = manager.list_history()
    contexts = [h.context for h in history]
    assert contexts[0] == "second"
    assert contexts[1] == "first"
    assert "third" not in contexts


def test_timemachine_rpc_undo_requires_id(db: Database):
    with pytest.raises(CoreError):
        timemachine_methods.undo(db, {})
