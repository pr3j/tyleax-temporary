"""RPC methods under the `workflow.*`, `schedule.*`, and `automation.*`
namespaces - Stage 8's Automation Engine, Scheduler, and the
introspection endpoints the Workflow Builder uses to populate its
trigger/condition/action pickers without hardcoding them twice."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any

from core.automation import conditions
from core.automation import plugins as plugin_module
from core.automation.actions import ACTIONS
from core.automation.engine import ALL_TRIGGER_TYPES, AutomationEngine
from core.automation.scheduler import Scheduler, compute_next_run, format_timestamp, validate_timezone
from core.database.db import Database
from core.engine.errors import CoreError, InvalidParamsError, NotFoundError

_engine: AutomationEngine | None = None
_scheduler: Scheduler | None = None


def set_engine(engine: AutomationEngine) -> None:
    global _engine
    _engine = engine


def set_scheduler(scheduler: Scheduler) -> None:
    global _scheduler
    _scheduler = scheduler


def _require_engine() -> AutomationEngine:
    if _engine is None:
        raise CoreError(
            "The automation engine isn't ready yet.",
            reason="AutomationEngine was never initialized.",
            suggestion="Restart Tyleax.",
            retryable=True,
        )
    return _engine


# -- Conversion helpers ---------------------------------------------------


def _row_to_workflow_dict(db: Database, row) -> dict[str, Any]:
    action_rows = db.query(
        "SELECT * FROM workflow_actions WHERE workflow_id = ? ORDER BY position ASC", (row["id"],)
    )
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "triggerType": row["trigger_type"],
        "triggerConfig": json.loads(row["trigger_config"]) if row["trigger_config"] else {},
        "conditionTree": json.loads(row["condition_tree"]) if row["condition_tree"] else None,
        "enabled": bool(row["enabled"]),
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "actions": [
            {
                "id": a["id"],
                "position": a["position"],
                "type": a["action_type"],
                "config": json.loads(a["action_config"]) if a["action_config"] else {},
            }
            for a in action_rows
        ],
    }


def _row_to_run_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "workflowId": row["workflow_id"],
        "status": row["status"],
        "triggerSource": row["trigger_source"],
        "triggerPayload": json.loads(row["trigger_payload"]) if row["trigger_payload"] else {},
        "triggerDepth": row["trigger_depth"],
        "jobId": row["job_id"],
        "error": row["error"],
        "startedAt": row["started_at"],
        "finishedAt": row["finished_at"],
    }


def _row_to_schedule_dict(row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "workflowId": row["workflow_id"],
        "scheduleType": row["schedule_type"],
        "config": json.loads(row["config"]) if row["config"] else {},
        "enabled": bool(row["enabled"]),
        "nextRunAt": row["next_run_at"],
        "lastRunAt": row["last_run_at"],
        "createdAt": row["created_at"],
    }


def _validate_workflow_payload(trigger_type: Any, condition_tree: Any, action_specs: Any) -> None:
    if trigger_type not in ALL_TRIGGER_TYPES:
        raise InvalidParamsError(
            "workflow.create", f'Unknown trigger type "{trigger_type}". See automation.getTriggerTypes.'
        )
    if condition_tree is not None:
        try:
            conditions.validate(condition_tree)
        except conditions.ConditionError as exc:
            raise InvalidParamsError("workflow.create", str(exc)) from exc
    if not isinstance(action_specs, list) or not action_specs:
        raise InvalidParamsError("workflow.create", "At least one action is required.")
    for spec in action_specs:
        if not isinstance(spec, dict) or spec.get("type") not in ACTIONS:
            raise InvalidParamsError(
                "workflow.create", f'Unknown action type "{spec.get("type") if isinstance(spec, dict) else spec}".'
            )


def _write_actions(db: Database, workflow_id: str, action_specs: list[dict[str, Any]]) -> None:
    db.execute("DELETE FROM workflow_actions WHERE workflow_id = ?", (workflow_id,))
    for position, spec in enumerate(action_specs):
        db.execute(
            "INSERT INTO workflow_actions (id, workflow_id, position, action_type, action_config) "
            "VALUES (?, ?, ?, ?, ?)",
            (Database.new_id(), workflow_id, position, spec["type"], json.dumps(spec.get("config") or {})),
        )


# -- workflow.* -------------------------------------------------------------


def create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    name = (params.get("name") or "").strip()
    trigger_type = params.get("triggerType")
    action_specs = params.get("actions") or []
    condition_tree = params.get("conditionTree")

    if not name:
        raise InvalidParamsError("workflow.create", '"name" is required')
    _validate_workflow_payload(trigger_type, condition_tree, action_specs)

    workflow_id = Database.new_id()
    db.execute(
        "INSERT INTO workflows (id, name, description, trigger_type, trigger_config, condition_tree, enabled) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (
            workflow_id, name, params.get("description"), trigger_type,
            json.dumps(params.get("triggerConfig") or {}),
            json.dumps(condition_tree) if condition_tree else None,
            int(bool(params.get("enabled", True))),
        ),
    )
    _write_actions(db, workflow_id, action_specs)
    row = db.query_one("SELECT * FROM workflows WHERE id = ?", (workflow_id,))
    return _row_to_workflow_dict(db, row)


def update(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    workflow_id = params.get("id")
    if not workflow_id:
        raise InvalidParamsError("workflow.update", '"id" is required')
    if db.query_one("SELECT id FROM workflows WHERE id = ?", (workflow_id,)) is None:
        raise NotFoundError("Workflow", workflow_id)

    name = (params.get("name") or "").strip()
    trigger_type = params.get("triggerType")
    action_specs = params.get("actions") or []
    condition_tree = params.get("conditionTree")

    if not name:
        raise InvalidParamsError("workflow.update", '"name" is required')
    _validate_workflow_payload(trigger_type, condition_tree, action_specs)

    db.execute(
        """UPDATE workflows SET name = ?, description = ?, trigger_type = ?, trigger_config = ?,
               condition_tree = ?, enabled = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?""",
        (
            name, params.get("description"), trigger_type, json.dumps(params.get("triggerConfig") or {}),
            json.dumps(condition_tree) if condition_tree else None,
            int(bool(params.get("enabled", True))), workflow_id,
        ),
    )
    _write_actions(db, workflow_id, action_specs)
    row = db.query_one("SELECT * FROM workflows WHERE id = ?", (workflow_id,))
    return _row_to_workflow_dict(db, row)


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    rows = db.query("SELECT * FROM workflows ORDER BY created_at DESC")
    return {"workflows": [_row_to_workflow_dict(db, r) for r in rows]}


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    workflow_id = params.get("id")
    if not workflow_id:
        raise InvalidParamsError("workflow.get", '"id" is required')
    row = db.query_one("SELECT * FROM workflows WHERE id = ?", (workflow_id,))
    if row is None:
        raise NotFoundError("Workflow", workflow_id)
    return _row_to_workflow_dict(db, row)


def delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    workflow_id = params.get("id")
    if not workflow_id:
        raise InvalidParamsError("workflow.delete", '"id" is required')
    db.execute("DELETE FROM workflows WHERE id = ?", (workflow_id,))  # cascades actions/runs/steps/schedules
    return {"id": workflow_id}


def run(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    workflow_id = params.get("id")
    if not workflow_id:
        raise InvalidParamsError("workflow.run", '"id" is required')
    if db.query_one("SELECT id FROM workflows WHERE id = ?", (workflow_id,)) is None:
        raise NotFoundError("Workflow", workflow_id)
    return _require_engine().run_manual(db, workflow_id)


def get_runs(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    limit = params.get("limit", 50)
    workflow_id = params.get("workflowId")
    if workflow_id:
        rows = db.query(
            "SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC LIMIT ?",
            (workflow_id, limit),
        )
    else:
        rows = db.query("SELECT * FROM workflow_runs ORDER BY started_at DESC LIMIT ?", (limit,))
    return {"runs": [_row_to_run_dict(r) for r in rows]}


def get_run_steps(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    run_id = params.get("runId")
    if not run_id:
        raise InvalidParamsError("workflow.getRunSteps", '"runId" is required')
    rows = db.query("SELECT * FROM workflow_run_steps WHERE run_id = ? ORDER BY step_index ASC", (run_id,))
    return {
        "steps": [
            {
                "id": r["id"],
                "stepIndex": r["step_index"],
                "type": r["step_type"],
                "label": r["label"],
                "entityId": r["entity_id"],
                "status": r["status"],
                "input": json.loads(r["input"]) if r["input"] else None,
                "output": json.loads(r["output"]) if r["output"] else None,
                "error": r["error"],
                "startedAt": r["started_at"],
                "finishedAt": r["finished_at"],
            }
            for r in rows
        ]
    }


def export_workflow(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    workflow_id = params.get("id")
    if not workflow_id:
        raise InvalidParamsError("workflow.export", '"id" is required')
    row = db.query_one("SELECT * FROM workflows WHERE id = ?", (workflow_id,))
    if row is None:
        raise NotFoundError("Workflow", workflow_id)
    data = _row_to_workflow_dict(db, row)
    for key in ("id", "createdAt", "updatedAt"):
        data.pop(key, None)
    for action in data["actions"]:
        action.pop("id", None)
    return {"workflow": data}


def import_workflow(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    data = params.get("workflow")
    if not isinstance(data, dict):
        raise InvalidParamsError("workflow.import", '"workflow" is required')
    # Imported workflows always start disabled, regardless of what the
    # exported JSON says - Part 12 is explicit that permission/approval
    # is never assumed, and a workflow from someone else acting on your
    # library unattended is exactly the case that principle is for.
    return create(
        db,
        {
            "name": data.get("name", "Imported Workflow"),
            "description": data.get("description"),
            "triggerType": data.get("triggerType"),
            "triggerConfig": data.get("triggerConfig"),
            "conditionTree": data.get("conditionTree"),
            "actions": [{"type": a.get("type"), "config": a.get("config")} for a in data.get("actions", [])],
            "enabled": False,
        },
    )


# -- automation.* introspection, for the Workflow Builder's pickers --------


def get_trigger_types(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return {"triggerTypes": ALL_TRIGGER_TYPES}


def get_action_types(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    plugin_action_types = [
        f"{slug}.{name}" for slug, names in plugin_module.available_actions(db).items() for name in names
    ]
    return {"actionTypes": sorted(ACTIONS.keys()), "pluginActionTypes": sorted(plugin_action_types)}


# -- schedule.* ---------------------------------------------------------


def _schedule_int(config: dict[str, Any], key: str, low: int, high: int) -> None:
    """Range-checks one optional integer field of a recurring schedule's
    config. An out-of-range value (say dayOfMonth 0) makes compute_next_run
    raise at every tick, so the schedule would never advance - better to
    refuse it at creation."""
    if key not in config:
        return
    raw = config[key]
    ok = not isinstance(raw, bool)
    value = 0
    if ok:
        try:
            value = int(raw)
            ok = value == float(raw)  # reject 9.5 rather than silently truncating it
        except (TypeError, ValueError):
            ok = False
    if not ok or not low <= value <= high:
        raise InvalidParamsError("schedule.create", f'"{key}" must be a whole number from {low} to {high}')


def schedule_create(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    workflow_id = params.get("workflowId")
    schedule_type = params.get("scheduleType")
    if not workflow_id or not schedule_type:
        raise InvalidParamsError("schedule.create", '"workflowId" and "scheduleType" are required')
    if db.query_one("SELECT id FROM workflows WHERE id = ?", (workflow_id,)) is None:
        raise NotFoundError("Workflow", workflow_id)

    config = params.get("config") or {}
    if not isinstance(config, dict):
        raise InvalidParamsError("schedule.create", '"config" must be an object')
    if "timezone" in config:
        # Reject typos up front: at tick time an unknown zone silently falls
        # back to UTC, which would quietly shift the schedule.
        try:
            validate_timezone(config["timezone"])
        except ValueError as exc:
            raise InvalidParamsError("schedule.create", str(exc)) from exc
    if schedule_type in ("daily", "weekly", "monthly"):
        _schedule_int(config, "hour", 0, 23)
        _schedule_int(config, "minute", 0, 59)
        if schedule_type == "weekly":
            _schedule_int(config, "dayOfWeek", 0, 6)
        if schedule_type == "monthly":
            _schedule_int(config, "dayOfMonth", 1, 31)
    next_run = compute_next_run(schedule_type, config, datetime.now(timezone.utc))
    schedule_id = Database.new_id()
    db.execute(
        "INSERT INTO schedules (id, workflow_id, schedule_type, config, enabled, next_run_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (
            schedule_id, workflow_id, schedule_type, json.dumps(config),
            int(bool(params.get("enabled", True))), format_timestamp(next_run) if next_run else None,
        ),
    )
    row = db.query_one("SELECT * FROM schedules WHERE id = ?", (schedule_id,))
    return _row_to_schedule_dict(row)


def schedule_list(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    workflow_id = params.get("workflowId")
    if workflow_id:
        rows = db.query(
            "SELECT * FROM schedules WHERE workflow_id = ? ORDER BY created_at DESC", (workflow_id,)
        )
    else:
        rows = db.query("SELECT * FROM schedules ORDER BY created_at DESC")
    return {"schedules": [_row_to_schedule_dict(r) for r in rows]}


def schedule_delete(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    schedule_id = params.get("id")
    if not schedule_id:
        raise InvalidParamsError("schedule.delete", '"id" is required')
    db.execute("DELETE FROM schedules WHERE id = ?", (schedule_id,))
    return {"id": schedule_id}


def schedule_set_enabled(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    schedule_id = params.get("id")
    enabled = params.get("enabled")
    if not schedule_id or enabled is None:
        raise InvalidParamsError("schedule.setEnabled", '"id" and "enabled" are required')
    db.execute("UPDATE schedules SET enabled = ? WHERE id = ?", (int(bool(enabled)), schedule_id))
    if enabled:
        _skip_missed_runs(db, schedule_id)
    return {"id": schedule_id, "enabled": bool(enabled)}


_RECURRING_TYPES = ("hourly", "interval", "daily", "weekly", "monthly")


def _skip_missed_runs(db: Database, schedule_id: str) -> None:
    """Turning a schedule back on means "from now on". Without this, a
    recurring schedule that sat disabled for days still carried its old,
    already-past next_run_at, so it was "due" immediately and fired once at
    an arbitrary moment. Only a stale time is recomputed - one still in the
    future is left alone. (A one-shot specific_date schedule is untouched:
    its single run is the point, not a recurring slot that was missed.)"""
    row = db.query_one("SELECT schedule_type, config, next_run_at FROM schedules WHERE id = ?", (schedule_id,))
    if row is None or row["schedule_type"] not in _RECURRING_TYPES or not row["next_run_at"]:
        return
    now = datetime.now(timezone.utc)
    if row["next_run_at"] > format_timestamp(now):
        return
    next_run = compute_next_run(row["schedule_type"], json.loads(row["config"] or "{}"), now)
    db.execute(
        "UPDATE schedules SET next_run_at = ? WHERE id = ?",
        (format_timestamp(next_run) if next_run else None, schedule_id),
    )


METHODS = {
    "workflow.create": create,
    "workflow.update": update,
    "workflow.list": list_,
    "workflow.get": get,
    "workflow.delete": delete,
    "workflow.run": run,
    "workflow.getRuns": get_runs,
    "workflow.getRunSteps": get_run_steps,
    "workflow.export": export_workflow,
    "workflow.import": import_workflow,
    "automation.getTriggerTypes": get_trigger_types,
    "automation.getActionTypes": get_action_types,
    "schedule.create": schedule_create,
    "schedule.list": schedule_list,
    "schedule.delete": schedule_delete,
    "schedule.setEnabled": schedule_set_enabled,
}
