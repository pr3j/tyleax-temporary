"""RPC methods under the `project.*` namespace.

Projects are the cross-cutting container Comparison Studio, Moodboards,
and Brand Systems all attach to (Stage 6) - there's no dedicated
"Projects" workspace in the nav, so this surfaces through the Dashboard
for now. `project.export` takes a live snapshot of everything the
project owns and writes it to a plain folder on disk, then reveals that
folder in the OS file manager.
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from core.database.db import Database
from core.engine import events, os_reveal, runtime_dirs
from core.engine.errors import InvalidParamsError, NotFoundError
from core.engine.methods.moodboards import _safe_filename

VALID_STATUSES = {"active", "archived", "completed"}


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "status": row["status"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM projects ORDER BY updated_at DESC")
    return {"projects": [_row_to_dict(r) for r in rows]}


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    description = params.get("description") or ""
    if not name:
        raise InvalidParamsError("project.create", '"name" is required')

    project_id = Database.new_id()
    db.execute(
        "INSERT INTO projects (id, name, description) VALUES (?, ?, ?)",
        (project_id, name, description),
    )
    row = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    events.emit(db, "project.created", {"id": project_id, "name": name})
    return {"project": _row_to_dict(row)}


def update_status(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    project_id = params.get("id")
    status = params.get("status")
    if not project_id:
        raise InvalidParamsError("project.updateStatus", '"id" is required')
    if status not in VALID_STATUSES:
        raise InvalidParamsError("project.updateStatus", f'"status" must be one of {sorted(VALID_STATUSES)}')

    db.execute(
        "UPDATE projects SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        (status, project_id),
    )
    row = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    return {"project": _row_to_dict(row)}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    project_id = params.get("id")
    if not project_id:
        raise InvalidParamsError("project.delete", '"id" is required')
    db.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    events.emit(db, "project.deleted", {"id": project_id})
    return {"id": project_id}


def update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Renames a project, edits its description, and/or changes its status.
    `project.updateStatus` still works for status-only changes."""
    project_id = params.get("id")
    if not project_id:
        raise InvalidParamsError("project.update", '"id" is required')
    if db.query_one("SELECT id FROM projects WHERE id = ?", (project_id,)) is None:
        raise NotFoundError("Project", project_id)

    name = params.get("name")
    description = params.get("description")
    status = params.get("status")
    updates: dict[str, Any] = {}
    if name is not None:
        name = name.strip()
        if not name:
            raise InvalidParamsError("project.update", '"name" must not be empty')
        updates["name"] = name
    if description is not None:
        updates["description"] = description
    if status is not None:
        if status not in VALID_STATUSES:
            raise InvalidParamsError("project.update", f'"status" must be one of {sorted(VALID_STATUSES)}')
        updates["status"] = status
    if not updates:
        raise InvalidParamsError("project.update", 'nothing to update - pass "name", "description" and/or "status"')

    db.execute(
        "UPDATE projects SET {}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?".format(
            ", ".join(f"{col} = ?" for col in updates)
        ),
        tuple(updates.values()) + (project_id,),
    )
    row = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    events.emit(db, "project.updated", {"id": project_id})
    return {"project": _row_to_dict(row)}


def _font_summary(row) -> dict[str, Any]:
    return {
        "fontId": row["id"],
        "fileName": row["file_name"],
        "styleName": row["style_name"],
        "weight": row["weight"],
        "width": row["width"],
        "isItalic": bool(row["is_italic"]),
        "isVariable": bool(row["is_variable"]),
    }


def _row_to_plain_dict(row) -> dict[str, Any]:
    """sqlite rows -> plain JSON-safe dicts (any JSON text columns stay
    strings; the snapshot is meant to be readable, not re-imported)."""
    return {key: row[key] for key in row.keys()}


def _json_field(value: Any) -> Any:
    """Turns a stored JSON text column into the object it represents, so
    exported snapshots read like the app does rather than showing raw
    quoted JSON strings."""
    if value is None:
        return None
    try:
        return json.loads(value)
    except (TypeError, json.JSONDecodeError):
        return value


