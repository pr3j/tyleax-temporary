"""RPC methods under the `organizer.*` namespace - analyze and
planByFamily are read-only; apply is the only method in this namespace
that writes to disk, and it only does so through transactions.py."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError
from core.engine import events
from core.engine import runtime_dirs
from core.fonts import organizer as organizer_module
from core.fonts.transactions import TransactionManager


def analyze(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    library_id = params.get("libraryId")
    if not library_id:
        raise InvalidParamsError("organizer.analyze", '"libraryId" is required')
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        raise NotFoundError("Library", library_id)
    return organizer_module.analyze_library(db, library_id)


def plan_by_family(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    library_id = params.get("libraryId")
    if not library_id:
        raise InvalidParamsError("organizer.planByFamily", '"libraryId" is required')
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        raise NotFoundError("Library", library_id)
    return organizer_module.plan_by_family(db, library_id)


# How many reviewed plans stay on disk between Preview and Apply. One is the
# useful number; a few extra cover "preview again, then apply the older one".
_PLANS_KEPT = 5


def _prune_plans(plans: Path) -> None:
    try:
        files = sorted(plans.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    except OSError:
        return
    for old in files[_PLANS_KEPT:]:
        try:
            old.unlink()
        except OSError:
            pass


def plan_full(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Full-scale organization plan: Language / Category / [A-Z] / Family
    folders (weight and format levels optional), duplicates, name
    conflicts and unreadable files moved to a review folder (nothing is ever
    deleted), license renaming, format conversion, and empty-folder cleanup.
    Dry run only - nothing moves until the reviewed plan is applied.

    The full plan is saved under the runtime plans dir and the reply is a
    compact preview (series capped to samples, full counts in `totals`) with
    the plan's `planId`. A real library's plan is tens of megabytes - sending
    the whole thing over the stdout pipe crashed the engine on the first big
    run (OSError 22). `organizer.apply` (job) takes that planId back."""
    library_id = params.get("libraryId")
    if not library_id:
        raise InvalidParamsError("organizer.planFull", '"libraryId" is required')
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        raise NotFoundError("Library", library_id)
    try:
        plan = organizer_module.plan_full(db, library_id, params.get("options") or {})
    except organizer_module.ReviewFolderError as exc:
        raise InvalidParamsError("organizer.planFull", str(exc)) from exc

    plan_id = uuid4().hex
    plans_dir = runtime_dirs.plans_dir()
    plans_dir.mkdir(parents=True, exist_ok=True)
    target = plans_dir / f"{plan_id}.json"
    staging = target.with_name(target.name + ".tmp")
    with open(staging, "w", encoding="utf-8") as fh:
        json.dump(plan, fh, ensure_ascii=False)
    staging.replace(target)
    _prune_plans(plans_dir)
    return organizer_module.plan_preview(plan, plan_id)


MOVE_FAMILIES_LIMIT = 50  # runs on the RPC loop (the app waits), so only a few families per call


def move_families(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Moves some families' files straight to where the person put them - the opt-in shortcut next to the reviewed full
    plan. ONLY the structure move: no duplicates pulled aside, licenses, conversions or empty-folder clean-up, and no
    review folder (a file whose destination is taken is left where it is and reported in `unplaced`). Every file is one
    journaled transaction (`transactionId`) that Time Machine can undo; nothing is overwritten or deleted. A family
    with no decision is left alone (`leftInPlace`). Like `organizer.apply` it needs `confirm: true`."""
    library_id = params.get("libraryId")
    family_ids = params.get("familyIds")
    if not library_id:
        raise InvalidParamsError("organizer.moveFamilies", '"libraryId" is required')
    if not isinstance(family_ids, list) or not family_ids or not all(isinstance(f, str) and f for f in family_ids):
        raise InvalidParamsError("organizer.moveFamilies", '"familyIds" must be a non-empty list of family ids')
    if len(family_ids) > MOVE_FAMILIES_LIMIT:
        raise InvalidParamsError("organizer.moveFamilies", f"move at most {MOVE_FAMILIES_LIMIT} families at once ({len(family_ids)} given)")
    if not params.get("confirm", False):
        raise InvalidParamsError("organizer.moveFamilies", 'this moves real files - pass "confirm": true to acknowledge that')
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        raise NotFoundError("Library", library_id)
    for family_id in family_ids:
        if db.query_one("SELECT id FROM families WHERE id = ? AND library_id = ?", (family_id, library_id)) is None:
            raise InvalidParamsError("organizer.moveFamilies", f"Family not found in this library: {family_id}")

    plan = organizer_module.plan_full(db, library_id, {
        "onlyFamilies": family_ids,
        "mode": "manual",                      # a family without a decision stays exactly where it is
        "duplicates": {"enabled": False},
        "unreadable": False,
        "licenses": False,
        "conversion": {"enabled": False},
        "cleanupEmptyDirs": False,
        "leftovers": False,                    # a scoped move must not start sweeping junk and loose files
    })
    moved: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    if plan["proposedMoves"]:
        result = organizer_module.apply_plan(db, plan, TransactionManager(runtime_dirs.transactions_dir()))
        moved, skipped = result["movedFiles"], result["skipped"]
        events.emit(db, "organizer.applied", {"libraryId": library_id, "moved": len(moved), "skipped": len(skipped)})
    curated = set(plan["curatedFamilies"])
    return {
        "moved": moved,
        "skipped": skipped,
        "unplaced": plan["unplaced"],
        "leftInPlace": [f for f in family_ids if f not in curated],
    }


def apply(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Synchronous apply - runs on the RPC loop, so the WHOLE app is blocked
    until it finishes. Kept for scripts and tests; the UI must use the
    `organizer.apply` JOB instead (jobs.start, core/jobs/handlers.py), which
    reports progress and can be cancelled. Format conversion alone is about
    a second per font."""
    plan = params.get("plan")
    confirm = bool(params.get("confirm", False))
    if not plan:
        raise InvalidParamsError("organizer.apply", '"plan" is required')
    if not confirm:
        raise InvalidParamsError(
            "organizer.apply",
            'this moves real files - pass "confirm": true to acknowledge that',
        )

    txn_manager = TransactionManager(runtime_dirs.transactions_dir())
    result = organizer_module.apply_plan(db, plan, txn_manager)
    events.emit(
        db,
        "organizer.applied",
        {"libraryId": plan.get("libraryId"), "moved": result["moved"], "skipped": len(result["skipped"])},
    )
    return result


METHODS = {
    "organizer.analyze": analyze,
    "organizer.planByFamily": plan_by_family,
    "organizer.planFull": plan_full,
    "organizer.apply": apply,
    "organizer.moveFamilies": move_families,
}
