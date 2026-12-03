"""RPC methods under the `moodboard.*` namespace."""

from __future__ import annotations

import base64
import json
import uuid
from pathlib import Path
from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError
from core.engine import runtime_dirs

VALID_ITEM_TYPES = {"text", "color", "font_sample", "image"}
MAX_IMAGE_BYTES = 10 * 1024 * 1024  # 10 MB


def _safe_filename(raw: str) -> str:
    """Strips any directory component from a filename or extension
    before it ever reaches the filesystem.

    Every path this module touches under moodboard_images_dir() is meant
    to be nothing more than a bare filename upload_image() generated
    itself (a uuid4 hex plus extension, no directory component ever
    intended) - but naively joining a caller-supplied string onto that
    base directory lets pathlib's own semantics defeat that assumption
    completely: Path(base) / "/etc/passwd" silently discards `base` and
    returns "/etc/passwd" outright, and "../../etc/passwd" escapes it
    just as easily once the OS resolves the ".." components on open().
    Confirmed exploitable on all three call sites this guards - get_image
    (arbitrary file read), delete_item (arbitrary file delete via a
    manipulated item's stored content.path), and upload_image's
    `extension` param (arbitrary file write: a "/"-laden extension like
    "png/../../etc/cron.d/evil" gets parsed as multiple path segments by
    the very same join, landing attacker-controlled bytes anywhere on
    disk the process can write). Path(...).name reduces any of these to
    just their final component - on whichever platform the process is
    actually running on, since pathlib picks the right separator rules
    for it - so the result can only ever be a plain filename.
    """
    name = Path(raw).name
    if not name or name in (".", ".."):
        raise InvalidParamsError("moodboard", "invalid file name")
    return name


def _board_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "name": row["name"],
        "projectId": row["project_id"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def _item_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "boardId": row["board_id"],
        "itemType": row["item_type"],
        "content": json.loads(row["content"]),
        "x": row["x"],
        "y": row["y"],
        "width": row["width"],
        "height": row["height"],
        "zIndex": row["z_index"],
    }


