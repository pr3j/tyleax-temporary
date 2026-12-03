"""RPC methods under the `events.*` namespace - a read-only window into
the event log (core/engine/events.py) for the frontend's activity feed."""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine import events as event_log


def recent(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    limit = params.get("limit", 50)
    return {"events": event_log.recent(db, limit=limit)}


METHODS = {
    "events.recent": recent,
}
