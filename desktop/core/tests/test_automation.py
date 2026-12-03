"""
Stage 8 tests: the Automation Engine (conditions, context, trigger
matching, and run execution), the Scheduler's interval math, the
Plugin SDK loader, and the workflow.*/schedule.*/plugin.* RPC methods.

Real fonts are used wherever a workflow run actually needs a font to
act on (the same Liberation fixture test_search_engine.py and
test_jobs.py use) - a condition tree or a health score computed
against nothing wouldn't be testing anything real.
"""

from __future__ import annotations

import json
import logging
import shutil
import sqlite3
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.automation import conditions
from core.automation import context as context_module
from core.automation import plugins as plugin_module
from core.automation.engine import MAX_TRIGGER_DEPTH, AutomationEngine
from core.automation.scheduler import Scheduler, compute_next_run
from core.database.db import Database
from core.engine import events
from core.engine.errors import CoreError, PluginPermissionError
from core.engine.methods import automation as automation_methods
from core.engine.methods import classification as classification_methods
from core.engine.methods import library as library_methods
from core.engine.methods import plugins as plugin_methods
from core.fonts import scanner
from core.jobs.manager import JobManager

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
SANS = LIBERATION / "LiberationSans-Regular.ttf"
SANS_BOLD = LIBERATION / "LiberationSans-Bold.ttf"
SERIF = LIBERATION / "LiberationSerif-Regular.ttf"


def _skip_if_unavailable():
    if not all(p.exists() for p in (SANS, SANS_BOLD, SERIF)):
        pytest.skip("Real system fonts not available in this environment")


class _CollectingLogger:
    def info(self, *a, **k):
        pass

    def warning(self, *a, **k):
        pass

    def error(self, *a, **k):
        pass


def _wait_for(predicate, timeout: float = 3.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.02)
    return False


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def manager(db) -> JobManager:
    m = JobManager(db, _CollectingLogger(), max_workers=2)
    m.start_dispatch_loop()
    yield m
    m.shutdown()


@pytest.fixture
def engine(db, manager) -> AutomationEngine:
    e = AutomationEngine(db, _CollectingLogger(), manager)
    events.add_subscriber(e.on_event)
    automation_methods.set_engine(e)
    yield e
    events.clear_subscribers()


@pytest.fixture
def scanned_library(db: Database, tmp_path):
    """A real library with sans + sans-bold + serif, fully scanned -
    matches test_search_engine.py's fixture of the same name."""
    _skip_if_unavailable()
    lib_root = tmp_path / "lib"
    lib_root.mkdir()
    for src in (SANS, SANS_BOLD, SERIF):
        shutil.copy2(src, lib_root / src.name)

    library = library_methods.create(db, {"name": "Test", "rootPath": str(lib_root)})["library"]
    scanner.scan_library(db, library["id"], logging.getLogger("test"))

    fonts = {
        r["file_name"]: r["id"]
        for r in db.query("SELECT id, file_name FROM fonts WHERE library_id = ?", (library["id"],))
    }
    return library["id"], fonts


@pytest.fixture
def temp_plugins_dir(tmp_path, monkeypatch):
    plugins_root = tmp_path / "plugins"
    plugins_root.mkdir()
    monkeypatch.setattr(plugin_module, "PLUGINS_DIR", plugins_root)
    return plugins_root


def _write_plugin(root: Path, slug: str, permissions: list[str], plugin_source: str) -> None:
    plugin_dir = root / slug
    plugin_dir.mkdir()
    (plugin_dir / "manifest.json").write_text(
        json.dumps(
            {
                "slug": slug, "name": slug.title(), "version": "1.0.0", "author": "Test",
                "description": "A test plugin.", "entry": "plugin.py", "permissions": permissions,
            }
        )
    )
    (plugin_dir / "plugin.py").write_text(plugin_source)


# -- Conditions ---------------------------------------------------------


def test_leaf_eq_matches():
    result, trace = conditions.evaluate(
        {"field": "isVariableFont", "operator": "eq", "value": True}, {"isVariableFont": True}
    )
    assert result is True
    assert trace["result"] is True


def test_leaf_missing_field_is_false_not_an_error():
    result, _ = conditions.evaluate({"field": "nope", "operator": "eq", "value": True}, {})
    assert result is False


def test_ordering_operator_against_missing_value_is_false():
    result, _ = conditions.evaluate({"field": "healthScore", "operator": "lt", "value": 80}, {})
    assert result is False


def test_and_group():
    tree = {
        "op": "and",
        "children": [
            {"field": "a", "operator": "eq", "value": 1},
            {"field": "b", "operator": "eq", "value": 2},
        ],
    }
    assert conditions.evaluate(tree, {"a": 1, "b": 2})[0] is True
    assert conditions.evaluate(tree, {"a": 1, "b": 3})[0] is False


