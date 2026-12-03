"""RPC methods under the `font.*` namespace."""

from __future__ import annotations

import base64
import json
from pathlib import Path
from typing import Any

from fontTools.ttLib import TTFont

from core.database.db import Database
from core.engine import os_reveal
from core.engine import runtime_dirs
from core.engine import trash
from core.engine.errors import CoreError, InvalidParamsError, NotFoundError
from core.fonts import activation, conversion, preview

_MIME_BY_FORMAT = {
    "ttf": "font/ttf",
    "otf": "font/otf",
    "woff2": "font/woff2",
    "ttc": "font/ttf",  # served as an extracted single-font TTF - see get_font_face()
}


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "libraryId": row["library_id"],
        "familyId": row["family_id"],
        "filePath": row["file_path"],
        "fileName": row["file_name"],
        "format": row["format"],
        "collectionIndex": row["collection_index"],
        "styleName": row["style_name"],
        "weight": row["weight"],
        "width": row["width"],
        "isItalic": bool(row["is_italic"]),
        "isVariable": bool(row["is_variable"]),
        "variableAxes": json.loads(row["variable_axes"]) if row["variable_axes"] else [],
        "version": row["version"],
        "designer": row["designer"],
        "foundry": row["foundry"],
        "license": row["license"],
        "unicodeCoverage": json.loads(row["unicode_coverage"]) if row["unicode_coverage"] else {},
        "openTypeFeatures": json.loads(row["opentype_features"]) if row["opentype_features"] else [],
        "glyphCount": row["glyph_count"],
        "fileSize": row["file_size"],
        "isFavorite": bool(row["is_favorite"]),
        "userNotes": row["user_notes"],
        "createdAt": row["created_at"],
        "indexedAt": row["indexed_at"],
        "activatedAt": row["activated_at"],
        "activationCount": row["activation_count"] or 0,
    }


def _build_filter(db: Database, params: dict[str, Any]) -> tuple[str, list[Any], int | None]:
    """Builds WHERE clause and args for font queries. Returns
    (where_sql, args, pre_filtered_total) where pre_filtered_total is
    the count before pagination, or None if no FTS filtering was applied."""
    library_id = params.get("libraryId")
    family_id = params.get("familyId")
    query = params.get("query")
    tag_ids = params.get("tagIds")
    if isinstance(tag_ids, str):
        tag_ids = [tag_ids]

    conditions: list[str] = []
    args: list[Any] = []
    pre_total: int | None = None

    if library_id:
        conditions.append("library_id = ?")
        args.append(library_id)
    if family_id:
        conditions.append("family_id = ?")
        args.append(family_id)
    if tag_ids:
        placeholders = ",".join("?" for _ in tag_ids)
        conditions.append(f"id IN (SELECT font_id FROM font_tags WHERE tag_id IN ({placeholders}))")
        args.extend(tag_ids)
    if query:
        matching_ids = {
            r["font_id"]
            for r in db.query("SELECT font_id FROM fonts_fts WHERE fonts_fts MATCH ?", (f'"{query}"*',))
        }
        if not matching_ids:
            return "1=0", [], 0  # impossible condition = no results
        pre_total = len(matching_ids)
        placeholders = ",".join("?" for _ in matching_ids)
        conditions.append(f"id IN ({placeholders})")
        args.extend(matching_ids)

    where = " AND ".join(conditions) if conditions else "1=1"
    return where, args, pre_total


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    where, args, pre_total = _build_filter(db, params)

    limit = params.get("limit")
    offset = params.get("offset", 0)
    has_limit = limit is not None and limit > 0

    if pre_total is not None:
        total = pre_total
    else:
        row = db.query_one(f"SELECT COUNT(*) AS n FROM fonts WHERE {where}", args)
        total = row["n"] if row else 0

    sql = f"SELECT * FROM fonts WHERE {where} ORDER BY file_name"
    if has_limit:
        sql += f" LIMIT {int(limit)} OFFSET {int(offset)}"

    rows = db.query(sql, args)
    fonts = [_row_to_dict(r) for r in rows]

    return {"fonts": fonts, "total": total}


def count_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    where, args, pre_total = _build_filter(db, params)
    if pre_total is not None and pre_total == 0:
        return {"count": 0}
    row = db.query_one(f"SELECT COUNT(*) AS n FROM fonts WHERE {where}", args)
    return {"count": row["n"] if row else 0}


