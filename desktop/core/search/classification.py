"""
Tyleax Core - Human Classification (Part 5's "Layer 2")

"Users may create unlimited custom categories. Nothing is hardcoded."
The four categories Part 5 names as examples (mood, usage, style,
emotion) are seeded as suggestions, not a fixed enum - `tags.category`
is a plain string, so a branding agency's "Ultra Premium" or "Modern
Persian" custom taxonomy (Part 5's own example) works exactly the same
way as the built-in ones.

Every tag assignment carries an `importance` (1-5, default 3) - the same
tag might matter more for one font than another, so this lives on the
assignment (font_tags), not the tag itself.
"""

from __future__ import annotations

from typing import Any

from core.database.db import Database

# Suggestions shown in the UI's category picker - not a constraint. Any
# string is a valid category; these are just what Part 5 names as
# starting points so a new user isn't staring at a blank text field.
SUGGESTED_CATEGORIES = ["mood", "usage", "style", "emotion"]

# A tag with no explicit category is stored as 'custom' rather than NULL.
# SQL's UNIQUE(name, category) treats every NULL as distinct from every
# other NULL, so two NULL-category tags named the same thing would NOT
# collide - found while testing the v4 migration. Using a concrete
# string sidesteps that surprise entirely rather than relying on callers
# to remember it.
DEFAULT_CATEGORY = "custom"


def _tag_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "category": row["category"],
        "color": row["color"],
        "notes": row["notes"],
    }


def find_or_create_tag(db: Database, name: str, category: str | None, color: str | None = None) -> str:
    category = category or DEFAULT_CATEGORY
    existing = db.query_one("SELECT id FROM tags WHERE name = ? AND category = ?", (name, category))
    if existing:
        return existing["id"]

    tag_id = Database.new_id()
    db.execute(
        "INSERT INTO tags (id, name, category, color) VALUES (?, ?, ?, ?)",
        (tag_id, name, category, color),
    )
    return tag_id


def tag_font(db: Database, font_id: str, tag_name: str, category: str | None, importance: int = 3) -> dict[str, Any]:
    tag_id = find_or_create_tag(db, tag_name, category)
    db.execute(
        "INSERT INTO font_tags (font_id, tag_id, importance) VALUES (?, ?, ?) "
        "ON CONFLICT(font_id, tag_id) DO UPDATE SET importance = excluded.importance",
        (font_id, tag_id, importance),
    )
    return {"fontId": font_id, "tagId": tag_id, "importance": importance}


def untag_font(db: Database, font_id: str, tag_id: str) -> None:
    db.execute("DELETE FROM font_tags WHERE font_id = ? AND tag_id = ?", (font_id, tag_id))


def get_font_tags(db: Database, font_id: str) -> list[dict[str, Any]]:
    rows = db.query(
        """SELECT t.*, ft.importance FROM tags t
           JOIN font_tags ft ON ft.tag_id = t.id
           WHERE ft.font_id = ?
           ORDER BY ft.importance DESC, t.category, t.name""",
        (font_id,),
    )
    return [{**_tag_row_to_dict(r), "importance": r["importance"]} for r in rows]


def list_categories(db: Database) -> list[str]:
    rows = db.query("SELECT DISTINCT category FROM tags WHERE category IS NOT NULL ORDER BY category")
    existing = [r["category"] for r in rows]
    # Always offer the suggested categories even before any tag uses them,
    # so the UI's picker isn't empty on a brand-new library.
    return sorted(set(existing) | set(SUGGESTED_CATEGORIES))


def list_tags(db: Database, category: str | None = None) -> list[dict[str, Any]]:
    if category:
        rows = db.query("SELECT * FROM tags WHERE category = ? ORDER BY name", (category,))
    else:
        rows = db.query("SELECT * FROM tags ORDER BY category, name")
    return [_tag_row_to_dict(r) for r in rows]


def rename_tag(db: Database, tag_id: str, new_name: str, new_category: str | None = None) -> dict[str, Any]:
    """Renames a tag (and optionally moves it to another category).
    font_tags assignments follow automatically since they reference the
    tag by id. The rename target must not collide with an existing
    tag of the same (name, category)."""
    row = db.query_one("SELECT * FROM tags WHERE id = ?", (tag_id,))
    if row is None:
        return {"ok": False, "reason": "not_found"}
    category = (new_category or "").strip() or row["category"] or DEFAULT_CATEGORY
    if category == row["category"] and new_name == row["name"]:
        return {"ok": True, "tag": _tag_row_to_dict(row)}
    existing = db.query_one(
        "SELECT id FROM tags WHERE name = ? AND category = ? AND id != ?",
        (new_name, category, tag_id),
    )
    if existing:
        return {"ok": False, "reason": "duplicate"}
    db.execute(
        "UPDATE tags SET name = ?, category = ? WHERE id = ?",
        (new_name, category, tag_id),
    )
    return {"ok": True, "tag": _tag_row_to_dict(db.query_one("SELECT * FROM tags WHERE id = ?", (tag_id,)))}


def delete_tag(db: Database, tag_id: str) -> bool:
    """Deletes a tag. font_tags rows cascade (tag_id REFERENCES tags ON
    DELETE CASCADE), so every font's copy of the tag goes with it."""
    db.execute("DELETE FROM tags WHERE id = ?", (tag_id,))
    return True
