"""
Tyleax Core - Performance Instrumentation (Stage 10)

Part 19's Stage 10 objective is "Performance optimization," and Part 3's
own Performance Philosophy rules out guessing at numbers the UI shows -
the Performance Profiler workspace needs a real data source. This module
is that data source:

  - `measure()` - a context manager anything slow (a library scan, a
    search) wraps itself in. Records elapsed time to the
    `performance_metrics` table (schema v8) whether the block succeeds
    or raises, because a slow *failed* scan is exactly the kind of thing
    Stage 10's profiler should be able to show, not silently drop.
  - `snapshot_memory()` - an on-demand memory reading, for the
    Profiler's "Capture Snapshot" button.
  - `get_summary()` / `get_history()` - the read side, aggregating what
    the above two have recorded.

Writing to the database (rather than keeping an in-memory-only ring
buffer) means history survives a restart - consistent with Part 4's
"the database is the authoritative source" philosophy applied to
performance data, not just font metadata.

psutil is already a Stage 1 dependency (see engine/methods/system.py's
memory reporting) - reused here rather than adding a second way to read
process memory.
"""

from __future__ import annotations

import json
import logging
import os
import time
from contextlib import contextmanager
from typing import Any, Iterator

from core.database.db import Database

try:
    import psutil
except ImportError:  # pragma: no cover - psutil ships in requirements.txt
    psutil = None

_logger = logging.getLogger("tyleax.performance")

# The three kinds of row performance_metrics holds. "scan" and "search"
# always carry a duration; "memory" rows are point-in-time snapshots and
# never carry one (see the CHECK constraint in schema.sql, which mirrors
# this rather than trusting every caller to get it right).
CATEGORIES = ("scan", "search", "memory")


def _current_memory_mb() -> float | None:
    if psutil is None:
        return None
    process = psutil.Process(os.getpid())
    return round(process.memory_info().rss / (1024 * 1024), 1)


def _record(
    db: Database,
    category: str,
    label: str | None,
    duration_ms: float | None,
    meta: dict[str, Any] | None,
) -> str:
    metric_id = Database.new_id()
    db.execute(
        "INSERT INTO performance_metrics (id, category, label, duration_ms, memory_mb, meta) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            metric_id,
            category,
            label,
            duration_ms,
            _current_memory_mb(),
            json.dumps(meta) if meta is not None else None,
        ),
    )
    return metric_id


@contextmanager
def measure(db: Database, category: str, label: str | None = None) -> Iterator[dict[str, Any]]:
    """Wrap any operation worth profiling:

        with performance.measure(db, "search", "Unified Search") as m:
            results = query_module.run_search(db, query)
            m["meta"] = {"resultCount": len(results)}

    The yielded dict has a single `"meta"` key the caller may fill in
    with small, JSON-serializable context (result counts, files found -
    never full result payloads). Recording happens in a `finally`, so an
    exception from the wrapped block still gets timed and re-raised
    rather than swallowed.
    """
    if category not in CATEGORIES:
        raise ValueError(f'Unknown performance category "{category}" - expected one of {CATEGORIES}')

    start = time.perf_counter()
    payload: dict[str, Any] = {"meta": None}
    try:
        yield payload
    finally:
        elapsed_ms = (time.perf_counter() - start) * 1000
        try:
            _record(db, category, label, round(elapsed_ms, 2), payload.get("meta"))
        except Exception:  # noqa: BLE001 - instrumentation must never break what it measures
            _logger.error('Failed to record performance metric for "%s"', category, exc_info=True)


def snapshot_memory(db: Database, label: str | None = None) -> dict[str, Any]:
    """The Profiler's "Capture Snapshot" button. Always succeeds even
    without psutil installed - memoryMb is simply None in that case,
    matching system.getInfo's existing fallback."""
    memory_mb = _current_memory_mb()
    metric_id = _record(db, "memory", label, None, {"manual": True})
    return {"id": metric_id, "memoryMb": memory_mb}


def get_summary(db: Database) -> dict[str, Any]:
    """The Profiler's summary cards: average scan time, average search
    time, and memory right now (not an average - a live reading is more
    useful than smoothing out something that naturally drifts)."""

    def _avg_duration(category: str) -> float | None:
        row = db.query_one(
            "SELECT AVG(duration_ms) AS avg_ms, COUNT(*) AS n FROM performance_metrics "
            "WHERE category = ? AND duration_ms IS NOT NULL",
            (category,),
        )
        if row is None or row["n"] == 0:
            return None
        return round(row["avg_ms"], 1)

    return {
        "avgScanMs": _avg_duration("scan"),
        "avgSearchMs": _avg_duration("search"),
        "currentMemoryMb": _current_memory_mb(),
    }


def get_history(db: Database, limit: int = 50, category: str | None = None) -> list[dict[str, Any]]:
    if category is not None and category not in CATEGORIES:
        raise ValueError(f'Unknown performance category "{category}" - expected one of {CATEGORIES}')

    sql = "SELECT * FROM performance_metrics"
    args: list[Any] = []
    if category:
        sql += " WHERE category = ?"
        args.append(category)
    sql += " ORDER BY created_at DESC LIMIT ?"
    args.append(limit)

    rows = db.query(sql, args)
    return [_row_to_dict(row) for row in rows]


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "category": row["category"],
        "label": row["label"],
        "durationMs": row["duration_ms"],
        "memoryMb": row["memory_mb"],
        "meta": json.loads(row["meta"]) if row["meta"] else None,
        "createdAt": row["created_at"],
    }