def test_or_group():
    tree = {
        "op": "or",
        "children": [
            {"field": "a", "operator": "eq", "value": 1},
            {"field": "b", "operator": "eq", "value": 2},
        ],
    }
    assert conditions.evaluate(tree, {"a": 9, "b": 2})[0] is True
    assert conditions.evaluate(tree, {"a": 9, "b": 9})[0] is False


def test_not_group_negates_its_children():
    tree = {"op": "not", "children": [{"field": "a", "operator": "eq", "value": 1}]}
    assert conditions.evaluate(tree, {"a": 1})[0] is False
    assert conditions.evaluate(tree, {"a": 2})[0] is True


def test_nested_groups_to_unlimited_depth():
    tree = {
        "op": "and",
        "children": [
            {"field": "a", "operator": "eq", "value": 1},
            {
                "op": "or",
                "children": [
                    {"field": "b", "operator": "eq", "value": 2},
                    {"op": "not", "children": [{"field": "c", "operator": "eq", "value": 3}]},
                ],
            },
        ],
    }
    assert conditions.evaluate(tree, {"a": 1, "b": 9, "c": 9})[0] is True
    assert conditions.evaluate(tree, {"a": 1, "b": 9, "c": 3})[0] is False


def test_contains_and_in_operators():
    assert conditions.evaluate({"field": "tags", "operator": "contains", "value": "x"}, {"tags": ["x", "y"]})[0] is True
    assert conditions.evaluate({"field": "tags", "operator": "contains", "value": "z"}, {"tags": ["x", "y"]})[0] is False
    assert conditions.evaluate({"field": "status", "operator": "in", "value": ["a", "b"]}, {"status": "a"})[0] is True


def test_none_tree_always_matches():
    assert conditions.evaluate(None, {})[0] is True


def test_validate_rejects_unknown_operator():
    with pytest.raises(conditions.ConditionError):
        conditions.validate({"field": "a", "operator": "nope", "value": 1})


def test_validate_rejects_empty_group():
    with pytest.raises(conditions.ConditionError):
        conditions.validate({"op": "and", "children": []})


def test_validate_accepts_a_valid_nested_tree():
    conditions.validate({"op": "and", "children": [{"field": "a", "operator": "eq", "value": 1}]})


# -- Context builder ------------------------------------------------------


def test_font_context_reflects_a_real_font(db, scanned_library):
    _library_id, fonts = scanned_library
    ctx = context_module.build_font_context(db, fonts["LiberationSans-Regular.ttf"])
    assert ctx["fontFound"] is True
    assert ctx["fileName"] == "LiberationSans-Regular.ttf"
    assert ctx["isVariableFont"] is False
    assert isinstance(ctx["healthScore"], int)
    assert 0 <= ctx["healthScore"] <= 100


def test_font_context_missing_font_reports_not_found(db):
    ctx = context_module.build_font_context(db, "does-not-exist")
    assert ctx["fontFound"] is False


def test_health_score_deducts_for_a_real_duplicate(db, scanned_library):
    library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]
    before = context_module.build_font_context(db, font_id)
    assert before["isDuplicate"] is False

    root_path = Path(db.query_one("SELECT root_path FROM libraries WHERE id = ?", (library_id,))["root_path"])
    shutil.copy2(SANS, root_path / "LiberationSans-Regular-copy.ttf")
    scanner.scan_library(db, library_id, logging.getLogger("test"))

    after = context_module.build_font_context(db, font_id)
    assert after["isDuplicate"] is True
    assert after["healthScore"] < before["healthScore"]


def test_build_context_layers_font_fields_over_trigger_payload(db, scanned_library):
    _library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]
    ctx = context_module.build_context(db, {"customField": "from-payload"}, font_id)
    assert ctx["customField"] == "from-payload"
    assert ctx["fontFound"] is True


# -- Scheduler interval math ------------------------------------------------


def test_hourly_adds_one_hour():
    now = datetime(2026, 7, 21, 10, 30, tzinfo=timezone.utc)
    assert compute_next_run("hourly", {}, now) == datetime(2026, 7, 21, 11, 30, tzinfo=timezone.utc)


def test_interval_uses_configured_minutes():
    now = datetime(2026, 7, 21, 10, 0, tzinfo=timezone.utc)
    assert compute_next_run("interval", {"intervalMinutes": 15}, now) == datetime(
        2026, 7, 21, 10, 15, tzinfo=timezone.utc
    )


def test_daily_schedules_today_if_time_has_not_passed():
    now = datetime(2026, 7, 21, 8, 0, tzinfo=timezone.utc)
    assert compute_next_run("daily", {"hour": 9, "minute": 0}, now) == datetime(
        2026, 7, 21, 9, 0, tzinfo=timezone.utc
    )


