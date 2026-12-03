"""RPC methods under the `performance.*` namespace - the Performance
Profiler workspace's data source. All the actual measurement logic lives
in core/performance (the same context-manager other modules wrap their
own slow operations in); this file only exposes the read side, plus the
manual snapshot button, over RPC."""

from __future__ import annotations

from typing import Any

from core import performance as performance_module
from core.database.db import Database
from core.engine.errors import InvalidParamsError


def get_summary(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return performance_module.get_summary(db)


def get_history(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    limit = params.get("limit", 50)
    category = params.get("category")
    try:
        history = performance_module.get_history(db, limit=limit, category=category)
    except ValueError as exc:
        raise InvalidParamsError("performance.getHistory", str(exc)) from exc
    return {"history": history}


def capture_snapshot(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    label = params.get("label")
    return performance_module.snapshot_memory(db, label=label)


METHODS = {
    "performance.getSummary": get_summary,
    "performance.getHistory": get_history,
    "performance.captureSnapshot": capture_snapshot,
}
