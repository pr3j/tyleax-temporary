"""
Tyleax Core - Duplicate Detection

Part 8 lists six detection methods (Hash, Metadata, Internal IDs, Glyph
Comparison, File Size, User Rules) and is explicit that nothing gets
removed automatically - "Users may: Keep Both, Merge, Archive, Ignore,
Delete (manual confirmation required)." This module only reports;
Stage 4 doesn't implement an automatic resolution action, on purpose.

Two of the six methods ship now - hash (exact byte-for-byte duplicates)
and metadata (same family/style/weight/width found via different files,
which catches near-duplicates hash matching can't). Glyph comparison and
similarity-based "User Rules" are better suited to Stage 5, once the
Similarity Engine exists to share the underlying comparison logic with
rather than duplicating it here.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from core.database.db import Database
from core.fonts.metadata import hash_file


def find_exact_duplicates(db: Database, library_id: str | None = None) -> list[dict[str, Any]]:
    """Groups fonts sharing an identical file_hash - the same bytes on
    disk more than once, regardless of file name or location.

    file_hash is NULL for any row that predates this column (scanned
    before hashing existed, never re-scanned since) - SQL's GROUP BY
    treats every NULL as equal to every other NULL, so grouping directly
    on the raw column would report every single never-hashed font in a
    library as one giant "duplicate" of every other never-hashed font,
    whether or not they're remotely alike. Rows with a real hash are
    grouped in SQL as before; rows still missing one are hashed here on
    demand instead - the same on-demand approach organizer.py's own
    duplicate detection already uses for exactly this reason - so a
    library with old, never-rehashed entries still gets correct
    duplicate groups instead of one meaningless catch-all group.
    """
    where = "WHERE library_id = ?" if library_id else ""
    params = (library_id,) if library_id else ()
    and_or_where = "AND" if where else "WHERE"

    rows = db.query(
        f"""SELECT file_hash, GROUP_CONCAT(id) as ids, COUNT(*) as n
            FROM fonts {where} {and_or_where} file_hash IS NOT NULL
            GROUP BY file_hash HAVING n > 1""",
        params,
    )

    groups = []
    for row in rows:
        font_ids = row["ids"].split(",")
        fonts = db.query(
            f"SELECT id, file_path, file_name, library_id FROM fonts "
            f"WHERE id IN ({','.join('?' for _ in font_ids)})",
            font_ids,
        )
        groups.append(
            {
                "reason": "identical_file",
                "fileHash": row["file_hash"],
                "fonts": [
                    {"id": f["id"], "filePath": f["file_path"], "fileName": f["file_name"]}
                    for f in fonts
                ],
            }
        )

    unhashed = db.query(
        f"SELECT id, file_path, file_name, library_id FROM fonts {where} {and_or_where} file_hash IS NULL",
        params,
    )
    by_computed_hash: dict[str, list[Any]] = {}
    for row in unhashed:
        try:
            h = hash_file(Path(row["file_path"]))
        except OSError:
            continue  # file missing/unreadable - can't compare, so don't guess
        by_computed_hash.setdefault(h, []).append(row)
    for h, computed_group in by_computed_hash.items():
        if len(computed_group) > 1:
            groups.append(
                {
                    "reason": "identical_file",
                    "fileHash": h,
                    "fonts": [
                        {"id": f["id"], "filePath": f["file_path"], "fileName": f["file_name"]}
                        for f in computed_group
                    ],
                }
            )
    return groups


def find_metadata_duplicates(db: Database, library_id: str | None = None) -> list[dict[str, Any]]:
    """Groups fonts with matching family + style + weight + width but
    *different* file hashes - the same logical font shipped from two
    sources (e.g. downloaded twice, or bundled inside two different app
    installers), which hash-matching alone would miss entirely."""
    where = "WHERE library_id = ?" if library_id else ""
    params = (library_id,) if library_id else ()

    rows = db.query(
        f"""SELECT family_id, style_name, weight, width,
                   GROUP_CONCAT(DISTINCT file_hash) as hashes,
                   GROUP_CONCAT(id) as ids, COUNT(*) as n
            FROM fonts {where}
            GROUP BY family_id, style_name, weight, width
            HAVING n > 1 AND COUNT(DISTINCT file_hash) > 1""",
        params,
    )

    groups = []
    for row in rows:
        font_ids = row["ids"].split(",")
        fonts = db.query(
            f"SELECT id, file_path, file_name, file_hash FROM fonts "
            f"WHERE id IN ({','.join('?' for _ in font_ids)})",
            font_ids,
        )
        groups.append(
            {
                "reason": "same_style_different_file",
                "styleName": row["style_name"],
                "weight": row["weight"],
                "width": row["width"],
                "fonts": [
                    {
                        "id": f["id"],
                        "filePath": f["file_path"],
                        "fileName": f["file_name"],
                        "fileHash": f["file_hash"],
                    }
                    for f in fonts
                ],
            }
        )
    return groups
