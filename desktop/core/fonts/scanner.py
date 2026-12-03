"""
Tyleax Core - Library Scanner

Walks a library's root folder, finds font files, extracts metadata for
each, and upserts the results into `fonts`/`families`. This is what
finally puts real rows into tables Stage 1 created and Stage 3 built a
search index for - everything downstream (duplicates, previews,
conversion) depends on this having run first.

Runs as a background job (Stage 2's JobManager) since scanning a real
library can take a while; see core/jobs/handlers.py's `library.scan`.
"""

from __future__ import annotations

import json
import logging
import sqlite3
from pathlib import Path
from typing import Callable

from core.database.db import Database
from core.engine import events
from core.fonts.metadata import FontParseError, count_collection_fonts, extract_metadata

FONT_EXTENSIONS = {".ttf", ".otf", ".woff", ".woff2", ".ttc"}
ProgressReporter = Callable[[int, int, str], None]

# How often a running scan re-checks that its library still exists: deleting
# a library mid-scan would otherwise burn through every remaining file just
# to die on a raw FOREIGN KEY error at the next family insert.
STALE_LIBRARY_CHECK_EVERY = 200


class LibraryGoneError(ValueError):
    """The scanned library was deleted while the scan was running (or the
    scan was started for an id with no library behind it). Raised instead of
    letting a bare sqlite IntegrityError reach the job report."""


def find_font_files(root: Path) -> list[Path]:
    if not root.is_dir():
        return []
    return sorted(p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in FONT_EXTENSIONS)


def _find_or_create_family(db: Database, library_id: str, name: str, foundry: str | None) -> str:
    row = db.query_one(
        "SELECT id FROM families WHERE library_id = ? AND name = ?", (library_id, name)
    )
    if row is not None:
        return row["id"]

    family_id = Database.new_id()
    try:
        db.execute(
            "INSERT INTO families (id, library_id, name, foundry) VALUES (?, ?, ?, ?)",
            (family_id, library_id, name, foundry),
        )
    except sqlite3.IntegrityError as exc:
        # Almost certainly the library row vanished between the scan's first
        # lookup and this insert (deleted mid-scan): re-check and say so
        # plainly instead of reporting "FOREIGN KEY constraint failed".
        if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
            raise LibraryGoneError(
                f"Library {library_id} no longer exists - "
                "it was likely deleted while the scan was running"
            ) from exc
        raise
    return family_id


def _upsert_font(
    db: Database,
    library_id: str,
    family_id: str,
    path: Path,
    meta,
    *,
    existing_font_id: str | None = None,
) -> tuple[str, bool]:
    """Returns (font_id, is_new) - Stage 8 needs to tell a first-time
    import apart from a re-scan of a font already on file, since only
    the former should be able to fire a "Font Added" automation trigger.

    Pass existing_font_id when the caller already knows exactly which
    row this is (rescan_one does, by id) rather than relying on this
    function to re-derive it - the lookup below can only identify a row
    by (library_id, file_path, collection_index), and rescan_one calls
    extract_metadata() without a collection_index, which would make a
    collection member look for the wrong row (collection_index IS NULL)
    and get itself inserted as a spurious new one instead of updated.
    """
    if existing_font_id is not None:
        existing_id = existing_font_id
    else:
        # Collection files (.ttc) put every member at the same
        # file_path, distinguished only by collection_index - matching
        # on file_path alone (as this used to) meant scanning a 3-font
        # collection quietly collapsed to a single DB row, since each
        # member after the first "found" the previous one and
        # overwrote it instead of getting its own row. IS (not =) is
        # required here since collection_index is NULL for every
        # ordinary, non-collection font, and NULL = NULL is never true
        # in SQL.
        existing = db.query_one(
            "SELECT id FROM fonts WHERE library_id = ? AND file_path = ? AND collection_index IS ?",
            (library_id, str(path), meta.collection_index),
        )
        existing_id = existing["id"] if existing else None
    font_id = existing_id or Database.new_id()

    values = (
        family_id,
        str(path),
        path.name,
        meta.format,
        meta.collection_index,
        meta.style_name,
        meta.weight,
        meta.width,
        int(meta.is_italic),
        int(meta.is_variable),
        json.dumps(meta.variable_axes),
        meta.version,
        meta.designer,
        meta.foundry,
        meta.license,
        json.dumps(meta.unicode_coverage),
        meta.primary_script,
        json.dumps(meta.opentype_features),
        meta.glyph_count,
        meta.file_size,
        meta.file_hash,
    )

    if existing_id:
        db.execute(
            """UPDATE fonts SET
                family_id = ?, file_path = ?, file_name = ?, format = ?, collection_index = ?,
                style_name = ?, weight = ?, width = ?, is_italic = ?, is_variable = ?,
                variable_axes = ?, version = ?, designer = ?, foundry = ?, license = ?,
                unicode_coverage = ?, primary_script = ?, opentype_features = ?, glyph_count = ?, file_size = ?,
                file_hash = ?, modified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                indexed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
               WHERE id = ?""",
            values + (font_id,),
        )
    else:
        db.execute(
            """INSERT INTO fonts (
                id, library_id, family_id, file_path, file_name, format, collection_index,
                style_name, weight, width, is_italic, is_variable, variable_axes, version,
                designer, foundry, license, unicode_coverage, primary_script, opentype_features, glyph_count,
                file_size, file_hash, indexed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))""",
            (font_id, library_id) + values,
        )

    return font_id, existing_id is None