def export(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Live export: gathers everything the project owns right now - its
    comparisons (with their fonts), moodboards (with all items and
    images), brand systems, and journal entries - writes it as readable
    JSON into a folder named after the project, and reveals that folder
    in the file manager with the project folder itself highlighted."""
    project_id = params.get("id")
    if not project_id:
        raise InvalidParamsError("project.export", '"id" is required')
    project = db.query_one("SELECT * FROM projects WHERE id = ?", (project_id,))
    if project is None:
        raise NotFoundError("Project", project_id)

    export_dir = runtime_dirs.exports_dir()
    export_dir.mkdir(parents=True, exist_ok=True)

    safe_name = re.sub(r'[<>:"/\\|?*]', "_", (project["name"] or "project").strip()) or "project"
    folder = export_dir / safe_name
    folder.mkdir(parents=True, exist_ok=True)
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    def write_json(filename: str, data: Any) -> str:
        path = folder / filename
        path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
        return filename

    # Comparisons - full records plus the fonts each one references.
    comparisons = []
    for comparison in db.query("SELECT * FROM comparisons WHERE project_id = ?", (project_id,)):
        fonts = db.query(
            "SELECT f.* FROM comparison_fonts cf JOIN fonts f ON f.id = cf.font_id "
            "WHERE cf.comparison_id = ? ORDER BY cf.position",
            (comparison["id"],),
        )
        record = {key: _json_field(comparison[key]) for key in comparison.keys()}
        record["fonts"] = [_font_summary(f) for f in fonts]
        comparisons.append(record)

    # Moodboards - boards with every item (JSON content unwrapped), and
    # any uploaded images copied alongside so the snapshot is self-contained.
    moodboards = []
    for board in db.query("SELECT * FROM moodboard_boards WHERE project_id = ?", (project_id,)):
        items = db.query("SELECT * FROM moodboard_items WHERE board_id = ?", (board["id"],))
        moodboards.append(
            {
                **_row_to_plain_dict(board),
                "items": [
                    {**{k: _json_field(item[k]) for k in item.keys()}}
                    for item in items
                ],
            }
        )
    images_dir = runtime_dirs.moodboard_images_dir()
    images_copied: list[str] = []
    if images_dir.is_dir():
        import shutil

        for item in db.query(
            "SELECT content FROM moodboard_items mi JOIN moodboard_boards mb ON mb.id = mi.board_id "
            "WHERE mb.project_id = ?",
            (project_id,),
        ):
            try:
                # A stored item's content uses "path", not "image" - see
                # moodboard.uploadImage's return shape and how
                # Moodboards.tsx reads content.path. This used to read
                # the wrong key and always get None back, so this
                # "images copied alongside so the snapshot is
                # self-contained" step, despite its own docstring's
                # promise, silently copied zero images for every export,
                # ever. Fixing the key makes this reachable with a real,
                # DB-stored value again - and since update_item_content()
                # lets that value be set to anything at all afterward,
                # reference needs the same treatment _safe_filename
                # already gives it in moodboards.py's own get_image /
                # delete_item, or this reopens the exact path-escape
                # this file's sibling functions were fixed to close.
                reference = json.loads(item["content"]).get("path")
            except (json.JSONDecodeError, AttributeError):
                continue
            if not reference or isinstance(reference, bool):
                continue
            try:
                reference = _safe_filename(reference)
            except InvalidParamsError:
                continue  # malformed reference - skip it, don't fail the whole export
            source = images_dir / reference
            if source.is_file() and reference not in images_copied:
                destination = folder / "moodboard_images" / reference
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, destination)
                images_copied.append(reference)

    brand_systems = [
        {key: _json_field(row[key]) for key in row.keys()}
        for row in db.query("SELECT * FROM brand_systems WHERE project_id = ?", (project_id,))
    ]
    journal = [
        _row_to_plain_dict(row)
        for row in db.query("SELECT * FROM journal_entries WHERE project_id = ?", (project_id,))
    ]

    files = [
        write_json("project.json", {"project": _row_to_plain_dict(project), "exportedAt": timestamp}),
        write_json("comparisons.json", comparisons),
        write_json("moodboards.json", moodboards),
        write_json("brand_systems.json", brand_systems),
        write_json("journal.json", journal),
    ]

    try:
        os_reveal.open_folder(folder)
    except FileNotFoundError:
        pass  # export itself succeeded; not finding a file manager to show it in isn't fatal

    return {
        "path": str(folder),
        "files": files,
        "counts": {
            "comparisons": len(comparisons),
            "moodboards": len(moodboards),
            "brandSystems": len(brand_systems),
            "journalEntries": len(journal),
        },
    }


def add_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    project_id = params.get("projectId")
    font_id = params.get("fontId")
    if not project_id or not font_id:
        raise InvalidParamsError("project.addFont", '"projectId" and "fontId" are required')
    if db.query_one("SELECT id FROM projects WHERE id = ?", (project_id,)) is None:
        raise NotFoundError("Project", project_id)
    if db.query_one("SELECT id FROM fonts WHERE id = ?", (font_id,)) is None:
        raise NotFoundError("Font", font_id)
    db.execute(
        "INSERT OR IGNORE INTO project_fonts (project_id, font_id) VALUES (?, ?)",
        (project_id, font_id),
    )
    return {"projectId": project_id, "fontId": font_id}


def remove_font(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    project_id = params.get("projectId")
    font_id = params.get("fontId")
    if not project_id or not font_id:
        raise InvalidParamsError("project.removeFont", '"projectId" and "fontId" are required')
    db.execute(
        "DELETE FROM project_fonts WHERE project_id = ? AND font_id = ?",
        (project_id, font_id),
    )
    return {"projectId": project_id, "fontId": font_id}


def list_fonts(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    project_id = params.get("projectId")
    if not project_id:
        raise InvalidParamsError("project.listFonts", '"projectId" is required')
    rows = db.query(
        "SELECT f.* FROM project_fonts pf JOIN fonts f ON f.id = pf.font_id "
        "WHERE pf.project_id = ? ORDER BY f.file_name",
        (project_id,),
    )
    return {"fonts": [_font_summary(r) for r in rows]}


METHODS = {
    "project.list": list_,
    "project.create": create,
    "project.updateStatus": update_status,
    "project.update": update,
    "project.delete": delete,
    "project.export": export,
    "project.addFont": add_font,
    "project.removeFont": remove_font,
    "project.listFonts": list_fonts,
}