def activate(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("font.activate", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)
    if row["activated_at"]:
        # Already active - still count the activation click ("most used"
        # means the number of times this font was actually used/activated),
        # but there is nothing to install again.
        db.execute(
            "UPDATE fonts SET activation_count = COALESCE(activation_count, 0) + 1 WHERE id = ?",
            (font_id,),
        )
        row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
        return {"font": _row_to_dict(row)}

    font_name = row["file_name"].rsplit(".", 1)[0]
    try:
        activation.install_font(
            source=Path(row["file_path"]),
            font_id=font_id,
            font_name=font_name,
            format=row["format"],
            data_dir=runtime_dirs._require_data_dir(),
        )
    except Exception as exc:
        raise CoreError(
            "Could not activate this font.",
            reason=str(exc),
            suggestion=(
                "Check that the font file still exists and that Tyleax can write to your "
                "user fonts folder, then try again."
            ),
            retryable=False,
        ) from exc

    now = db.query_one("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS t")["t"]
    db.execute(
        "UPDATE fonts SET activated_at = ?, activation_count = COALESCE(activation_count, 0) + 1 WHERE id = ?",
        (now, font_id),
    )
    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    return {"font": _row_to_dict(row)}


def deactivate(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("font.deactivate", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)
    if not row["activated_at"]:
        return {"font": _row_to_dict(row)}

    font_name = row["file_name"].rsplit(".", 1)[0]
    activation.uninstall_font(
        font_id=font_id,
        font_name=font_name,
        format=row["format"],
        data_dir=runtime_dirs._require_data_dir(),
    )

    db.execute("UPDATE fonts SET activated_at = NULL WHERE id = ?", (font_id,))
    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    return {"font": _row_to_dict(row)}


def list_activated(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    library_id = params.get("libraryId")
    tag_ids = params.get("tagIds")
    if isinstance(tag_ids, str):
        tag_ids = [tag_ids]

    where = "activated_at IS NOT NULL"
    args: list[Any] = []
    if library_id:
        where += " AND library_id = ?"
        args.append(library_id)
    if tag_ids:
        placeholders = ",".join("?" for _ in tag_ids)
        where += f" AND id IN (SELECT font_id FROM font_tags WHERE tag_id IN ({placeholders}))"
        args.extend(tag_ids)

    total_row = db.query_one(f"SELECT COUNT(*) AS n FROM fonts WHERE {where}", args)
    sql = f"SELECT * FROM fonts WHERE {where} ORDER BY activated_at DESC"
    limit = params.get("limit")
    offset = params.get("offset", 0)
    if limit is not None and limit > 0:
        sql += f" LIMIT {int(limit)} OFFSET {int(offset)}"

    rows = db.query(sql, args)
    return {"fonts": [_row_to_dict(r) for r in rows], "total": total_row["n"] if total_row else 0}


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("font.get", '"id" is required')
    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)
    return {"font": _row_to_dict(row)}


def get_preview(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    text = params.get("text", preview.DEFAULT_TEXT)
    if not font_id:
        raise InvalidParamsError("font.getPreview", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    try:
        data_uri = preview.generate_preview_data_uri(
            Path(row["file_path"]),
            collection_index=row["collection_index"],
            text=text,
            cache_dir=runtime_dirs.preview_cache_dir(),
        )
    except preview.PreviewError as exc:
        raise CoreError(
            "Could not generate a preview for this font.",
            reason=str(exc),
            suggestion="The font file may be corrupted - try Repair from the Organizer.",
            retryable=False,
        ) from exc

    return {"id": font_id, "dataUri": data_uri}


def convert(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    target_format = params.get("targetFormat")
    if not font_id or not target_format:
        raise InvalidParamsError("font.convert", '"id" and "targetFormat" are required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    source = Path(row["file_path"])
    output = source.with_suffix(f".{target_format}")
    try:
        result = conversion.convert(source, target_format, output)
    except conversion.ConversionError as exc:
        raise CoreError(
            "Could not convert this font.",
            reason=str(exc),
            suggestion="Check that a file with the target name doesn't already exist.",
            retryable=True,
        ) from exc

    return {"outputPath": str(result)}


def get_font_face(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Returns the actual font file as a base64 data URI so the frontend
    can register it via @font-face and render live, interactive text -
    Comparison Studio's typography controls (size, color, spacing) need
    to update instantly, which a static preview image can't support.
    A .ttc's individual font gets extracted to a standalone file first,
    since @font-face has no equivalent of desktop apps' "pick font N
    from this collection."
    """
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("font.getFontFace", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    source = Path(row["file_path"])
    fmt = row["format"]

    try:
        if fmt == "ttc":
            extracted = runtime_dirs.preview_cache_dir() / f"{font_id}_face.ttf"
            if not extracted.exists():
                runtime_dirs.preview_cache_dir().mkdir(parents=True, exist_ok=True)
                ttfont = TTFont(str(source), fontNumber=row["collection_index"] or 0)
                ttfont.save(str(extracted))
                ttfont.close()
            font_bytes = extracted.read_bytes()
        else:
            font_bytes = source.read_bytes()
    except Exception as exc:
        raise CoreError(
            "Could not load this font's file for display.",
            reason=str(exc),
            suggestion="The font file may be missing or corrupted.",
            retryable=False,
        ) from exc

    encoded = base64.b64encode(font_bytes).decode("ascii")
    mime = _MIME_BY_FORMAT.get(fmt, "font/ttf")
    return {"fontId": font_id, "dataUri": f"data:{mime};base64,{encoded}", "format": fmt}


def reveal_in_explorer(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("font.revealInExplorer", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    path = Path(row["file_path"])

    try:
        if not path.exists():
            # The file may have moved or been organized since indexing -
            # open the library folder itself instead of failing silently.
            library = db.query_one("SELECT root_path FROM libraries WHERE id = ?", (row["library_id"],))
            if library and Path(library["root_path"]).exists():
                os_reveal.open_folder(Path(library["root_path"]))
                return {"ok": True, "fallback": True}
            raise NotFoundError("Font file", str(path))

        os_reveal.reveal_file(path)
        return {"ok": True}
    except FileNotFoundError as exc:
        raise CoreError(
            "Could not open your file manager.",
            reason=str(exc),
            suggestion="No supported file manager was found on this system.",
            retryable=False,
        ) from exc


def set_favorite(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    favorite = bool(params.get("favorite", False))
    if not font_id:
        raise InvalidParamsError("font.setFavorite", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    db.execute("UPDATE fonts SET is_favorite = ? WHERE id = ?", (1 if favorite else 0, font_id))
    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    return {"font": _row_to_dict(row)}


def rename(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Renames the font's file on disk (keeping its extension) and updates
    the database. Used from Font Manager to keep filenames clean - e.g. a
    library full of hashed downloads becomes human-readable."""
    font_id = params.get("id")
    new_name = (params.get("newName") or "").strip()
    if not font_id:
        raise InvalidParamsError("font.rename", '"id" is required')
    if not new_name:
        raise InvalidParamsError("font.rename", '"newName" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    source = Path(row["file_path"])
    ext = source.suffix or ".ttf"
    base = new_name.rsplit(".", 1)[0] if "." in new_name else new_name
    cleaned = "".join(c if c not in '<>:"/\\|?*' else "_" for c in base).strip() or source.stem
    target = source.with_name(cleaned + ext)
    if source == target:
        return {"font": _row_to_dict(row)}

    from core.engine import runtime_dirs
    from core.fonts.transactions import TransactionError, TransactionManager

    txn_manager = TransactionManager(runtime_dirs.transactions_dir())
    try:
        txn_manager.move(source, target, context=f"rename:{font_id}")
    except TransactionError as exc:
        raise CoreError(
            "Could not rename this font.",
            reason=str(exc),
            suggestion="Another file with that name may already exist in the folder.",
            retryable=True,
        ) from exc

    db.execute(
        "UPDATE fonts SET file_path = ?, file_name = ? WHERE id = ?",
        (str(target), target.name, font_id),
    )
    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    return {"font": _row_to_dict(row)}


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Deletes a font: the activated copy + registry entry first (if any),
    then the original file - into the OS trash/recycle bin, never
    permanently - and finally the database row (FKs cascade: tags,
    collection links, project links, journal links, relationships)."""
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("font.delete", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    if row["activated_at"]:
        activation.uninstall_font(
            font_id=font_id,
            font_name=row["file_name"].rsplit(".", 1)[0],
            format=row["format"],
            data_dir=runtime_dirs._require_data_dir(),
        )

    recycled = False
    if row["file_path"]:
        try:
            recycled = trash.send_to_trash(Path(row["file_path"]))
        except Exception as exc:
            import logging
            logging.getLogger("tyleax").warning("Recycle-bin delete failed for %s: %s", row["file_path"], exc)

    db.execute("DELETE FROM fonts WHERE id = ?", (font_id,))
    return {"id": font_id, "recycled": recycled}


METHODS = {
    "font.list": list_,
    "font.count": count_,
    "font.activate": activate,
    "font.deactivate": deactivate,
    "font.listActivated": list_activated,
    "font.get": get,
    "font.getPreview": get_preview,
    "font.convert": convert,
    "font.getFontFace": get_font_face,
    "font.revealInExplorer": reveal_in_explorer,
    "font.setFavorite": set_favorite,
    "font.rename": rename,
    "font.delete": delete,
}
