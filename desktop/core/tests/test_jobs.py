"""Stage 2 tests: the background job engine, and the jobs.*/events.* RPC
methods that expose it. Uses a short poll-with-timeout to observe results
from the manager's background thread rather than sleeping a fixed amount,
since job duration is not guaranteed."""

from __future__ import annotations

import json
import sys
import threading
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import events
from core.engine.errors import CoreError
from core.engine.methods import activity, jobs as jobs_methods, library as library_methods
from core.jobs.handlers import verify_libraries
from core.jobs.manager import JobManager, JobStateError, JobTypeNotFoundError


class _CollectingLogger:
    def info(self, *a, **k):
        pass

    def warning(self, *a, **k):
        pass

    def error(self, *a, **k):
        pass


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def manager(db) -> JobManager:
    m = JobManager(db, _CollectingLogger(), max_workers=2)
    m.start_dispatch_loop()
    yield m
    m.shutdown()


@pytest.fixture
def manual_manager(db) -> JobManager:
    """A single-worker manager whose dispatch loop is NOT started -
    Stage 8's priority/dependency tests call .tick() themselves so
    dispatch order is fully deterministic instead of racing a 0.5s
    background thread."""
    m = JobManager(db, _CollectingLogger(), max_workers=1)
    yield m
    m.shutdown()


def _wait_for_status(db: Database, job_id: str, target_statuses, timeout: float = 3.0):
    deadline = time.time() + timeout
    while time.time() < deadline:
        row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
        if row and row["status"] in target_statuses:
            return row
        time.sleep(0.02)
    raise TimeoutError(f"Job {job_id} did not reach {target_statuses} within {timeout}s")


# -- JobManager --------------------------------------------------------------


def test_job_manager_runs_registered_handler_to_completion(db, manager):
    def handler(_db, _params, report_progress):
        report_progress(1, 2, "halfway")
        report_progress(2, 2, "done")
        return {"answer": 42}

    manager.register("test.echo", handler)
    job_id = manager.start("test.echo", {})

    row = _wait_for_status(db, job_id, {"complete", "failed"})
    assert row["status"] == "complete"
    assert row["progress"] == 100  # normalized to 100 on completion, not the handler's own scale


def _progress_events(db):
    """Every job.progress event recorded so far, oldest first, as {"payload": {...}}."""
    rows = db.query("SELECT payload FROM event_log WHERE event_type = 'job.progress' ORDER BY rowid")
    return [{"payload": json.loads(r["payload"])} for r in rows]


def test_progress_reports_are_throttled_but_the_first_and_last_always_get_through(db, manual_manager):
    """A handler can report once per item (once per font while measuring: tens of thousands of times). Each report is a
    database write plus an event the UI answers with a request, so a flood must be thinned - without ever losing the
    first report or the final one."""
    from core.jobs.manager import ProgressReporter

    reporter = ProgressReporter(manual_manager, "job-1", "test.flood")
    manual_manager.db.execute(
        "INSERT INTO jobs (id, job_type, status, params) VALUES (?, ?, ?, ?)", ("job-1", "test.flood", "running", "{}")
    )
    total = 5000
    for i in range(1, total + 1):
        reporter(i, total, f"item {i}")

    emitted = _progress_events(manual_manager.db)
    assert 2 <= len(emitted) <= 60, f"{len(emitted)} progress events for {total} reports"
    payloads = [e["payload"] for e in emitted]
    assert payloads[-1]["progress"] == total                       # the final report was not swallowed
    assert any(p["progress"] == 1 for p in payloads) or payloads[0]["progress"] == 1   # nor the first
    row = manual_manager.db.query_one("SELECT progress, total FROM jobs WHERE id = ?", ("job-1",))
    assert (row["progress"], row["total"]) == (total, total)        # and the stored progress matches the last report


def test_progress_after_a_pause_in_reporting_is_not_throttled_away(db, manual_manager, monkeypatch):
    from core.jobs import manager as manager_module
    from core.jobs.manager import ProgressReporter

    clock = {"now": 1000.0}
    monkeypatch.setattr(manager_module.time, "monotonic", lambda: clock["now"])
    manual_manager.db.execute(
        "INSERT INTO jobs (id, job_type, status, params) VALUES (?, ?, ?, ?)", ("job-2", "test.slow", "running", "{}")
    )
    reporter = ProgressReporter(manual_manager, "job-2", "test.slow")
    reporter(1, 10, "first")
    reporter(2, 10, "too soon")                                     # same instant → thinned out
    clock["now"] += 5.0
    reporter(3, 10, "after a pause")                                # a slow job's every report is shown
    messages = [e["payload"]["message"] for e in _progress_events(manual_manager.db)]
    assert messages == ["first", "after a pause"]