def test_daily_rolls_to_tomorrow_if_time_has_passed():
    now = datetime(2026, 7, 21, 10, 0, tzinfo=timezone.utc)
    assert compute_next_run("daily", {"hour": 9, "minute": 0}, now) == datetime(
        2026, 7, 22, 9, 0, tzinfo=timezone.utc
    )


def test_weekly_finds_the_next_matching_weekday():
    now = datetime(2026, 7, 21, 10, 0, tzinfo=timezone.utc)
    target_dow = (now.weekday() + 3) % 7  # a day later in the week, computed relative to "now"
    nxt = compute_next_run("weekly", {"dayOfWeek": target_dow, "hour": 9, "minute": 0}, now)
    assert nxt.weekday() == target_dow
    assert now < nxt <= now + timedelta(days=7)


def test_monthly_clamps_to_the_last_real_day_of_a_short_month():
    now = datetime(2026, 1, 15, tzinfo=timezone.utc)
    nxt = compute_next_run("monthly", {"dayOfMonth": 31, "hour": 0, "minute": 0}, now)
    assert (nxt.month, nxt.day) == (1, 31)

    now2 = datetime(2026, 1, 31, 1, 0, tzinfo=timezone.utc)  # already past this month's occurrence
    nxt2 = compute_next_run("monthly", {"dayOfMonth": 31, "hour": 0, "minute": 0}, now2)
    assert (nxt2.month, nxt2.day) == (2, 28)  # 2026 is not a leap year


def test_specific_date_parses_an_iso_string():
    nxt = compute_next_run(
        "specific_date", {"runAt": "2026-12-25T09:00:00Z"}, datetime(2026, 1, 1, tzinfo=timezone.utc)
    )
    assert (nxt.year, nxt.month, nxt.day) == (2026, 12, 25)


def test_startup_never_fires_from_a_tick():
    assert compute_next_run("startup", {}, datetime.now(timezone.utc)) is None


def test_scheduler_fires_a_due_schedule_and_advances_next_run(db, engine):
    workflow = automation_methods.create(
        db,
        {
            "name": "Ticking", "triggerType": "scheduled",
            "actions": [{"type": "variable.set", "config": {"name": "ran", "value": True}}],
        },
    )
    schedule_id = Database.new_id()
    db.execute(
        "INSERT INTO schedules (id, workflow_id, schedule_type, config, enabled, next_run_at) "
        "VALUES (?, ?, 'interval', ?, 1, '2000-01-01T00:00:00.000Z')",
        (schedule_id, workflow["id"], json.dumps({"intervalMinutes": 60})),
    )

    scheduler = Scheduler(db, _CollectingLogger(), engine)
    assert scheduler.tick() == 1

    assert _wait_for(
        lambda: len(db.query("SELECT id FROM workflow_runs WHERE workflow_id = ?", (workflow["id"],))) >= 1
    )
    row = db.query_one("SELECT * FROM schedules WHERE id = ?", (schedule_id,))
    assert row["next_run_at"] > "2000-01-01"
    assert row["last_run_at"] is not None


def test_scheduler_one_broken_schedule_does_not_block_others_in_the_same_tick(db, engine):
    """Regression test: tick()'s per-row loop used to have no error
    isolation at all - an exception anywhere in one row's processing
    (corrupted config JSON here, but equally a workflow action raising)
    propagated straight out of tick(), so every OTHER due schedule in
    that same batch silently never ran. Worse, since the failure happened
    before that row's own next_run_at could advance, the broken schedule
    stayed permanently due and reproduced the same failure - and the same
    block on everything after it - on every subsequent tick, forever."""
    healthy = automation_methods.create(
        db,
        {
            "name": "Healthy", "triggerType": "scheduled",
            "actions": [{"type": "variable.set", "config": {"name": "ran", "value": True}}],
        },
    )
    broken = automation_methods.create(
        db,
        {
            "name": "Broken", "triggerType": "scheduled",
            "actions": [{"type": "variable.set", "config": {"name": "ran", "value": True}}],
        },
    )

    # Insert the broken one first so it's processed before the healthy
    # one in most rowid orderings - the scenario that actually blocked
    # everything after it before this fix.
    broken_schedule_id = Database.new_id()
    db.execute(
        "INSERT INTO schedules (id, workflow_id, schedule_type, config, enabled, next_run_at) "
        "VALUES (?, ?, 'interval', '{not valid json', 1, '2000-01-01T00:00:00.000Z')",
        (broken_schedule_id, broken["id"]),
    )
    healthy_schedule_id = Database.new_id()
    db.execute(
        "INSERT INTO schedules (id, workflow_id, schedule_type, config, enabled, next_run_at) "
        "VALUES (?, ?, 'interval', ?, 1, '2000-01-01T00:00:00.000Z')",
        (healthy_schedule_id, healthy["id"], json.dumps({"intervalMinutes": 60})),
    )

    scheduler = Scheduler(db, _CollectingLogger(), engine)
    scheduler.tick()

    assert _wait_for(
        lambda: len(db.query("SELECT id FROM workflow_runs WHERE workflow_id = ?", (healthy["id"],))) >= 1
    )
    healthy_row = db.query_one("SELECT * FROM schedules WHERE id = ?", (healthy_schedule_id,))
    assert healthy_row["last_run_at"] is not None
    assert healthy_row["next_run_at"] > "2000-01-01"


