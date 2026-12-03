"""
Job handlers, keyed by job type. Each handler receives (db, params,
report_progress) and returns a JSON-serializable result dict.

Stage 1's `library.create` only ever registers a name + a path - nothing
has checked that the path still exists since. `library.verify` is the
first real (if modest) background job: it's genuinely useful on its own,
and it proves the job engine end to end without reaching into font
parsing, which belongs to Stage 4.

Stage 4 adds `library.scan` - the job that actually walks a library and
populates fonts/families for the first time.

Stage 5 adds `library.computeMeasurements` - Layer 3 analysis is real
work (rendering + pixel analysis per font), so it runs as a job with
progress rather than blocking on every font.list call.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
from pathlib import Path
from typing import Any, Callable

from core import performance as performance_module
from core.database.db import Database
from core.fonts import organizer as organizer_module
from core.fonts import scanner
from core.fonts.transactions import TransactionManager
from core.engine import events
from core.engine import runtime_dirs
from core.engine.errors import InvalidParamsError
from core.search import measurements as measurements_module

ProgressReporter = Callable[[int, int, str], None]


def verify_libraries(
    db: Database, params: dict[str, Any], report_progress: ProgressReporter
) -> dict[str, Any]:
    rows = db.query("SELECT id, name, root_path FROM libraries ORDER BY created_at")
    total = len(rows)
    missing: list[dict[str, str]] = []

    if total == 0:
        report_progress(0, 0, "No libraries registered yet")
        return {"checked": 0, "missing": []}

    for i, row in enumerate(rows, start=1):
        if not os.path.isdir(row["root_path"]):
            missing.append({"id": row["id"], "name": row["name"], "rootPath": row["root_path"]})

        db.execute(
            "UPDATE libraries SET last_scanned_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?",
            (row["id"],),
        )
        report_progress(i, total, f'Checked "{row["name"]}"')

    return {"checked": total, "missing": missing}


def scan_library_job(
    db: Database, params: dict[str, Any], report_progress: ProgressReporter
) -> dict[str, Any]:
    library_id = params.get("libraryId")
    if not library_id:
        raise InvalidParamsError("library.scan", '"libraryId" is required')
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        # A scan started for a library that is already gone (deleted while
        # the job was queued, or a stale UI entry): fail fast with a plain
        # message instead of walking the folder just to crash on a
        # FOREIGN KEY error at the first family insert.
        raise InvalidParamsError("library.scan", f'library "{library_id}" does not exist')
    logger = logging.getLogger("tyleax")
    # Stage 10 - the Performance Profiler's scan-latency data source.
    with performance_module.measure(db, "scan", "Library Scan") as m:
        result = scanner.scan_library(db, library_id, logger, report_progress)
        m["meta"] = {"filesFound": result["filesFound"], "indexed": result["indexed"]}
    return result


def _measure_one_font(row: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    """Measures a single font row. Module-level on purpose: process-pool
    workers pickle their callables, and Windows' spawn can only pickle
    functions importable from a module, never closures. Never raises -
    every failure comes back as a tuple so one bad font cannot kill the
    job."""
    font_id: str = row["id"]
    try:
        result = measurements_module.compute_measurements(
            Path(row["file_path"]),
            collection_index=row["collection_index"],
            cache_dir=runtime_dirs.preview_cache_dir(),
        )
        return font_id, {"result": result}
    except measurements_module.MeasurementError as exc:
        return font_id, {"error": str(exc)}


def _init_measurement_worker(data_dir: Path) -> None:
    """ProcessPoolExecutor initializer: spawn children start with a clean
    module state, so each worker must re-point runtime_dirs at the same
    data directory the parent resolved (main.py does this once in the
    parent; the pool initializer is the workers' equivalent)."""
    runtime_dirs.set_data_dir(data_dir)


def compute_measurements_job(
    db: Database, params: dict[str, Any], report_progress: ProgressReporter
) -> dict[str, Any]:
    """Measures the fonts that have no measurements yet. With a `libraryId`
    that library only; without one, EVERY library (the Font Manager's "All
    libraries" view has no single library to name)."""
    library_id = params.get("libraryId")
    if library_id:
        return _measure_library(db, library_id, params, report_progress)

    totals: dict[str, Any] = {"libraryId": None, "analyzed": 0, "failed": [], "skipped": 0}
    for row in db.query("SELECT id FROM libraries ORDER BY created_at, id"):
        result = _measure_library(db, row["id"], params, report_progress)
        totals["analyzed"] += result["analyzed"]
        totals["skipped"] += result["skipped"]
        totals["failed"].extend(result["failed"])
    return totals


def _measure_library(
    db: Database, library_id: str, params: dict[str, Any], report_progress: ProgressReporter
) -> dict[str, Any]:
    logger = logging.getLogger("tyleax")

    # Measurement is deterministic: a font that already has a non-empty
    # profile never changes (unless the file itself does), so re-running
    # on an 80k-font library should top up the gaps, not redo everything
    # from scratch. An empty {} profile counts as unmeasured (e.g. an
    # earlier crash or a previously unmeasurable font retried).
    stats = db.query_one(
        "SELECT COUNT(*) AS total, "
        "SUM(CASE WHEN computed_measurements IS NULL OR computed_measurements = '' "
        "OR computed_measurements = '{}' THEN 1 ELSE 0 END) AS unmeasured "
        "FROM fonts WHERE library_id = ?",
        (library_id,),
    )
    already_measured = (stats["total"] or 0) - (stats["unmeasured"] or 0)
    rows = db.query(
        "SELECT id, file_path, collection_index, file_name FROM fonts "
        "WHERE library_id = ? AND (computed_measurements IS NULL OR computed_measurements = '' "
        "OR computed_measurements = '{}')",
        (library_id,),
    )
    # Plain dicts, not sqlite3.Row: the process pool has to pickle each
    # row to hand it to a worker, and sqlite3.Row is not picklable.
    rows = [dict(row) for row in rows]
    total = len(rows)
    if total == 0:
        report_progress(0, 0, "Every font already has measurements")
        return {"libraryId": library_id, "analyzed": 0, "failed": [], "skipped": already_measured}

    analyzed = 0
    failed: list[dict[str, str]] = []

    # Rendering + pixel analysis is pure CPU work, and fontTools/PIL hold
    # the GIL for most of it, so threads would not help - processes do.
    # Default workers scale to the machine; tests and callers can pass a
    # fixed count (workers=1 disables the pool entirely).
    cpu_count = os.cpu_count() or 1
    max_workers = max(2, min(6, cpu_count - 1))
    workers = int(params.get("workers") or max_workers)
    if workers <= 1:
        completed = [_measure_one_font(row) for row in rows]
    else:
        from concurrent.futures import ProcessPoolExecutor, as_completed

        with ProcessPoolExecutor(
            max_workers=min(workers, max_workers),
            initializer=_init_measurement_worker,
            initargs=(runtime_dirs.data_dir(),),
        ) as pool:
            futures = [pool.submit(_measure_one_font, row) for row in rows]
            completed = []
            done = 0
            for future in as_completed(futures):
                done += 1
                try:
                    completed.append(future.result())
                except Exception as exc:  # noqa: BLE001 - worker-level panic, not font-level
                    logger.error("Measurement worker crashed: %s", exc)
                    completed.append((None, {"error": f"worker crashed: {exc}"}))
                report_progress(done, total, "Measuring fonts…")

    for font_id, outcome in completed:
        if "result" in outcome:
            db.execute(
                "UPDATE fonts SET computed_measurements = ? WHERE id = ?",
                (json.dumps(outcome["result"]), font_id),
            )
            analyzed += 1
        else:
            logger.warning("Measurement issue for font %s: %s", font_id, outcome["error"])
            failed.append({"fontId": font_id, "reason": outcome["error"]})

    return {
        "libraryId": library_id,
        "analyzed": analyzed,
        "failed": failed,
        "skipped": already_measured,
    }


# One organizer apply at a time. Two overlapping applies of (parts of) the
# same library would race each other on the same files.
_organizer_apply_lock = threading.Lock()

_PLAN_ID_PATTERN = re.compile(r"^[0-9a-f]{32}$")


def _load_reviewed_plan(params: dict[str, Any]) -> tuple[dict[str, Any], Path | None]:
    """The plan to apply: `planId` (what the UI sends - the full plan was
    saved by `organizer.planFull` and never travels over the pipe), or an
    inline `plan` for scripts and tests."""
    plan = params.get("plan")
    if plan:
        return plan, None
    plan_id = params.get("planId")
    if plan_id:
        if not isinstance(plan_id, str) or not _PLAN_ID_PATTERN.fullmatch(plan_id):
            raise InvalidParamsError("organizer.apply", '"planId" is not valid - preview the plan again')
        path = runtime_dirs.plans_dir() / f"{plan_id}.json"
        if not path.is_file():
            raise InvalidParamsError(
                "organizer.apply", "the reviewed plan is no longer on disk - preview the plan again"
            )
        try:
            return json.loads(path.read_text(encoding="utf-8")), path
        except (OSError, json.JSONDecodeError) as exc:
            raise InvalidParamsError(
                "organizer.apply", f"the reviewed plan could not be read back ({exc}) - preview the plan again"
            ) from exc
    raise InvalidParamsError("organizer.apply", '"planId" is required (or an inline "plan" for scripts)')


def organizer_apply_job(
    db: Database, params: dict[str, Any], report_progress: ProgressReporter
) -> dict[str, Any]:
    """Applies a reviewed organizer plan in the background. This used to run
    inside the RPC request itself, and the RPC loop handles one request at a
    time - so a large plan (format conversion alone is ~1 s per font) froze
    the whole app, with no progress and no way to stop it, until it was
    entirely finished. As a job it reports progress per file and can be
    cancelled between files.

    The plan arrives as `planId` (written to disk by `organizer.planFull`;
    an inline `plan` still works for scripts and tests), and the returned
    result is compacted - a 180 000-font run's per-file lists would otherwise
    ride through job.completed and jobs.list until the app choked."""
    plan, plan_path = _load_reviewed_plan(params)
    if not params.get("confirm"):
        raise InvalidParamsError(
            "organizer.apply", 'this moves real files - pass "confirm": true to acknowledge that'
        )
    with _organizer_apply_lock:
        txn_manager = TransactionManager(runtime_dirs.transactions_dir())
        result = organizer_module.apply_plan(db, plan, txn_manager, report_progress)
    if plan_path is not None:
        # The reviewed plan has served its purpose once it was applied (or
        # cancelled - a half-applied plan must not be run again from stale
        # data). Best effort: a leftover file is pruned on the next preview.
        try:
            plan_path.unlink()
        except OSError:
            pass
    compact = organizer_module.compact_apply_result(result)
    events.emit(
        db,
        "organizer.applied",
        {
            "libraryId": plan.get("libraryId"),
            "moved": result["moved"],
            "skipped": compact["totals"].get("skipped", len(result["skipped"])),
            "cancelled": result["cancelled"],
        },
    )
    return compact


def organizer_prepare_job(
    db: Database, params: dict[str, Any], report_progress: ProgressReporter
) -> dict[str, Any]:
    """The slow, one-time analysis an Organizer plan needs - every font's
    dominant script and every family's category (a glyph-shape check where
    the font's tables don't say) - done in the background with progress and
    cached, so previewing a plan afterwards is quick. Nothing on disk changes."""
    library_id = params.get("libraryId")
    if not library_id:
        raise InvalidParamsError("organizer.prepare", '"libraryId" is required')
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        raise InvalidParamsError("organizer.prepare", f'library "{library_id}" does not exist')
    report_progress(0, 0, "Analysing fonts…")
    return organizer_module.prepare_library(db, library_id, report_progress)


JOB_HANDLERS = {
    "library.verify": verify_libraries,
    "library.scan": scan_library_job,
    "library.computeMeasurements": compute_measurements_job,
    "organizer.apply": organizer_apply_job,
    "organizer.prepare": organizer_prepare_job,
}
