"""RPC methods under the `recovery.*` namespace - Stage 10's Disaster
Recovery panel in Recovery Center. Thin by design: all the actual backup/
restore/integrity logic lives in core/recovery, exactly the same split as
core/automation + methods/automation.py. This file's only job is turning
that module's plain exceptions into the CoreError shape Part 3's Error
Philosophy requires at the RPC boundary."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from core.database.db import Database
from core.engine import events
from core.engine.errors import InvalidParamsError, NotFoundError
from core import recovery as recovery_module


def set_directories(data_dir: Path) -> None:
    """Called once from main.py - see core/recovery's own set_directories
    for why this needs a directory the RPC dispatch signature (db, params)
    never carries on its own. This module holds no copy of its own; every
    handler below delegates straight to core.recovery, which is the one
    that actually needs to remember it between calls."""
    recovery_module.set_directories(data_dir)


def check_integrity(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return recovery_module.check_integrity(db)


def create_backup(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    notes = params.get("notes")
    try:
        result = recovery_module.create_backup(db, source="manual", notes=notes)
    except ValueError as exc:
        raise InvalidParamsError("recovery.createBackup", str(exc)) from exc
    events.emit(db, "recovery.backupCreated", {"id": result["id"], "source": "manual"})
    return {"backup": result}


def list_backups(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    backups = recovery_module.list_backups(db)
    return {"backups": backups}


def get_backup_summary(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    backup_id = params.get("id")
    if not backup_id:
        raise InvalidParamsError("recovery.getBackupSummary", '"id" is required')
    row = db.query_one("SELECT file_path FROM backups WHERE id = ?", (backup_id,))
    if row is None:
        raise NotFoundError("Backup", backup_id)
    summary = recovery_module.get_backup_summary(Path(row["file_path"]))
    return {"summary": summary}


def delete_backup(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    backup_id = params.get("id")
    if not backup_id:
        raise InvalidParamsError("recovery.deleteBackup", '"id" is required')
    try:
        recovery_module.delete_backup(db, backup_id)
    except KeyError as exc:
        raise NotFoundError("Backup", backup_id) from exc
    return {"id": backup_id}


def verify_backup(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    backup_id = params.get("id")
    if not backup_id:
        raise InvalidParamsError("recovery.verifyBackup", '"id" is required')
    row = db.query_one("SELECT file_path FROM backups WHERE id = ?", (backup_id,))
    if row is None:
        raise NotFoundError("Backup", backup_id)
    return recovery_module.verify_backup_file(Path(row["file_path"]))


def stage_restore(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    backup_id = params.get("id")
    if not backup_id:
        raise InvalidParamsError("recovery.stageRestore", '"id" is required')
    try:
        result = recovery_module.stage_restore(db, backup_id)
    except KeyError as exc:
        raise NotFoundError("Backup", backup_id) from exc
    except ValueError as exc:
        raise InvalidParamsError("recovery.stageRestore", str(exc)) from exc
    events.emit(db, "recovery.restoreStaged", {"backupId": backup_id})
    return result


def get_staged_restore(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    staged = recovery_module.get_staged_restore()
    return {"staged": staged}


def cancel_staged_restore(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    cancelled = recovery_module.cancel_staged_restore()
    return {"cancelled": cancelled}


METHODS = {
    "recovery.checkIntegrity": check_integrity,
    "recovery.createBackup": create_backup,
    "recovery.listBackups": list_backups,
    "recovery.deleteBackup": delete_backup,
    "recovery.verifyBackup": verify_backup,
    "recovery.stageRestore": stage_restore,
    "recovery.getStagedRestore": get_staged_restore,
    "recovery.cancelStagedRestore": cancel_staged_restore,
    "recovery.getBackupSummary": get_backup_summary,
}
