"""Moving a family's files the moment it is decided (`organizer.moveFamilies`).

The reviewed full plan stays the normal way to organize. This is the opt-in shortcut: ONE family (or a few), only the
structure move to where the person put them - never duplicates, licenses, conversions or clean-up - each file a
journaled transaction that can be undone, and never an overwrite or a delete.
"""
from __future__ import annotations

import logging
import shutil
from pathlib import Path

import pytest

from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError
from core.engine.methods import library as library_methods
from core.engine.methods import organizer as organizer_methods
from core.engine.methods import timemachine as timemachine_methods
from core.fonts import curation
from core.fonts import organizer as organizer_module
from core.fonts import scanner
from core.fonts.transactions import TransactionManager

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
pytestmark = pytest.mark.skipif(not (LIBERATION / "LiberationSans-Regular.ttf").exists(), reason="Liberation fonts not available")
SANS, SANS_BOLD, SERIF, MONO = "LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSerif-Regular.ttf", "LiberationMono-Regular.ttf"


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "t.db")
    yield database
    database.close()


@pytest.fixture(autouse=True)
def txn_dir(tmp_path, monkeypatch):
    path = tmp_path / "txn"
    monkeypatch.setattr(organizer_methods.runtime_dirs, "transactions_dir", lambda: path)
    monkeypatch.setattr(timemachine_methods.runtime_dirs, "transactions_dir", lambda: path)
    return path


