"""
The Organizer's browse-by-hand layout, and its promise that NOTHING is ever
deleted.

    <library>/<Language>/<Category>/[<A-Z>/]<Family>/[<Weight>/][<Format>/]<file>

meant to be easy to look through without Tyleax at all. Everything the
Organizer would otherwise discard - duplicates, name conflicts, corrupt
files - is moved to a review folder the person chooses, with a README and a
CSV manifest saying what each file is and where it came from.
"""

from __future__ import annotations

import csv
import hashlib
import logging
import shutil
import sys
import uuid
from collections import Counter
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import InvalidParamsError
from core.engine.methods import library as library_methods
from core.engine.methods import organizer as organizer_methods
from core.fonts import category as category_module
from core.fonts import organizer as organizer_module
from core.fonts import scanner
from core.fonts.transactions import TransactionManager
from core.jobs import handlers as job_handlers

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
needs_fonts = pytest.mark.skipif(
    not (LIBERATION / "LiberationSans-Regular.ttf").exists(), reason="Liberation fonts not available"
)
SANS = "LiberationSans-Regular.ttf"
SANS_BOLD = "LiberationSans-Bold.ttf"
SERIF = "LiberationSerif-Regular.ttf"
MONO = "LiberationMono-Regular.ttf"


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _put(root: Path, relative: str, source: str | None = None, *, tweak: int | None = None) -> Path:
    """Copies a Liberation font to root/relative. With no `source`, the font
    whose file name is used (so "x/LiberationSerif-Regular.ttf" really IS the
    Serif font); otherwise Sans. `tweak` changes a byte so it is a DIFFERENT
    file with the same family/style."""
    if source is None:
        source = Path(relative).name if (LIBERATION / Path(relative).name).exists() else SANS
    target = root / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    data = bytearray((LIBERATION / source).read_bytes())
    if tweak is not None:
        data[-1] = tweak % 256
    target.write_bytes(bytes(data))
    return target


def _library(db, tmp_path, name="Lib"):
    root = tmp_path / name
    root.mkdir()
    library_id = library_methods.create(db, {"name": name, "rootPath": str(root)})["library"]["id"]
    return library_id, root


def _scan(db, library_id):
    scanner.scan_library(db, library_id, logging.getLogger("test"))


def _txn(tmp_path):
    return TransactionManager(tmp_path / "txn")


def _fingerprint(*folders: Path) -> Counter:
    """Counts of every file's content, so 'nothing was deleted' is checked by
    content and not by name."""
    seen: Counter = Counter()
    for folder in folders:
        for p in folder.rglob("*"):
            if p.is_file() and p.name not in (organizer_module.REVIEW_MANIFEST, organizer_module.REVIEW_README):
                seen[hashlib.sha256(p.read_bytes()).hexdigest()] += 1
    return seen


def _rel(path: str | Path, root: Path) -> tuple[str, ...]:
    return Path(path).relative_to(root).parts


# -- The default layout -------------------------------------------------------------


@needs_fonts
def test_default_layout_is_language_category_family(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    for name in (SANS, SANS_BOLD, SERIF, MONO):
        _put(root, f"mess/{name}")
    _scan(db, library_id)

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(tmp_path / "Review")})

    targets = {Path(m["from"]).name: _rel(m["to"], root) for m in plan["proposedMoves"]}
    assert targets[SANS] == ("Latin", "Sans Serif", "Liberation Sans", SANS)
    assert targets[SANS_BOLD] == ("Latin", "Sans Serif", "Liberation Sans", SANS_BOLD)  # same family folder
    assert targets[SERIF] == ("Latin", "Serif", "Liberation Serif", SERIF)
    assert targets[MONO] == ("Latin", "Monospace", "Liberation Mono", MONO)
    assert plan["options"]["structure"] == {
        "language": True, "category": True, "alphabet": "auto", "family": True, "weight": False, "format": False,
    }


