"""
Font Organizer safety - each test pins a real failure reproduced on a
scratch library:

  * license detection matched any file whose NAME STARTED with a license-ish
    word, so "Apache Pro - notes.txt" was moved, renamed
    "<font> license.txt" and copied beside other fonts (the real OFL.txt was
    left behind);
  * converted files were written into the *source's* format folder
    (…/ttf/Font.woff2) instead of their own (…/woff2/);
  * after a skipped move, conversions still ran from the planned
    destination - i.e. converted whatever unrelated file sat there;
  * applying a plan ran on the RPC loop, which handles one request at a
    time, so a big plan (woff2 conversion is ~1 s per font) froze the whole
    app with no progress and no way to stop. It is now a job that reports
    progress and can be cancelled between files.
"""

from __future__ import annotations

import logging
import shutil
import sys
from pathlib import Path

import pytest
from fontTools.ttLib import TTFont

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import InvalidParamsError
from core.engine.methods import library as library_methods
from core.fonts import organizer as organizer_module
from core.fonts import scanner
from core.fonts.transactions import TransactionManager
from core.jobs import handlers as job_handlers
from core.jobs.manager import JobManager

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
FONTS = ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSerif-Regular.ttf", "LiberationMono-Regular.ttf"]

pytestmark = pytest.mark.skipif(
    not all((LIBERATION / f).exists() for f in FONTS), reason="Liberation fonts not available"
)

