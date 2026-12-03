"""
Stage 1 foundation tests.

Covers the milestone's actual claims: the schema applies cleanly, the
database round-trips data, the RPC dispatcher routes to handlers and
reports errors in the required shape, and the event log records what
happens. Font scanning, search, and everything workspace-specific arrive
with later stages and get their own test modules alongside that code.
"""

from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import CURRENT_SCHEMA_VERSION, Database
from core.engine import events
from core.engine.errors import CoreError, MethodNotFoundError
from core.engine.methods import ALL_METHODS
from core.engine.methods import library as library_methods
from core.engine.methods import settings as settings_methods
from core.engine.methods import system as system_methods
from core.engine.rpc_server import RpcServer


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


class _CollectingLogger:
    """Swallows log calls so tests don't depend on logging configuration."""

    def info(self, *a, **k):
        pass

    def warning(self, *a, **k):
        pass

    def error(self, *a, **k):
        pass


# -- schema / database ---------------------------------------------------


def test_schema_creates_expected_tables(db: Database):
    tables = {
        row["name"]
        for row in db.query("SELECT name FROM sqlite_master WHERE type = 'table'")
    }
    expected = {
        "libraries", "families", "fonts", "tags", "font_tags",
        "collections", "collection_fonts", "settings", "event_log", "jobs",
        "schema_meta",
    }
    assert expected.issubset(tables)


def test_schema_version_is_recorded(db: Database):
    # Tracks CURRENT_SCHEMA_VERSION directly rather than a hardcoded
    # string - see core/database/db.py's version history comment for
    # what each version added; no need to hand-update this every stage.
    assert db.schema_version() == CURRENT_SCHEMA_VERSION


def test_reopening_database_is_idempotent(tmp_path):
    path = tmp_path / "reopen.db"
    first = Database(path)
    first.execute(
        "INSERT INTO libraries (id, name, root_path) VALUES ('lib-1', 'Test', '/tmp')"
    )
    first.close()

    second = Database(path)
    row = second.query_one("SELECT name FROM libraries WHERE id = 'lib-1'")
    assert row["name"] == "Test"
    second.close()