@needs_fonts
def test_weight_and_format_levels_are_optional_extras_inside_the_family_folder(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"mess/{SANS_BOLD}")
    _scan(db, library_id)

    plan = organizer_module.plan_full(
        db, library_id, {"structure": {"weight": True, "format": True}, "reviewFolder": str(tmp_path / "R")}
    )
    assert _rel(plan["proposedMoves"][0]["to"], root) == (
        "Latin", "Sans Serif", "Liberation Sans", "700 Bold", "TTF", SANS_BOLD,
    )


@needs_fonts
def test_each_level_can_be_switched_off(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"mess/{SANS}")
    _scan(db, library_id)
    flat = {"language": False, "category": False, "family": True}
    plan = organizer_module.plan_full(db, library_id, {"structure": flat, "reviewFolder": str(tmp_path / "R")})
    assert _rel(plan["proposedMoves"][0]["to"], root) == ("Liberation Sans", SANS)


# -- Names ----------------------------------------------------------------------------


@pytest.mark.parametrize("raw,expected", [
    ("Mr. Dafoe", "Mr. Dafoe"),
    ("Source Sans 3", "Source Sans 3"),
    ("Fira Sans: Cond/Bold", "Fira Sans- Cond-Bold"),
    ("  Spaced   Out  ", "Spaced Out"),
    ("Trailing dot.", "Trailing dot"),
    ("CON", "CON_"),
    ("aux", "aux_"),
    ("", "Unnamed"),
    ("وزیرمتن", "وزیرمتن"),
])
def test_folder_names_are_legal_everywhere_but_stay_readable(raw, expected):
    assert organizer_module._safe_segment(raw) == expected


def test_very_long_names_are_capped():
    assert len(organizer_module._safe_segment("A" * 300)) == 80


def test_category_folder_names_are_title_case_words():
    assert category_module.CATEGORY_FOLDER_NAMES == {
        "sans": "Sans Serif", "serif": "Serif", "monospaced": "Monospace", "script": "Script",
        "handwritten": "Handwriting", "display": "Display", "symbols": "Symbols",
    }


# -- A-Z index ------------------------------------------------------------------------


def _many_families(db, library_id, root, count):
    """`count` families in one language/category, each with one font."""
    for i in range(count):
        _put(root, f"mess/f{i}.ttf", tweak=i)
    _scan(db, library_id)
    ids = [r["id"] for r in db.query("SELECT id FROM fonts WHERE library_id = ? ORDER BY file_name", (library_id,))]
    for i, font_id in enumerate(ids):
        family_id = str(uuid.uuid4())
        name = f"{chr(65 + i % 26)}family {i:02d}"
        db.execute("INSERT INTO families (id, library_id, name) VALUES (?, ?, ?)", (family_id, library_id, name))
        db.execute("UPDATE fonts SET family_id = ? WHERE id = ?", (family_id, font_id))


@needs_fonts
def test_auto_alphabet_folders_appear_only_in_crowded_categories(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _many_families(db, library_id, root, organizer_module.ALPHABET_AUTO_THRESHOLD + 5)
    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(tmp_path / "R")})
    for move in plan["proposedMoves"]:
        parts = _rel(move["to"], root)
        assert len(parts[2]) == 1 and parts[2].isalpha(), parts  # Language / Category / <letter> / Family / file
        assert parts[3][0].upper() == parts[2]
    assert plan["summary"]["alphabetFolders"]


@needs_fonts
def test_auto_alphabet_is_skipped_for_a_small_category(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _many_families(db, library_id, root, 6)
    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(tmp_path / "R")})
    for move in plan["proposedMoves"]:
        assert len(_rel(move["to"], root)) == 4  # Language / Category / Family / file
    assert plan["summary"]["alphabetFolders"] == []


