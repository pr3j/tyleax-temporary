"""
Tyleax Core - Automation Engine (Stage 8)

Wires the pieces together: a workflow is a trigger_type, an optional
condition_tree, and an ordered list of actions. Execution rides on the
existing job engine - a workflow run IS a job (job_type
'automation.runWorkflow') - so it gets progress reporting, history,
and the concurrency limits Stage 2 already built, rather than a second
scheduling system living next to it.

## How a trigger fires a run

`AutomationEngine.on_event()` is registered with core.engine.events as
a subscriber (see main.py). It runs synchronously on whatever thread
emitted the event, so it does the cheapest possible thing: an indexed
SELECT for enabled workflows whose trigger_type matches, then hands
each match to the job engine and returns. Condition evaluation and
action execution happen later, on a job worker thread - never on the
thread that emitted the triggering event.

## The `font.added` derivation

There is no per-font `font.added` event (see core/fonts/scanner.py) -
it derives from `library.scanCompleted`'s `addedFontIds` list, one run
per scan event per matching workflow, iterating fonts *inside* that
run rather than firing once per font. A library's first scan can add
thousands of fonts; one event and one workflow_runs row per scan keeps
that from becoming thousands of event_log rows and thousands of run
records for something that happened once.

## The recursion guard

A workflow's action can cause another event a workflow (possibly the
same one) listens for - `tag.assign` emits `classification.tagged`
directly; `job.launch` (and the convenience actions built on it)
completes and emits `job.completed` on a different thread entirely.
Followed far enough, either is a cycle: workflow -> event -> workflow
-> event -> ... Two mechanisms cover both cases, since they don't
happen on the same thread:

  - Same-thread (an action fires an event synchronously, still inside
    this run's own call stack): a thread-local `_run_context` records
    the currently-executing run's depth; on_event() reads it directly.

  - Cross-thread (`job.launch` starts a second job that completes
    later, on a worker thread of its own): the completing job's
    `workflow_run_id` column points back at the run that launched it;
    on_event() looks up that run's depth from workflow_runs.

Either way, a newly-matched workflow launches at depth+1, and
_launch_run refuses (logging a warning, not raising) once depth
exceeds MAX_TRIGGER_DEPTH. A trigger_depth of 0 always means "a person
or the scheduler started this directly."
"""

from __future__ import annotations

import json
import logging
import threading
from typing import Any

from core.automation import conditions
from core.automation import context as context_module
from core.automation.actions import ActionError, ActionRunContext, run_action
from core.database.db import Database
from core.engine.errors import NotFoundError
from core.jobs.manager import JobManager

MAX_TRIGGER_DEPTH = 5

# trigger_type -> the payload key holding the list of font ids to
# iterate, for triggers that fire once per scan/batch rather than once
# per font. Explicit table rather than inferring it from the name, so
# adding a new batch trigger is a one-line, deliberate decision.
BATCH_FONT_TRIGGERS = {"font.added": "addedFontIds"}

# trigger_type -> the real event_type it listens to. "manual" isn't an
# event-system trigger at all (see run_manual); neither is "scheduled"
# (see core.automation.scheduler, which calls _launch_run directly).
EVENT_TRIGGER_MAP = {
    "library.scanCompleted": "library.scanCompleted",
    "font.added": "library.scanCompleted",  # derived - see BATCH_FONT_TRIGGERS
    "job.completed": "job.completed",
    "job.failed": "job.failed",
    "classification.tagged": "classification.tagged",
    "project.created": "project.created",
    "comparison.created": "comparison.created",
    "moodboard.created": "moodboard.created",
    "brandsystem.created": "brandsystem.created",
    "application.started": "application.started",
}

NON_EVENT_TRIGGER_TYPES = {"manual", "scheduled"}
ALL_TRIGGER_TYPES = sorted(set(EVENT_TRIGGER_MAP) | NON_EVENT_TRIGGER_TYPES)

# Set only while a workflow run's own actions are executing on this
# thread - see the module docstring's "same-thread" case.
_run_context = threading.local()


def _resolve_variables(value: Any, variables: dict[str, Any]) -> Any:
    """Lets a later action reference an earlier `variable.set` action's
    value: any string exactly of the form "$var.NAME" is replaced with
    variables.get(NAME). Applied recursively so it works inside nested
    config dicts/lists, not just top-level values."""
    if isinstance(value, str) and value.startswith("$var."):
        return variables.get(value[len("$var."):], value)
    if isinstance(value, dict):
        return {k: _resolve_variables(v, variables) for k, v in value.items()}
    if isinstance(value, list):
        return [_resolve_variables(v, variables) for v in value]
    return value


