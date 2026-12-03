"""
Tyleax Core - Automation Scheduler (Stage 8)

A background thread that ticks periodically, finds every enabled
schedule whose `next_run_at` has passed, launches that schedule's
workflow through the automation engine, and computes the next
`next_run_at`. The "is it due" check happens in SQL (comparing against
SQLite's own `strftime('now')`) so there's never a Python/SQLite clock
or format mismatch to worry about; only computing the *next* run time
happens in Python, since "add a calendar month" isn't a one-line SQL
expression once you account for month length.

Interval math is real and unit-testable without sleeping for real
hours - see _compute_next_run, which is pure (takes "now" as a
parameter rather than reading the clock itself) specifically so tests
can hand it fixed timestamps and assert exact results, rather than
scheduling something a month out and waiting a month to find out the
math was wrong.

Time zones: daily/weekly/monthly schedules may carry an optional
`config["timezone"]` (an IANA name such as "Asia/Baku"). Their
hour/minute/dayOfWeek/dayOfMonth are then wall-clock values *in that
zone*, converted to UTC for `next_run_at`. A schedule with no timezone is
interpreted as UTC, exactly as before, so schedules saved by earlier
versions never change behaviour. hourly/interval/specific_date don't
depend on a zone.

Supported schedule_type values: hourly, daily, weekly, monthly,
interval (every N minutes), specific_date (one-shot). `startup` is
intentionally not part of this tick loop - see main.py's
`application.started` event and engine.py's EVENT_TRIGGER_MAP; "run
once at launch" isn't a recurring point in time for this scheduler to
track.
"""

from __future__ import annotations

import calendar
import json
import logging
import threading
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from core.automation.engine import AutomationEngine
from core.database.db import Database

TICK_INTERVAL_SECONDS = 30

_logger = logging.getLogger(__name__)