@needs_fonts
def test_alphabet_always_and_never(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _many_families(db, library_id, root, 6)
    always = organizer_module.plan_full(db, library_id, {"structure": {"alphabet": "always"}, "reviewFolder": str(tmp_path / "R")})
    assert all(len(_rel(m["to"], root)) == 5 for m in always["proposedMoves"])
    _many = organizer_module.ALPHABET_AUTO_THRESHOLD + 5
    never = organizer_module.plan_full(db, library_id, {"structure": {"alphabet": "never"}, "reviewFolder": str(tmp_path / "R")})
    assert all(len(_rel(m["to"], root)) == 4 for m in never["proposedMoves"]) and _many


# -- The review folder: nothing is ever deleted ---------------------------------------------


@needs_fonts
def test_the_review_folder_must_be_outside_the_library(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, SANS)
    _scan(db, library_id)
    for bad in (root / "Review", root, tmp_path):  # inside, equal to, and around the library
        with pytest.raises(organizer_module.ReviewFolderError):
            organizer_module.plan_full(db, library_id, {"reviewFolder": str(bad)})
    with pytest.raises(InvalidParamsError):  # the RPC reports it as a parameter problem
        organizer_methods.plan_full(db, {"libraryId": library_id, "options": {"reviewFolder": str(root / "Review")}})


@needs_fonts
def test_duplicates_go_to_the_review_folder_and_the_copy_in_place_is_kept(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"Latin/Sans Serif/Liberation Sans/{SANS}")  # already where it belongs
    _put(root, f"Downloads/{SANS}")
    _put(root, f"Downloads/{SANS[:-4]} (1).ttf")
    _scan(db, library_id)
    review = tmp_path / "Review"

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)})

    assert len(plan["duplicateMoves"]) == 2
    kept = {m["keeper"] for m in plan["duplicateMoves"]}
    assert kept == {str(root / "Latin/Sans Serif/Liberation Sans" / SANS)}  # the already-organized copy wins
    assert plan["proposedMoves"] == []  # and it does not need to move


@needs_fonts
def test_the_manifest_and_readme_explain_what_was_set_aside(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"a/{SANS}")
    _put(root, f"b/{SANS}")
    _put(root, "bad/broken.ttf", SANS)
    (root / "bad/broken.ttf").write_bytes(b"not a font")
    review = tmp_path / "Review"
    _scan(db, library_id)

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)})
    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))

    assert result["reviewFolder"] == str(review)
    assert "NOTHING here has been deleted" in (review / "README.txt").read_text(encoding="utf-8")
    raw = (review / "REVIEW_MANIFEST.csv").read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")  # BOM so Excel reads Persian/Arabic names
    rows = list(csv.reader(raw.decode("utf-8-sig").splitlines()))
    assert rows[0] == ["Moved at (UTC)", "Why", "Original location", "Now at", "Kept copy"]
    reasons = " | ".join(r[1] for r in rows[1:])
    assert "Duplicate" in reasons and "Unreadable" in reasons
    for _when, _why, original, now, _kept in rows[1:]:
        assert not Path(original).exists() and Path(now).exists()  # moved, not copied or deleted


@needs_fonts
def test_a_second_apply_appends_to_the_manifest_without_a_second_bom(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"a/{SANS}")
    _put(root, f"b/{SANS}")
    review = tmp_path / "Review"
    _scan(db, library_id)
    organizer_module.apply_plan(db, organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)}), _txn(tmp_path))
    _put(root, f"c/{SERIF}")
    _put(root, f"d/{SERIF}")
    _scan(db, library_id)
    organizer_module.apply_plan(db, organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)}), _txn(tmp_path))

    text = (review / "REVIEW_MANIFEST.csv").read_bytes()
    assert text.count(b"\xef\xbb\xbf") == 1
    assert len(list(csv.reader(text.decode("utf-8-sig").splitlines()))) == 3  # header + two duplicates


@needs_fonts
def test_a_name_conflict_goes_to_the_review_folder_instead_of_being_skipped(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"one/{SANS}")
    _put(root, f"two/{SANS}", tweak=7)  # a DIFFERENT file with the very same name and family
    review = tmp_path / "Review"
    _scan(db, library_id)

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(review), "duplicates": {"enabled": False}})

    assert len(plan["proposedMoves"]) == 1 and len(plan["conflictMoves"]) == 1 and plan["unplaced"] == []
    conflict = plan["conflictMoves"][0]
    assert _rel(conflict["to"], review) == ("Name conflicts", "Liberation Sans", SANS)
    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert result["skipped"] == [] and len(result["conflictsMoved"]) == 1


