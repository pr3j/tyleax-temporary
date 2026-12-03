"""
Recurring schedules in a named time zone.

daily / weekly / monthly schedules used to read hour / minute / dayOfWeek /
dayOfMonth as UTC while the UI showed plain numbers with no zone. They now
accept an optional `config["timezone"]` (IANA name). No timezone means UTC,
so every schedule saved by an earlier version must keep computing exactly
the same run times - `_legacy_compute_next_run` below is a frozen copy of
the old algorithm used as an oracle for that.
"""

from __future__ import annotations

import calendar
import logging
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.automation.scheduler import compute_next_run, validate_timezone
from core.database.db import Database
from core.engine.errors import InvalidParamsError
from core.engine.methods import automation as automation_methods

UTC = timezone.utc
NY = ZoneInfo("America/New_York")
BAKU = ZoneInfo("Asia/Baku")
LA = ZoneInfo("America/Los_Angeles")


def utc(*args) -> datetime:
    return datetime(*args, tzinfo=UTC)


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tz-test.db")
    yield database
    database.close()


# -- Frozen copy of the pre-timezone algorithm (the oracle) ------------------


def _legacy_safe_replace_day(dt, day):
    last_day = calendar.monthrange(dt.year, dt.month)[1]
    return dt.replace(day=min(day, last_day))


def _legacy_compute_next_run(schedule_type, config, from_time):
    config = config or {}
    if schedule_type == "daily":
        hour, minute = int(config.get("hour", 0)), int(config.get("minute", 0))
        candidate = from_time.replace(hour=hour, minute=minute, second=0, microsecond=0)
        if candidate <= from_time:
            candidate += timedelta(days=1)
        return candidate
    if schedule_type == "weekly":
        day_of_week = int(config.get("dayOfWeek", 0)) % 7
        hour, minute = int(config.get("hour", 0)), int(config.get("minute", 0))
        candidate = from_time.replace(hour=hour, minute=minute, second=0, microsecond=0)
        days_ahead = (day_of_week - candidate.weekday()) % 7
        candidate += timedelta(days=days_ahead)
        if candidate <= from_time:
            candidate += timedelta(days=7)
        return candidate
    if schedule_type == "monthly":
        day_of_month = int(config.get("dayOfMonth", 1))
        hour, minute = int(config.get("hour", 0)), int(config.get("minute", 0))
        candidate = _legacy_safe_replace_day(from_time, day_of_month).replace(
            hour=hour, minute=minute, second=0, microsecond=0
        )
        if candidate <= from_time:
            year = candidate.year + (1 if candidate.month == 12 else 0)
            month = 1 if candidate.month == 12 else candidate.month + 1
            candidate = _legacy_safe_replace_day(candidate.replace(year=year, month=month, day=1), day_of_month)
            candidate = candidate.replace(hour=hour, minute=minute, second=0, microsecond=0)
        return candidate
    raise AssertionError(schedule_type)


def test_schedules_without_a_timezone_compute_exactly_what_they_always_did():
    configs = {
        "daily": [{"hour": 0, "minute": 0}, {"hour": 9, "minute": 30}, {"hour": 23, "minute": 59}],
        "weekly": [{"dayOfWeek": d, "hour": h, "minute": 15} for d in (0, 3, 6) for h in (0, 12, 23)],
        "monthly": [{"dayOfMonth": d, "hour": h, "minute": 5} for d in (1, 15, 29, 31) for h in (0, 18)],
    }
    start = utc(2026, 1, 1, 0, 0, 7)
    checked = 0
    for step in range(0, 24 * 400, 7):  # ~400 days in 7-hour steps, odd offsets included
        now = start + timedelta(hours=step, minutes=step % 59)
        for schedule_type, cfgs in configs.items():
            for cfg in cfgs:
                assert compute_next_run(schedule_type, cfg, now) == _legacy_compute_next_run(
                    schedule_type, cfg, now
                ), (schedule_type, cfg, now)
                checked += 1
    assert checked > 5000


def test_explicit_utc_names_are_the_same_as_no_timezone():
    now = utc(2026, 7, 21, 10, 30)
    for name in ("UTC", "Etc/UTC", None, ""):
        cfg = {"hour": 9, "minute": 0, "timezone": name}
        assert compute_next_run("daily", cfg, now) == utc(2026, 7, 22, 9, 0)


