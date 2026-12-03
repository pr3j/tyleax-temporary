"""
Tyleax Core - AI Context Builder (Stage 9)

Part 10: "Instead of sending everything, Tyleax allows users to build
context manually... Only those items are sent. This keeps requests
focused and protects privacy." A context selection is a list of
`{"type": ..., "id": ...}` references; this module turns exactly that
list into the text appended to a message - reading from the same
tables Stage 7's Knowledge Base already aggregates, no new storage,
matching how every stage since Stage 3 has treated "another way to
look at data that already exists" as free.

Nothing here ever touches a font *file*, an image, or a video - Part
10 explicitly lists those as things a user must be able to exclude.
This builder only ever assembles text (metadata, notes, descriptions),
so there is no binary payload that could accidentally slip in.
"""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database

SUPPORTED_TYPES = ("font", "project", "moodboard", "brand_system", "comparison", "template", "journal")


def build_context_text(db: Database, context_items: list[dict[str, Any]]) -> str:
    """Returns the assembled text block for exactly the selected items,
    in the order given - or "" if nothing was selected, which is a
    completely normal case (Part 10's context builder is optional)."""
    sections: list[str] = []
    for item in context_items or []:
        item_type, item_id = item.get("type"), item.get("id")
        if item_type not in SUPPORTED_TYPES or not item_id:
            continue
        rendered = _render_item(db, item_type, item_id)
        if rendered:
            sections.append(rendered)
    return "\n\n---\n\n".join(sections)


def _render_item(db: Database, item_type: str, item_id: str) -> str | None:
    renderer = _RENDERERS.get(item_type)
    return renderer(db, item_id) if renderer else None


def _render_font(db: Database, font_id: str) -> str | None:
    row = db.query_one(
        "SELECT f.*, fam.name AS family_name FROM fonts f "
        "LEFT JOIN families fam ON fam.id = f.family_id WHERE f.id = ?",
        (font_id,),
    )
    if row is None:
        return None
    tags = [r["name"] for r in db.query(
        "SELECT t.name FROM font_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.font_id = ?", (font_id,)
    )]
    lines = [f"## Font: {row['family_name'] or 'Unknown family'} ({row['file_name']})"]
    if row["designer"] or row["foundry"]:
        lines.append(f"By {row['designer'] or 'an unknown designer'}, {row['foundry'] or 'unknown foundry'}")
    if row["license"]:
        lines.append(f"License: {row['license']}")
    if row["is_variable"]:
        lines.append("This is a variable font.")
    if tags:
        lines.append(f"Tags: {', '.join(tags)}")
    if row["user_notes"]:
        lines.append(f"Notes: {row['user_notes']}")
    return "\n".join(lines)


def _render_project(db: Database, project_id: str) -> str | None:
    row = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    if row is None:
        return None
    lines = [f"## Project: {row['name']} ({row['status']})"]
    if row["description"]:
        lines.append(row["description"])
    font_count = db.query_one("SELECT COUNT(*) AS n FROM project_fonts WHERE project_id = ?", (project_id,))
    lines.append(f"{font_count['n']} font(s) attached.")
    return "\n".join(lines)


def _render_moodboard(db: Database, board_id: str) -> str | None:
    row = db.query_one("SELECT * FROM moodboard_boards WHERE id = ?", (board_id,))
    if row is None:
        return None
    items = db.query("SELECT item_type, content FROM moodboard_items WHERE board_id = ?", (board_id,))
    lines = [f"## Moodboard: {row['name']}"]
    for item in items:
        content = json.loads(item["content"]) if item["content"] else {}
        if item["item_type"] == "text":
            lines.append(f"- Text note: {content.get('text', '')}")
        elif item["item_type"] == "color":
            lines.append(f"- Color: {content.get('hex', '')}")
        elif item["item_type"] == "font_sample":
            lines.append(f"- Font sample: {content.get('sampleText', '')}")
    return "\n".join(lines)


def _render_brand_system(db: Database, brand_id: str) -> str | None:
    row = db.query_one("SELECT * FROM brand_systems WHERE id = ?", (brand_id,))
    if row is None:
        return None
    lines = [f"## Brand System: {row['name']}"]
    if row["voice"]:
        voice = json.loads(row["voice"])
        if voice.get("positioning"):
            lines.append(f"Positioning: {voice['positioning']}")
        if voice.get("tone"):
            lines.append(f"Tone: {voice['tone']}")
        if voice.get("keywords"):
            lines.append(f"Keywords: {', '.join(voice['keywords'])}")
    if row["colors"]:
        colors = json.loads(row["colors"])
        for role, values in colors.items():
            if values:
                lines.append(f"{role.title()} colors: {', '.join(values)}")
    return "\n".join(lines)


def _render_comparison(db: Database, comparison_id: str) -> str | None:
    row = db.query_one("SELECT * FROM comparisons WHERE id = ?", (comparison_id,))
    if row is None:
        return None
    font_rows = db.query(
        "SELECT f.file_name, fam.name AS family_name FROM comparison_fonts cf "
        "JOIN fonts f ON f.id = cf.font_id LEFT JOIN families fam ON fam.id = f.family_id "
        "WHERE cf.comparison_id = ? ORDER BY cf.position",
        (comparison_id,),
    )
    names = [r["family_name"] or r["file_name"] for r in font_rows]
    lines = [f"## Comparison: {row['name']} ({row['mode']})", f"Sample text: \"{row['sample_text']}\""]
    if names:
        lines.append(f"Fonts compared: {', '.join(names)}")
    return "\n".join(lines)


def _render_template(db: Database, template_id: str) -> str | None:
    row = db.query_one("SELECT * FROM templates WHERE id = ?", (template_id,))
    if row is None:
        return None
    return f"## Template: {row['name']} (a {row['template_type']} template)"


def _render_journal(db: Database, entry_id: str) -> str | None:
    row = db.query_one("SELECT * FROM journal_entries WHERE id = ?", (entry_id,))
    if row is None:
        return None
    return f"## Journal entry: {row['title']}\n{row['body']}"


_RENDERERS = {
    "font": _render_font,
    "project": _render_project,
    "moodboard": _render_moodboard,
    "brand_system": _render_brand_system,
    "comparison": _render_comparison,
    "template": _render_template,
    "journal": _render_journal,
}
