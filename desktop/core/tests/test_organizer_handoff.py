"""
The Organizer's two "finish the job" features, both added after the first
real-library run (180 000 fonts) went wrong:

1. Leftovers. Real folders hold documentation, Glyphs sources, Type 1 mates,
   OS droppings and download junk beside their fonts. The plan used to move
   only fonts, so every such folder stayed behind as a husk - the library
   looked like a mess even after "organizing". Now sidecar files travel with
   their single family, OS junk goes to the review folder's "System files",
   and files whose folder empties of fonts go to "Other files" (nothing is
   ever deleted).

2. The plan handoff. The full plan is written to disk and `organizer.planFull`
   replies with a compact preview (capped lists + full counts + `planId`);
   `organizer.apply` loads the plan by id. The first run crashed the engine
   because the whole tens-of-megabytes plan was written to the stdout pipe in
   one go (OSError 22); the apply result is compacted for the same reason.
"""

from __future__ import annotations

import json
import logging
import re
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import runtime_dirs
from core.engine.errors import InvalidParamsError
from core.engine.methods import library as library_methods
from core.engine.methods import organizer as organizer_methods
from core.fonts import organizer as organizer_module
from core.fonts import scanner
from core.fonts.transactions import TransactionManager
from core.jobs import handlers as job_handlers

_FONT_DIR_CANDIDATES = [
    Path("/usr/share/fonts/truetype/liberation"),
    Path("/usr/share/fonts/truetype/liberation2"),
    Path("/usr/share/fonts/liberation"),
    Path("/usr/share/fonts/liberation-fonts"),
    Path("/usr/share/fonts/TTF"),
    Path("/Library/Fonts"),
    Path("C:/Windows/Fonts"),
]


def _find_font_dir() -> Path | None:
    for candidate in _FONT_DIR_CANDIDATES:
        if (candidate / "LiberationSans-Regular.ttf").exists():
            return candidate
    return None


REAL_FONTS_DIR = _find_font_dir()
needs_fonts = pytest.mark.skipif(REAL_FONTS_DIR is None, reason="Liberation fonts not available")
SANS = "LiberationSans-Regular.ttf"
SERIF = "LiberationSerif-Regular.ttf"
MONO = "LiberationMono-Regular.ttf"


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _put(root: Path, relative: str) -> Path:
    target = root / relative
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(REAL_FONTS_DIR / Path(relative).name, target)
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


def _rel(path: str | Path, root: Path) -> tuple[str, ...]:
    return Path(path).relative_to(root).parts


# -- Leftovers ------------------------------------------------------------------


@needs_fonts
def test_sidecar_files_travel_with_their_single_family_and_the_folder_dissolves(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"pack/{SANS}")
    (root / "pack/README.md").write_text("docs", encoding="utf-8")
    (root / "pack/METADATA.pb").write_text("meta", encoding="utf-8")
    review = tmp_path / "Review"
    _scan(db, library_id)

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)})

    sidecars = {Path(m["from"]).name: m["to"] for m in plan["sidecarMoves"]}
    assert set(sidecars) == {"README.md", "METADATA.pb"}
    for target in sidecars.values():
        assert Path(target).parent.name == "Liberation Sans"  # beside the fonts, not left behind
    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert result["skipped"] == []
    assert not (root / "pack").exists()  # emptied of everything the plan owns, tidied away
    for target in sidecars.values():
        assert Path(target).is_file()


@needs_fonts
def test_os_junk_goes_to_the_review_folder_and_loose_files_follow_their_emptying_folder(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"pack/{SANS}")
    (root / ".DS_Store").write_bytes(b"junk")
    (root / "pack/Thumbs.db").write_bytes(b"junk")
    (root / "root-note.txt").write_text("root note", encoding="utf-8")
    review = tmp_path / "Review"
    _scan(db, library_id)

    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(review)})

    assert {Path(m["to"]).name for m in plan["systemFileMoves"]} == {".DS_Store", "Thumbs.db"}
    assert all(_rel(m["to"], review)[0] == "System files" for m in plan["systemFileMoves"])
    assert {Path(m["from"]).name for m in plan["otherFileMoves"]} == {"root-note.txt"}
    assert all(_rel(m["to"], review)[0] == "Other files" for m in plan["otherFileMoves"])

    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert result["skipped"] == []
    assert len(result["systemFilesMoved"]) == 2
    assert len(result["otherFilesMoved"]) == 1
    assert not (root / ".DS_Store").exists() and not (root / "root-note.txt").exists()
    target = Path(plan["otherFileMoves"][0]["to"])
    assert target.read_text(encoding="utf-8") == "root note"