# -- Daily --------------------------------------------------------------------


def test_daily_in_a_zone_without_dst():
    # Baku is UTC+4 all year: 09:00 local == 05:00 UTC.
    cfg = {"hour": 9, "minute": 0, "timezone": "Asia/Baku"}
    assert compute_next_run("daily", cfg, utc(2026, 7, 21, 3, 0)) == utc(2026, 7, 21, 5, 0)
    assert compute_next_run("daily", cfg, utc(2026, 7, 21, 5, 0)) == utc(2026, 7, 22, 5, 0)


def test_daily_crossing_the_utc_date_boundary_backwards():
    # 01:00 Baku is 21:00 UTC the *previous* UTC day.
    cfg = {"hour": 1, "minute": 0, "timezone": "Asia/Baku"}
    nxt = compute_next_run("daily", cfg, utc(2026, 7, 21, 22, 0))
    assert nxt == utc(2026, 7, 22, 21, 0)
    assert nxt.astimezone(BAKU).hour == 1 and nxt.astimezone(BAKU).day == 23


def test_daily_crossing_the_utc_date_boundary_forwards():
    # 22:00 in Los Angeles (PDT, UTC-7) is 05:00 UTC the *next* UTC day.
    cfg = {"hour": 22, "minute": 0, "timezone": "America/Los_Angeles"}
    nxt = compute_next_run("daily", cfg, utc(2026, 7, 21, 12, 0))
    assert nxt == utc(2026, 7, 22, 5, 0)
    assert nxt.astimezone(LA).day == 21


def test_daily_keeps_local_wall_clock_across_spring_forward():
    cfg = {"hour": 9, "minute": 0, "timezone": "America/New_York"}
    before = compute_next_run("daily", cfg, utc(2026, 3, 7, 15, 0))   # after Mar 7 09:00 EST
    assert before == utc(2026, 3, 8, 13, 0)                           # Mar 8 09:00 EDT (UTC-4)
    after = compute_next_run("daily", cfg, before)
    assert after == utc(2026, 3, 9, 13, 0)


def test_daily_time_inside_the_spring_forward_gap_is_shifted_not_skipped():
    # 02:30 does not exist in New York on 2026-03-08; it runs at 03:30 EDT.
    cfg = {"hour": 2, "minute": 30, "timezone": "America/New_York"}
    nxt = compute_next_run("daily", cfg, utc(2026, 3, 8, 0, 0))
    assert nxt == utc(2026, 3, 8, 7, 30)
    assert nxt.astimezone(NY).hour == 3 and nxt.astimezone(NY).minute == 30
    # ...and it fires once that day, then resumes at the real 02:30.
    assert compute_next_run("daily", cfg, nxt) == utc(2026, 3, 9, 6, 30)


def test_daily_time_in_the_fall_back_repeated_hour_fires_once_on_the_first_occurrence():
    # 01:30 happens twice in New York on 2026-11-01 (EDT then EST).
    cfg = {"hour": 1, "minute": 30, "timezone": "America/New_York"}
    first = compute_next_run("daily", cfg, utc(2026, 11, 1, 0, 0))
    assert first == utc(2026, 11, 1, 5, 30)  # first 01:30, still EDT (UTC-4)
    # Even queried *during* the second 01:30 hour it must not fire again today.
    second_pass = utc(2026, 11, 1, 6, 45)    # 01:45 EST, the repeated hour
    assert compute_next_run("daily", cfg, second_pass) == utc(2026, 11, 2, 6, 30)
    assert compute_next_run("daily", cfg, first) == utc(2026, 11, 2, 6, 30)


def test_daily_fires_exactly_once_per_local_day_for_a_whole_year_across_both_dst_changes():
    cfg = {"hour": 2, "minute": 30, "timezone": "America/New_York"}  # hits gap AND is near the overlap
    now = utc(2026, 1, 1, 0, 0)
    local_dates = []
    for _ in range(365):
        now = compute_next_run("daily", cfg, now)
        local_dates.append(now.astimezone(NY).date())
    expected = [datetime(2026, 1, 1).date() + timedelta(days=i) for i in range(365)]
    assert local_dates == expected


# -- Weekly -------------------------------------------------------------------


