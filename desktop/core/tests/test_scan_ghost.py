"""Ghost-library hardening: a scan started for a deleted (or never existing)
library must fail with a plain message, never a raw FOREIGN KEY error - and
a broken event pipe must never turn a committed write into a reported
failure (which leaves ghost rows in the UI that every later call fails on).
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError
from core.engine.methods import library as library_methods
from core.fonts import scanner as scanner_module
from core.jobs import handlers as job_handlers


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _noop_progress(_p, _t, _m):
    pass


def test_scan_job_refuses_an_unknown_library_id(db: Database):
    with pytest.raises(InvalidParamsError) as exc:
        job_handlers.scan_library_job(
            db, {"libraryId": "no-such-library"}, _noop_progress
        )
    assert "does not exist" in exc.value.reason


def test_scan_library_reports_a_missing_library_plainly(db: Database, tmp_path):
    lib = library_methods.create(
        db, {"name": "L", "rootPath": str(tmp_path)}
    )["library"]
    db.execute("DELETE FROM libraries WHERE id = ?", (lib["id"],))
    with pytest.raises(ValueError) as exc:
        scanner_module.scan_library(
            db, lib["id"], __import__("logging").getLogger("test")
        )
    assert "not found" in str(exc.value).lower()
    assert "FOREIGN KEY" not in str(exc.value)


def test_family_insert_after_a_mid_scan_delete_says_so(db: Database, tmp_path):
    lib = library_methods.create(
        db, {"name": "L", "rootPath": str(tmp_path)}
    )["library"]
    # The library row vanishes between the scan's first lookup and the
    # family insert (deleted from another thread while scanning).
    db.execute("DELETE FROM libraries WHERE id = ?", (lib["id"],))
    with pytest.raises(scanner_module.LibraryGoneError) as exc:
        scanner_module._find_or_create_family(db, lib["id"], "Some Family", None)
    assert "deleted" in str(exc.value)


def test_broken_event_pipe_does_not_fail_the_call(db: Database, monkeypatch):
    def _dead_pipe(_event_type, _data):
        raise OSError(22, "Invalid argument")

    monkeypatch.setattr(events, "_broadcaster", _dead_pipe)
    try:
        # Must not raise: the event_log row commits regardless.
        events.emit(db, "library.deleted", {"id": "x"})
    finally:
        events.set_broadcaster(None)
    row = db.query_one(
        "SELECT event_type FROM event_log WHERE event_type = ?", ("library.deleted",)
    )
    assert row is not None