# -- Engine: manual runs, conditions gating actions -------------------------


def test_ai_send_prompt_action_calls_a_real_provider_end_to_end(db, engine):
    """Stage 9 added `ai.sendPrompt` to this registry - a workflow the
    user explicitly built can call an AI provider as one step. Proven
    against a real local HTTP server, the same way Stage 9's own
    provider adapter tests are, rather than mocking the Python call."""
    import http.server
    import threading

    from core.ai.engine import set_credential_store
    from core.security.credentials import CredentialStore

    captured = {}

    class Handler(http.server.BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", 0))
            captured["body"] = json.loads(self.rfile.read(length))
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(
                {"choices": [{"message": {"content": "A serif pairs well here."}}], "usage": {"prompt_tokens": 5, "completion_tokens": 5}}
            ).encode())

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    set_credential_store(CredentialStore(db.db_path.parent / "creds"))

    try:
        db.execute(
            "INSERT INTO ai_providers (id, name, provider_type, api_base_url, model, enabled) "
            "VALUES ('prov1', 'Test', 'openai_compatible', ?, 'test-model', 1)",
            (f"http://127.0.0.1:{port}",),
        )

        workflow = automation_methods.create(
            db,
            {
                "name": "Ask AI about pairing", "triggerType": "manual",
                "actions": [{"type": "ai.sendPrompt", "config": {"providerId": "prov1", "prompt": "What pairs with Georgia?"}}],
            },
        )
        result = automation_methods.run(db, {"id": workflow["id"]})
        assert _wait_for(
            lambda: db.query_one("SELECT status FROM workflow_runs WHERE id = ?", (result["runId"],))["status"]
            in ("complete", "failed")
        )
        run_row = db.query_one("SELECT * FROM workflow_runs WHERE id = ?", (result["runId"],))
        assert run_row["status"] == "complete"
        assert captured["body"]["messages"][-1]["content"] == "What pairs with Georgia?"

        steps = automation_methods.get_run_steps(db, {"runId": result["runId"]})["steps"]
        action_step = next(s for s in steps if s["type"] == "action")
        assert action_step["output"]["response"] == "A serif pairs well here."
    finally:
        server.shutdown()
        thread.join(timeout=2)


def test_manual_run_executes_actions_and_records_steps(db, engine, scanned_library):
    _library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    workflow = automation_methods.create(
        db,
        {
            "name": "Tag it", "triggerType": "manual",
            "actions": [{"type": "tag.assign", "config": {"fontId": font_id, "tagName": "Reviewed"}}],
        },
    )
    result = automation_methods.run(db, {"id": workflow["id"]})

    assert _wait_for(
        lambda: db.query_one("SELECT status FROM workflow_runs WHERE id = ?", (result["runId"],))["status"]
        in ("complete", "failed")
    )
    run_row = db.query_one("SELECT * FROM workflow_runs WHERE id = ?", (result["runId"],))
    assert run_row["status"] == "complete"

    tagged = db.query_one(
        "SELECT 1 FROM font_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.font_id = ? AND t.name = ?",
        (font_id, "Reviewed"),
    )
    assert tagged is not None

    steps = automation_methods.get_run_steps(db, {"runId": result["runId"]})["steps"]
    assert any(s["type"] == "action" and s["status"] == "complete" for s in steps)
    assert any(s["type"] == "condition" for s in steps)


def test_organize_by_family_action_actually_moves_files(db, engine, scanned_library, tmp_path):
    """Regression test: organizer.organizeByFamily's handler used to check
    plan.get("moves"), but plan_by_family() returns the moves under
    "proposedMoves" - so the action always saw a falsy value and silently
    reported "Nothing to reorganize" even when there was real work to do.
    This runs it as a real workflow end to end and checks the file
    actually moved on disk, not just that the run reported success."""
    library_id, fonts = scanned_library
    font_id = fonts["LiberationSerif-Regular.ttf"]
    font_row = db.query_one("SELECT file_path FROM fonts WHERE id = ?", (font_id,))
    original_path = Path(font_row["file_path"])
    assert original_path.exists()  # still flat in lib_root, not yet in a family folder

    workflow = automation_methods.create(
        db,
        {
            "name": "Organize it",
            "triggerType": "manual",
            "actions": [{"type": "organizer.organizeByFamily", "config": {"libraryId": library_id}}],
        },
    )
    result = automation_methods.run(db, {"id": workflow["id"]})
    assert _wait_for(
        lambda: db.query_one("SELECT status FROM workflow_runs WHERE id = ?", (result["runId"],))["status"]
        in ("complete", "failed")
    )
    run_row = db.query_one("SELECT * FROM workflow_runs WHERE id = ?", (result["runId"],))
    assert run_row["status"] == "complete"

    updated_path = Path(db.query_one("SELECT file_path FROM fonts WHERE id = ?", (font_id,))["file_path"])
    assert updated_path != original_path, "the action reported success but never actually moved the file"
    assert updated_path.exists()
    assert not original_path.exists()
    assert updated_path.parent.name == "Liberation Serif"