ALL_ON = {"language": True, "category": True, "weight": True, "format": True}


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _library(db, tmp_path, extra_files: dict[str, str] | None = None):
    root = tmp_path / "Fonts"
    root.mkdir()
    for name in FONTS:
        shutil.copy2(LIBERATION / name, root / name)
    for name, text in (extra_files or {}).items():
        (root / name).write_text(text, encoding="utf-8")
    library_id = library_methods.create(db, {"name": "L", "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    return library_id, root


def _options(**overrides):
    options = {
        "structure": dict(ALL_ON),
        "duplicates": {"enabled": False},
        "licenses": True,
        "conversion": {"enabled": False},
        "cleanupEmptyDirs": True,
    }
    options.update(overrides)
    return options


def _txn(tmp_path) -> TransactionManager:
    return TransactionManager(tmp_path / "txn")


# -- License detection ----------------------------------------------------------


@pytest.mark.parametrize("name", [
    "OFL.txt", "LICENSE", "license.txt", "LICENCE.md", "OFL-1.1.txt", "OFL 1.1.txt",
    "SIL Open Font License v1.1.pdf", "Apache-2.0.txt", "MIT.txt", "MIT-LICENSE", "copying", "COPYING.txt",
    "License Agreement.txt", "licence_mit.txt",
])
def test_real_license_names_are_recognised(name):
    assert organizer_module._is_license_file(Path(name))


@pytest.mark.parametrize("name", [
    "Apache Pro - notes.txt", "Mitchell client specimen.pdf", "Mitigation checklist.txt",
    "Mitr info.txt", "OFL-FAQ.txt", "GPL cheatsheet for clients.txt", "License_Roboto_invoice.txt",
    "mit.png", "license.zip", "licence.exe", "Mitchell.docx", "notes.txt", "",
])
def test_unrelated_files_with_licenseish_names_are_not_licenses(name):
    assert not organizer_module._is_license_file(Path(name))


def test_a_personal_file_named_like_a_license_is_never_moved_or_copied(db, tmp_path):
    notes = "my private notes about the Apache Pro family"
    library_id, root = _library(
        db, tmp_path, {"Apache Pro - notes.txt": notes, "Mitchell client specimen.pdf": "pdf", "OFL.txt": "REAL LICENSE"}
    )
    # Put the fonts of ONE family in a folder with the license, so the license is theirs.
    family_dir = root / "Liberation Sans"
    family_dir.mkdir()
    for name in ("LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf"):
        shutil.move(str(root / name), str(family_dir / name))
    shutil.move(str(root / "OFL.txt"), str(family_dir / "OFL.txt"))
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    db.execute("DELETE FROM fonts WHERE file_path LIKE ?", (f"{root}/Liberation%.ttf",))  # rescan re-adds at the new path
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    plan = organizer_module.plan_full(db, library_id, _options())
    assert {Path(m["licensePath"]).name for m in plan["licenseMoves"]} == {"OFL.txt"}  # the real license, nothing else

    organizer_module.apply_plan(db, plan, _txn(tmp_path))

    assert (root / "Apache Pro - notes.txt").read_text(encoding="utf-8") == notes
    assert (root / "Mitchell client specimen.pdf").exists()
    licenses = list(root.rglob("OFL.txt"))
    assert len(licenses) == 1 and licenses[0].read_text(encoding="utf-8") == "REAL LICENSE"
    assert licenses[0].parent.name == "Liberation Sans"  # in the family folder, once, under its own name


def test_a_license_beside_unrelated_families_is_left_alone(db, tmp_path):
    library_id, root = _library(db, tmp_path, {"OFL.txt": "whose license is this?"})
    plan = organizer_module.plan_full(db, library_id, _options())
    assert plan["licenseMoves"] == []
    assert [Path(p).name for p in plan["licensesLeftInPlace"]] == ["OFL.txt"]
    organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert (root / "OFL.txt").read_text(encoding="utf-8") == "whose license is this?"


# -- Conversion output location -------------------------------------------------


def test_converted_files_go_to_their_own_format_folder(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    plan = organizer_module.plan_full(db, library_id, _options(conversion={"enabled": True, "formats": ["woff"]}))
    assert plan["conversions"]
    for conv in plan["conversions"]:
        assert Path(conv["output"]).parent.name == "WOFF"  # …/<weight>/WOFF/, not …/<weight>/TTF/

    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))

    assert result["conversionsFailed"] == []
    assert not list(root.rglob("TTF/*.woff"))  # nothing converted landed in a TTF folder
    assert len(list(root.rglob("WOFF/*.woff"))) == len(FONTS)


def test_without_a_format_folder_converted_files_stay_beside_their_source(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    structure = {**ALL_ON, "format": False}
    plan = organizer_module.plan_full(
        db, library_id, _options(structure=structure, conversion={"enabled": True, "formats": ["woff"]})
    )
    for conv in plan["conversions"]:
        assert Path(conv["output"]).parent.name != "WOFF"
    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert result["conversionsFailed"] == []
    for woff in root.rglob("*.woff"):
        assert woff.with_suffix(".ttf").exists()


def test_a_skipped_move_does_not_convert_the_file_that_blocked_it(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    plan = organizer_module.plan_full(db, library_id, _options(conversion={"enabled": True, "formats": ["woff"]}))
    sans = next(m for m in plan["proposedMoves"] if m["from"].endswith("LiberationSans-Regular.ttf"))
    # After the plan was reviewed, an unrelated (Serif) file appeared at the
    # destination, so the Sans move must be skipped.
    blocker = Path(sans["to"])
    blocker.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(LIBERATION / "LiberationSerif-Regular.ttf", blocker)

    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))

    assert any(s["to"] == sans["to"] for s in result["skipped"])
    assert Path(sans["from"]).exists()  # still where it was
    output = next(Path(c["output"]) for c in plan["conversions"] if c["source"] == sans["from"])
    assert output.exists()
    family = TTFont(str(output))["name"].getDebugName(1)
    assert family == "Liberation Sans"  # converted from the Sans file, not from the Serif blocker


# -- Cancel ---------------------------------------------------------------------


class _CancelAfter:
    """Stands in for a job's ProgressReporter: asks to stop after N reports."""

    def __init__(self, stop_after: int):
        self.calls = 0
        self.stop_after = stop_after

    def __call__(self, progress, total, message):
        self.calls += 1

    def should_cancel(self) -> bool:
        return self.calls >= self.stop_after


def test_cancelling_stops_between_files_and_leaves_everything_consistent(db, tmp_path):
    library_id, root = _library(db, tmp_path)
    plan = organizer_module.plan_full(db, library_id, _options(licenses=False))
    assert len(plan["proposedMoves"]) == len(FONTS)

    result = organizer_module.apply_plan(db, plan, _txn(tmp_path), _CancelAfter(2))

    assert result["cancelled"] is True
    assert result["moved"] == 2
    assert result["completedSteps"] == 2 and result["totalSteps"] == len(FONTS)
    # Done moves are done, un-done moves are untouched, and the DB agrees with the disk for every font.
    for row in db.query("SELECT file_path FROM fonts WHERE library_id = ?", (library_id,)):
        assert Path(row["file_path"]).exists()
    remaining = [m for m in plan["proposedMoves"] if Path(m["from"]).exists()]
    assert len(remaining) == len(FONTS) - 2


def test_an_uncancelled_apply_reports_not_cancelled(db, tmp_path):
    library_id, _ = _library(db, tmp_path)
    plan = organizer_module.plan_full(db, library_id, _options(licenses=False))
    result = organizer_module.apply_plan(db, plan, _txn(tmp_path))
    assert result["cancelled"] is False and result["completedSteps"] == result["totalSteps"]


# -- The background job -----------------------------------------------------------


def test_apply_is_registered_as_a_background_job():
    assert "organizer.apply" in job_handlers.JOB_HANDLERS


def test_the_job_applies_a_plan_and_reports_progress(db, tmp_path, monkeypatch):
    monkeypatch.setattr(job_handlers.runtime_dirs, "transactions_dir", lambda: tmp_path / "txn")
    library_id, _ = _library(db, tmp_path)
    plan = organizer_module.plan_full(db, library_id, _options(licenses=False))
    reports = []

    result = job_handlers.organizer_apply_job(
        db, {"plan": plan, "confirm": True}, lambda p, t, m: reports.append((p, t, m))
    )

    assert result["moved"] == len(FONTS)
    assert len(reports) == len(FONTS) and reports[-1][0] == reports[-1][1]


def test_the_job_refuses_to_run_without_confirmation_or_a_plan(db):
    with pytest.raises(InvalidParamsError):
        job_handlers.organizer_apply_job(db, {"plan": {"proposedMoves": []}}, lambda *a: None)
    with pytest.raises(InvalidParamsError):
        job_handlers.organizer_apply_job(db, {"confirm": True}, lambda *a: None)


def test_a_cancelled_job_keeps_what_it_got_done(db, tmp_path):
    """A cancelled job used to throw away its result, so the UI could not say
    'stopped after 412 of 2,000 files'. It now records and broadcasts it."""
    import time

    class _Log:
        def info(self, *a, **k): ...
        def warning(self, *a, **k): ...
        def error(self, *a, **k): ...

    manager = JobManager(db, _Log(), max_workers=1)
    manager.start_dispatch_loop()
    try:
        started = {}

        def handler(_db, _params, report_progress):
            started["go"] = True
            deadline = time.time() + 3
            while time.time() < deadline and not report_progress.should_cancel():
                time.sleep(0.01)
            return {"moved": 7, "cancelled": True}

        manager.register("test.partial", handler)
        job_id = manager.start("test.partial", {})
        deadline = time.time() + 3
        while not started and time.time() < deadline:
            time.sleep(0.01)
        manager.cancel(job_id)
        deadline = time.time() + 3
        row = None
        while time.time() < deadline:
            row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
            if row["status"] == "cancelled" and row["result"]:
                break
            time.sleep(0.02)
        assert row["status"] == "cancelled"
        assert '"moved": 7' in row["result"]
    finally:
        manager.shutdown()