@needs_fonts
def test_mixed_folder_files_wait_for_the_fonts_to_leave_then_move_to_other_files(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"mixed/{SANS}")
    _put(root, f"mixed/{SERIF}")
    (root / "mixed/info.txt").write_text("info", encoding="utf-8")
    review = tmp_path / "Review"
    _scan(db, library_id)

    options = {"reviewFolder": str(review)}
    plan = organizer_module.plan_full(db, library_id, options)
    assert len(plan["proposedMoves"]) == 2
    [other] = plan["otherFileMoves"]
    assert Path(other["from"]).name == "info.txt"
    assert _rel(other["to"], review)[:2] == ("Other files", "mixed")

    organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert not (root / "mixed").exists()
    assert (review / "Other files/mixed/info.txt").read_text(encoding="utf-8") == "info"

    again = organizer_module.plan_full(db, library_id, options)
    assert (again["sidecarMoves"], again["systemFileMoves"], again["otherFileMoves"]) == ([], [], [])


@needs_fonts
def test_files_beside_a_font_that_stays_are_left_alone(db, tmp_path):
    """A folder that keeps fonts does not lose its files: notes beside a
    family that is already in its place must not be orphaned anywhere."""
    library_id, root = _library(db, tmp_path)
    _put(root, f"old/{MONO}")
    review = tmp_path / "Review"
    options = {"reviewFolder": str(review)}
    _scan(db, library_id)
    organizer_module.apply_plan(db, organizer_module.plan_full(db, library_id, options), _txn(tmp_path))

    row = db.query_one("SELECT file_path FROM fonts WHERE library_id = ?", (library_id,))
    mono_dir = Path(row["file_path"]).parent
    (mono_dir / "notes.txt").write_text("keep me", encoding="utf-8")

    plan = organizer_module.plan_full(db, library_id, options)
    assert plan["sidecarMoves"] == []
    assert plan["otherFileMoves"] == []
    organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert (mono_dir / "notes.txt").read_text(encoding="utf-8") == "keep me"


@needs_fonts
def test_leftover_handling_can_be_switched_off_for_scoped_moves(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"pack/{SANS}")
    (root / "pack/README.md").write_text("docs", encoding="utf-8")
    (root / ".DS_Store").write_bytes(b"junk")
    _scan(db, library_id)

    plan = organizer_module.plan_full(
        db, library_id, {"reviewFolder": str(tmp_path / "R"), "leftovers": False}
    )
    assert (plan["sidecarMoves"], plan["systemFileMoves"], plan["otherFileMoves"]) == ([], [], [])
    assert plan["proposedMoves"]  # the actual structure moves still happen


# -- The plan handoff -----------------------------------------------------------


def test_plan_preview_and_result_compaction_cap_giant_lists():
    plan = {
        "proposedMoves": [{"from": f"a{i}", "to": f"b{i}"} for i in range(500)],
        "duplicateMoves": [],
        "emptyDirs": ["x"],
    }
    preview = organizer_module.plan_preview(plan, "abc")
    assert len(preview["proposedMoves"]) == organizer_module.PLAN_PREVIEW_CAPS["proposedMoves"]
    assert preview["totals"]["proposedMoves"] == 500
    assert preview["totals"]["emptyDirs"] == 1
    assert preview["planId"] == "abc"
    assert len(plan["proposedMoves"]) == 500  # the caller's plan is not mutated

    result = {"moved": 5, "skipped": [{"reason": "exists"}] * 300, "conversionsFailed": []}
    compact = organizer_module.compact_apply_result(result)
    assert compact["moved"] == 5
    assert len(compact["skipped"]) == 100
    assert compact["totals"]["skipped"] == 300
    assert compact["totals"]["conversionsFailed"] == 0


@needs_fonts
def test_planfull_rpc_hands_off_by_id_and_apply_consumes_the_plan_file(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    _put(root, f"mess/{SANS}")
    review = tmp_path / "Review"
    _scan(db, library_id)

    preview = organizer_methods.plan_full(
        db, {"libraryId": library_id, "options": {"reviewFolder": str(review)}}
    )

    plan_id = preview["planId"]
    assert re.fullmatch(r"[0-9a-f]{32}", plan_id)
    stored = runtime_dirs.plans_dir() / f"{plan_id}.json"
    assert stored.is_file()
    on_disk = json.loads(stored.read_text(encoding="utf-8"))
    assert len(on_disk["proposedMoves"]) == 1  # the full plan, not the sample
    assert preview["proposedMoves"][0]["from"] == on_disk["proposedMoves"][0]["from"]
    assert preview["totals"]["proposedMoves"] == 1

    result = job_handlers.organizer_apply_job(db, {"planId": plan_id, "confirm": True}, lambda i, n, m: None)

    assert result["moved"] == 1
    assert result["totals"]["movedFiles"] == 1
    assert not stored.exists()  # the reviewed plan is consumed, not a stale retry target
    row = db.query_one("SELECT file_path FROM fonts WHERE library_id = ?", (library_id,))
    assert Path(row["file_path"]).is_file()


def test_apply_rejects_bad_or_expired_plan_ids(db):
    with pytest.raises(InvalidParamsError):
        job_handlers._load_reviewed_plan({})
    with pytest.raises(InvalidParamsError):
        job_handlers._load_reviewed_plan({"planId": "../../evil"})
    with pytest.raises(InvalidParamsError):
        job_handlers._load_reviewed_plan({"planId": "0" * 32})  # not on disk any more