def test_condition_in_needs_a_list_not_a_comma_separated_string():
    """The editor sends a LIST for "is one of". A plain string would be tested as a substring (`actual in "a, b"`):
    "lat" would match "latin", and a number could never match - which is why the UI parses "a, b, 3" into a list."""
    ctx = {"script": "lat", "size": 3}
    as_list = {"field": "script", "operator": "in", "value": ["latin", "persian"]}
    assert conditions.evaluate(as_list, ctx)[0] is False                                  # "lat" is not one of the options
    as_string = {"field": "script", "operator": "in", "value": "latin, persian"}
    assert conditions.evaluate(as_string, ctx)[0] is True                                 # …but a string says it is (the trap)
    numbers = {"field": "size", "operator": "in", "value": [1, 2, 3]}
    assert conditions.evaluate(numbers, ctx)[0] is True
    assert conditions.evaluate({"field": "size", "operator": "in", "value": "1, 2, 3"}, ctx)[0] is False


def test_condition_blocks_action_when_it_does_not_match(db, engine, scanned_library):
    _library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]  # not a variable font

    workflow = automation_methods.create(
        db,
        {
            "name": "Only variable fonts", "triggerType": "manual",
            "conditionTree": {"field": "isVariableFont", "operator": "eq", "value": True},
            "actions": [{"type": "tag.assign", "config": {"fontId": font_id, "tagName": "ShouldNotApply"}}],
        },
    )
    result = automation_methods.run(db, {"id": workflow["id"]})
    assert _wait_for(
        lambda: db.query_one("SELECT status FROM workflow_runs WHERE id = ?", (result["runId"],))["status"]
        in ("complete", "failed")
    )

    tagged = db.query_one(
        "SELECT 1 FROM font_tags ft JOIN tags t ON t.id = ft.tag_id WHERE ft.font_id = ? AND t.name = ?",
        (font_id, "ShouldNotApply"),
    )
    assert tagged is None


def test_failed_action_is_recorded_without_crashing_the_run(db, engine, scanned_library):
    _library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    workflow = automation_methods.create(
        db,
        {
            "name": "Bad config", "triggerType": "manual",
            "actions": [{"type": "collection.addFont", "config": {"fontId": font_id}}],  # missing collectionId
        },
    )
    result = automation_methods.run(db, {"id": workflow["id"]})
    assert _wait_for(
        lambda: db.query_one("SELECT status FROM workflow_runs WHERE id = ?", (result["runId"],))["status"]
        in ("complete", "failed")
    )
    run_row = db.query_one("SELECT * FROM workflow_runs WHERE id = ?", (result["runId"],))
    assert run_row["status"] == "failed"

    steps = automation_methods.get_run_steps(db, {"runId": result["runId"]})["steps"]
    assert any(s["status"] == "failed" and s["error"] for s in steps)


# -- Engine: real event-triggered runs --------------------------------------


def test_font_added_trigger_fires_from_a_real_scan(db, engine, tmp_path):
    _skip_if_unavailable()
    lib_root = tmp_path / "lib_added"
    lib_root.mkdir()
    library = library_methods.create(db, {"name": "AddedTest", "rootPath": str(lib_root)})["library"]

    workflow = automation_methods.create(
        db,
        {
            "name": "Auto-tag new imports", "triggerType": "font.added",
            "actions": [{"type": "tag.assign", "config": {"tagName": "New Import"}}],
        },
    )

    shutil.copy2(SANS, lib_root / SANS.name)
    scanner.scan_library(db, library["id"], logging.getLogger("test"))  # emits library.scanCompleted for real

    def run_finished():
        runs = db.query("SELECT status FROM workflow_runs WHERE workflow_id = ?", (workflow["id"],))
        return len(runs) >= 1 and runs[0]["status"] in ("complete", "failed")

    assert _wait_for(run_finished, timeout=5.0)
    tagged = db.query_one(
        "SELECT 1 FROM font_tags ft JOIN tags t ON t.id = ft.tag_id JOIN fonts f ON f.id = ft.font_id "
        "WHERE f.library_id = ? AND t.name = ?",
        (library["id"], "New Import"),
    )
    assert tagged is not None


