"""RPC methods under the `jobs.*` namespace - the frontend's window into
the background job engine (core/jobs/manager.py). Stage 8 added the
lifecycle controls (pause/resume/cancel/retry) and the priority/
dependency/schedule fields; see manager.py's module docstring for the
scope decisions behind each one."""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database
from core.engine.errors import CoreError, InvalidParamsError, NotFoundError
from core.jobs.manager import JobManager

_manager: JobManager | None = None


def set_manager(manager: JobManager) -> None:
    global _manager
    _manager = manager


def _require_manager() -> JobManager:
    if _manager is None:
        raise CoreError(
            "The background job engine isn't ready yet.",
            reason="JobManager was never initialized.",
            suggestion="Restart Tyleax.",
            retryable=True,
        )
    return _manager


def _row_to_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "jobType": row["job_type"],
        "status": row["status"],
        "progress": row["progress"],
        "total": row["total"],
        "message": row["message"],
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "priority": row["priority"],
        "dependsOn": json.loads(row["depends_on"]) if row["depends_on"] else [],
        "scheduledFor": row["scheduled_for"],
        "result": json.loads(row["result"]) if row["result"] else None,
        "isPaused": bool(row["is_paused"]),
        "workflowRunId": row["workflow_run_id"],
    }


def start(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    job_type = params.get("jobType")
    if not job_type:
        raise InvalidParamsError("jobs.start", '"jobType" is required')
    manager = _require_manager()
    job_id = manager.start(
        job_type,
        params.get("params") or {},
        priority=int(params.get("priority", 0)),
        depends_on=params.get("dependsOn"),
        scheduled_for=params.get("scheduledFor"),
    )
    return {"id": job_id}


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    limit = params.get("limit", 50)
    status = params.get("status")
    if status:
        rows = db.query(
            "SELECT * FROM jobs WHERE status = ? ORDER BY created_at DESC LIMIT ?", (status, limit)
        )
    else:
        rows = db.query("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,))
    return {"jobs": [_row_to_dict(r) for r in rows]}


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    job_id = params.get("id")
    if not job_id:
        raise InvalidParamsError("jobs.get", '"id" is required')
    row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
    if row is None:
        raise NotFoundError("Job", job_id)
    return _row_to_dict(row)


def pause(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    job_id = params.get("id")
    if not job_id:
        raise InvalidParamsError("jobs.pause", '"id" is required')
    _require_manager().pause(job_id)
    return {"id": job_id}


def resume(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    job_id = params.get("id")
    if not job_id:
        raise InvalidParamsError("jobs.resume", '"id" is required')
    _require_manager().resume(job_id)
    return {"id": job_id}


def cancel(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    job_id = params.get("id")
    if not job_id:
        raise InvalidParamsError("jobs.cancel", '"id" is required')
    _require_manager().cancel(job_id)
    return {"id": job_id}


def retry(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    job_id = params.get("id")
    if not job_id:
        raise InvalidParamsError("jobs.retry", '"id" is required')
    new_id = _require_manager().retry(job_id)
    return {"id": new_id, "retriedFrom": job_id}


METHODS = {
    "jobs.start": start,
    "jobs.list": list_,
    "jobs.get": get,
    "jobs.pause": pause,
    "jobs.resume": resume,
    "jobs.cancel": cancel,
    "jobs.retry": retry,
}