def test_job_manager_records_failure_without_crashing(db, manager):
    def handler(_db, _params, _report_progress):
        raise ValueError("synthetic failure")

    manager.register("test.boom", handler)
    job_id = manager.start("test.boom", {})

    row = _wait_for_status(db, job_id, {"complete", "failed"})
    assert row["status"] == "failed"
    assert "synthetic failure" in row["message"]


def test_job_manager_unknown_type_raises(manager):
    with pytest.raises(JobTypeNotFoundError):
        manager.start("does.not.exist", {})


def test_job_manager_emits_lifecycle_events(db, manager):
    manager.register("test.quick", lambda _db, _p, _report: {"ok": True})
    job_id = manager.start("test.quick", {})
    _wait_for_status(db, job_id, {"complete", "failed"})

    recent = events.recent(db, limit=20)
    types = [e["type"] for e in recent]
    assert "job.queued" in types
    assert "job.started" in types
    assert "job.completed" in types


def test_job_result_is_persisted_on_completion(db, manager):
    manager.register("test.withresult", lambda *_: {"answer": 42})
    job_id = manager.start("test.withresult", {})
    row = _wait_for_status(db, job_id, {"complete"})
    assert json.loads(row["result"]) == {"answer": 42}


# -- Stage 8: priority, dependencies, pause/resume/cancel/retry ---------------


def test_priority_dispatches_higher_priority_job_first(db, manual_manager):
    order = []

    def handler(_db, params, _report):
        order.append(params["label"])
        return {}

    manual_manager.register("test.order", handler)
    manual_manager.start("test.order", {"label": "low"}, priority=0)
    high_id = manual_manager.start("test.order", {"label": "high"}, priority=10)

    manual_manager.tick()  # one worker slot - the higher-priority job should win it
    _wait_for_status(db, high_id, {"complete", "failed"})
    assert order == ["high"]

    manual_manager.tick()
    assert _wait_for_status(db, high_id, {"complete"})  # sanity: still complete
    deadline = time.time() + 2
    while time.time() < deadline and len(order) < 2:
        time.sleep(0.02)
    assert order == ["high", "low"]


def test_dependency_blocks_dispatch_even_over_higher_priority(db, manual_manager):
    order = []

    def handler(_db, params, _report):
        order.append(params["label"])
        return {}

    manual_manager.register("test.dep", handler)
    first_id = manual_manager.start("test.dep", {"label": "first"})
    second_id = manual_manager.start(
        "test.dep", {"label": "second"}, depends_on=[first_id], priority=100
    )

    manual_manager.tick()
    # "second" has far higher priority but depends on "first", which
    # hasn't run yet - if dependency-checking weren't real, "second"
    # would dispatch here instead.
    _wait_for_status(db, first_id, {"complete", "failed"})
    assert order == ["first"]

    manual_manager.tick()
    _wait_for_status(db, second_id, {"complete", "failed"})
    assert order == ["first", "second"]


def test_cancel_queued_job_is_immediate_and_prevents_dispatch(db, manual_manager):
    manual_manager.register("test.neverruns", lambda *_: {"ran": True})
    job_id = manual_manager.start("test.neverruns", {})

    manual_manager.cancel(job_id)
    row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    assert row["status"] == "cancelled"

    dispatched = manual_manager.tick()
    assert dispatched == 0
    row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    assert row["status"] == "cancelled"  # never flipped to running


def test_cancel_running_job_is_cooperative(db, manager):
    started = threading.Event()
    finished = threading.Event()

    def handler(_db, _params, report_progress):
        started.set()
        for _ in range(100):
            if report_progress.should_cancel():
                break
            time.sleep(0.02)
        finished.set()
        return {}

    manager.register("test.cooperative", handler)
    job_id = manager.start("test.cooperative", {})
    assert started.wait(timeout=2), "handler never started"

    manager.cancel(job_id)
    assert finished.wait(timeout=2), "handler never noticed the cancel request"

    row = _wait_for_status(db, job_id, {"cancelled", "complete", "failed"})
    assert row["status"] == "cancelled"