def test_disabled_workflow_never_fires(db, engine, tmp_path):
    _skip_if_unavailable()
    lib_root = tmp_path / "lib_disabled"
    lib_root.mkdir()
    library = library_methods.create(db, {"name": "DisabledTest", "rootPath": str(lib_root)})["library"]

    workflow = automation_methods.create(
        db,
        {
            "name": "Disabled", "triggerType": "font.added", "enabled": False,
            "actions": [{"type": "tag.assign", "config": {"tagName": "ShouldNeverAppear"}}],
        },
    )

    shutil.copy2(SANS, lib_root / SANS.name)
    scanner.scan_library(db, library["id"], logging.getLogger("test"))
    time.sleep(0.3)  # give a mistaken trigger a chance to fire if the enabled check were broken

    assert db.query("SELECT id FROM workflow_runs WHERE workflow_id = ?", (workflow["id"],)) == []


def test_recursive_trigger_chain_is_capped_by_depth_guard(db, engine, scanned_library):
    """A workflow that tags a font in reaction to its own tag being
    applied is a real cycle, not a hypothetical one - this proves the
    guard actually stops it rather than spinning forever."""
    _library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    workflow = automation_methods.create(
        db,
        {
            "name": "Self-triggering loop", "triggerType": "classification.tagged",
            "actions": [{"type": "tag.assign", "config": {"tagName": "Loop"}}],
        },
    )

    def run_count() -> int:
        return len(db.query("SELECT id FROM workflow_runs WHERE workflow_id = ?", (workflow["id"],)))

    # The first tag, applied directly rather than through any workflow
    # run - this is what a person clicking "tag" in the UI looks like,
    # and it's trigger_depth 0's origin.
    classification_methods.tag_font(db, {"fontId": font_id, "tagName": "Loop"})

    assert _wait_for(lambda: run_count() >= MAX_TRIGGER_DEPTH + 1, timeout=10.0), (
        f"expected the chain to reach {MAX_TRIGGER_DEPTH + 1} runs, saw {run_count()}"
    )
    stable_count = run_count()
    time.sleep(1.5)  # confirm it actually stopped rather than still climbing
    assert run_count() == stable_count == MAX_TRIGGER_DEPTH + 1


# -- Plugin SDK -----------------------------------------------------------


def test_discover_registers_a_plugin_disabled_by_default(db, temp_plugins_dir):
    _write_plugin(temp_plugins_dir, "sample", ["automation.actions"], "def register(ctx):\n    return {}\n")
    assert plugin_module.discover(db) == ["sample"]
    row = db.query_one("SELECT * FROM plugins WHERE slug = ?", ("sample",))
    assert row["enabled"] == 0
    assert json.loads(row["permissions_granted"]) == []


def test_discover_filters_unknown_permissions_from_the_manifest(db, temp_plugins_dir):
    _write_plugin(
        temp_plugins_dir, "greedy", ["automation.actions", "not.a.real.permission"],
        "def register(ctx):\n    return {}\n",
    )
    plugin_module.discover(db)
    row = db.query_one("SELECT permissions_requested FROM plugins WHERE slug = ?", ("greedy",))
    assert json.loads(row["permissions_requested"]) == ["automation.actions"]


def test_plugin_action_blocked_without_granted_permission(db, temp_plugins_dir):
    _write_plugin(
        temp_plugins_dir, "sample2", ["automation.actions"],
        "def register(ctx):\n    return {'ping': lambda params: {'pong': True}}\n",
    )
    plugin_module.discover(db)
    db.execute("UPDATE plugins SET enabled = 1 WHERE slug = ?", ("sample2",))  # enabled, nothing granted yet
    plugin_module.load_enabled(db)

    with pytest.raises(PluginPermissionError):
        plugin_module.run_plugin_action(db, "sample2", "ping", {})


def test_plugin_action_runs_once_permission_is_granted(db, temp_plugins_dir):
    _write_plugin(
        temp_plugins_dir, "sample3", ["automation.actions"],
        "def register(ctx):\n    return {'ping': lambda params: {'pong': True}}\n",
    )
    plugin_module.discover(db)
    db.execute(
        "UPDATE plugins SET enabled = 1, permissions_granted = ? WHERE slug = ?",
        (json.dumps(["automation.actions"]), "sample3"),
    )
    plugin_module.load_enabled(db)

    assert plugin_module.run_plugin_action(db, "sample3", "ping", {}) == {"pong": True}


