"""RPC methods under the `journal.*` namespace - the Typography Journal.

Of everything Stage 3 lists, this is the one workspace that becomes
fully real rather than schema-only: a journal entry is just user-authored
text, so it doesn't need the Font Engine (Stage 4) to exist first.
"""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "title": row["title"],
        "body": row["body"],
        "projectId": row["project_id"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM journal_entries ORDER BY updated_at DESC")
    return {"entries": [_row_to_dict(r) for r in rows]}


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    entry_id = params.get("id")
    if not entry_id:
        raise InvalidParamsError("journal.get", '"id" is required')
    row = db.query_one("SELECT * FROM journal_entries WHERE id = ?", (entry_id,))
    if row is None:
        raise NotFoundError("Journal entry", entry_id)
    return {"entry": _row_to_dict(row)}


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    title = (params.get("title") or "").strip()
    body = params.get("body") or ""
    project_id = params.get("projectId")
    if not title:
        raise InvalidParamsError("journal.create", '"title" is required')

    entry_id = Database.new_id()
    db.execute(
        "INSERT INTO journal_entries (id, title, body, project_id) VALUES (?, ?, ?, ?)",
        (entry_id, title, body, project_id),
    )
    row = db.query_one("SELECT * FROM journal_entries WHERE id = ?", (entry_id,))
    events.emit(db, "journal.created", {"id": entry_id, "title": title})
    return {"entry": _row_to_dict(row)}


def update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    entry_id = params.get("id")
    if not entry_id:
        raise InvalidParamsError("journal.update", '"id" is required')
    existing = db.query_one("SELECT * FROM journal_entries WHERE id = ?", (entry_id,))
    if existing is None:
        raise NotFoundError("Journal entry", entry_id)

    title = params.get("title", existing["title"])
    body = params.get("body", existing["body"])
    db.execute(
        "UPDATE journal_entries SET title = ?, body = ?, "
        "updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        (title, body, entry_id),
    )
    row = db.query_one("SELECT * FROM journal_entries WHERE id = ?", (entry_id,))
    return {"entry": _row_to_dict(row)}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    entry_id = params.get("id")
    if not entry_id:
        raise InvalidParamsError("journal.delete", '"id" is required')
    db.execute("DELETE FROM journal_entries WHERE id = ?", (entry_id,))
    events.emit(db, "journal.deleted", {"id": entry_id})
    return {"id": entry_id}


def link_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Links a journal entry to a specific font - Part 9's 'Font History'
    lists 'Notes' and 'Knowledge Entries' as things every font
    accumulates. journal_entry_fonts has existed since Stage 3's schema
    but had no caller until now."""
    entry_id = params.get("entryId")
    font_id = params.get("fontId")
    if not entry_id or not font_id:
        raise InvalidParamsError("journal.linkFont", '"entryId" and "fontId" are required')
    # INSERT OR IGNORE doesn't cover FOREIGN KEY violations (SQLite's ON
    # CONFLICT clause only applies to UNIQUE/PK/NOT NULL/CHECK), so a
    # since-deleted entry or font used to escape as a raw IntegrityError.
    if db.query_one("SELECT id FROM journal_entries WHERE id = ?", (entry_id,)) is None:
        raise NotFoundError("Journal entry", entry_id)
    if db.query_one("SELECT id FROM fonts WHERE id = ?", (font_id,)) is None:
        raise NotFoundError("Font", font_id)
    db.execute(
        "INSERT OR IGNORE INTO journal_entry_fonts (journal_entry_id, font_id) VALUES (?, ?)",
        (entry_id, font_id),
    )
    return {"entryId": entry_id, "fontId": font_id}


def unlink_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    entry_id = params.get("entryId")
    font_id = params.get("fontId")
    if not entry_id or not font_id:
        raise InvalidParamsError("journal.unlinkFont", '"entryId" and "fontId" are required')
    db.execute(
        "DELETE FROM journal_entry_fonts WHERE journal_entry_id = ? AND font_id = ?",
        (entry_id, font_id),
    )
    return {"entryId": entry_id, "fontId": font_id}


def list_for_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    if not font_id:
        raise InvalidParamsError("journal.listForFont", '"fontId" is required')
    rows = db.query(
        """SELECT je.* FROM journal_entries je
           JOIN journal_entry_fonts jef ON jef.journal_entry_id = je.id
           WHERE jef.font_id = ? ORDER BY je.updated_at DESC""",
        (font_id,),
    )
    return {"entries": [_row_to_dict(r) for r in rows]}


def list_fonts_for_entry(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """The other direction of list_for_font - which fonts one entry links
    to, for the Journal editor's own "linked fonts" panel."""
    entry_id = params.get("entryId")
    if not entry_id:
        raise InvalidParamsError("journal.listFontsForEntry", '"entryId" is required')
    rows = db.query(
        """SELECT f.id, f.file_name FROM fonts f
           JOIN journal_entry_fonts jef ON jef.font_id = f.id
           WHERE jef.journal_entry_id = ? ORDER BY f.file_name""",
        (entry_id,),
    )
    return {"fonts": [{"id": r["id"], "fileName": r["file_name"]} for r in rows]}


METHODS = {
    "journal.list": list_,
    "journal.get": get,
    "journal.create": create,
    "journal.update": update,
    "journal.delete": delete,
    "journal.linkFont": link_font,
    "journal.unlinkFont": unlink_font,
    "journal.listForFont": list_for_font,
    "journal.listFontsForEntry": list_fonts_for_entry,
}
