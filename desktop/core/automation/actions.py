"""
Tyleax Core - Automation Actions (Stage 8)

Part 12 names roughly sixteen action types. This module implements a
real, working subset rather than a shallow stub for all of them - see
documentation/architecture.md's Stage 8 section for the full accounting
of what's here and what's deliberately deferred. Every action below
either does genuine, previously-untested new work (`database.backup`,
`notification.create`, `variable.set`, `delay`) or calls straight into
an already-tested existing RPC method (`organizer.planByFamily` +
`organizer.apply`, `repair.apply`, `classification.tagFont`,
`collection.addFont`, and the job engine for anything long-running) -
nothing here re-implements logic that Stages 1-7 already built and
tested.

Every action handler has the signature:

    (ActionRunContext, config: dict) -> dict

and either returns a JSON-serializable result or raises ActionError,
which engine.py catches and records as a failed step rather than
letting it crash the whole run.

Note: the four handlers that call into core.engine.methods (tag.assign,
collection.addFont, organizer.organizeByFamily, font.repair) import
their target module inside the function body, not at the top of this
file. core.engine.methods.__init__ aggregates every RPC namespace,
including methods/automation.py, which needs this module's ACTIONS
dict - importing classification/collections/organizer/repair at this
file's top level would make that a circular import (this module ->
core.engine.methods package -> methods/automation.py -> back to this
module, still mid-import). Deferring to call time, by which point
everything is already loaded, avoids it without weakening either side.
"""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any, Callable

from core.database.db import Database
from core.engine.errors import CoreError
from core.engine import events
from core.jobs.manager import JobManager

MAX_DELAY_SECONDS = 300  # Part 12 lists "Delays" as a component; unbounded ones would tie up
# a worker thread indefinitely, so this is a documented ceiling, not a silent one.


class ActionError(Exception):
    """A configuration problem or a real failure while an action ran.
    Caught in engine.py and recorded on the run's step row - never
    raised past there, so one bad action can be seen and fixed without
    a raw traceback reaching the frontend."""


@dataclass
class ActionRunContext:
    db: Database
    job_manager: JobManager | None
    workflow_run_id: str
    trigger_depth: int
    variables: dict[str, Any] = field(default_factory=dict)
    entity_id: str | None = None  # the font id this pass is scoped to, if any


def _require_font_id(ctx: ActionRunContext, config: dict[str, Any], action_name: str) -> str:
    font_id = config.get("fontId") or ctx.entity_id
    if not font_id:
        raise ActionError(
            f'"{action_name}" needs a fontId - either set one explicitly or use it on a '
            f"font-scoped trigger (Font Added, Metadata Updated)."
        )
    return font_id


def _wait_for_job(db: Database, job_id: str, timeout_seconds: float) -> dict[str, Any] | None:
    """Blocks the calling thread until a launched job finishes. Safe to
    do here specifically because a workflow run already executes on its
    own job-engine worker thread (job_type 'automation.runWorkflow') -
    this never touches the RPC dispatch thread."""
    deadline = time.time() + timeout_seconds
    while time.time() < deadline:
        row = db.query_one("SELECT * FROM jobs WHERE id = ?", (job_id,))
        if row and row["status"] in ("complete", "failed", "cancelled"):
            return dict(row)
        time.sleep(0.1)
    return None


# -- Individual actions -------------------------------------------------


