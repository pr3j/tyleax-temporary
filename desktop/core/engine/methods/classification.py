"""RPC methods under the `classification.*` namespace - Part 5's Layer 2,
Human Classification."""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError
from core.search import classification as classification_module


def tag_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    tag_name = (params.get("tagName") or "").strip()
    category = params.get("category")
    importance = params.get("importance", 3)

    if not font_id or not tag_name:
        raise InvalidParamsError("classification.tagFont", '"fontId" and "tagName" are required')
    if not isinstance(importance, int) or not (1 <= importance <= 5):
        raise InvalidParamsError("classification.tagFont", '"importance" must be an integer 1-5')

    result = classification_module.tag_font(db, font_id, tag_name, category, importance)
    events.emit(db, "classification.tagged", {"fontId": font_id, "tagName": tag_name, "category": category})
    return result


def untag_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    tag_id = params.get("tagId")
    if not font_id or not tag_id:
        raise InvalidParamsError("classification.untagFont", '"fontId" and "tagId" are required')
    classification_module.untag_font(db, font_id, tag_id)
    return {"fontId": font_id, "tagId": tag_id}


def get_for_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    if not font_id:
        raise InvalidParamsError("classification.getForFont", '"fontId" is required')
    return {"tags": classification_module.get_font_tags(db, font_id)}


def list_categories(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return {"categories": classification_module.list_categories(db)}


def list_tags(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return {"tags": classification_module.list_tags(db, params.get("category"))}


def rename_tag(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    tag_id = params.get("tagId")
    new_name = (params.get("newName") or "").strip()
    new_category = params.get("newCategory")
    if not tag_id or not new_name:
        raise InvalidParamsError("classification.renameTag", '"tagId" and "newName" are required')
    result = classification_module.rename_tag(db, tag_id, new_name, new_category)
    if not result.get("ok"):
        reason = result.get("reason")
        if reason == "not_found":
            raise NotFoundError("Tag", tag_id)
        raise InvalidParamsError(
            "classification.renameTag",
            f'a tag named "{new_name}" already exists in that category',
        )
    return result


def delete_tag(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    tag_id = params.get("tagId")
    if not tag_id:
        raise InvalidParamsError("classification.deleteTag", '"tagId" is required')
    if db.query_one("SELECT id FROM tags WHERE id = ?", (tag_id,)) is None:
        raise NotFoundError("Tag", tag_id)
    classification_module.delete_tag(db, tag_id)
    events.emit(db, "classification.tagDeleted", {"tagId": tag_id})
    return {"tagId": tag_id}


METHODS = {
    "classification.tagFont": tag_font,
    "classification.untagFont": untag_font,
    "classification.getForFont": get_for_font,
    "classification.listCategories": list_categories,
    "classification.listTags": list_tags,
    "classification.renameTag": rename_tag,
    "classification.deleteTag": delete_tag,
}
