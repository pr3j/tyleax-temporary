"""
Stage 10 tests: Disaster Recovery (backup, restore staging, staged-
restore application, integrity checking), Performance instrumentation
(the measure() context manager, memory snapshots, and the
performance.*/recovery.* RPC methods), and the v7 -> v8 schema
migration.

Corruption is tested by genuinely corrupting a real SQLite file - create
a valid database, close it, overwrite bytes in the middle with garbage -
rather than simulating a corrupt-looking response, staying true to the
project's existing pattern of testing real scenarios (see
test_automation.py's schema-migration test for the same philosophy
applied to migrations).
"""

from __future__ import annotations

import json
import logging
import sqlite3
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core import performance as performance_module
from core import recovery as recovery_module
from core.automation.actions import ActionRunContext, _database_backup
from core.database.db import CURRENT_SCHEMA_VERSION, Database
from core.engine.errors import CoreError, InvalidParamsError, NotFoundError
from core.engine.methods import performance as performance_methods
from core.engine.methods import recovery as recovery_methods

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
SANS = LIBERATION / "LiberationSans-Regular.ttf"


def _skip_if_unavailable():
    if not SANS.exists():
        pytest.skip("Real system fonts not available in this environment")


class _CollectingLogger:
    def __init__(self):
        self.warnings: list[str] = []
        self.errors: list[str] = []
        self.infos: list[str] = []

    def warning(self, msg, *a, **k):
        self.warnings.append(msg % a if a else msg)

    def error(self, msg, *a, **k):
        self.errors.append(msg % a if a else msg)

    def info(self, msg, *a, **k):
        self.infos.append(msg % a if a else msg)


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def recovery_dirs(tmp_path):
    """Isolates core.recovery's module-level _data_dir to this test's own
    tmp_path - set_directories() unconditionally reassigns it, so simply
    calling it fresh per test is enough isolation; no explicit reset
    function is needed the way events.clear_subscribers() is."""
    data_dir = tmp_path / "appdata"
    recovery_module.set_directories(data_dir)
    return data_dir


def _corrupt_middle_bytes(path: Path) -> None:
    data = bytearray(path.read_bytes())
    mid = len(data) // 2
    for i in range(mid, min(mid + 300, len(data))):
        data[i] = 0xFF
    path.write_bytes(bytes(data))


# -- integrity ---------------------------------------------------------


def test_verify_backup_file_valid_database(db, tmp_path):
    db.execute("INSERT INTO settings (key, value) VALUES ('x', 'y')")
    copy_path = tmp_path / "copy.db"
    db.backup_to(copy_path)

    result = recovery_module.verify_backup_file(copy_path)
    assert result == {"ok": True, "issues": []}


def test_verify_backup_file_missing_file(tmp_path):
    result = recovery_module.verify_backup_file(tmp_path / "does-not-exist.db")
    assert result["ok"] is False
    assert "does not exist" in result["issues"][0]


def test_verify_backup_file_non_database_file(tmp_path):
    not_a_db = tmp_path / "notes.txt"
    not_a_db.write_text("just a text file, never a SQLite database", encoding="utf-8")

    result = recovery_module.verify_backup_file(not_a_db)
    assert result["ok"] is False
    assert result["issues"]


def test_verify_backup_file_corrupted_database(db, tmp_path):
    db.execute("INSERT INTO settings (key, value) VALUES ('x', 'y')")
    copy_path = tmp_path / "corrupt.db"
    db.backup_to(copy_path)

    _corrupt_middle_bytes(copy_path)

    # However SQLite chooses to report this particular corruption - a
    # descriptive row, or raising sqlite3.DatabaseError directly - both
    # paths must land on the same {"ok": False, ...} shape.
    result = recovery_module.verify_backup_file(copy_path)
    assert result["ok"] is False
    assert result["issues"]


def test_check_integrity_on_live_database(db):
    db.execute("INSERT INTO settings (key, value) VALUES ('x', 'y')")
    assert recovery_module.check_integrity(db) == {"ok": True, "issues": []}


# -- backups -------------------------------------------------------------


