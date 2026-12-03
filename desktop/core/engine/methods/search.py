"""RPC methods under the `search.*` namespace - Unified Search and Saved
Searches (Part 5's "Search Profiles")."""

from __future__ import annotations

import json
from typing import Any

from core import performance as performance_module
from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError
from core.search import query as query_module


def run(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    search_query = params.get("query") or {}
    # Stage 10 - the Performance Profiler's search-latency data source.
    # Wraps the real query, not a stand-in: an unfiltered, near-empty, or
    # slow-because-something's-wrong search should show up as exactly
    # that in the Profiler, not get smoothed away by measuring something
    # cheaper instead.
    with performance_module.measure(db, "search", "Unified Search") as m:
        result = query_module.run_search(db, search_query)
        m["meta"] = {"resultCount": result["total"]}
    return result


def distributions(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Chart data for the Font Manager's chart search - histogram buckets,
    measurement coverage, and category thresholds for the four derived
    axes (contrast, weight, proportion, x-height)."""
    return query_module.compute_distributions(db, params.get("libraryId"))


def _saved_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "query": json.loads(row["query"]),
        "createdAt": row["created_at"],
    }


def save(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    search_query = params.get("query")
    if not name:
        raise InvalidParamsError("search.save", '"name" is required')
    if search_query is None:
        raise InvalidParamsError("search.save", '"query" is required')

    saved_id = Database.new_id()
    db.execute(
        "INSERT INTO saved_searches (id, name, query) VALUES (?, ?, ?)",
        (saved_id, name, json.dumps(search_query)),
    )
    row = db.query_one("SELECT * FROM saved_searches WHERE id = ?", (saved_id,))
    events.emit(db, "search.saved", {"id": saved_id, "name": name})
    return {"savedSearch": _saved_row_to_dict(row)}


def list_saved(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM saved_searches ORDER BY created_at DESC")
    return {"savedSearches": [_saved_row_to_dict(r) for r in rows]}


def delete_saved(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    saved_id = params.get("id")
    if not saved_id:
        raise InvalidParamsError("search.deleteSaved", '"id" is required')
    if db.query_one("SELECT id FROM saved_searches WHERE id = ?", (saved_id,)) is None:
        raise NotFoundError("Saved search", saved_id)
    db.execute("DELETE FROM saved_searches WHERE id = ?", (saved_id,))
    return {"id": saved_id}


METHODS = {
    "search.run": run,
    "search.distributions": distributions,
    "search.save": save,
    "search.listSaved": list_saved,
    "search.deleteSaved": delete_saved,
}