class AutomationEngine:
    def __init__(self, db: Database, logger: logging.Logger, job_manager: JobManager):
        self.db = db
        self.logger = logger
        self.job_manager = job_manager
        self.job_manager.register("automation.runWorkflow", self._job_handler)

    # -- Reacting to real events --------------------------------------------

    def on_event(self, db: Database, event_type: str, payload: dict[str, Any]) -> None:
        """The core.engine.events subscriber callback. Deliberately
        cheap - see the module docstring's opening section."""
        matching_trigger_types = [t for t, evt in EVENT_TRIGGER_MAP.items() if evt == event_type]
        if not matching_trigger_types:
            return

        depth = self._depth_for_new_trigger(db, event_type, payload)

        placeholders = ", ".join("?" for _ in matching_trigger_types)
        workflows = db.query(
            f"SELECT * FROM workflows WHERE enabled = 1 AND trigger_type IN ({placeholders})",
            tuple(matching_trigger_types),
        )
        for workflow in workflows:
            trigger_config = json.loads(workflow["trigger_config"]) if workflow["trigger_config"] else {}
            if not self._trigger_config_matches(workflow["trigger_type"], trigger_config, payload):
                continue
            self._launch_run(
                db, dict(workflow), trigger_source="event", trigger_payload=payload, trigger_depth=depth
            )

    def _depth_for_new_trigger(self, db: Database, event_type: str, payload: dict[str, Any]) -> int:
        thread_depth = getattr(_run_context, "trigger_depth", None)
        if thread_depth is not None:
            return thread_depth + 1  # same-thread case - see module docstring

        if event_type in ("job.completed", "job.failed"):
            job_id = payload.get("id")
            if job_id:
                job_row = db.query_one("SELECT workflow_run_id FROM jobs WHERE id = ?", (job_id,))
                if job_row and job_row["workflow_run_id"]:
                    run_row = db.query_one(
                        "SELECT trigger_depth FROM workflow_runs WHERE id = ?", (job_row["workflow_run_id"],)
                    )
                    if run_row:
                        return run_row["trigger_depth"] + 1  # cross-thread case
        return 0

    def _trigger_config_matches(
        self, trigger_type: str, config: dict[str, Any], payload: dict[str, Any]
    ) -> bool:
        """A workflow can optionally narrow a trigger beyond its type -
        e.g. "Background Job Finished" configured for jobType
        "library.scan" only, rather than reacting to every job."""
        if trigger_type in ("job.completed", "job.failed"):
            wanted = config.get("jobType")
            return not wanted or payload.get("jobType") == wanted
        return True

    # -- Starting a run: manually, from an event, or from the scheduler ----

    def run_manual(self, db: Database, workflow_id: str) -> dict[str, Any]:
        workflow = db.query_one("SELECT * FROM workflows WHERE id = ?", (workflow_id,))
        if workflow is None:
            raise NotFoundError("Workflow", workflow_id)
        result = self._launch_run(
            db, dict(workflow), trigger_source="manual", trigger_payload={}, trigger_depth=0
        )
        if result is None:
            # Only possible if trigger_depth somehow started above the
            # limit, which manual runs never do - kept for type-safety.
            raise NotFoundError("Workflow run", workflow_id)
        return result

    def run_scheduled(self, db: Database, workflow_id: str) -> dict[str, Any] | None:
        workflow = db.query_one("SELECT * FROM workflows WHERE id = ? AND enabled = 1", (workflow_id,))
        if workflow is None:
            return None
        return self._launch_run(
            db, dict(workflow), trigger_source="schedule", trigger_payload={}, trigger_depth=0
        )

    def _launch_run(
        self,
        db: Database,
        workflow: dict[str, Any],
        *,
        trigger_source: str,
        trigger_payload: dict[str, Any],
        trigger_depth: int,
    ) -> dict[str, Any] | None:
        if trigger_depth > MAX_TRIGGER_DEPTH:
            self.logger.warning(
                'Workflow "%s" (%s) trigger chain exceeded depth %d - refusing to start it '
                "to avoid a possible trigger loop.",
                workflow["name"], workflow["id"], MAX_TRIGGER_DEPTH,
            )
            return None

        run_id = Database.new_id()
        db.execute(
            "INSERT INTO workflow_runs (id, workflow_id, status, trigger_source, trigger_payload, trigger_depth) "
            "VALUES (?, ?, 'queued', ?, ?, ?)",
            (run_id, workflow["id"], trigger_source, json.dumps(trigger_payload), trigger_depth),
        )
        job_id = self.job_manager.start(
            "automation.runWorkflow",
            {
                "runId": run_id,
                "workflowId": workflow["id"],
                "triggerPayload": trigger_payload,
                "triggerDepth": trigger_depth,
            },
            workflow_run_id=run_id,
        )
        db.execute("UPDATE workflow_runs SET job_id = ? WHERE id = ?", (job_id, run_id))
        return {"runId": run_id, "jobId": job_id}

    # -- Executing a run (runs as a job, on a job-engine worker thread) ----

    def _job_handler(self, db: Database, params: dict[str, Any], report_progress) -> dict[str, Any]:
        run_id = params["runId"]
        workflow_id = params["workflowId"]
        trigger_payload = params.get("triggerPayload") or {}
        trigger_depth = params.get("triggerDepth", 0)

        workflow = db.query_one("SELECT * FROM workflows WHERE id = ?", (workflow_id,))
        if workflow is None or not workflow["enabled"]:
            self._finish_run(db, run_id, status="cancelled", error="Workflow was deleted or disabled.")
            return {"runId": run_id, "status": "cancelled"}

        _run_context.trigger_depth = trigger_depth
        try:
            return self._execute_run(db, run_id, dict(workflow), trigger_payload, report_progress)
        finally:
            _run_context.trigger_depth = None

    def _execute_run(
        self, db: Database, run_id: str, workflow: dict[str, Any], trigger_payload: dict[str, Any], report_progress
    ) -> dict[str, Any]:
        db.execute("UPDATE workflow_runs SET status = 'running' WHERE id = ?", (run_id,))

        action_rows = db.query(
            "SELECT * FROM workflow_actions WHERE workflow_id = ? ORDER BY position ASC", (workflow["id"],)
        )
        condition_tree = json.loads(workflow["condition_tree"]) if workflow["condition_tree"] else None

        trigger_type = workflow["trigger_type"]
        if trigger_type in BATCH_FONT_TRIGGERS:
            entity_ids: list[str | None] = trigger_payload.get(BATCH_FONT_TRIGGERS[trigger_type]) or []
            if not entity_ids:
                self._finish_run(db, run_id, status="complete")
                return {"runId": run_id, "status": "complete", "entitiesProcessed": 0}
        elif trigger_type == "classification.tagged":
            entity_ids = [trigger_payload.get("fontId")]
        else:
            entity_ids = [None]

        step_index = 0
        any_failed = False
        variables: dict[str, Any] = {}
        total = len(entity_ids)

        for i, entity_id in enumerate(entity_ids, start=1):
            if report_progress.should_cancel():
                self._finish_run(db, run_id, status="cancelled", error="Cancelled by user.")
                return {"runId": run_id, "status": "cancelled", "entitiesProcessed": i - 1}

            report_progress(i, total, f"Evaluating {entity_id or 'workflow'}")
            eval_context = context_module.build_context(db, trigger_payload, entity_id)

            step_index += 1
            try:
                passed, trace = conditions.evaluate(condition_tree, eval_context)
                self._record_step(
                    db, run_id, step_index, "condition", "Check conditions", entity_id,
                    "complete", eval_context, trace,
                )
            except conditions.ConditionError as exc:
                passed = False
                any_failed = True
                self._record_step(
                    db, run_id, step_index, "condition", "Check conditions", entity_id,
                    "failed", eval_context, None, error=str(exc),
                )

            if not passed:
                continue

            action_ctx = ActionRunContext(
                db=db, job_manager=self.job_manager, workflow_run_id=run_id,
                trigger_depth=getattr(_run_context, "trigger_depth", 0) or 0,
                variables=variables, entity_id=entity_id,
            )
            for action_row in action_rows:
                step_index += 1
                raw_config = json.loads(action_row["action_config"]) if action_row["action_config"] else {}
                resolved_config = _resolve_variables(raw_config, variables)
                try:
                    result = run_action(action_row["action_type"], action_ctx, resolved_config)
                    self._record_step(
                        db, run_id, step_index, "action", action_row["action_type"], entity_id,
                        "complete", resolved_config, result,
                    )
                except ActionError as exc:
                    any_failed = True
                    self._record_step(
                        db, run_id, step_index, "action", action_row["action_type"], entity_id,
                        "failed", resolved_config, None, error=str(exc),
                    )
                    break  # stop this entity's remaining actions; other entities still proceed

        self._finish_run(db, run_id, status="failed" if any_failed else "complete")
        return {"runId": run_id, "status": "failed" if any_failed else "complete", "entitiesProcessed": total}

    def _finish_run(self, db: Database, run_id: str, *, status: str, error: str | None = None) -> None:
        db.execute(
            "UPDATE workflow_runs SET status = ?, error = ?, "
            "finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
            (status, error, run_id),
        )

    def _record_step(
        self,
        db: Database,
        run_id: str,
        step_index: int,
        step_type: str,
        label: str,
        entity_id: str | None,
        status: str,
        input_data: Any,
        output_data: Any,
        error: str | None = None,
    ) -> None:
        db.execute(
            "INSERT INTO workflow_run_steps "
            "(id, run_id, step_index, step_type, label, entity_id, status, input, output, error, finished_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
            (
                Database.new_id(), run_id, step_index, step_type, label, entity_id, status,
                json.dumps(input_data) if input_data is not None else None,
                json.dumps(output_data) if output_data is not None else None,
                error,
            ),
        )