def test_create_backup_records_row_and_writes_file(db, recovery_dirs):
    db.execute("INSERT INTO settings (key, value) VALUES ('a', 'b')")

    result = recovery_module.create_backup(db, source="manual", notes="before a big cleanup")

    assert Path(result["filePath"]).exists()
    assert result["sizeBytes"] > 0
    assert len(result["checksum"]) == 64  # sha256 hex digest
    assert result["appVersion"]
    assert result["dbSchemaVersion"] == CURRENT_SCHEMA_VERSION
    assert result["source"] == "manual"
    assert result["notes"] == "before a big cleanup"

    row = db.query_one("SELECT * FROM backups WHERE id = ?", (result["id"],))
    assert row is not None
    assert row["file_path"] == result["filePath"]


def test_create_backup_rejects_unknown_source(db, recovery_dirs):
    with pytest.raises(ValueError):
        recovery_module.create_backup(db, source="not-a-real-source")


def test_list_backups_orders_newest_first_and_flags_missing_files(db, recovery_dirs):
    first = recovery_module.create_backup(db, source="manual")
    time.sleep(1.05)  # created_at has second resolution - force a real ordering difference
    second = recovery_module.create_backup(db, source="automation")

    Path(first["filePath"]).unlink()  # simulate the file having been moved/deleted externally

    backups = recovery_module.list_backups(db)
    assert [b["id"] for b in backups] == [second["id"], first["id"]]
    assert backups[0]["fileExists"] is True
    assert backups[1]["fileExists"] is False


def test_delete_backup_removes_row_and_file(db, recovery_dirs):
    created = recovery_module.create_backup(db, source="manual")
    assert Path(created["filePath"]).exists()

    recovery_module.delete_backup(db, created["id"])

    assert not Path(created["filePath"]).exists()
    assert db.query_one("SELECT * FROM backups WHERE id = ?", (created["id"],)) is None


def test_delete_backup_missing_id_raises_keyerror(db, recovery_dirs):
    with pytest.raises(KeyError):
        recovery_module.delete_backup(db, "not-a-real-id")


# -- staged restore -----------------------------------------------------


def test_stage_restore_rejects_unknown_backup(db, recovery_dirs):
    with pytest.raises(KeyError):
        recovery_module.stage_restore(db, "not-a-real-id")


def test_stage_restore_rejects_corrupted_backup(db, recovery_dirs):
    created = recovery_module.create_backup(db, source="manual")
    _corrupt_middle_bytes(Path(created["filePath"]))

    with pytest.raises(ValueError):
        recovery_module.stage_restore(db, created["id"])

    assert recovery_module.get_staged_restore() is None


def test_apply_staged_restore_returns_false_when_nothing_staged(tmp_path):
    logger = _CollectingLogger()
    applied = recovery_module.apply_staged_restore(
        tmp_path / "appdata", tmp_path / "appdata" / "tyleax.db", logger
    )
    assert applied is False


def test_apply_staged_restore_applies_backup_creates_safety_copy_and_clears_marker(tmp_path):
    data_dir = tmp_path / "appdata"
    db_path = data_dir / "tyleax.db"

    # "Session 1": write some data, back it up while it only has that.
    db1 = Database(db_path)
    recovery_module.set_directories(data_dir)
    db1.execute("INSERT INTO settings (key, value) VALUES ('era', 'one')")
    backup = recovery_module.create_backup(db1, source="manual")
    stage_result = recovery_module.stage_restore(db1, backup["id"])
    assert stage_result["staged"] is True

    # More happens before the "restart" - this is exactly what staging
    # a restore should be able to undo.
    db1.execute("UPDATE settings SET value = 'two' WHERE key = 'era'")
    db1.close()

    assert recovery_module.get_staged_restore() is not None

    # "Session 2 startup": apply_staged_restore runs before any Database
    # object exists for this run, exactly as main.py calls it.
    logger = _CollectingLogger()
    applied = recovery_module.apply_staged_restore(data_dir, db_path, logger)
    assert applied is True

    # The marker is gone, so a second "restart" wouldn't re-apply it.
    assert recovery_module.get_staged_restore() is None

    # A safety copy of the pre-restore (era=two) database was written.
    safety_backups = list((data_dir / "backups").glob("*-safety.db"))
    assert len(safety_backups) == 1

    # The live database file now reflects the restored (era=one) state.
    db2 = Database(db_path)
    try:
        row = db2.query_one("SELECT value FROM settings WHERE key = 'era'")
        assert row["value"] == "one"
    finally:
        db2.close()