def test_cancel_already_terminal_job_raises(db, manager):
    manager.register("test.instant", lambda *_: {})
    job_id = manager.start("test.instant", {})
    _wait_for_status(db, job_id, {"complete", "failed"})

    with pytest.raises(JobStateError):
        manager.cancel(job_id)


def test_pause_only_applies_to_queued_jobs(db, manual_manager):
    manual_manager.register("test.pauseable", lambda *_: {})
    job_id = manual_manager.start("test.pauseable", {})

    manual_manager.pause(job_id)
    assert manual_manager.tick() == 0  # a free slot exists, but the job is paused

    manual_manager.resume(job_id)
    assert manual_manager.tick() == 1
    _wait_for_status(db, job_id, {"complete", "failed"})


def test_pause_running_job_raises(db, manager):
    started = threading.Event()
    release = threading.Event()

    def handler(_db, _params, _report):
        started.set()
        release.wait(timeout=2)
        return {}

    manager.register("test.slow", handler)
    job_id = manager.start("test.slow", {})
    assert started.wait(timeout=2)

    with pytest.raises(JobStateError):
        manager.pause(job_id)

    release.set()
    _wait_for_status(db, job_id, {"complete", "failed"})


def test_retry_resubmits_with_same_params_and_preserves_history(db, manager):
    attempts = []

    def handler(_db, params, _report):
        attempts.append(params)
        raise ValueError("still broken")

    manager.register("test.retry", handler)
    job_id = manager.start("test.retry", {"x": 1})
    _wait_for_status(db, job_id, {"failed"})

    new_id = manager.retry(job_id)
    assert new_id != job_id
    _wait_for_status(db, new_id, {"failed"})

    assert len(attempts) == 2
    assert attempts[0] == attempts[1] == {"x": 1}

    original = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    assert original["status"] == "failed"  # untouched - retry is a new row, not a mutation


# -- library.verify handler ---------------------------------------------------


def test_verify_libraries_flags_missing_paths(db, tmp_path):
    existing_dir = tmp_path / "exists"
    existing_dir.mkdir()

    library_methods.create(db, {"name": "Real", "rootPath": str(existing_dir)})
    library_methods.create(db, {"name": "Gone", "rootPath": str(tmp_path / "does-not-exist")})

    progress_calls = []
    result = verify_libraries(db, {}, lambda p, t, m: progress_calls.append((p, t, m)))

    assert result["checked"] == 2
    assert len(result["missing"]) == 1
    assert result["missing"][0]["name"] == "Gone"
    assert len(progress_calls) == 2


def test_verify_libraries_handles_empty_library_list(db):
    result = verify_libraries(db, {}, lambda p, t, m: None)
    assert result == {"checked": 0, "missing": []}


# -- RPC layer ----------------------------------------------------------------


def test_jobs_rpc_start_requires_job_type(db):
    with pytest.raises(CoreError):
        jobs_methods.start(db, {})


def test_jobs_rpc_start_and_list(db, manager):
    jobs_methods.set_manager(manager)
    manager.register("test.rpc", lambda _db, _p, _report: {"done": True})

    started = jobs_methods.start(db, {"jobType": "test.rpc"})
    _wait_for_status(db, started["id"], {"complete", "failed"})

    listed = jobs_methods.list_(db, {})
    assert any(j["id"] == started["id"] and j["status"] == "complete" for j in listed["jobs"])


def test_jobs_rpc_lifecycle_controls(db, manager):
    jobs_methods.set_manager(manager)
    manager.register("test.rpc_lifecycle", lambda *_: {})

    started = jobs_methods.start(db, {"jobType": "test.rpc_lifecycle", "priority": 5})
    fetched_before = jobs_methods.get(db, {"id": started["id"]})
    assert fetched_before["priority"] == 5
    assert fetched_before["isPaused"] is False

    _wait_for_status(db, started["id"], {"complete", "failed"})
    with pytest.raises(CoreError):
        jobs_methods.cancel(db, {"id": started["id"]})  # already terminal


def test_events_recent_rpc_reflects_emitted_events(db):
    events.emit(db, "test.something_happened", {"detail": "x"})
    result = activity.recent(db, {"limit": 10})
    assert any(e["type"] == "test.something_happened" for e in result["events"])