def test_plugin_load_error_does_not_break_other_plugins(db, temp_plugins_dir):
    _write_plugin(temp_plugins_dir, "broken", ["automation.actions"], "this is not valid python(((\n")
    _write_plugin(
        temp_plugins_dir, "fine", ["automation.actions"],
        "def register(ctx):\n    return {'ok': lambda p: {'ok': True}}\n",
    )
    plugin_module.discover(db)
    db.execute("UPDATE plugins SET enabled = 1, permissions_granted = permissions_requested")
    plugin_module.load_enabled(db)

    broken_row = db.query_one("SELECT * FROM plugins WHERE slug = ?", ("broken",))
    assert broken_row["load_error"] is not None
    assert plugin_module.run_plugin_action(db, "fine", "ok", {}) == {"ok": True}


def test_plugin_rpc_methods_enable_grant_and_run(db, temp_plugins_dir):
    _write_plugin(
        temp_plugins_dir, "rpc_plugin", ["automation.actions"],
        "def register(ctx):\n    return {'go': lambda p: {'went': True}}\n",
    )
    plugin_methods.discover(db, {})

    granted = plugin_methods.set_permissions(db, {"slug": "rpc_plugin", "permissions": ["automation.actions"]})
    assert granted["permissionsGranted"] == ["automation.actions"]

    enabled = plugin_methods.set_enabled(db, {"slug": "rpc_plugin", "enabled": True})
    assert enabled["enabled"] is True

    assert plugin_methods.run_action(db, {"slug": "rpc_plugin", "action": "go"}) == {"went": True}


def test_rescan_rpc_reloads_an_already_enabled_plugins_edited_code(db, temp_plugins_dir):
    """Regression test: plugin.discover (the "Scan for plugins" button)
    must pick up code changes to a plugin that's already enabled and
    granted, not just refresh its manifest metadata. Before the fix,
    discover() never called load_enabled(), so _loaded_actions kept
    serving the handler captured at the last enable/grant change -
    editing the file on disk and rescanning had no visible effect."""
    _write_plugin(
        temp_plugins_dir, "live_edit", ["automation.actions"],
        "def register(ctx):\n    return {'go': lambda p: {'version': 1}}\n",
    )
    plugin_methods.discover(db, {})
    plugin_methods.set_permissions(db, {"slug": "live_edit", "permissions": ["automation.actions"]})
    plugin_methods.set_enabled(db, {"slug": "live_edit", "enabled": True})
    assert plugin_methods.run_action(db, {"slug": "live_edit", "action": "go"}) == {"version": 1}

    # Edit the plugin's code on disk, as its author would, then rescan
    # exactly the way the UI's "Scan for plugins" button does - no
    # enable/grant change, just a rescan. (Only the entry file changes;
    # manifest.json is untouched, so re-writing it isn't needed.)
    (temp_plugins_dir / "live_edit" / "plugin.py").write_text(
        "def register(ctx):\n    return {'go': lambda p: {'version': 2}}\n"
    )
    plugin_methods.discover(db, {})

    assert plugin_methods.run_action(db, {"slug": "live_edit", "action": "go"}) == {"version": 2}


def test_the_shipped_pangram_notes_example_plugin_works_end_to_end(db, scanned_library):
    """Not a synthetic fixture plugin - this discovers and runs the
    actual plugins/pangram-notes/ shipped in the repo, over the real
    PLUGINS_DIR (no monkeypatching), so a change that breaks the
    shipped example fails the suite instead of only being caught by
    someone clicking through Plugin Manager by hand."""
    _library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    assert "pangram-notes" in plugin_module.discover(db)
    plugin_methods.set_permissions(
        db, {"slug": "pangram-notes", "permissions": ["automation.actions", "database.write"]}
    )
    plugin_methods.set_enabled(db, {"slug": "pangram-notes", "enabled": True})

    result = plugin_methods.run_action(
        db, {"slug": "pangram-notes", "action": "setPangramNote", "params": {"fontId": font_id}}
    )
    assert result["fontId"] == font_id
    assert result["note"]

    row = db.query_one("SELECT user_notes FROM fonts WHERE id = ?", (font_id,))
    assert row["user_notes"] == result["note"]


# -- workflow.*/schedule.* RPC methods ---------------------------------------


def test_workflow_create_rejects_unknown_trigger_type(db):
    with pytest.raises(CoreError):
        automation_methods.create(
            db, {"name": "x", "triggerType": "not.a.trigger", "actions": [{"type": "delay", "config": {}}]}
        )


def test_workflow_create_rejects_unknown_action_type(db):
    with pytest.raises(CoreError):
        automation_methods.create(
            db, {"name": "x", "triggerType": "manual", "actions": [{"type": "not.a.real.action", "config": {}}]}
        )


def test_workflow_create_rejects_a_malformed_condition_tree(db):
    with pytest.raises(CoreError):
        automation_methods.create(
            db,
            {
                "name": "x", "triggerType": "manual", "conditionTree": {"op": "and", "children": []},
                "actions": [{"type": "delay", "config": {}}],
            },
        )