def test_pre_restore_safety_copy_is_registered_once_a_database_exists(tmp_path):
    """Regression test: apply_staged_restore()'s safety copy is written
    via a raw file copy before any Database connection exists to record
    it through create_backup()'s normal path - so on its own it was
    invisible to Recovery Center's Backup History, undermining the
    "staging a restore is itself undoable" promise the safety copy
    exists to keep. register_untracked_backups(), called once a Database
    is available (as main.py now does right after opening one), must
    pick it up."""
    data_dir = tmp_path / "appdata"
    db_path = data_dir / "tyleax.db"

    db1 = Database(db_path)
    recovery_module.set_directories(data_dir)
    backup = recovery_module.create_backup(db1, source="manual")
    recovery_module.stage_restore(db1, backup["id"])
    db1.close()

    logger = _CollectingLogger()
    assert recovery_module.apply_staged_restore(data_dir, db_path, logger) is True

    db2 = Database(db_path)
    try:
        # Not yet visible - this is exactly the gap being fixed. (Also
        # untracked at this point: the original "manual" backup itself -
        # create_backup() necessarily backs up the database *before*
        # inserting that backup's own row, so the restored content, a
        # copy of that earlier state, doesn't contain it either. Healing
        # that too is a correct, welcome side effect of the same fix.)
        assert recovery_module.list_backups(db2) == []

        newly_registered = recovery_module.register_untracked_backups(db2)
        assert len(newly_registered) == 2

        backups = recovery_module.list_backups(db2)
        sources = sorted(b["source"] for b in backups)
        assert sources == ["manual", "safety"]
        for entry in backups:
            assert entry["fileExists"] is True
        safety_entry = next(b for b in backups if b["source"] == "safety")
        assert Path(safety_entry["filePath"]).name.endswith("-safety.db")

        # Idempotent - a second call on a later startup shouldn't duplicate them.
        assert recovery_module.register_untracked_backups(db2) == []
        assert len(recovery_module.list_backups(db2)) == 2
    finally:
        db2.close()


def test_get_backup_summary_reports_the_real_schema_version(db, recovery_dirs):
    """Regression test: this used to read PRAGMA user_version, a SQLite
    mechanism this codebase never once sets - the app's real schema
    version lives in the schema_meta table (see Database.schema_version).
    DisasterRecoveryPanel.tsx displays this value directly as
    "Schema v{n}", so every backup showed "Schema v0" in the UI
    regardless of its actual version."""
    backup = recovery_module.create_backup(db, source="manual")
    summary = recovery_module.get_backup_summary(Path(backup["filePath"]))
    assert summary["_schemaVersion"] == int(CURRENT_SCHEMA_VERSION)


def test_apply_staged_restore_cancels_on_missing_backup_file(tmp_path):
    data_dir = tmp_path / "appdata"
    db_path = data_dir / "tyleax.db"

    db1 = Database(db_path)
    recovery_module.set_directories(data_dir)
    backup = recovery_module.create_backup(db1, source="manual")
    recovery_module.stage_restore(db1, backup["id"])
    db1.close()

    Path(backup["filePath"]).unlink()  # the staged backup vanishes before "restart"

    logger = _CollectingLogger()
    applied = recovery_module.apply_staged_restore(data_dir, db_path, logger)

    assert applied is False
    assert recovery_module.get_staged_restore() is None  # marker still cleared, not retried forever
    assert logger.errors  # the cancellation was logged, not silent


def test_cancel_staged_restore(db, recovery_dirs):
    assert recovery_module.cancel_staged_restore() is False  # nothing staged yet

    backup = recovery_module.create_backup(db, source="manual")
    recovery_module.stage_restore(db, backup["id"])

    assert recovery_module.cancel_staged_restore() is True
    assert recovery_module.get_staged_restore() is None