@needs_fonts
def test_without_a_review_folder_conflicts_stay_put_and_the_plan_says_so(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"one/{SANS}")
    _put(root, f"two/{SANS}", tweak=7)
    _scan(db, library_id)

    plan = organizer_module.plan_full(db, library_id, {"duplicates": {"enabled": False}})

    assert plan["conflictMoves"] == [] and len(plan["unplaced"]) == 1
    assert any(w["code"] == "reviewFolderNeeded" for w in plan["warnings"])
    before = _fingerprint(root)
    organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert _fingerprint(root) == before  # nothing lost; the unplaced file is simply still where it was


@needs_fonts
def test_unreadable_font_files_are_set_aside_but_unscanned_good_fonts_are_not(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"ok/{SANS}")
    _scan(db, library_id)
    (root / "bad").mkdir()
    (root / "bad/broken.ttf").write_bytes(b"this is not a font")
    (root / "bad/empty.otf").write_bytes(b"")
    _put(root, f"new/{SERIF}")  # a perfectly good font added AFTER the scan
    review = tmp_path / "Review"

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)})

    assert {Path(m["from"]).name for m in plan["unreadableMoves"]} == {"broken.ttf", "empty.otf"}
    assert plan["notIndexed"] == 1  # counted, NOT moved - it just hasn't been scanned yet
    assert all("LiberationSerif" not in m["from"] for m in plan["unreadableMoves"])
    assert {_rel(m["to"], review)[:2] for m in plan["unreadableMoves"]} == {("Unreadable", "bad")}  # keeps its origin folder


@needs_fonts
def test_unreadable_detection_can_be_switched_off(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"ok/{SANS}")
    _scan(db, library_id)
    (root / "broken.ttf").write_bytes(b"nope")
    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(tmp_path / "R"), "unreadable": False})
    assert plan["unreadableMoves"] == []


@needs_fonts
def test_a_full_run_deletes_nothing_updates_the_database_and_a_second_run_changes_nothing(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    for relative, source, tweak in [
        (f"Downloads/{SANS}", SANS, None), (f"old/{SANS}", SANS, None), (f"old/{SANS_BOLD}", SANS_BOLD, None),
        (f"misc/{SERIF}", SERIF, None), (f"misc/{MONO}", MONO, None), (f"clash/{SANS_BOLD}", SANS_BOLD, 9),
    ]:
        _put(root, relative, source, tweak=tweak)
    (root / "misc/notes.txt").write_text("keep me", encoding="utf-8")
    (root / "empty-folder").mkdir()
    (root / "bad.ttf").write_bytes(b"corrupt")
    review = tmp_path / "Review"
    _scan(db, library_id)
    before = _fingerprint(root)

    options = {"reviewFolder": str(review)}
    plan = organizer_module.plan_full(db, library_id, options)
    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))

    assert result["skipped"] == [] and not result["cancelled"]
    assert _fingerprint(root, review) == before                     # not one byte lost, anywhere
    # misc/ held two unrelated families (Serif + Mono), so its fonts move to
    # their categories and the folder empties of fonts; notes.txt is not
    # guessed onto either family - it moves to the review folder's
    # "Other files" (kept in a folder named after where it came from) so the
    # old folder can be tidied away instead of lingering at the root.
    assert not (root / "misc").exists()
    assert (review / "Other files/misc/notes.txt").read_text(encoding="utf-8") == "keep me"
    for row in db.query("SELECT file_path FROM fonts WHERE library_id = ?", (library_id,)):
        assert Path(row["file_path"]).exists()                      # the database still points at real files
    assert not (root / "empty-folder").exists()                     # housekeeping: only folders holding NOTHING go

    again = organizer_module.plan_full(db, library_id, options)
    assert (again["proposedMoves"], again["duplicateMoves"], again["conflictMoves"], again["unreadableMoves"]) == ([], [], [], [])
    assert again["unplaced"] == []


