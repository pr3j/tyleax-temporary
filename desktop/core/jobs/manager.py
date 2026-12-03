"""
Tyleax Core - Background Job Engine (Stage 2, extended in Stage 8)

Jobs run on a small thread pool so a slow operation never blocks the RPC
dispatch loop, which handles one request at a time on the main thread.
`jobs.start` only ever does a DB insert - dispatch onto the executor
happens on the next tick of the dispatch loop below, not immediately.

Stage 8 (Automation) needed a real queue with priority and dependencies
(Part 12: "Queue, Priority, ... Dependencies"), plus cancel and retry,
none of which the Stage 2 version had. Three real, deliberate scope
decisions, in case a future stage needs to know why the code looks like
this - the full accounting is in documentation/architecture.md:

  1. `is_paused` is a plain column, not a new `status` value. Pausing a
     *queued* job (skip it until resumed) is safe and simple; there is
     no safe way to pause a *running* Python thread mid-handler with this
     architecture, so pause only ever applies pre-dispatch. Modeling it
     as a modifier rather than a status avoided a CHECK-constraint
     rebuild for something that only ever touches the queued case.

  2. Cancel is cooperative for running jobs. A queued or paused job can
     be cancelled outright (nothing is running yet). A *running* job is
     marked cancel-requested; only handlers that check
     `report_progress.should_cancel()` will actually stop early. None of
     Stage 2-7's existing handlers (scan_library, compute_measurements,
     rescan_library - see handlers.py) check it, so cancelling one of
     those today marks the row 'cancelled' only once the thread notices
     on its own (it won't, since they don't check) - in practice those
     finish normally and the cancel request is silently moot. That's a
     real, visible limitation, not a promise the UI should make look
     instant. New Stage 8+ handlers (automation.runWorkflow) do check it.

  3. Dependencies are evaluated at dispatch time, not enforced as a
     database constraint - `depends_on` is a JSON list of job ids that
     must all be `complete` before this one is eligible to run. A
     dependency that failed or was cancelled leaves its dependents
     queued forever rather than silently skipping them; Job Monitor
     should surface that plainly rather than the engine guessing what
     the user wanted.

Progress and completion are still reported two ways: written to the
`jobs` row (so `jobs.list` reflects current state even for a client that
just connected) and emitted as events (`job.queued`, `job.started`,
`job.progress`, `job.completed`, `job.failed`, `job.cancelled`) so a
connected frontend sees them live.
"""

from __future__ import annotations

import json
import logging
import threading
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from typing import Any, Callable

from core.database.db import Database
from core.engine import events
from core.engine.errors import CoreError

DISPATCH_INTERVAL_SECONDS = 0.5


class JobTypeNotFoundError(CoreError):
    code = "job_type_not_found"

    def __init__(self, job_type: str):
        super().__init__(
            f'Unknown job type "{job_type}".',
            reason="No handler is registered for this job type.",
            suggestion="This usually means the frontend and core versions are out of sync. Restart Tyleax.",
            retryable=False,
            details={"jobType": job_type},
        )


class JobStateError(CoreError):
    code = "job_state_error"

    def __init__(self, job_id: str, action: str, current_status: str):
        super().__init__(
            f"Can't {action} this job right now.",
            reason=f'It is currently "{current_status}".',
            suggestion="Refresh Job Monitor - its state may have just changed.",
            retryable=True,
            details={"id": job_id, "status": current_status},
        )


class ProgressReporter:
    """Passed to every job handler. Callable the way Stage 2-7 handlers
    already use it (`report_progress(50, 100, "Halfway")`), plus a new
    `should_cancel()` a handler can opt into checking - see the module
    docstring on why cancellation is cooperative, not preemptive."""

    # A handler may report once per item - once per font while measuring a 20,000-font library. Each report is a
    # database write, an event_log row, and an event the UI answers with a request, so reports are thinned to about
    # one per interval. The FIRST report and the FINAL one (progress reaches total) always get through.
    MIN_INTERVAL_SECONDS = 0.2

    def __init__(self, manager: "JobManager", job_id: str, job_type: str):
        self._manager = manager
        self._job_id = job_id
        self._job_type = job_type
        self._last_emit: float | None = None

    def __call__(self, progress: int, total: int, message: str) -> None:
        now = time.monotonic()
        is_final = total > 0 and progress >= total
        if self._last_emit is not None and not is_final and now - self._last_emit < self.MIN_INTERVAL_SECONDS:
            return
        self._last_emit = now
        self._manager._update(self._job_id, progress=progress, total=total, message=message)
        events.emit(
            self._manager.db,
            "job.progress",
            {
                "id": self._job_id,
                "jobType": self._job_type,
                "progress": progress,
                "total": total,
                "message": message,
            },
        )

    def should_cancel(self) -> bool:
        return self._job_id in self._manager._cancel_requested