@pytest.fixture
def library(db, tmp_path):
    """A messy library: 4 files in 3 families, in odd folders."""
    root = tmp_path / "Lib"
    for rel in (f"a/{SANS}", f"a/{SANS_BOLD}", f"b/{SERIF}", f"c/{MONO}"):
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(LIBERATION / Path(rel).name, root / rel)
    library_id = library_methods.create(db, {"name": "Lib", "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    return library_id, root


def fid(db, name):
    return db.query_one("SELECT id FROM families WHERE name = ?", (name,))["id"]


def decide(db, name, category="1", tier="2"):
    curation.set_decision(db, fid(db, name), {"status": "decided", "categoryKey": category, "tierKey": tier})


def folders(db, category="1", tier="2"):
    taxonomy = curation.load_taxonomy(db)
    cat = next(c["folder"] for c in taxonomy["categories"] if c["key"] == category)
    tr = next(t["folder"] for t in taxonomy["tiers"] if t["key"] == tier) if tier else None
    return cat, tr


def move(db, library_id, *families, confirm=True):
    return organizer_methods.move_families(db, {"libraryId": library_id, "familyIds": [fid(db, f) for f in families], "confirm": confirm})


def listing(root):
    return sorted(p.relative_to(root).as_posix() for p in root.rglob("*") if p.is_file())


# ── scoped planning ─────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_plan_can_be_limited_to_some_families(db, library):
    library_id, root = library
    decide(db, "Liberation Sans"); decide(db, "Liberation Serif")
    full = organizer_module.plan_full(db, library_id, {"mode": "manual"})
    scoped = organizer_module.plan_full(db, library_id, {"mode": "manual", "onlyFamilies": [fid(db, "Liberation Sans")]})
    assert len(full["proposedMoves"]) == 3 and scoped["totalFonts"] == 2
    assert {Path(m["from"]).name for m in scoped["proposedMoves"]} == {SANS, SANS_BOLD}
    assert scoped["curatedFamilies"] == [fid(db, "Liberation Sans")]


# ── the move ────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_moves_the_decided_family_to_where_the_person_put_it_and_nothing_else(db, library):
    library_id, root = library
    decide(db, "Liberation Sans"); decide(db, "Liberation Serif")                      # the serif is decided too, but not asked for
    cat, tier = folders(db)
    result = move(db, library_id, "Liberation Sans")
    assert sorted(m["to"] for m in result["moved"]) == sorted(str(root / cat / tier / "Liberation Sans" / n) for n in (SANS, SANS_BOLD))
    assert all(m["transactionId"] for m in result["moved"])
    assert (root / "b" / SERIF).exists() and (root / "c" / MONO).exists()               # everything else is exactly where it was
    assert not (root / "a" / SANS).exists()
    for m in result["moved"]:                                                           # the database follows the files
        assert db.query_one("SELECT file_path FROM fonts WHERE id = ?", (m["fontId"],))["file_path"] == m["to"]
    assert result["skipped"] == [] and result["unplaced"] == [] and result["leftInPlace"] == []


def test_the_result_on_disk_is_exactly_the_moved_files_and_nothing_extra(db, library):
    library_id, root = library
    decide(db, "Liberation Sans")
    cat, tier = folders(db)
    move(db, library_id, "Liberation Sans")
    assert listing(root) == sorted([f"{cat}/{tier}/Liberation Sans/{SANS}", f"{cat}/{tier}/Liberation Sans/{SANS_BOLD}", f"b/{SERIF}", f"c/{MONO}"])  # no conversions, no manifests


def test_a_folder_left_empty_by_the_move_is_not_removed(db, library):
    library_id, root = library
    curation.set_decision(db, fid(db, "Liberation Mono"), {"status": "decided", "categoryKey": "1", "tierKey": "2"})
    move(db, library_id, "Liberation Mono")
    assert (root / "c").is_dir() and list((root / "c").iterdir()) == []                # clean-up belongs to the reviewed plan


def test_a_family_marked_not_sure_goes_to_the_review_later_folder(db, library):
    library_id, root = library
    curation.set_decision(db, fid(db, "Liberation Mono"), {"status": "uncertain"})
    result = move(db, library_id, "Liberation Mono")
    uncertain = curation.load_taxonomy(db)["uncertainFolder"]
    assert [m["to"] for m in result["moved"]] == [str(root / uncertain / "Liberation Mono" / MONO)]


def test_a_family_without_a_decision_is_left_alone_and_said_so(db, library):
    library_id, root = library
    before = listing(root)
    result = move(db, library_id, "Liberation Sans")
    assert result["moved"] == [] and result["leftInPlace"] == [fid(db, "Liberation Sans")]
    assert listing(root) == before


def test_asking_again_when_already_in_place_moves_nothing(db, library):
    library_id, root = library
    decide(db, "Liberation Sans")
    move(db, library_id, "Liberation Sans")
    after_first = listing(root)
    again = move(db, library_id, "Liberation Sans")
    assert again["moved"] == [] and again["unplaced"] == [] and again["leftInPlace"] == []
    assert listing(root) == after_first


def test_it_never_touches_licenses_duplicates_or_empty_folders(db, library):
    library_id, root = library
    (root / "a" / "OFL.txt").write_text("license")
    shutil.copy2(LIBERATION / SERIF, root / "a" / "Copy of Serif.ttf")                  # an exact duplicate of another family's file
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    decide(db, "Liberation Sans")
    move(db, library_id, "Liberation Sans")
    assert (root / "a" / "OFL.txt").read_text() == "license"                            # the licence stayed
    assert (root / "a" / "Copy of Serif.ttf").exists() and (root / "b" / SERIF).exists()  # the duplicate pair was not pulled apart
    assert (root / "a").is_dir()
    assert not any("review" in p.lower() for p in listing(root))


def test_a_file_already_in_the_destination_is_not_overwritten_and_the_reason_is_given(db, library):
    library_id, root = library
    decide(db, "Liberation Sans")
    cat, tier = folders(db)
    squatter = root / cat / tier / "Liberation Sans" / SANS
    squatter.parent.mkdir(parents=True)
    squatter.write_text("somebody else's file")
    result = move(db, library_id, "Liberation Sans")
    assert (root / "a" / SANS).exists()                                                 # not moved
    assert squatter.read_text() == "somebody else's file"                               # not overwritten
    assert [u["from"] for u in result["unplaced"]] == [str(root / "a" / SANS)]
    assert "already has this name" in result["unplaced"][0]["reason"]
    assert [m["from"] for m in result["moved"]] == [str(root / "a" / SANS_BOLD)]        # the other file still went


def test_every_move_is_a_transaction_that_time_machine_can_undo(db, library):
    library_id, root = library
    decide(db, "Liberation Sans")
    original = {r["id"]: r["file_path"] for r in db.query("SELECT id, file_path FROM fonts WHERE library_id = ?", (library_id,))}
    result = move(db, library_id, "Liberation Sans")
    for m in reversed(result["moved"]):
        timemachine_methods.undo(db, {"id": m["transactionId"]})
    assert {r["id"]: r["file_path"] for r in db.query("SELECT id, file_path FROM fonts WHERE library_id = ?", (library_id,))} == original
    assert (root / "a" / SANS).exists() and (root / "a" / SANS_BOLD).exists()


def test_the_move_is_announced_like_any_other_apply(db, library):
    from core.engine import events
    library_id, root = library
    decide(db, "Liberation Sans")
    heard: list[tuple[str, dict]] = []
    events.add_subscriber(lambda _db, kind, payload: heard.append((kind, payload)))
    try:
        move(db, library_id, "Liberation Sans")
    finally:
        events._subscribers.clear()
    assert ("organizer.applied", {"libraryId": library_id, "moved": 2, "skipped": 0}) in heard


# ── asking properly ─────────────────────────────────────────────────────────────────────────────────────────────────

def test_it_refuses_unless_the_caller_confirms_that_real_files_will_move(db, library):
    library_id, root = library
    decide(db, "Liberation Sans")
    before = listing(root)
    with pytest.raises(InvalidParamsError):
        move(db, library_id, "Liberation Sans", confirm=False)
    assert listing(root) == before


@pytest.mark.parametrize("params", [{}, {"libraryId": "x"}, {"libraryId": "x", "familyIds": []}, {"libraryId": "x", "familyIds": "f"}])
def test_it_rejects_malformed_requests(db, params):
    with pytest.raises(InvalidParamsError):
        organizer_methods.move_families(db, {**params, "confirm": True})


def test_an_unknown_library_or_family_is_reported(db, library):
    library_id, root = library
    with pytest.raises(NotFoundError):
        organizer_methods.move_families(db, {"libraryId": "nope", "familyIds": ["f"], "confirm": True})
    with pytest.raises(InvalidParamsError) as err:
        organizer_methods.move_families(db, {"libraryId": library_id, "familyIds": ["no-such-family"], "confirm": True})
    assert "no-such-family" in err.value.reason


def test_a_family_from_another_library_is_refused(db, library, tmp_path):
    library_id, root = library
    other_root = tmp_path / "Other"; other_root.mkdir()
    other = library_methods.create(db, {"name": "Other", "rootPath": str(other_root)})["library"]["id"]
    db.execute("INSERT INTO families (id, library_id, name) VALUES ('foreign', ?, 'Foreign')", (other,))
    with pytest.raises(InvalidParamsError):
        organizer_methods.move_families(db, {"libraryId": library_id, "familyIds": ["foreign"], "confirm": True})


def test_the_number_of_families_per_call_is_limited(db, library):
    library_id, root = library
    ids = [f"extra-{i}" for i in range(organizer_methods.MOVE_FAMILIES_LIMIT + 1)]
    for family_id in ids:                                                              # real families, so only the limit can refuse this
        db.execute("INSERT INTO families (id, library_id, name) VALUES (?, ?, ?)", (family_id, library_id, family_id))
    with pytest.raises(InvalidParamsError) as err:
        organizer_methods.move_families(db, {"libraryId": library_id, "familyIds": ids, "confirm": True})
    assert "at most" in err.value.reason


def test_a_file_that_cannot_be_moved_right_now_is_reported_and_the_rest_still_move(db, library, monkeypatch):
    """E.g. a font that is installed and locked on Windows: that file stays put, the person is told why, nothing breaks."""
    from core.fonts.transactions import TransactionError
    library_id, root = library
    decide(db, "Liberation Sans")
    real_move = TransactionManager.move

    def locked(self, source, target, *, context):
        if Path(source).name == SANS_BOLD:
            raise TransactionError("Move failed: the file is in use")
        return real_move(self, source, target, context=context)

    monkeypatch.setattr(TransactionManager, "move", locked)
    result = move(db, library_id, "Liberation Sans")
    assert [m["from"] for m in result["moved"]] == [str(root / "a" / SANS)]
    assert [(Path(k["from"]).name, k["reason"]) for k in result["skipped"]] == [(SANS_BOLD, "Move failed: the file is in use")]
    assert (root / "a" / SANS_BOLD).exists()                                           # still where it was
    assert db.query_one("SELECT file_path FROM fonts WHERE file_name = ?", (SANS_BOLD,))["file_path"] == str(root / "a" / SANS_BOLD)


def test_the_method_is_registered():
    assert organizer_methods.METHODS["organizer.moveFamilies"] is organizer_methods.move_families
