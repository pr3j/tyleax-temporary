"""
Tyleax Core - Disaster Recovery (Stage 10)

Time Machine (Stage 7) undoes individual file operations. This module is
the coarser-grained safety net Part 13 calls "Backup" / "Restore" and the
MVP checklist lists as "Disaster Recovery": whole-database backup,
integrity verification, and a staged-restore flow that survives a
restart safely - never overwriting the live database file while the
engine that reads it is still running.

Staged restore, specifically, cannot be "just a database row": by the
time anything reads one, the database it would be reading is the one
about to be replaced. So staging a restore writes a small JSON marker
next to the database instead (`staged_restore.json`), and
apply_staged_restore() runs from main.py *before* Database(...) is
constructed - see that module's docstring for the exact ordering.

Everything else here takes a Database normally and records what it did
in the `backups` table (schema v8), because a backup you can't see or
reason about later isn't meaningfully different from no backup at all -
the same principle Part 13's "Versioned Backups" section states
directly.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
import time
from pathlib import Path
from typing import Any

from core.database.db import Database

_data_dir: Path | None = None


def set_directories(data_dir: Path) -> None:
    """Called once from main.py, right after resolve_data_dir() runs -
    this module needs to know where `backups/` and `staged_restore.json`
    live, the same way jobs.set_manager() and ai.set_credential_store()
    hand a dependency to their RPC layer rather than reaching for a
    global Tyleax never told them about."""
    global _data_dir
    _data_dir = data_dir
    backups_dir().mkdir(parents=True, exist_ok=True)


def _require_data_dir() -> Path:
    if _data_dir is None:
        raise RuntimeError("recovery.set_directories() was never called")
    return _data_dir


def backups_dir() -> Path:
    return _require_data_dir() / "backups"


def staged_restore_marker_path() -> Path:
    return _require_data_dir() / "staged_restore.json"


def _checksum(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


# -- integrity --------------------------------------------------------------


def verify_backup_file(path: Path) -> dict[str, Any]:
    """Runs PRAGMA integrity_check against `path` without touching the
    live database. Handles both ways SQLite reports corruption: a
    healthy or mildly-damaged file returns rows ("ok" for healthy, a
    description per row otherwise); a severely corrupted file - or one
    that was never a SQLite database at all - raises
    sqlite3.DatabaseError directly instead of returning anything to
    check. Both paths end up as the same {"ok": bool, "issues": [...]}
    shape so callers never need to know which one happened.

    Deliberately opens a plain (not URI, not read-only) connection:
    integrity_check never writes, and a URI connection string would need
    per-platform escaping for paths with spaces or special characters -
    exactly the kind of thing Stage 10's cross-platform testing goal
    exists to catch before a user does."""
    if not path.exists():
        return {"ok": False, "issues": [f"{path.name} does not exist."]}

    try:
        conn = sqlite3.connect(str(path))
        try:
            rows = conn.execute("PRAGMA integrity_check").fetchall()
        finally:
            conn.close()
    except sqlite3.DatabaseError as exc:
        return {"ok": False, "issues": [str(exc)]}

    issues = [row[0] for row in rows if row[0] != "ok"]
    return {"ok": len(issues) == 0, "issues": issues}


def check_integrity(db: Database) -> dict[str, Any]:
    """Same check, against the live database this run already has open
    - reuses its existing connection rather than opening a second one
    to the same file."""
    rows = db.query("PRAGMA integrity_check")
    issues = [row[0] for row in rows if row[0] != "ok"]
    return {"ok": len(issues) == 0, "issues": issues}


# -- backups ------------------------------------------------------------


def create_backup(db: Database, *, source: str = "manual", notes: str | None = None) -> dict[str, Any]:
    if source not in ("manual", "automation", "safety"):
        raise ValueError(f'Unknown backup source "{source}"')

    # Deferred import: core.engine.methods's __init__ aggregates every
    # RPC namespace, including methods/recovery.py, which imports this
    # module - importing methods.system at this module's top level
    # would make that a circular import. See automation/actions.py's
    # module docstring for the same trade-off made the same way.
    from core.engine.methods import system as system_methods

    stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
    suffix = "-safety" if source == "safety" else ""
    dest = backups_dir() / f"tyleax-{stamp}{suffix}.db"
    db.backup_to(dest)

    backup_id = Database.new_id()
    db.execute(
        "INSERT INTO backups "
        "(id, file_path, size_bytes, checksum, app_version, db_schema_version, source, notes) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (
            backup_id,
            str(dest),
            dest.stat().st_size,
            _checksum(dest),
            system_methods.CORE_VERSION,
            db.schema_version(),
            source,
            notes,
        ),
    )
    return _backup_row_to_dict(db.query_one("SELECT * FROM backups WHERE id = ?", (backup_id,)))


def list_backups(db: Database) -> list[dict[str, Any]]:
    rows = db.query("SELECT * FROM backups ORDER BY created_at DESC")
    results = []
    for row in rows:
        entry = _backup_row_to_dict(row)
        entry["fileExists"] = Path(entry["filePath"]).exists()
        results.append(entry)
    return results


def delete_backup(db: Database, backup_id: str) -> None:
    row = db.query_one("SELECT * FROM backups WHERE id = ?", (backup_id,))
    if row is None:
        raise KeyError(backup_id)
    path = Path(row["file_path"])
    if path.exists():
        path.unlink()
    db.execute("DELETE FROM backups WHERE id = ?", (backup_id,))


def get_backup_summary(path: Path) -> dict[str, Any]:
    """Opens a backup .db file (read-only) and returns row counts for
    every workspace table, so the UI can show what data a backup
    contains - comparisons, collections, templates, moodboards, brand
    systems, journal entries, and fonts (path references only, never the
    actual font files)."""
    tables = {
        "fonts": "Fonts (paths only)",
        "comparisons": "Comparisons",
        "comparison_fonts": "Comparison font cards",
        "collections": "Collections",
        "collection_fonts": "Collection-font links",
        "templates": "Templates",
        "moodboard_boards": "Moodboards",
        "moodboard_items": "Moodboard items",
        "brand_systems": "Brand systems",
        "journal_entries": "Journal entries",
        "journal_entry_fonts": "Journal-font links",
        "font_dna": "Font DNA records",
        "font_tags": "Font tags",
        "font_relationships": "Font relationships",
        "projects": "Projects",
        "workflows": "Automation workflows",
    }
    summary: dict[str, Any] = {}
    try:
        conn = sqlite3.connect(str(path))
        conn.row_factory = sqlite3.Row
        try:
            for table, label in tables.items():
                try:
                    row = conn.execute(f"SELECT COUNT(*) AS n FROM \"{table}\"").fetchone()
                except sqlite3.OperationalError:
                    continue
                count = row["n"] if row else 0
                if count > 0:
                    summary[table] = {"label": label, "count": count}
            try:
                row = conn.execute(
                    "SELECT value FROM schema_meta WHERE key = 'schema_version'"
                ).fetchone()
                # This app's actual schema version lives in the schema_meta
                # table (see Database.schema_version()) - every migration,
                # CURRENT_SCHEMA_VERSION, everything reads from there.
                # PRAGMA user_version is a *different*, unrelated SQLite
                # mechanism that this codebase has never once set, so
                # reading it here (as this used to) always returned 0,
                # regardless of a backup's real schema version - and
                # DisasterRecoveryPanel.tsx displays that value directly
                # as "Schema v{n}", so every single backup showed "Schema
                # v0" in the UI no matter its actual version.
                summary["_schemaVersion"] = int(row[0]) if row and row[0].isdigit() else None
            except sqlite3.OperationalError:
                pass
        finally:
            conn.close()
    except sqlite3.DatabaseError:
        pass
    return summary


def _backup_row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "filePath": row["file_path"],
        "sizeBytes": row["size_bytes"],
        "checksum": row["checksum"],
        "appVersion": row["app_version"],
        "dbSchemaVersion": row["db_schema_version"],
        "source": row["source"],
        "notes": row["notes"],
        "createdAt": row["created_at"],
    }


def register_untracked_backups(db: Database) -> list[str]:
    """Finds .db files sitting in backups_dir() with no matching row in
    the `backups` table, and adds one for each. Exists for one case
    specifically: apply_staged_restore()'s pre-restore safety copy is
    written via a raw file copy *before* a Database connection even
    exists to record it through create_backup()'s normal path (see its
    own docstring, step 2) - without this, that file was invisible to
    Recovery Center's Backup History, findable only by someone who knew
    to go looking directly in the folder, which undermined the very
    "staging a restore is itself undoable" promise the safety copy
    exists to keep. Meant to be called once, right after opening the
    database, on every startup - cheap when (as on every normal run)
    there's nothing to reconcile, and it also heals any safety backup
    orphaned by a restore applied before this function existed.
    Returns the ids of any newly-registered rows."""
    from core.engine.methods import system as system_methods

    if not backups_dir().exists():
        return []

    known_paths = {row["file_path"] for row in db.query("SELECT file_path FROM backups")}
    registered: list[str] = []
    for path in sorted(backups_dir().glob("tyleax-*.db")):
        if str(path) in known_paths:
            continue
        verification = verify_backup_file(path)
        if not verification["ok"]:
            continue  # can't even read it - don't pretend it's a usable backup

        schema_version = None
        try:
            conn = sqlite3.connect(str(path))
            try:
                row = conn.execute("SELECT value FROM schema_meta WHERE key = 'schema_version'").fetchone()
                schema_version = row[0] if row else None
            finally:
                conn.close()
        except sqlite3.DatabaseError:
            pass

        backup_id = Database.new_id()
        source = "safety" if path.stem.endswith("-safety") else "manual"
        db.execute(
            "INSERT INTO backups "
            "(id, file_path, size_bytes, checksum, app_version, db_schema_version, source, notes) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (
                backup_id,
                str(path),
                path.stat().st_size,
                _checksum(path),
                system_methods.CORE_VERSION,
                schema_version,
                source,
                "Automatically registered - found on disk without a backup record.",
            ),
        )
        registered.append(backup_id)
    return registered


# -- staged restore -----------------------------------------------------


def stage_restore(db: Database, backup_id: str) -> dict[str, Any]:
    """Validates a backup and marks it to be restored the next time
    Tyleax starts. Never touches the live database file directly - see
    apply_staged_restore() for why that has to wait until next launch."""
    row = db.query_one("SELECT * FROM backups WHERE id = ?", (backup_id,))
    if row is None:
        raise KeyError(backup_id)

    path = Path(row["file_path"])
    verification = verify_backup_file(path)
    if not verification["ok"]:
        raise ValueError(f"Refusing to stage a corrupted backup: {'; '.join(verification['issues'])}")

    staged_restore_marker_path().write_text(
        json.dumps(
            {
                "backupId": backup_id,
                "backupPath": str(path),
                "stagedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            }
        ),
        encoding="utf-8",
    )
    return {"staged": True, "backupId": backup_id, "backupPath": str(path)}


def get_staged_restore() -> dict[str, Any] | None:
    marker = staged_restore_marker_path()
    if not marker.exists():
        return None
    return json.loads(marker.read_text(encoding="utf-8"))


def cancel_staged_restore() -> bool:
    marker = staged_restore_marker_path()
    if not marker.exists():
        return False
    marker.unlink()
    return True


def apply_staged_restore(data_dir: Path, db_path: Path, logger) -> bool:
    """Runs in main.py *before* Database(db_path) is constructed. Returns
    False immediately if nothing is staged - the common case, and the
    only one that doesn't touch the filesystem at all.

    When something is staged:
      1. re-verify the staged backup - it's had time to go stale, be
         deleted, or be edited since staging, and a restore is exactly
         the wrong moment to trust a check that's gone stale itself
      2. take a safety backup of the *current* live database first, so
         staging a restore is itself undoable
      3. copy the staged backup over the live database path
      4. remove the staged-restore marker, so a crash mid-restore can't
         loop forever re-applying the same restore on every subsequent
         launch
    """
    marker_path = data_dir / "staged_restore.json"
    if not marker_path.exists():
        return False

    staged = json.loads(marker_path.read_text(encoding="utf-8"))
    backup_path = Path(staged["backupPath"])

    verification = verify_backup_file(backup_path)
    if not verification["ok"]:
        logger.error(
            "Staged restore at %s failed re-verification (%s) - cancelling the restore "
            "and leaving the current database untouched.",
            backup_path,
            "; ".join(verification["issues"]),
        )
        marker_path.unlink()
        return False

    if db_path.exists():
        safety_dir = data_dir / "backups"
        safety_dir.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
        safety_path = safety_dir / f"tyleax-{stamp}-safety.db"
        shutil.copy2(db_path, safety_path)
        logger.info("Safety backup of the current database written to %s before restoring", safety_path)

    shutil.copy2(backup_path, db_path)
    logger.warning("Restored database from staged backup %s", backup_path)
    marker_path.unlink()
    return True