# -- recovery.* RPC methods -----------------------------------------------


def test_rpc_check_integrity(db, recovery_dirs):
    assert recovery_methods.check_integrity(db, {}) == {"ok": True, "issues": []}


def test_rpc_create_backup_emits_event(db, recovery_dirs):
    result = recovery_methods.create_backup(db, {"notes": "pre-migration snapshot"})
    assert result["backup"]["notes"] == "pre-migration snapshot"

    events_logged = db.query(
        "SELECT * FROM event_log WHERE event_type = 'recovery.backupCreated'"
    )
    assert len(events_logged) == 1


def test_rpc_list_and_delete_backup(db, recovery_dirs):
    created = recovery_methods.create_backup(db, {})["backup"]

    listed = recovery_methods.list_backups(db, {})["backups"]
    assert any(b["id"] == created["id"] for b in listed)

    recovery_methods.delete_backup(db, {"id": created["id"]})
    with pytest.raises(NotFoundError):
        recovery_methods.delete_backup(db, {"id": created["id"]})


def test_rpc_delete_backup_requires_id(db, recovery_dirs):
    with pytest.raises(InvalidParamsError):
        recovery_methods.delete_backup(db, {})


def test_rpc_verify_backup_unknown_id(db, recovery_dirs):
    with pytest.raises(NotFoundError):
        recovery_methods.verify_backup(db, {"id": "nope"})


def test_rpc_stage_and_cancel_restore(db, recovery_dirs):
    created = recovery_methods.create_backup(db, {})["backup"]

    staged = recovery_methods.stage_restore(db, {"id": created["id"]})
    assert staged["staged"] is True

    status = recovery_methods.get_staged_restore(db, {})
    assert status["staged"]["backupId"] == created["id"]

    cancelled = recovery_methods.cancel_staged_restore(db, {})
    assert cancelled["cancelled"] is True


def test_rpc_stage_restore_of_corrupted_backup_is_invalid_params(db, recovery_dirs):
    created = recovery_methods.create_backup(db, {})["backup"]
    _corrupt_middle_bytes(Path(created["filePath"]))

    with pytest.raises(InvalidParamsError):
        recovery_methods.stage_restore(db, {"id": created["id"]})


# -- performance: measure() and snapshots -------------------------------


def test_measure_records_duration_and_meta_on_success(db):
    with performance_module.measure(db, "search", "Test Search") as m:
        time.sleep(0.01)
        m["meta"] = {"resultCount": 3}

    row = db.query_one(
        "SELECT * FROM performance_metrics WHERE category = 'search' ORDER BY created_at DESC"
    )
    assert row["label"] == "Test Search"
    assert row["duration_ms"] >= 10
    assert json.loads(row["meta"]) == {"resultCount": 3}


def test_measure_records_duration_even_when_block_raises(db):
    with pytest.raises(ValueError):
        with performance_module.measure(db, "scan", "Failing Scan"):
            raise ValueError("boom")

    row = db.query_one(
        "SELECT * FROM performance_metrics WHERE category = 'scan' ORDER BY created_at DESC"
    )
    assert row is not None
    assert row["label"] == "Failing Scan"
    assert row["duration_ms"] is not None


def test_measure_rejects_unknown_category(db):
    with pytest.raises(ValueError):
        with performance_module.measure(db, "not-a-real-category"):
            pass


def test_snapshot_memory_records_a_memory_row(db):
    result = performance_module.snapshot_memory(db, label="manual check")
    row = db.query_one("SELECT * FROM performance_metrics WHERE id = ?", (result["id"],))
    assert row["category"] == "memory"
    assert row["duration_ms"] is None


# -- performance: aggregation and RPC methods -----------------------------


def test_get_summary_averages_scan_and_search_durations(db):
    with performance_module.measure(db, "scan"):
        time.sleep(0.01)
    with performance_module.measure(db, "scan"):
        time.sleep(0.02)
    with performance_module.measure(db, "search"):
        time.sleep(0.01)

    summary = performance_module.get_summary(db)
    assert summary["avgScanMs"] > 0
    assert summary["avgSearchMs"] > 0
    # currentMemoryMb is None only if psutil truly isn't installed -
    # requirements.txt pins it, so on a properly set up environment this
    # should be a real number; either is an acceptable shape here.
    assert "currentMemoryMb" in summary