def test_weekly_local_weekday_differs_from_utc_weekday_backwards():
    # Monday 01:00 in Baku is Sunday 21:00 UTC.
    cfg = {"dayOfWeek": 0, "hour": 1, "minute": 0, "timezone": "Asia/Baku"}
    nxt = compute_next_run("weekly", cfg, utc(2026, 7, 21, 12, 0))  # a Tuesday
    assert nxt.astimezone(BAKU).weekday() == 0
    assert nxt.weekday() == 6  # Sunday in UTC
    assert nxt == utc(2026, 7, 26, 21, 0)


def test_weekly_local_weekday_differs_from_utc_weekday_forwards():
    # Sunday 20:00 in Los Angeles (PDT) is Monday 03:00 UTC.
    cfg = {"dayOfWeek": 6, "hour": 20, "minute": 0, "timezone": "America/Los_Angeles"}
    nxt = compute_next_run("weekly", cfg, utc(2026, 7, 21, 12, 0))
    assert nxt.astimezone(LA).weekday() == 6
    assert nxt.weekday() == 0  # Monday in UTC
    assert nxt == utc(2026, 7, 27, 3, 0)


def test_weekly_wall_clock_is_stable_across_a_dst_change():
    cfg = {"dayOfWeek": 6, "hour": 9, "minute": 0, "timezone": "America/New_York"}
    last_est = utc(2026, 3, 1, 14, 0)    # Sun Mar 1 09:00 EST
    nxt = compute_next_run("weekly", cfg, last_est)
    assert nxt == utc(2026, 3, 8, 13, 0)  # Sun Mar 8 09:00 EDT - one week later in local time
    assert nxt - last_est == timedelta(days=7) - timedelta(hours=1)


# -- Monthly ------------------------------------------------------------------


def test_monthly_local_day_differs_from_utc_day_backwards():
    # The 1st at 01:00 in Baku is the last day of the previous month in UTC.
    cfg = {"dayOfMonth": 1, "hour": 1, "minute": 0, "timezone": "Asia/Baku"}
    nxt = compute_next_run("monthly", cfg, utc(2026, 7, 21, 0, 0))
    assert nxt == utc(2026, 7, 31, 21, 0)
    assert nxt.astimezone(BAKU).day == 1 and nxt.astimezone(BAKU).month == 8


def test_monthly_local_day_differs_from_utc_day_forwards():
    # The 31st at 22:00 in LA (PDT) is the 1st of the next month in UTC.
    cfg = {"dayOfMonth": 31, "hour": 22, "minute": 0, "timezone": "America/Los_Angeles"}
    nxt = compute_next_run("monthly", cfg, utc(2026, 7, 21, 0, 0))
    assert nxt == utc(2026, 8, 1, 5, 0)
    assert nxt.astimezone(LA).day == 31


def test_monthly_day_31_clamps_to_the_end_of_the_month_in_the_zone():
    cfg = {"dayOfMonth": 31, "hour": 8, "minute": 0, "timezone": "Asia/Baku"}
    nxt = compute_next_run("monthly", cfg, utc(2026, 2, 1, 0, 0))
    assert nxt.astimezone(BAKU).date() == datetime(2026, 2, 28).date()


def test_monthly_rolls_over_the_year_in_the_zone():
    cfg = {"dayOfMonth": 5, "hour": 9, "minute": 0, "timezone": "America/New_York"}
    nxt = compute_next_run("monthly", cfg, utc(2026, 12, 20, 0, 0))
    assert nxt == utc(2027, 1, 5, 14, 0)  # 09:00 EST


# -- Zone-independent types ---------------------------------------------------


def test_hourly_and_interval_ignore_the_timezone():
    now = utc(2026, 7, 21, 10, 30)
    assert compute_next_run("hourly", {"timezone": "Asia/Baku"}, now) == utc(2026, 7, 21, 11, 30)
    assert compute_next_run("interval", {"intervalMinutes": 15, "timezone": "Asia/Baku"}, now) == utc(
        2026, 7, 21, 10, 45
    )


# -- Bad zone names -------------------------------------------------------------


def test_unknown_zone_at_compute_time_falls_back_to_utc_with_a_warning(caplog):
    cfg = {"hour": 9, "minute": 0, "timezone": "Mars/Olympus_Mons"}
    with caplog.at_level(logging.WARNING):
        nxt = compute_next_run("daily", cfg, utc(2026, 7, 21, 10, 30))
    assert nxt == utc(2026, 7, 22, 9, 0)
    assert any("Mars/Olympus_Mons" in r.getMessage() for r in caplog.records)