def rescan_one(db: Database, library_id: str, font_id: str) -> str | None:
    """Re-extracts metadata for a single already-indexed font and
    refreshes its row - for an in-place content change at the same
    path (e.g. repair.apply() replacing the original file after a
    successful repair) where re-running a full library scan would be
    overkill just to pick up one font's corrected name-table data.

    Not collection-aware: like the rest of repair.py, this assumes one
    font per file. Returns the font's id (unchanged) on success, or
    None if its row or underlying file no longer exists.
    """
    row = db.query_one("SELECT file_path FROM fonts WHERE id = ? AND library_id = ?", (font_id, library_id))
    if row is None:
        return None
    path = Path(row["file_path"])
    if not path.exists():
        return None
    try:
        meta = extract_metadata(path)
    except FontParseError:
        return None
    family_id = _find_or_create_family(db, library_id, meta.family_name, meta.foundry)
    updated_id, _ = _upsert_font(db, library_id, family_id, path, meta, existing_font_id=font_id)
    return updated_id


def scan_library(
    db: Database,
    library_id: str,
    logger: logging.Logger,
    report_progress: ProgressReporter | None = None,
) -> dict:
    """Scans one library end to end. Returns a summary dict; individual
    file failures are collected and reported rather than aborting the
    whole scan - one corrupt font shouldn't block a thousand good ones."""
    row = db.query_one("SELECT * FROM libraries WHERE id = ?", (library_id,))
    if row is None:
        raise ValueError(f"Library not found: {library_id}")

    root = Path(row["root_path"])
    files = find_font_files(root)
    total = len(files)
    indexed, failed = 0, []
    added_font_ids: list[str] = []

    for i, path in enumerate(files, start=1):
        if i % STALE_LIBRARY_CHECK_EVERY == 1:
            if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
                raise LibraryGoneError(
                    f"Library {library_id} no longer exists - "
                    "it was likely deleted while the scan was running"
                )
        try:
            if path.suffix.lower() == ".ttc":
                # Each font inside a collection becomes its own row,
                # sharing the same file_path but a distinct collection_index.
                count = count_collection_fonts(path)
                for idx in range(count):
                    meta = extract_metadata(path, collection_index=idx)
                    family_id = _find_or_create_family(db, library_id, meta.family_name, meta.foundry)
                    font_id, is_new = _upsert_font(db, library_id, family_id, path, meta)
                    if is_new:
                        added_font_ids.append(font_id)
            else:
                meta = extract_metadata(path)
                family_id = _find_or_create_family(db, library_id, meta.family_name, meta.foundry)
                font_id, is_new = _upsert_font(db, library_id, family_id, path, meta)
                if is_new:
                    added_font_ids.append(font_id)
            indexed += 1
        except FontParseError as exc:
            # Log the *message*, never the exception object: a record that
            # keeps `exc` alive also keeps its chained traceback alive -
            # including fontTools' TTFont/SFNTReader frames and the still-open
            # handle on this very file. Any handler that retains records (a
            # log panel, pytest's capture) would then hold the font open, and
            # on Windows a later Organizer move of it fails with
            # "being used by another process" (WinError 32).
            logger.warning("Scan issue for %s: %s", path, str(exc))
            failed.append({"path": str(path), "reason": str(exc)})

        if report_progress:
            report_progress(i, total, f"Scanned {path.name}")

    db.execute(
        "UPDATE libraries SET last_scanned_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
        (library_id,),
    )

    # A single batched event rather than one per font - a first scan of a
    # library with several thousand fonts would otherwise write several
    # thousand event_log rows and could fire a "Font Added" workflow that
    # many times in a burst. Stage 8's automation engine treats a
    # `font.added` trigger as "iterate this event's addedFontIds",
    # producing one workflow run per scan rather than one per font - see
    # core/automation/engine.py.
    events.emit(
        db,
        "library.scanCompleted",
        {
            "libraryId": library_id,
            "addedFontIds": added_font_ids,
            "filesFound": total,
            "indexed": indexed,
            "failedCount": len(failed),
        },
    )

    return {
        "libraryId": library_id,
        "filesFound": total,
        "indexed": indexed,
        "failed": failed,
    }