def _tag_assign(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    from core.engine.methods import classification as classification_methods

    font_id = _require_font_id(ctx, config, "tag.assign")
    tag_name = config.get("tagName")
    if not tag_name:
        raise ActionError('"tag.assign" needs a tagName.')
    result = classification_methods.tag_font(
        ctx.db,
        {
            "fontId": font_id,
            "tagName": tag_name,
            "category": config.get("category"),
            "importance": config.get("importance", 3),
        },
    )
    return {"fontId": font_id, "tagName": tag_name, **result}


def _collection_add_font(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    from core.engine.methods import collections as collections_methods

    font_id = _require_font_id(ctx, config, "collection.addFont")
    collection_id = config.get("collectionId")
    if not collection_id:
        raise ActionError('"collection.addFont" needs a collectionId.')
    return collections_methods.add_font(ctx.db, {"fontId": font_id, "collectionId": collection_id})


def _job_launch(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    if ctx.job_manager is None:
        raise ActionError("The background job engine isn't available in this context.")
    job_type = config.get("jobType")
    if not job_type:
        raise ActionError('"job.launch" needs a jobType.')

    job_id = ctx.job_manager.start(
        job_type, config.get("params") or {}, workflow_run_id=ctx.workflow_run_id
    )
    if not config.get("wait"):
        return {"jobId": job_id, "waited": False}

    final = _wait_for_job(ctx.db, job_id, float(config.get("waitTimeoutSeconds", 120)))
    if final is None:
        return {"jobId": job_id, "waited": True, "finalStatus": "timeout"}
    return {"jobId": job_id, "waited": True, "finalStatus": final["status"]}


def _library_scan(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    library_id = config.get("libraryId")
    if not library_id:
        raise ActionError('"library.scan" needs a libraryId.')
    return _job_launch(
        ctx,
        {"jobType": "library.scan", "params": {"libraryId": library_id}, "wait": config.get("wait", False)},
    )


def _library_compute_measurements(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    library_id = config.get("libraryId")
    if not library_id:
        raise ActionError('"library.computeMeasurements" needs a libraryId.')
    return _job_launch(
        ctx,
        {
            "jobType": "library.computeMeasurements",
            "params": {"libraryId": library_id},
            "wait": config.get("wait", False),
        },
    )


def _organizer_organize_by_family(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    from core.engine.methods import organizer as organizer_methods

    library_id = config.get("libraryId")
    if not library_id:
        raise ActionError('"organizer.organizeByFamily" needs a libraryId.')
    plan = organizer_methods.plan_by_family(ctx.db, {"libraryId": library_id})
    if not plan.get("proposedMoves"):
        return {"libraryId": library_id, "moved": 0, "skipped": [], "note": "Nothing to reorganize."}
    # An automation action running this IS the user's pre-approval - the
    # workflow was built and enabled deliberately - so confirm is implied
    # here the way a manual click through Organizer's UI would be explicit.
    return organizer_methods.apply(ctx.db, {"plan": plan, "confirm": True})


def _font_repair(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    from core.engine.methods import repair as repair_methods

    font_id = _require_font_id(ctx, config, "font.repair")
    # Defaults to NOT replacing the original. An unattended workflow is a
    # higher-stakes actor than a person clicking through Repair Center one
    # font at a time, so it defaults to the conservative path (produce a
    # repaired copy) unless the workflow's author explicitly opts in.
    return repair_methods.apply(
        ctx.db, {"id": font_id, "replaceOriginal": bool(config.get("replaceOriginal", False))}
    )


def _database_backup(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    # Deferred import for the same reason the other core.engine.methods
    # imports in this file are deferred to call time (see this module's
    # docstring) - core.recovery is a lower-level module than this one,
    # not a methods/ file, so it doesn't strictly need it, but importing
    # it lazily here still avoids paying an import cost workflows that
    # never use this action don't need.
    from core import recovery as recovery_module

    result = recovery_module.create_backup(
        ctx.db, source="automation", notes=config.get("notes")
    )
    return {"backupPath": result["filePath"], "backupId": result["id"]}


def _notification_create(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    message = config.get("message")
    if not message:
        raise ActionError('"notification.create" needs a message.')
    level = config.get("level", "info")
    if level not in ("info", "warning", "success"):
        level = "info"
    events.emit(ctx.db, "automation.notification", {"message": message, "level": level})
    return {"message": message, "level": level}


def _variable_set(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    name = config.get("name")
    if not name:
        raise ActionError('"variable.set" needs a name.')
    ctx.variables[name] = config.get("value")
    return {"name": name, "value": config.get("value")}


def _delay(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    seconds = float(config.get("seconds", 0))
    if seconds < 0:
        raise ActionError('"delay" needs a non-negative number of seconds.')
    capped = min(seconds, MAX_DELAY_SECONDS)
    time.sleep(capped)
    return {"secondsRequested": seconds, "secondsWaited": capped, "capped": capped < seconds}


def _plugin_run(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    # Deferred import - see plugins.py's own module docstring for why the
    # plugin loader lives separately from this always-imported registry.
    from core.automation import plugins as plugin_module

    plugin_slug = config.get("pluginSlug")
    plugin_action = config.get("action")
    if not plugin_slug or not plugin_action:
        raise ActionError('"plugin.run" needs a pluginSlug and an action.')
    return plugin_module.run_plugin_action(
        ctx.db, plugin_slug, plugin_action, config.get("params") or {}, entity_id=ctx.entity_id
    )


def _ai_send_prompt(ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    """Stage 9's one addition to this registry: lets a workflow the
    user explicitly built call an AI provider as one step. This is
    still "invited, not automatic" per Part 10's own principle - the
    person who authored the workflow chose to include this action; the
    AI never decides on its own to run or to watch for triggers. Runs
    synchronously on this thread deliberately, the same way
    `job.launch(wait=True)` does - this action is already executing
    inside a workflow run's own job-engine worker thread, nowhere near
    the RPC dispatch thread, so blocking here for the provider's
    response is safe."""
    from core.ai import engine as ai_engine
    from core.ai import prompts as prompts_module
    from core.database.db import Database

    provider_id = config.get("providerId")
    if not provider_id:
        raise ActionError('"ai.sendPrompt" needs a providerId.')

    prompt_text = config.get("prompt")
    prompt_id = config.get("promptId")
    if prompt_id:
        row = ctx.db.query_one("SELECT prompt_text FROM ai_prompts WHERE id = ?", (prompt_id,))
        if row is None:
            raise ActionError(f'No saved prompt with id "{prompt_id}".')
        prompt_text = prompts_module.render_prompt(row["prompt_text"], config.get("variables") or {})
    if not prompt_text:
        raise ActionError('"ai.sendPrompt" needs either a "prompt" or a "promptId".')

    conversation_id = config.get("conversationId")
    if not conversation_id:
        conversation_id = Database.new_id()
        ctx.db.execute(
            "INSERT INTO ai_conversations (id, title, provider_id) VALUES (?, ?, ?)",
            (conversation_id, config.get("conversationTitle") or "From a workflow", provider_id),
        )

    result = ai_engine.send_message(
        ctx.db, conversation_id=conversation_id, provider_id=provider_id,
        user_content=prompt_text, context_items=config.get("contextItems") or [],
    )
    if result.get("status") != "success":
        raise ActionError(result.get("reason") or result.get("error") or "The AI request did not complete.")
    return {"conversationId": conversation_id, "response": result.get("content")}


ActionHandler = Callable[[ActionRunContext, dict[str, Any]], dict[str, Any]]

ACTIONS: dict[str, ActionHandler] = {
    "tag.assign": _tag_assign,
    "collection.addFont": _collection_add_font,
    "job.launch": _job_launch,
    "library.scan": _library_scan,
    "library.computeMeasurements": _library_compute_measurements,
    "organizer.organizeByFamily": _organizer_organize_by_family,
    "font.repair": _font_repair,
    "database.backup": _database_backup,
    "notification.create": _notification_create,
    "variable.set": _variable_set,
    "delay": _delay,
    "plugin.run": _plugin_run,
    "ai.sendPrompt": _ai_send_prompt,
}


def run_action(action_type: str, ctx: ActionRunContext, config: dict[str, Any]) -> dict[str, Any]:
    handler = ACTIONS.get(action_type)
    if handler is None:
        raise ActionError(f'Unknown action type "{action_type}".')
    try:
        return handler(ctx, config)
    except ActionError:
        raise
    except CoreError as exc:
        raise ActionError(exc.message) from exc
    except Exception as exc:  # noqa: BLE001 - one action's bug must not crash the whole run
        raise ActionError(f"{exc.__class__.__name__}: {exc}") from exc