def test_get_summary_with_no_metrics_yet(db):
    summary = performance_module.get_summary(db)
    assert summary["avgScanMs"] is None
    assert summary["avgSearchMs"] is None


def test_get_history_orders_newest_first_and_filters_by_category(db):
    with performance_module.measure(db, "scan", "first"):
        pass
    time.sleep(1.05)
    with performance_module.measure(db, "search", "second"):
        pass

    history = performance_module.get_history(db)
    assert [h["label"] for h in history] == ["second", "first"]

    scan_only = performance_module.get_history(db, category="scan")
    assert [h["label"] for h in scan_only] == ["first"]


def test_rpc_performance_methods(db):
    performance_methods.capture_snapshot(db, {"label": "from RPC"})
    with performance_module.measure(db, "search"):
        pass

    summary = performance_methods.get_summary(db, {})
    assert "avgSearchMs" in summary

    history = performance_methods.get_history(db, {"limit": 10})["history"]
    assert len(history) >= 2

    with pytest.raises(InvalidParamsError):
        performance_methods.get_history(db, {"category": "not-a-real-category"})


# -- automation integration -----------------------------------------------


def test_database_backup_action_registers_in_backups_table(db, recovery_dirs):
    ctx = ActionRunContext(db=db, job_manager=None, workflow_run_id="wf-run-1", trigger_depth=0)

    result = _database_backup(ctx, {"notes": "scheduled nightly backup"})

    assert Path(result["backupPath"]).exists()
    row = db.query_one("SELECT * FROM backups WHERE id = ?", (result["backupId"],))
    assert row["source"] == "automation"
    assert row["notes"] == "scheduled nightly backup"


# -- real scan integration (Liberation fonts) -----------------------------


def test_real_library_scan_records_a_scan_metric(db, tmp_path):
    _skip_if_unavailable()
    import shutil as shutil_module

    from core.fonts import scanner

    lib_root = tmp_path / "lib_perf"
    lib_root.mkdir()
    shutil_module.copy(SANS, lib_root / "LiberationSans-Regular.ttf")

    library_id = Database.new_id()
    db.execute(
        "INSERT INTO libraries (id, name, root_path) VALUES (?, ?, ?)",
        (library_id, "Perf Test Library", str(lib_root)),
    )

    with performance_module.measure(db, "scan", "Library Scan") as m:
        result = scanner.scan_library(db, library_id, logging.getLogger("test"), lambda *a: None)
        m["meta"] = {"filesFound": result["filesFound"], "indexed": result["indexed"]}

    assert result["indexed"] == 1
    row = db.query_one(
        "SELECT * FROM performance_metrics WHERE category = 'scan' ORDER BY created_at DESC"
    )
    assert json.loads(row["meta"]) == {"filesFound": 1, "indexed": 1}


# -- schema migration ------------------------------------------------------


def test_pre_stage10_database_migrates_to_v8_and_gains_new_tables(tmp_path):
    """A v7 database (Stage 9's shape, no backups/performance_metrics
    tables) should gain both via schema.sql's CREATE TABLE IF NOT EXISTS
    on next open - purely additive, exactly like v5 and v7 before it, so
    there's no _migrate() step to test here, only that the version moves
    and the tables exist afterward."""
    db_path = tmp_path / "old.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO schema_meta VALUES ('schema_version', '7');
        """
    )
    conn.commit()
    conn.close()

    database = Database(db_path)
    try:
        assert database.schema_version() == CURRENT_SCHEMA_VERSION
        assert database.query_one("SELECT * FROM backups") is None  # exists, just empty
        assert database.query_one("SELECT * FROM performance_metrics") is None

        # And both are actually usable, not just present.
        recovery_module.set_directories(tmp_path / "appdata2")
        recovery_module.create_backup(database, source="manual")
        assert len(recovery_module.list_backups(database)) == 1
    finally:
        database.close()