# Names that mean UTC. Handled without the tz database because Windows has
# no system one (zoneinfo needs the `tzdata` package there).
_UTC_NAMES = {"UTC", "Etc/UTC", "Z", "GMT", "Etc/GMT"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


def format_timestamp(dt: datetime) -> str:
    """Matches the shape of SQLite's `strftime('%Y-%m-%dT%H:%M:%fZ',
    'now')` exactly (milliseconds, not Python's default microseconds)
    so every timestamp this module writes sorts correctly against ones
    SQLite writes, as plain lexicographic string comparison."""
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def _safe_replace_day(dt: datetime, day: int) -> datetime:
    """Clamps to the last real day of the month - a monthly schedule
    set for the 31st still fires in February, on the 28th (or 29th)."""
    last_day = calendar.monthrange(dt.year, dt.month)[1]
    return dt.replace(day=min(day, last_day))


def validate_timezone(name: Any) -> ZoneInfo | timezone:
    """Returns the tzinfo for an IANA zone name; raises ValueError when the
    name isn't one. None/"" mean "no zone" and resolve to UTC."""
    if name is None or name == "":
        return timezone.utc
    if not isinstance(name, str):
        raise ValueError(f"timezone must be an IANA zone name string, got {type(name).__name__}")
    if name in _UTC_NAMES:
        return timezone.utc
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
        # ValueError: malformed key (e.g. absolute path / "..").
        raise ValueError(f"Unknown time zone: {name!r}") from exc


def _zone_for(config: dict[str, Any]) -> ZoneInfo | timezone:
    """The zone a schedule's wall-clock fields are expressed in. An unknown
    name (zone removed from the tz database, hand-edited config) falls
    back to UTC with a warning rather than raising, so one bad row can't
    stop the schedule from advancing."""
    name = config.get("timezone")
    try:
        return validate_timezone(name)
    except ValueError:
        _logger.warning("Schedule has unknown time zone %r; falling back to UTC", name)
        return timezone.utc


def compute_next_run(schedule_type: str, config: dict[str, Any], from_time: datetime) -> datetime | None:
    """Pure function: given a schedule and a reference time, returns
    the next time it should fire, or None if it has none (a one-shot
    `specific_date` that already passed, an unparseable date, or
    `startup`, which this scheduler never fires on a tick)."""
    config = config or {}

    if schedule_type == "hourly":
        return from_time + timedelta(hours=1)

    if schedule_type == "interval":
        minutes = max(1, int(config.get("intervalMinutes", 60)))
        return from_time + timedelta(minutes=minutes)

    if schedule_type in ("daily", "weekly", "monthly"):
        tz = _zone_for(config)
        # Work in the schedule's own wall-clock time, then convert to UTC.
        # Same-tzinfo arithmetic is wall-clock arithmetic, so "+1 day" keeps
        # the local hour across a DST change. Everything is compared in UTC
        # so a fall-back repeated hour can never fire twice: fold=0 always
        # selects the first occurrence, and a nonexistent spring-forward
        # time is shifted forward by the zone's offset change (PEP 495).
        local_from = from_time.astimezone(tz)
        hour, minute = int(config.get("hour", 0)), int(config.get("minute", 0))

        def _at(dt: datetime) -> datetime:
            return dt.replace(hour=hour, minute=minute, second=0, microsecond=0, fold=0)

        def _in_utc(dt: datetime) -> datetime:
            return dt.astimezone(timezone.utc)

        if schedule_type == "daily":
            candidate = _at(local_from)
            if _in_utc(candidate) <= from_time:
                candidate = _at(candidate + timedelta(days=1))

        elif schedule_type == "weekly":
            # dayOfWeek: 0=Monday .. 6=Sunday, matching datetime.weekday()
            # (and the Workflow Builder's day list, which starts at Monday).
            day_of_week = int(config.get("dayOfWeek", 0)) % 7
            candidate = _at(local_from)
            candidate = _at(candidate + timedelta(days=(day_of_week - candidate.weekday()) % 7))
            if _in_utc(candidate) <= from_time:
                candidate = _at(candidate + timedelta(days=7))

        else:  # monthly
            day_of_month = int(config.get("dayOfMonth", 1))
            candidate = _at(_safe_replace_day(local_from, day_of_month))
            if _in_utc(candidate) <= from_time:
                year = candidate.year + (1 if candidate.month == 12 else 0)
                month = 1 if candidate.month == 12 else candidate.month + 1
                candidate = _at(_safe_replace_day(candidate.replace(year=year, month=month, day=1), day_of_month))

        return _in_utc(candidate)

    if schedule_type == "specific_date":
        run_at = config.get("runAt")
        if not run_at:
            return None
        candidate = run_at[:-1] if run_at.endswith("Z") else run_at
        for fmt in ("%Y-%m-%dT%H:%M:%S.%f", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%dT%H:%M"):
            try:
                return datetime.strptime(candidate, fmt).replace(tzinfo=timezone.utc)
            except ValueError:
                continue
        return None

    return None  # "startup", or an unrecognized type - never fires from a tick


class Scheduler:
    def __init__(self, db: Database, logger: logging.Logger, engine: AutomationEngine):
        self.db = db
        self.logger = logger
        self.engine = engine
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()

    def start(self) -> None:
        if self._thread is not None:
            return
        self._stop_event.clear()
        self._thread = threading.Thread(target=self._loop, name="tyleax-scheduler", daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                self.tick()
            except Exception:  # noqa: BLE001 - the scheduler loop must never die
                self.logger.error("Scheduler tick failed", exc_info=True)
            self._stop_event.wait(TICK_INTERVAL_SECONDS)

    def tick(self) -> int:
        """Runs one pass: fires every due, enabled schedule and
        advances its next_run_at. Public (not just called from the
        loop) so tests can drive it deterministically."""
        due = self.db.query(
            "SELECT * FROM schedules WHERE enabled = 1 "
            "AND next_run_at IS NOT NULL AND next_run_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"
        )
        fired = 0
        for row in due:
            try:
                config = json.loads(row["config"]) if row["config"] else {}
                self.engine.run_scheduled(self.db, row["workflow_id"])
                fired += 1

                now = _now()
                next_run = compute_next_run(row["schedule_type"], config, now)
                self.db.execute(
                    "UPDATE schedules SET last_run_at = ?, next_run_at = ? WHERE id = ?",
                    (format_timestamp(now), format_timestamp(next_run) if next_run else None, row["id"]),
                )
            except Exception:  # noqa: BLE001 - one bad schedule must never take the rest down with it
                # Without this, an exception anywhere above (corrupted
                # config JSON, a workflow action erroring, a bug in
                # compute_next_run for an edge-case config) propagates
                # out of the whole tick(): every OTHER due schedule in
                # this batch - sorted after this one, entirely unrelated
                # workflows - silently never runs this tick. And since
                # the UPDATE above never ran either, next_run_at never
                # advances, so this exact schedule is "due" again on the
                # very next tick, reproducing the same failure and
                # re-blocking everything after it - forever, until
                # someone happens to notice and fix that one schedule.
                # Catching per-row means the failure is isolated (logged,
                # naturally retried next tick since next_run_at is
                # untouched) and every unrelated schedule keeps running
                # on schedule regardless.
                self.logger.error("Schedule %s failed to run", row["id"], exc_info=True)
        return fired

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None:
            self._thread.join(timeout=2)