JobHandler = Callable[[Database, dict[str, Any], ProgressReporter], dict[str, Any]]


class JobManager:
    def __init__(self, db: Database, logger: logging.Logger, max_workers: int = 2):
        self.db = db
        self.logger = logger
        self.max_workers = max_workers
        self._handlers: dict[str, JobHandler] = {}
        self._executor = ThreadPoolExecutor(max_workers=max_workers, thread_name_prefix="tyleax-job")
        self._running_ids: set[str] = set()
        self._cancel_requested: set[str] = set()
        self._lock = threading.Lock()
        self._dispatch_thread: threading.Thread | None = None
        self._stop_event = threading.Event()

    def register(self, job_type: str, handler: JobHandler) -> None:
        self._handlers[job_type] = handler

    def register_all(self, handlers: dict[str, JobHandler]) -> None:
        for job_type, handler in handlers.items():
            self.register(job_type, handler)

    # -- Starting a job -------------------------------------------------

    def start(
        self,
        job_type: str,
        params: dict[str, Any],
        *,
        priority: int = 0,
        depends_on: list[str] | None = None,
        scheduled_for: str | None = None,
        workflow_run_id: str | None = None,
    ) -> str:
        """Inserts a queued row and returns immediately - dispatch onto
        the executor happens on the next tick, not here, so priority and
        dependencies can actually be honored instead of a first-submitted
        job always winning the one open worker slot."""
        if job_type not in self._handlers:
            raise JobTypeNotFoundError(job_type)

        job_id = Database.new_id()
        self.db.execute(
            """
            INSERT INTO jobs
                (id, job_type, status, message, params, priority, depends_on, scheduled_for, workflow_run_id)
            VALUES (?, ?, 'queued', ?, ?, ?, ?, ?, ?)
            """,
            (
                job_id,
                job_type,
                "Queued",
                json.dumps(params or {}),
                priority,
                json.dumps(depends_on) if depends_on else None,
                scheduled_for,
                workflow_run_id,
            ),
        )
        events.emit(self.db, "job.queued", {"id": job_id, "jobType": job_type})
        return job_id

    # -- The dispatch loop ------------------------------------------------

    def start_dispatch_loop(self) -> None:
        """Begins the background thread that promotes eligible queued
        jobs onto the executor. Idempotent - calling it twice is a no-op,
        since main.py and tests may both want to guarantee it's running."""
        if self._dispatch_thread is not None:
            return
        self._stop_event.clear()
        self._dispatch_thread = threading.Thread(
            target=self._dispatch_loop, name="tyleax-job-dispatch", daemon=True
        )
        self._dispatch_thread.start()

    def _dispatch_loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.tick()
            except Exception:  # noqa: BLE001 - the dispatch loop must never die
                self.logger.error("Job dispatch tick failed:\n%s", traceback.format_exc())
            self._stop_event.wait(DISPATCH_INTERVAL_SECONDS)

    def tick(self) -> int:
        """Runs one dispatch pass: submits every eligible queued job the
        current worker budget allows. Public (not just called from the
        loop) so tests can drive it deterministically without sleeping
        or racing the background thread."""
        with self._lock:
            open_slots = self.max_workers - len(self._running_ids)
            if open_slots <= 0:
                return 0

            candidates = self.db.query(
                "SELECT * FROM jobs WHERE status = 'queued' AND is_paused = 0 "
                "AND (scheduled_for IS NULL OR scheduled_for <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) "
                "ORDER BY priority DESC, created_at ASC"
            )
            dispatched = 0
            for row in candidates:
                if dispatched >= open_slots:
                    break
                if not self._dependencies_satisfied(row["depends_on"]):
                    continue

                job_id = row["id"]
                job_type = row["job_type"]
                handler = self._handlers.get(job_type)
                if handler is None:
                    # A stale row referencing a handler that isn't
                    # registered - fail loudly rather than spin on it forever.
                    self._update(job_id, status="failed", message=f'Unknown job type "{job_type}".')
                    events.emit(
                        self.db, "job.failed",
                        {"id": job_id, "jobType": job_type, "message": "Unknown job type."},
                    )
                    continue

                params = json.loads(row["params"]) if row["params"] else {}
                self._running_ids.add(job_id)
                dispatched += 1
                self._executor.submit(self._run, job_id, job_type, handler, params)
            return dispatched

    def _dependencies_satisfied(self, depends_on_json: str | None) -> bool:
        if not depends_on_json:
            return True
        try:
            depends_on = json.loads(depends_on_json)
        except (json.JSONDecodeError, TypeError):
            return True
        if not depends_on:
            return True
        placeholders = ", ".join("?" for _ in depends_on)
        rows = self.db.query(f"SELECT status FROM jobs WHERE id IN ({placeholders})", tuple(depends_on))
        # Every dependency must exist and be complete. A missing id (bad
        # data) counts as "not satisfied" rather than raising - this
        # dependent simply waits, visibly, in Job Monitor.
        if len(rows) != len(depends_on):
            return False
        return all(r["status"] == "complete" for r in rows)

    # -- Running a job ----------------------------------------------------

    def _run(self, job_id: str, job_type: str, handler: JobHandler, params: dict[str, Any]) -> None:
        self._update(job_id, status="running", message="Starting…")
        events.emit(self.db, "job.started", {"id": job_id, "jobType": job_type})
        reporter = ProgressReporter(self, job_id, job_type)

        try:
            result = handler(self.db, params, reporter)
            if job_id in self._cancel_requested:
                # The handler cooperated and stopped, or ran to completion
                # anyway without checking - either way, cancellation was
                # requested, so this is recorded as cancelled, not complete.
                # A handler that stopped early can say how far it got (e.g.
                # the organizer: "412 of 2,000 files already moved"). Keep
                # that instead of discarding it, so the UI can tell the user
                # what a cancel actually left behind.
                self._update(
                    job_id, status="cancelled", message="Cancelled",
                    result=json.dumps(result) if result is not None else None,
                )
                events.emit(
                    self.db, "job.cancelled", {"id": job_id, "jobType": job_type, "result": result}
                )
            else:
                self._update(
                    job_id, status="complete", progress=100, total=100, message="Done",
                    result=json.dumps(result) if result is not None else None,
                )
                events.emit(self.db, "job.completed", {"id": job_id, "jobType": job_type, "result": result})
        except Exception as exc:  # noqa: BLE001 - a failing job must not take down the process
            self.logger.error("Job %s (%s) failed:\n%s", job_id, job_type, traceback.format_exc())
            self._update(job_id, status="failed", message=str(exc) or exc.__class__.__name__)
            events.emit(self.db, "job.failed", {"id": job_id, "jobType": job_type, "message": str(exc)})
        finally:
            with self._lock:
                self._running_ids.discard(job_id)
                self._cancel_requested.discard(job_id)

    def _update(self, job_id: str, **fields: Any) -> None:
        columns = {"status", "progress", "total", "message", "result"}
        sets, params = [], []
        for key, value in fields.items():
            if key not in columns:
                continue
            sets.append(f"{key} = ?")
            params.append(value)
        sets.append("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')")
        params.append(job_id)
        self.db.execute(f"UPDATE jobs SET {', '.join(sets)} WHERE id = ?", params)

    # -- Lifecycle controls (Part 12: "Pause, Resume, Retry, Cancel") ------

    def pause(self, job_id: str) -> None:
        row = self._require(job_id)
        if row["status"] != "queued":
            raise JobStateError(job_id, "pause", row["status"])
        self.db.execute("UPDATE jobs SET is_paused = 1 WHERE id = ?", (job_id,))

    def resume(self, job_id: str) -> None:
        row = self._require(job_id)
        if row["status"] != "queued" or not row["is_paused"]:
            raise JobStateError(job_id, "resume", row["status"])
        self.db.execute("UPDATE jobs SET is_paused = 0 WHERE id = ?", (job_id,))

    def cancel(self, job_id: str) -> None:
        row = self._require(job_id)
        if row["status"] in ("complete", "failed", "cancelled"):
            raise JobStateError(job_id, "cancel", row["status"])
        if row["status"] == "running":
            with self._lock:
                self._cancel_requested.add(job_id)  # cooperative only - see module docstring
            return
        self._update(job_id, status="cancelled", message="Cancelled before it started")
        events.emit(self.db, "job.cancelled", {"id": job_id, "jobType": row["job_type"]})

    def retry(self, job_id: str) -> str:
        """Re-submits a failed or cancelled job as a brand-new job (same
        type, same original params) rather than mutating history - the
        old row stays exactly as it was, a real record of what happened."""
        row = self._require(job_id)
        if row["status"] not in ("failed", "cancelled"):
            raise JobStateError(job_id, "retry", row["status"])
        params = json.loads(row["params"]) if row["params"] else {}
        return self.start(row["job_type"], params, priority=row["priority"])

    def _require(self, job_id: str) -> dict[str, Any]:
        row = self.db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
        if row is None:
            raise CoreError(
                "That job no longer exists.",
                reason=f'No job with id "{job_id}".',
                suggestion="Refresh Job Monitor.",
                retryable=True,
            )
        return dict(row)

    def shutdown(self) -> None:
        self._stop_event.set()
        if self._dispatch_thread is not None:
            self._dispatch_thread.join(timeout=2)
        self._executor.shutdown(wait=False, cancel_futures=True)
