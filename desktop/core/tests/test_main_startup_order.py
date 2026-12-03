"""
Regression tests for core/main.py's startup ordering.

main() isn't something a test can safely just call - it reconfigures
stdin/stdout, resolves a real platformdirs data directory, and ends in
server.serve_forever(), an infinite blocking read loop. The actual bug
this guards against is a background-thread race (the scheduler's first
tick fires immediately, with no initial delay, and can reach a workflow
action before plugins/AI are wired up) that isn't reliably reproducible
by timing either - forcing a specific thread interleaving from a test
would be flaky by nature, not a real repro.

What's both meaningful and deterministic here is the source ordering
itself: a source-position check directly encodes the invariant that
actually matters (subsystem X is wired up before anything that could
reach it starts running) without executing any of it.
"""

from __future__ import annotations

import inspect
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core import main as main_module


def _source() -> str:
    return inspect.getsource(main_module.main)


def _position(source: str, needle: str) -> int:
    index = source.index(needle)  # raises with a clear message if main() no longer contains this
    return index


def test_job_dispatch_loop_starts_after_handlers_are_registered():
    """Regression guard for the invariant main.py's own comment states:
    'Forgetting this line would mean every job in the app silently never
    runs.' register_all() must run before start_dispatch_loop()."""
    source = _source()
    assert _position(source, "job_manager.register_all(JOB_HANDLERS)") < _position(
        source, "job_manager.start_dispatch_loop()"
    )


def test_scheduler_starts_after_plugins_and_ai_are_wired_up():
    """Regression test: scheduler.start() used to run immediately after
    the Scheduler was constructed - before plugins were loaded and before
    the AI credential store/job handler were wired up. Scheduler._loop()
    ticks immediately with no initial delay, so an already-overdue
    schedule (the app simply wasn't open at the scheduled time - an
    entirely ordinary case, not an edge case) could fire a workflow
    action that reaches a plugin or AI call before either is ready.
    scheduler.start() must come after plugin_module.load_enabled() and
    after the AI credential store is wired into ai_engine."""
    source = _source()
    scheduler_start = _position(source, "scheduler.start()")
    assert _position(source, "plugin_module.load_enabled(db)") < scheduler_start
    assert _position(source, "ai_engine.set_credential_store(credential_store)") < scheduler_start
    assert _position(source, 'job_manager.register("ai.sendMessage"') < scheduler_start


def test_application_started_event_fires_after_every_subsystem_is_ready():
    """The event's own comment states its purpose: a workflow triggered
    by it should be able to rely on jobs/automation/plugins/AI all being
    ready. Keep the event emission after all of them, including the
    scheduler - a workflow this event fires could itself schedule
    further work."""
    source = _source()
    emit_started = _position(source, 'events.emit(db, "application.started"')
    for needle in (
        "job_manager.start_dispatch_loop()",
        "plugin_module.load_enabled(db)",
        "ai_engine.set_credential_store(credential_store)",
        "scheduler.start()",
    ):
        assert _position(source, needle) < emit_started, f"{needle!r} must run before application.started fires"