@needs_fonts
def test_the_review_folder_files_are_not_replanned_after_they_leave_the_library(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"a/{SANS}")
    _put(root, f"b/{SANS}")
    review = tmp_path / "Review"
    _scan(db, library_id)
    organizer_module.apply_plan(db, organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)}), _txn(tmp_path))
    again = organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)})
    assert again["totalFonts"] == 1  # the moved-aside copy is no longer part of the library


# -- Layout summary, categories cache, prepare job --------------------------------------------


@needs_fonts
def test_the_plan_describes_the_final_folder_layout(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"x/{SANS}")
    _put(root, f"x/{SANS_BOLD}")
    _put(root, f"y/{SERIF}")
    _scan(db, library_id)
    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(tmp_path / "R")})
    assert {e["path"]: e["fonts"] for e in plan["layout"]} == {
        "Latin/Sans Serif/Liberation Sans": 2, "Latin/Serif/Liberation Serif": 1,
    }
    assert plan["root"] == str(root) and plan["summary"]["families"] == 2


@needs_fonts
def test_categories_are_cached_per_family_and_recomputed_when_the_rules_change(db, tmp_path, monkeypatch):
    library_id, root = _library(db, tmp_path)
    _put(root, f"x/{SANS}")
    _scan(db, library_id)
    calls = []
    real = category_module.classify_family
    monkeypatch.setattr(category_module, "classify_family", lambda *a, **k: calls.append(a) or real(*a, **k))

    organizer_module.plan_full(db, library_id, {})
    assert len(calls) == 1
    organizer_module.plan_full(db, library_id, {})
    assert len(calls) == 1  # cached - not re-analysed on every preview
    row = db.query_one("SELECT category, category_version FROM families")
    assert (row["category"], row["category_version"]) == ("sans", category_module.CATEGORY_RULES_VERSION)

    db.execute("UPDATE families SET category_version = 1")  # an older rule set produced it
    organizer_module.plan_full(db, library_id, {})
    assert len(calls) == 2


@needs_fonts
def test_the_prepare_job_fills_the_caches_so_the_plan_is_quick(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"x/{SANS}")
    _put(root, f"x/{SERIF}")
    _scan(db, library_id)
    db.execute("UPDATE fonts SET primary_script = NULL")
    reports = []

    result = job_handlers.organizer_prepare_job(db, {"libraryId": library_id}, lambda p, t, m: reports.append(m))

    assert result == {"fonts": 2, "families": 2}
    assert db.query_one("SELECT COUNT(*) AS n FROM fonts WHERE primary_script IS NULL")["n"] == 0
    assert db.query_one("SELECT COUNT(*) AS n FROM families WHERE category IS NULL")["n"] == 0
    assert reports[-1] == "Ready"
    with pytest.raises(InvalidParamsError):
        job_handlers.organizer_prepare_job(db, {}, lambda *a: None)
    assert "organizer.prepare" in job_handlers.JOB_HANDLERS


@pytest.mark.skipif(not Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc").exists(), reason="no .ttc available")
def test_a_font_collection_file_is_planned_once_and_every_member_row_follows_it(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    source = Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc")
    (root / "mess").mkdir()
    shutil.copy2(source, root / "mess" / source.name)
    _scan(db, library_id)
    members = db.query("SELECT id FROM fonts WHERE library_id = ?", (library_id,))
    assert len(members) > 1

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(tmp_path / "R")})
    assert len(plan["proposedMoves"]) == 1 and len(plan["proposedMoves"][0]["fontIds"]) == len(members)
    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))

    assert result["skipped"] == []
    paths = {r["file_path"] for r in db.query("SELECT file_path FROM fonts WHERE library_id = ?", (library_id,))}
    assert len(paths) == 1 and Path(paths.pop()).exists()
