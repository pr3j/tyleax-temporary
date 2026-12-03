"""RPC methods under the `similarity.*` and `graph.*` namespaces - the
Similarity Engine and Typography Graph objectives."""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError
from core.search import similarity as similarity_module


def find_similar(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    limit = params.get("limit", 10)
    if not font_id:
        raise InvalidParamsError("similarity.findSimilar", '"id" is required')
    if db.query_one("SELECT id FROM fonts WHERE id = ?", (font_id,)) is None:
        raise NotFoundError("Font", font_id)
    return {"fontId": font_id, "similar": similarity_module.find_similar(db, font_id, limit)}


def get_related(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("graph.getRelated", '"id" is required')
    if db.query_one("SELECT id FROM fonts WHERE id = ?", (font_id,)) is None:
        raise NotFoundError("Font", font_id)
    return similarity_module.get_related(db, font_id)


METHODS = {
    "similarity.findSimilar": find_similar,
    "graph.getRelated": get_related,
}
