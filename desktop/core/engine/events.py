"""
Tyleax Core - Event System

Part 15 describes an internal event architecture (Font Imported, Project
Created, Metadata Changed, Job Completed, ...) that automation, plugins,
notifications, and history views all read from. Stage 1 laid down the
storage and a single `emit()` call, with nothing subscribing beyond the
frontend's live activity feed. Stage 8 (Automation) is the first real
subscriber - see add_subscriber() and core/automation/engine.py.
"""

from __future__ import annotations

import json
import logging
from typing import Any, Callable

from core.database.db import Database

# Frontend-facing event push (see rpc_server.py) - set by the server at
# startup so emit() can also forward events over the bridge in real time,
# not just persist them.
_broadcaster: Callable[[str, dict[str, Any]], None] | None = None

# Subscribers get (db, event_type, payload) after every emit(). Kept
# synchronous and exception-isolated - a broken subscriber must never
# break whatever code just emitted an event - rather than queued, since
# the only work expected here is a fast, indexed "which workflows match
# this trigger?" lookup; anything slower belongs on the job engine,
# dispatched from inside the subscriber, not run inline on this thread.
_subscribers: list[Callable[[Database, str, dict[str, Any]], None]] = []

_logger = logging.getLogger("tyleax.events")


def set_broadcaster(fn: Callable[[str, dict[str, Any]], None] | None) -> None:
    global _broadcaster
    _broadcaster = fn


def add_subscriber(fn: Callable[[Database, str, dict[str, Any]], None]) -> None:
    _subscribers.append(fn)


def clear_subscribers() -> None:
    """Test/shutdown helper - module-level state would otherwise leak
    a subscriber registered by one test's engine into the next test."""
    _subscribers.clear()


def emit(db: Database, event_type: str, payload: dict[str, Any] | None = None) -> None:
    """Record an event, push it to the frontend if the bridge is live,
    and notify subscribers."""
    payload = payload or {}
    db.execute(
        "INSERT INTO event_log (id, event_type, payload) VALUES (?, ?, ?)",
        (Database.new_id(), event_type, json.dumps(payload)),
    )
    if _broadcaster is not None:
        try:
            _broadcaster(event_type, payload)
        except Exception:  # noqa: BLE001 - pushing over a pipe is best-effort:
            # the database row above already committed, so letting a broken
            # pipe fail the caller's RPC would lie about what happened (a
            # delete would report failure while the row is actually gone,
            # leaving a ghost entry in the UI that every later call fails on).
            _logger.warning('Event broadcast failed for "%s" (recorded anyway)', event_type)
    for subscriber in _subscribers:
        try:
            subscriber(db, event_type, payload)
        except Exception:  # noqa: BLE001 - a subscriber must never break its emitter
            _logger.error('Event subscriber raised while handling "%s"', event_type, exc_info=True)


def recent(db: Database, limit: int = 50) -> list[dict[str, Any]]:
    rows = db.query(
        "SELECT id, event_type, payload, created_at FROM event_log "
        "ORDER BY created_at DESC LIMIT ?",
        (limit,),
    )
    return [
        {
            "id": row["id"],
            "type": row["event_type"],
            "payload": json.loads(row["payload"]) if row["payload"] else {},
            "createdAt": row["created_at"],
        }
        for row in rows
    ]