def create_board(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    if not name:
        raise InvalidParamsError("moodboard.createBoard", '"name" is required')

    board_id = Database.new_id()
    db.execute(
        "INSERT INTO moodboard_boards (id, name, project_id) VALUES (?, ?, ?)",
        (board_id, name, params.get("projectId")),
    )
    row = db.query_one("SELECT * FROM moodboard_boards WHERE id = ?", (board_id,))
    events.emit(db, "moodboard.created", {"id": board_id, "name": name})
    return {"board": _board_row_to_dict(row)}


def list_boards(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM moodboard_boards ORDER BY updated_at DESC")
    return {"boards": [_board_row_to_dict(r) for r in rows]}


def delete_board(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    board_id = params.get("id")
    if not board_id:
        raise InvalidParamsError("moodboard.deleteBoard", '"id" is required')
    db.execute("DELETE FROM moodboard_boards WHERE id = ?", (board_id,))
    return {"id": board_id}


def list_items(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    board_id = params.get("boardId")
    if not board_id:
        raise InvalidParamsError("moodboard.listItems", '"boardId" is required')
    rows = db.query("SELECT * FROM moodboard_items WHERE board_id = ? ORDER BY z_index", (board_id,))
    return {"items": [_item_row_to_dict(r) for r in rows]}


def add_item(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    board_id = params.get("boardId")
    item_type = params.get("itemType")
    content = params.get("content")
    if not board_id or item_type not in VALID_ITEM_TYPES or content is None:
        raise InvalidParamsError(
            "moodboard.addItem",
            f'"boardId" and "content" are required, "itemType" must be one of {sorted(VALID_ITEM_TYPES)}',
        )

    max_z = db.query_one(
        "SELECT COALESCE(MAX(z_index), -1) as m FROM moodboard_items WHERE board_id = ?", (board_id,)
    )["m"]

    item_id = Database.new_id()
    db.execute(
        """INSERT INTO moodboard_items (id, board_id, item_type, content, x, y, width, height, z_index)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            item_id, board_id, item_type, json.dumps(content),
            params.get("x", 40), params.get("y", 40),
            params.get("width", 200), params.get("height", 120),
            max_z + 1,
        ),
    )
    db.execute(
        "UPDATE moodboard_boards SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        (board_id,),
    )
    row = db.query_one("SELECT * FROM moodboard_items WHERE id = ?", (item_id,))
    return {"item": _item_row_to_dict(row)}


def update_item_position(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    item_id = params.get("id")
    if not item_id:
        raise InvalidParamsError("moodboard.updateItemPosition", '"id" is required')
    if db.query_one("SELECT id FROM moodboard_items WHERE id = ?", (item_id,)) is None:
        raise NotFoundError("Moodboard item", item_id)

    fields, values = [], []
    for key, column in (("x", "x"), ("y", "y"), ("width", "width"), ("height", "height")):
        if key in params:
            fields.append(f"{column} = ?")
            values.append(params[key])
    if not fields:
        raise InvalidParamsError("moodboard.updateItemPosition", "at least one of x/y/width/height is required")

    values.append(item_id)
    db.execute(f"UPDATE moodboard_items SET {', '.join(fields)} WHERE id = ?", values)
    row = db.query_one("SELECT * FROM moodboard_items WHERE id = ?", (item_id,))
    return {"item": _item_row_to_dict(row)}


def delete_item(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    item_id = params.get("id")
    if not item_id:
        raise InvalidParamsError("moodboard.deleteItem", '"id" is required')
    row = db.query_one("SELECT item_type, content FROM moodboard_items WHERE id = ?", (item_id,))
    if row and row["item_type"] == "image":
        content = json.loads(row["content"])
        path = content.get("path")
        if path:
            img_file = runtime_dirs.moodboard_images_dir() / _safe_filename(path)
            if img_file.exists():
                img_file.unlink()
    db.execute("DELETE FROM moodboard_items WHERE id = ?", (item_id,))
    return {"id": item_id}


def get_image(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Returns a base64 data URI for a moodboard image so the frontend
    can render it in an <img> tag. The image path is the filename stored
    in the item's content JSON."""
    path = params.get("path")
    if not path:
        raise InvalidParamsError("moodboard.getImage", '"path" is required')
    img_file = runtime_dirs.moodboard_images_dir() / _safe_filename(path)
    if not img_file.exists():
        raise NotFoundError("Moodboard image", path)
    raw = img_file.read_bytes()
    ext = img_file.suffix.lstrip(".") or "png"
    encoded = base64.b64encode(raw).decode("ascii")
    return {"dataUri": f"data:image/{ext};base64,{encoded}"}


def update_item_content(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    item_id = params.get("id")
    content = params.get("content")
    if not item_id or content is None:
        raise InvalidParamsError("moodboard.updateItemContent", '"id" and "content" are required')
    if db.query_one("SELECT id FROM moodboard_items WHERE id = ?", (item_id,)) is None:
        raise NotFoundError("Moodboard item", item_id)
    db.execute(
        "UPDATE moodboard_items SET content = ? WHERE id = ?",
        (json.dumps(content), item_id),
    )
    row = db.query_one("SELECT * FROM moodboard_items WHERE id = ?", (item_id,))
    return {"item": _item_row_to_dict(row)}


def upload_image(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Accepts a base64-encoded image, saves it to the moodboard images
    directory, and returns a content dict suitable for add_item's
    ``content`` parameter when itemType is ``image``."""
    data = params.get("data")
    if not data:
        raise InvalidParamsError("moodboard.uploadImage", '"data" (base64 image) is required')

    raw = base64.b64decode(data)
    if len(raw) > MAX_IMAGE_BYTES:
        raise InvalidParamsError(
            "moodboard.uploadImage",
            f"Image exceeds {MAX_IMAGE_BYTES // (1024 * 1024)} MB limit",
        )

    ext = params.get("extension", "png").lstrip(".") or "png"
    filename = _safe_filename(f"{uuid.uuid4().hex}.{ext}")
    dest = runtime_dirs.moodboard_images_dir() / filename
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(raw)

    return {"content": {"path": filename, "mime": f"image/{ext}"}}


METHODS = {
    "moodboard.createBoard": create_board,
    "moodboard.listBoards": list_boards,
    "moodboard.deleteBoard": delete_board,
    "moodboard.listItems": list_items,
    "moodboard.addItem": add_item,
    "moodboard.uploadImage": upload_image,
    "moodboard.getImage": get_image,
    "moodboard.updateItemPosition": update_item_position,
    "moodboard.updateItemContent": update_item_content,
    "moodboard.deleteItem": delete_item,
}