@pytest.mark.parametrize("bad", ["Mars/Olympus_Mons", "../etc/passwd", "/etc/localtime", 5, ["UTC"]])
def test_validate_timezone_rejects_bad_values(bad):
    with pytest.raises(ValueError):
        validate_timezone(bad)


def test_validate_timezone_accepts_real_zones_and_utc_aliases():
    assert validate_timezone("Asia/Baku") == BAKU
    assert validate_timezone("UTC") is UTC
    assert validate_timezone(None) is UTC


# -- RPC ----------------------------------------------------------------------


def _workflow(db):
    return automation_methods.create(
        db,
        {"name": "Scheduled", "triggerType": "scheduled", "actions": [{"type": "delay", "config": {"seconds": 0}}]},
    )


def test_schedule_create_stores_the_timezone_and_computes_next_run_in_it(db):
    wf = _workflow(db)
    schedule = automation_methods.schedule_create(
        db,
        {
            "workflowId": wf["id"], "scheduleType": "daily",
            "config": {"hour": 9, "minute": 0, "timezone": "Asia/Baku"},
        },
    )
    assert schedule["config"]["timezone"] == "Asia/Baku"
    next_run = datetime.strptime(schedule["nextRunAt"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=UTC)
    assert next_run.astimezone(BAKU).hour == 9 and next_run.astimezone(BAKU).minute == 0
    assert next_run.hour == 5  # 09:00 Baku == 05:00 UTC


def test_schedule_create_rejects_an_unknown_timezone(db):
    wf = _workflow(db)
    with pytest.raises(InvalidParamsError) as excinfo:
        automation_methods.schedule_create(
            db,
            {"workflowId": wf["id"], "scheduleType": "daily",
             "config": {"hour": 9, "timezone": "Mars/Olympus_Mons"}},
        )
    assert "Mars/Olympus_Mons" in excinfo.value.reason
    assert automation_methods.schedule_list(db, {"workflowId": wf["id"]})["schedules"] == []


def test_schedule_create_rejects_a_non_string_timezone_and_non_object_config(db):
    wf = _workflow(db)
    with pytest.raises(InvalidParamsError):
        automation_methods.schedule_create(
            db, {"workflowId": wf["id"], "scheduleType": "daily", "config": {"timezone": 3}}
        )
    with pytest.raises(InvalidParamsError):
        automation_methods.schedule_create(
            db, {"workflowId": wf["id"], "scheduleType": "daily", "config": ["UTC"]}
        )


def test_schedule_create_without_a_timezone_still_works_as_utc(db):
    wf = _workflow(db)
    schedule = automation_methods.schedule_create(
        db, {"workflowId": wf["id"], "scheduleType": "daily", "config": {"hour": 9, "minute": 0}}
    )
    assert "timezone" not in schedule["config"]
    next_run = datetime.strptime(schedule["nextRunAt"], "%Y-%m-%dT%H:%M:%S.%fZ")
    assert (next_run.hour, next_run.minute) == (9, 0)


# -- Re-enabling and range checks (same RPC surface) -----------------------------


def _schedule_row(db, schedule_id):
    return db.query_one("SELECT enabled, next_run_at FROM schedules WHERE id = ?", (schedule_id,))


def _stamp(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


@pytest.mark.parametrize("schedule_type,config", [
    ("daily", {"hour": 9, "minute": 0}),
    ("weekly", {"dayOfWeek": 2, "hour": 9, "minute": 0}),
    ("monthly", {"dayOfMonth": 15, "hour": 9, "minute": 0}),
    ("hourly", {}),
    ("interval", {"intervalMinutes": 30}),
])
def test_reenabling_a_long_disabled_recurring_schedule_does_not_fire_a_stale_run(db, schedule_type, config):
    wf = _workflow(db)
    sched = automation_methods.schedule_create(
        db, {"workflowId": wf["id"], "scheduleType": schedule_type, "config": config}
    )
    automation_methods.schedule_set_enabled(db, {"id": sched["id"], "enabled": False})
    db.execute("UPDATE schedules SET next_run_at = '2026-01-01T09:00:00.000Z' WHERE id = ?", (sched["id"],))

    automation_methods.schedule_set_enabled(db, {"id": sched["id"], "enabled": True})

    row = _schedule_row(db, sched["id"])
    assert row["enabled"] == 1
    assert row["next_run_at"] > _stamp(datetime.now(timezone.utc))  # strictly in the future: not due now


def test_reenabling_keeps_a_next_run_that_is_still_in_the_future(db):
    wf = _workflow(db)
    sched = automation_methods.schedule_create(
        db, {"workflowId": wf["id"], "scheduleType": "daily", "config": {"hour": 9, "minute": 0}}
    )
    before = _schedule_row(db, sched["id"])["next_run_at"]
    automation_methods.schedule_set_enabled(db, {"id": sched["id"], "enabled": False})
    automation_methods.schedule_set_enabled(db, {"id": sched["id"], "enabled": True})
    assert _schedule_row(db, sched["id"])["next_run_at"] == before


def test_reenabling_respects_the_schedules_own_timezone(db):
    wf = _workflow(db)
    sched = automation_methods.schedule_create(
        db, {"workflowId": wf["id"], "scheduleType": "daily",
             "config": {"hour": 9, "minute": 0, "timezone": "Asia/Baku"}},
    )
    automation_methods.schedule_set_enabled(db, {"id": sched["id"], "enabled": False})
    # Stale AND not on 09:00 Baku, so only a recompute can land on 09:00.
    db.execute("UPDATE schedules SET next_run_at = '2026-01-01T05:07:00.000Z' WHERE id = ?", (sched["id"],))
    automation_methods.schedule_set_enabled(db, {"id": sched["id"], "enabled": True})
    nxt = datetime.strptime(_schedule_row(db, sched["id"])["next_run_at"], "%Y-%m-%dT%H:%M:%S.%fZ").replace(tzinfo=UTC)
    assert (nxt.astimezone(BAKU).hour, nxt.astimezone(BAKU).minute) == (9, 0)


def test_reenabling_a_one_shot_specific_date_schedule_is_left_alone(db):
    wf = _workflow(db)
    sched = automation_methods.schedule_create(
        db, {"workflowId": wf["id"], "scheduleType": "specific_date", "config": {"runAt": "2099-01-01T09:00:00.000Z"}}
    )
    db.execute("UPDATE schedules SET next_run_at = '2026-01-01T09:00:00.000Z' WHERE id = ?", (sched["id"],))
    automation_methods.schedule_set_enabled(db, {"id": sched["id"], "enabled": True})
    assert _schedule_row(db, sched["id"])["next_run_at"] == "2026-01-01T09:00:00.000Z"


@pytest.mark.parametrize("schedule_type,config", [
    ("monthly", {"dayOfMonth": 0, "hour": 9, "minute": 0}),
    ("monthly", {"dayOfMonth": 32, "hour": 9, "minute": 0}),
    ("weekly", {"dayOfWeek": 7, "hour": 9, "minute": 0}),
    ("weekly", {"dayOfWeek": -1, "hour": 9, "minute": 0}),
    ("daily", {"hour": 24, "minute": 0}),
    ("daily", {"hour": 9, "minute": 60}),
    ("daily", {"hour": "nine", "minute": 0}),
    ("daily", {"hour": 9.5, "minute": 0}),
    ("daily", {"hour": True, "minute": 0}),
])
def test_schedule_create_rejects_out_of_range_values(db, schedule_type, config):
    wf = _workflow(db)
    with pytest.raises(InvalidParamsError):
        automation_methods.schedule_create(db, {"workflowId": wf["id"], "scheduleType": schedule_type, "config": config})
    assert automation_methods.schedule_list(db, {"workflowId": wf["id"]})["schedules"] == []


@pytest.mark.parametrize("schedule_type,config", [
    ("monthly", {"dayOfMonth": 1, "hour": 0, "minute": 0}),
    ("monthly", {"dayOfMonth": 31, "hour": 23, "minute": 59}),
    ("weekly", {"dayOfWeek": 0, "hour": 0, "minute": 0}),
    ("weekly", {"dayOfWeek": 6, "hour": 23, "minute": 59}),
    ("daily", {"hour": "9", "minute": "30"}),  # numeric strings were always tolerated
    ("daily", {}),
])
def test_schedule_create_accepts_boundary_and_legacy_shaped_values(db, schedule_type, config):
    wf = _workflow(db)
    sched = automation_methods.schedule_create(db, {"workflowId": wf["id"], "scheduleType": schedule_type, "config": config})
    assert sched["nextRunAt"]