def test_migration_adds_collection_index_to_a_pre_stage4_database(tmp_path):
    """Simulates exactly what happens when someone opens a database
    created by Stage 1/2/3's code (before fonts.collection_index existed)
    with Stage 4's code: schema_meta says an old version, and the fonts
    table is missing the column schema.sql now defines - the migration
    path (not just schema.sql's CREATE TABLE IF NOT EXISTS, which is a
    no-op for an existing table) is what has to add it."""
    path = tmp_path / "old.db"

    # Build a database shaped like Stage 3 left it: no collection_index,
    # schema_meta claims version "2".
    conn = sqlite3.connect(str(path))
    conn.execute(
        "CREATE TABLE libraries (id TEXT PRIMARY KEY, name TEXT, root_path TEXT, "
        "library_type TEXT DEFAULT 'personal', created_at TEXT, last_scanned_at TEXT)"
    )
    conn.execute(
        "CREATE TABLE fonts (id TEXT PRIMARY KEY, library_id TEXT, family_id TEXT, "
        "file_path TEXT, file_name TEXT, format TEXT, style_name TEXT, weight INTEGER, "
        "width INTEGER, is_italic INTEGER, is_variable INTEGER, variable_axes TEXT, "
        "version TEXT, designer TEXT, foundry TEXT, license TEXT, language_coverage TEXT, "
        "unicode_coverage TEXT, opentype_features TEXT, glyph_count INTEGER, "
        "file_size INTEGER, file_hash TEXT, created_at TEXT, modified_at TEXT, "
        "indexed_at TEXT, is_favorite INTEGER, rating INTEGER, user_notes TEXT, "
        "manual_classification TEXT, computed_measurements TEXT)"
    )
    conn.execute("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    conn.execute("INSERT INTO schema_meta (key, value) VALUES ('schema_version', '2')")
    conn.commit()

    columns_before = {row[1] for row in conn.execute("PRAGMA table_info(fonts)")}
    assert "collection_index" not in columns_before
    conn.close()

    # Now open it with the current Database class - this is the real
    # migration path, not a hand-rolled equivalent. This simulated v2
    # database also has no font_tags/tags tables at all (Stage 5 added
    # those, this fixture predates them) - a real gap the v4 migration
    # step found and fixed: it must skip gracefully when a table doesn't
    # exist yet rather than erroring, deferring to schema.sql (which runs
    # right after) to create it fresh with the current shape.
    migrated = Database(path)
    columns_after = {row["name"] for row in migrated.query("PRAGMA table_info(fonts)")}
    assert "collection_index" in columns_after
    assert migrated.schema_version() == CURRENT_SCHEMA_VERSION

    # And it should still work normally afterward - insert a font row
    # using the newly-added column.
    migrated.execute(
        "INSERT INTO libraries (id, name, root_path) VALUES ('lib-1', 'L', '/tmp')"
    )
    migrated.execute(
        "INSERT INTO fonts (id, library_id, file_path, file_name, format, collection_index) "
        "VALUES ('font-1', 'lib-1', '/tmp/a.ttc', 'a.ttc', 'ttc', 2)"
    )
    row = migrated.query_one("SELECT collection_index FROM fonts WHERE id = 'font-1'")
    assert row["collection_index"] == 2
    migrated.close()


def test_migration_categorizes_tags_for_a_pre_stage5_database(tmp_path):
    """Simulates a Stage 4-era database: font_tags exists but without
    importance, tags exists but with the old UNIQUE(name) constraint
    instead of UNIQUE(name, category). Verifies the trickier migration -
    recreating a table to change its constraint, not just adding a
    column - actually runs, preserves existing data, and doesn't
    silently no-op."""
    path = tmp_path / "old_v3.db"

    conn = sqlite3.connect(str(path))
    conn.execute("CREATE TABLE tags (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, color TEXT)")
    conn.execute("CREATE TABLE font_tags (font_id TEXT, tag_id TEXT, PRIMARY KEY (font_id, tag_id))")
    conn.execute("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    conn.execute("INSERT INTO schema_meta VALUES ('schema_version', '3')")
    conn.execute("INSERT INTO tags VALUES ('tag-1', 'Modern', '#ff0000')")
    conn.execute("INSERT INTO font_tags VALUES ('font-1', 'tag-1')")
    conn.commit()
    conn.close()

    migrated = Database(path)
    assert migrated.schema_version() == CURRENT_SCHEMA_VERSION

    # Existing data survived the table recreation, ids intact.
    tag = migrated.query_one("SELECT * FROM tags WHERE id = 'tag-1'")
    assert tag["name"] == "Modern"
    assert tag["category"] is None  # legacy tag - "uncategorized," not lost

    font_tag = migrated.query_one("SELECT * FROM font_tags WHERE font_id = 'font-1'")
    assert font_tag["importance"] == 3  # the new column's default

    # And the new, looser constraint actually took effect.
    migrated.execute("INSERT INTO tags (id, name, category) VALUES ('tag-2', 'Modern', 'mood')")
    row = migrated.query_one("SELECT * FROM tags WHERE id = 'tag-2'")
    assert row["category"] == "mood"
    migrated.close()


def test_migration_widens_fonts_path_index_for_collections(tmp_path):
    """Simulates a pre-v13 database: fonts already has collection_index
    (it's been there since v3), but idx_fonts_path is still the old
    UNIQUE(library_id, file_path) - too narrow for a .ttc, where every
    member shares one file_path. Verifies the migration actually drops
    and replaces the index (schema.sql's CREATE UNIQUE INDEX IF NOT
    EXISTS is a no-op against an existing same-named index, constraint
    mismatch or not - same trap as the v10/v11 CHECK migrations), rather
    than leaving the old, too-strict index in place forever."""
    path = tmp_path / "old_v12.db"

    conn = sqlite3.connect(str(path))
    conn.execute(
        "CREATE TABLE libraries (id TEXT PRIMARY KEY, name TEXT, root_path TEXT, "
        "library_type TEXT DEFAULT 'personal', created_at TEXT, last_scanned_at TEXT)"
    )
    conn.execute(
        "CREATE TABLE fonts (id TEXT PRIMARY KEY, library_id TEXT, family_id TEXT, "
        "file_path TEXT, file_name TEXT, format TEXT, collection_index INTEGER, "
        "style_name TEXT, weight INTEGER, width INTEGER, is_italic INTEGER, "
        "is_variable INTEGER, variable_axes TEXT, version TEXT, designer TEXT, "
        "foundry TEXT, license TEXT, language_coverage TEXT, unicode_coverage TEXT, "
        "opentype_features TEXT, glyph_count INTEGER, file_size INTEGER, file_hash TEXT, "
        "created_at TEXT, modified_at TEXT, indexed_at TEXT, is_favorite INTEGER, "
        "rating INTEGER, user_notes TEXT, manual_classification TEXT, "
        "computed_measurements TEXT)"
    )
    conn.execute("CREATE UNIQUE INDEX idx_fonts_path ON fonts(library_id, file_path)")
    conn.execute("CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    conn.execute("INSERT INTO schema_meta (key, value) VALUES ('schema_version', '12')")
    conn.execute("INSERT INTO libraries (id, name, root_path) VALUES ('lib-1', 'L', '/tmp')")
    conn.execute(
        "INSERT INTO fonts (id, library_id, file_path, file_name, format, collection_index) "
        "VALUES ('font-0', 'lib-1', '/tmp/coll.ttc', 'coll.ttc', 'ttc', 0)"
    )
    conn.commit()

    # Confirm the premise: under the old index, a second member of the
    # same collection (same file_path, different collection_index)
    # can't even be inserted.
    with pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO fonts (id, library_id, file_path, file_name, format, collection_index) "
            "VALUES ('font-1', 'lib-1', '/tmp/coll.ttc', 'coll.ttc', 'ttc', 1)"
        )
    conn.rollback()
    conn.close()

    migrated = Database(path)
    assert migrated.schema_version() == CURRENT_SCHEMA_VERSION

    # The same insert that failed above must now succeed.
    migrated.execute(
        "INSERT INTO fonts (id, library_id, file_path, file_name, format, collection_index) "
        "VALUES ('font-1', 'lib-1', '/tmp/coll.ttc', 'coll.ttc', 'ttc', 1)"
    )
    rows = migrated.query("SELECT collection_index FROM fonts WHERE file_path = '/tmp/coll.ttc' ORDER BY collection_index")
    assert [r["collection_index"] for r in rows] == [0, 1]
    migrated.close()


# -- settings --------------------------------------------------------------


def test_settings_round_trip(db: Database):
    settings_methods.set_(db, {"key": "theme", "value": "dark"})
    result = settings_methods.get(db, {"key": "theme"})
    assert result == {"key": "theme", "value": "dark"}


def test_settings_get_missing_key_returns_none(db: Database):
    result = settings_methods.get(db, {"key": "does-not-exist"})
    assert result["value"] is None


# -- library.* (the full-stack vertical slice) -----------------------------


def test_library_create_and_list(db: Database):
    created = library_methods.create(
        db, {"name": "Personal Fonts", "rootPath": "/home/user/Fonts", "libraryType": "personal"}
    )
    assert created["library"]["name"] == "Personal Fonts"
    assert created["library"]["libraryType"] == "personal"

    listed = library_methods.list_(db, {})
    assert len(listed["libraries"]) == 1
    assert listed["libraries"][0]["rootPath"] == "/home/user/Fonts"


def test_library_create_rejects_invalid_type(db: Database):
    with pytest.raises(CoreError) as exc_info:
        library_methods.create(
            db, {"name": "X", "rootPath": "/tmp", "libraryType": "not-a-real-type"}
        )
    assert exc_info.value.code == "invalid_params"


def test_library_create_emits_event(db: Database):
    library_methods.create(db, {"name": "X", "rootPath": "/tmp"})
    recent = events.recent(db, limit=5)
    assert any(e["type"] == "library.created" for e in recent)


# -- system.* ---------------------------------------------------------------


def test_system_ping(db: Database):
    assert system_methods.ping(db, {}) == {"ok": True, "message": "pong"}


def test_system_get_info_shape(db: Database):
    info = system_methods.get_info(db, {})
    assert info["coreVersion"]
    assert info["schemaVersion"] == CURRENT_SCHEMA_VERSION
    assert "fonts" in info["tableCounts"]


# -- RPC dispatcher ----------------------------------------------------------


def test_dispatcher_routes_registered_method(db: Database):
    server = RpcServer(db, _CollectingLogger())
    server.register_all(ALL_METHODS)

    captured = []
    server._write = lambda obj: captured.append(obj)  # noqa: SLF001 - test seam
    server._handle_line(json.dumps({"id": "1", "method": "system.ping", "params": {}}))

    assert captured == [{"id": "1", "result": {"ok": True, "message": "pong"}}]


def test_dispatcher_reports_unknown_method_with_full_error_shape(db: Database):
    server = RpcServer(db, _CollectingLogger())
    server.register_all(ALL_METHODS)

    captured = []
    server._write = lambda obj: captured.append(obj)  # noqa: SLF001 - test seam
    server._handle_line(json.dumps({"id": "2", "method": "not.a.method", "params": {}}))

    assert len(captured) == 1
    error = captured[0]["error"]
    assert error["code"] == "method_not_found"
    assert error["message"]
    assert error["reason"]
    assert error["suggestion"]
    assert "retryable" in error


def test_dispatcher_survives_malformed_json(db: Database):
    server = RpcServer(db, _CollectingLogger())
    server.register_all(ALL_METHODS)
    # Should not raise - a bad line is logged and skipped, per the
    # "one request failing never crashes the process" rule.
    server._handle_line("{not valid json")


def test_method_not_found_error_shape_matches_error_philosophy():
    err = MethodNotFoundError("ghost.method")
    d = err.to_dict()
    assert set(d.keys()) == {"code", "message", "reason", "suggestion", "retryable", "details"}
    assert d["retryable"] is False


def test_core_process_round_trips_utf8_text(tmp_path):
    """Regression test for the Windows non-UTF-8 pipe bug: the Rust bridge
    writes raw UTF-8 JSON to the core's stdin, but Windows Python's piped
    text streams default to the ANSI codepage (e.g. cp1252), which turned
    every non-Latin string (Persian sample text, journal notes, search
    queries) into mojibake before json.loads saw it - and could raise
    UnicodeEncodeError writing responses back. main.py must pin both
    streams to UTF-8; this spawns the real entry point and exercises a
    Persian text round trip through the real protocol."""
    import subprocess

    data_dir = tmp_path / "data"
    persian = "\u0633\u0644\u0627\u0645 \u062f\u0646\u06cc\u0627"  # سلام دنیا

    proc = subprocess.Popen(
        [
            sys.executable,
            str(Path(__file__).resolve().parent.parent / "main.py"),
            f"--data-dir={data_dir}",
        ],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        encoding="utf-8",
        bufsize=1,
    )

    def call(method, params):
        proc.stdin.write(json.dumps({"id": "t1", "method": method, "params": params}) + "\n")
        proc.stdin.flush()
        while True:
            line = proc.stdout.readline()
            if not line:
                raise RuntimeError("core process exited unexpectedly")
            msg = json.loads(line)
            if "id" in msg:
                return msg

    try:
        created = call("comparison.create", {"name": "T", "mode": "side_by_side"})
        cid = created["result"]["comparison"]["id"]
        updated = call("comparison.update", {"id": cid, "sampleText": persian})
        assert updated["result"]["comparison"]["sampleText"] == persian
        fetched = call("comparison.get", {"id": cid})
        assert fetched["result"]["comparison"]["sampleText"] == persian

        journal = call("journal.create", {"title": "\u0642", "body": persian})
        assert journal["result"]["entry"]["title"] == "\u0642"
        assert journal["result"]["entry"]["body"] == persian
    finally:
        proc.stdin.close()
        proc.wait(timeout=30)