def test_workflow_crud_roundtrip(db):
    created = automation_methods.create(
        db, {"name": "My workflow", "triggerType": "manual", "actions": [{"type": "delay", "config": {"seconds": 0}}]}
    )
    assert created["enabled"] is True
    assert len(created["actions"]) == 1

    fetched = automation_methods.get(db, {"id": created["id"]})
    assert fetched["name"] == "My workflow"

    updated = automation_methods.update(
        db,
        {
            "id": created["id"], "name": "Renamed", "triggerType": "manual",
            "actions": [
                {"type": "delay", "config": {"seconds": 0}},
                {"type": "variable.set", "config": {"name": "x", "value": 1}},
            ],
            "enabled": False,
        },
    )
    assert updated["name"] == "Renamed"
    assert updated["enabled"] is False
    assert len(updated["actions"]) == 2

    listed = automation_methods.list_(db, {})
    assert any(w["id"] == created["id"] for w in listed["workflows"])

    automation_methods.delete(db, {"id": created["id"]})
    with pytest.raises(CoreError):
        automation_methods.get(db, {"id": created["id"]})


def test_workflow_export_import_round_trip_starts_disabled(db):
    created = automation_methods.create(
        db,
        {
            "name": "Exportable", "triggerType": "manual", "enabled": True,
            "actions": [{"type": "delay", "config": {"seconds": 0}}],
        },
    )
    exported = automation_methods.export_workflow(db, {"id": created["id"]})["workflow"]
    assert "id" not in exported

    imported = automation_methods.import_workflow(db, {"workflow": exported})
    assert imported["enabled"] is False  # never auto-enabled, regardless of the source's state
    assert imported["id"] != created["id"]


def test_schedule_crud_and_next_run_computed_on_create(db):
    workflow = automation_methods.create(
        db, {"name": "Scheduled one", "triggerType": "scheduled", "actions": [{"type": "delay", "config": {"seconds": 0}}]}
    )
    schedule = automation_methods.schedule_create(db, {"workflowId": workflow["id"], "scheduleType": "hourly"})
    assert schedule["nextRunAt"] is not None

    listed = automation_methods.schedule_list(db, {"workflowId": workflow["id"]})
    assert len(listed["schedules"]) == 1

    automation_methods.schedule_set_enabled(db, {"id": schedule["id"], "enabled": False})
    assert automation_methods.schedule_list(db, {"workflowId": workflow["id"]})["schedules"][0]["enabled"] is False

    automation_methods.schedule_delete(db, {"id": schedule["id"]})
    assert automation_methods.schedule_list(db, {"workflowId": workflow["id"]})["schedules"] == []


def test_trigger_and_action_type_introspection(db):
    triggers = automation_methods.get_trigger_types(db, {})["triggerTypes"]
    assert "manual" in triggers and "scheduled" in triggers

    action_types = automation_methods.get_action_types(db, {})["actionTypes"]
    assert "tag.assign" in action_types and "delay" in action_types


# -- Schema migration ------------------------------------------------------


def test_pre_stage8_database_migrates_jobs_columns_and_gains_new_tables(tmp_path):
    """A v5 database (jobs table without Stage 8's columns) should
    gain them via ALTER TABLE on next open, exactly like the
    font_tags.importance migration Stage 5 needed."""
    db_path = tmp_path / "old.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
        INSERT INTO schema_meta VALUES ('schema_version', '5');
        CREATE TABLE jobs (
            id TEXT PRIMARY KEY, job_type TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued','running','complete','failed','cancelled')),
            progress INTEGER NOT NULL DEFAULT 0, total INTEGER, message TEXT,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
            updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        );
        INSERT INTO jobs (id, job_type, status) VALUES ('job-1', 'library.scan', 'complete');
        """
    )
    conn.commit()
    conn.close()

    database = Database(db_path)
    try:
        from core.database.db import CURRENT_SCHEMA_VERSION

        # Checked dynamically, not hardcoded to "6" - a migration always
        # brings a database up to whatever the *current* version is,
        # not to some fixed historical target, so this test shouldn't
        # need editing again just because a later stage bumps the version.
        assert database.schema_version() == CURRENT_SCHEMA_VERSION
        row = database.query_one("SELECT * FROM jobs WHERE id = ?", ("job-1",))
        assert row["job_type"] == "library.scan"  # old data preserved
        assert row["priority"] == 0
        assert row["is_paused"] == 0
        assert row["depends_on"] is None

        database.execute("INSERT INTO workflows (id, name, trigger_type) VALUES ('wf-1', 'Test', 'manual')")
        assert database.query_one("SELECT * FROM workflows WHERE id = 'wf-1'") is not None
    finally:
        database.close()
