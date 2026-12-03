"""
Tyleax Core - Database

Owns the single SQLite connection used by the engine. The philosophy from
Part 4 is direct: the filesystem stores files, SQLite stores knowledge, and
the database is the authoritative source once a library has been scanned.

Stage 1 responsibilities only:
    - open (and create, if missing) the database file
    - apply schema.sql idempotently
    - track a schema_version so later stages can add real migrations
    - provide small, safe helpers the RPC methods build on

This module deliberately knows nothing about fonts, scanning, or search.
That logic arrives in later stages and will sit in core/fonts, core/search,
etc., calling back into this module for storage only.
"""

from __future__ import annotations

import logging
import os
import sqlite3
import threading
import uuid
from pathlib import Path
from typing import Any, Iterable, Mapping

SCHEMA_PATH = Path(__file__).parent / "schema.sql"

DB_FILENAME = "tyleax.db"
# The project was renamed from its old internal name; existing installs
# still hold their data in this file. Never delete it from this list - it
# is how those installs find their database after the rename.
LEGACY_DB_FILENAME = "tyly.db"
_DB_SIDECAR_SUFFIXES = ("-journal", "-wal", "-shm")


def resolve_db_path(data_dir: Path, logger: logging.Logger | None = None) -> Path:
    """Returns the database path for `data_dir`, migrating a pre-rename
    database file in place when there is one.

    - `tyleax.db` exists → use it (a leftover legacy file is left alone, never merged).
    - only the legacy file exists → rename it (and any -journal/-wal/-shm
      sidecars, which belong to it) to the new name. If ANY rename fails,
      everything already renamed is put back and the legacy path is
      returned, so a database is never split across two names and the
      app keeps working on the old file.
    - neither exists → the new path (a fresh database).
    """
    log = logger or logging.getLogger(__name__)
    new_path = data_dir / DB_FILENAME
    legacy_path = data_dir / LEGACY_DB_FILENAME
    if new_path.exists():
        if legacy_path.exists():
            log.warning("Both %s and %s exist; using %s and leaving the old file untouched",
                        DB_FILENAME, LEGACY_DB_FILENAME, DB_FILENAME)
        return new_path
    if not legacy_path.exists():
        return new_path

    pairs = [(legacy_path, new_path)] + [
        (Path(str(legacy_path) + suffix), Path(str(new_path) + suffix))
        for suffix in _DB_SIDECAR_SUFFIXES
        if Path(str(legacy_path) + suffix).exists()
    ]
    done: list[tuple[Path, Path]] = []
    try:
        for src, dst in pairs:
            os.rename(src, dst)
            done.append((src, dst))
    except OSError as exc:
        log.warning("Could not rename %s to %s (%s); continuing with the existing file",
                    LEGACY_DB_FILENAME, DB_FILENAME, exc)
        for src, dst in reversed(done):
            try:
                os.rename(dst, src)
            except OSError:
                log.error("Could not roll back the rename of %s", src, exc_info=True)
        return legacy_path
    log.info("Renamed database %s to %s", LEGACY_DB_FILENAME, DB_FILENAME)
    return new_path

# Bumped whenever schema.sql gains tables/columns that require a migration
# step beyond "run the new CREATE TABLE IF NOT EXISTS statements".
# v1 - Stage 1: libraries, families, fonts, tags, collections, settings,
#      event_log, jobs.
# v2 - Stage 3: projects, journal_entries, font_relationships, font_dna,
#      FTS5 search indexes for fonts/families.
# v3 - Stage 4: fonts.collection_index (TTC support). The first change
#      that isn't purely additive - see _migrate() below.
# v4 - Stage 5: tags.category/notes, font_tags.importance (Part 5's
#      "Human Classification" layer), saved_searches.
# v5 - Stage 6: comparisons/comparison_fonts, moodboard_boards/
#      moodboard_items, brand_systems, templates. Purely additive new
#      tables - no _migrate() step needed, same as v1->v2.
#      (Stage 7 shipped no schema changes at all - Knowledge Base,
#      Recovery Center, and the Journal font-links all read/extend
#      tables Stages 3-6 already created, so the version stayed at 5.)
# v6 - Stage 8: workflows/workflow_actions/workflow_runs/
#      workflow_run_steps/schedules/plugins (all new tables, purely
#      additive), plus seven new columns on the existing `jobs` table
#      (params, priority, depends_on, scheduled_for, result,
#      workflow_run_id, is_paused) so the job engine can support a real
#      queue, dependencies, retry, and scheduled dispatch - see _migrate().
# v7 - Stage 9: ai_providers/ai_conversations/ai_conversation_tags/
#      ai_conversation_links/ai_messages/ai_usage_log/ai_prompts - all
#      new tables, purely additive, no _migrate() step needed. Provider
#      API keys are deliberately NOT a column here at all - see
#      core/security/credentials.py.
# v8 - Stage 10: backups/performance_metrics - Disaster Recovery and the
#      Performance Profiler's data sources (see core/recovery and
#      core/performance). Both purely additive new tables, same as v5
#      and v7 - no _migrate() step needed.
# v9 - Font activation: fonts.activated_at.
# v10 - moodboard_items' item_type CHECK widened to include 'image'.
#       schema.sql has allowed 'image' since image uploads shipped, but the
#       version was never bumped alongside it, so databases created before
#       that edit kept the stale CHECK (text/color/font_sample only) and
#       every image add failed with an IntegrityError. SQLite can't alter a
#       CHECK in place, so this rebuilds the table - see
#       _migrate_moodboard_items_check_constraint().
# v11 - ai_providers' provider_type CHECK widened to include 'ollama' and
#       'lmstudio' - Stage 9 shipped both provider types in the adapter
#       registry (core/ai/providers/registry.py) but the schema never
#       caught up, so every save attempt on either type died with an
#       unhandled IntegrityError ("CHECK constraint failed") that the UI
#       surfaced as a generic core-engine failure. Unlike the v10 rebuild,
#       ai_providers is a foreign-key parent (ai_conversations.provider_id
#       ON DELETE SET NULL), so this uses a plain rename-free rebuild with
#       foreign keys disabled, then legacy_alter_table during the final
#       rename so the child table's FK clause is never rewritten - see
#       _migrate_ai_providers_provider_type_check().
# v12 - fonts.activation_count: tracks how many times a font has been
#       activated so Font Manager can sort by "most used". Purely additive.
# v13 - idx_fonts_path widened from UNIQUE(library_id, file_path) to
#       UNIQUE(library_id, file_path, collection_index). A .ttc file
#       puts every font it contains at the same file_path, distinguished
#       only by collection_index, so the old 2-column index let scanner.py's
#       upsert lookup for member N "find" member N-1's row and overwrite it
#       instead of inserting its own - a multi-font collection silently
#       collapsed to a single DB row holding only the last member scanned.
#       Same lesson as v10/v11: CREATE UNIQUE INDEX IF NOT EXISTS in
#       schema.sql is a permanent no-op against an old database once a
#       same-named index already exists there, constraint mismatch or not
#       - see _migrate_fonts_path_index() below.
# v14 - fonts.primary_script: the script a font is *for*, counted from its
#       character coverage. The Organizer's Language folder used to take the
#       first script (Persian, Arabic, Hebrew, … Latin last) that had even
#       one probe glyph present, so ordinary Latin fonts landed in
#       "Greek"/"Hebrew"/"Cyrillic" (2.6% of a real font set ended up under
#       Latin). Purely additive; NULL means "not computed yet" and the
#       Organizer fills it in from the file on demand - no rescan needed.
# v15 - families.category / category_version: the Organizer's category
#       (Sans Serif, Serif, …) is computed once per family - by glyph shape
#       where the font's tables don't say - and cached here, because
#       classifying thousands of families on every preview was too slow.
#       Purely additive; NULL means "not computed yet".
# v16 - curation_decisions: the person's manual, per-family category/tier
#       choices (created by schema.sql; nothing to migrate).
# v17 - fonts.format CHECK widened to include 'woff'. The scanner, metadata
#       extractor and organizer all handle .woff (fontTools opens it fine -
#       1531 of them sat unscanned in one real test library), but the database
#       rejected every one with an IntegrityError, so .woff files were silently
#       left out of every plan and stayed in place forever. SQLite can't alter
#       a CHECK in place - see _migrate_fonts_format_check().
CURRENT_SCHEMA_VERSION = "17"


class Database:
    """Thin, thread-safe wrapper around the single Tyleax SQLite connection."""

    def __init__(self, db_path: Path):
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)

        # check_same_thread=False because the RPC server dispatches methods
        # from a small worker pool; access itself is still serialized below
        # with a lock instead of turning on WAL mode. That's deliberate, not
        # an oversight: core/recovery/__init__.py's safety and restore steps
        # copy this file with plain shutil.copy2(), relying on the default
        # rollback-journal mode's guarantee that db_path alone is always a
        # complete, self-contained database at rest - no companion -wal file
        # that could hold un-checkpointed data a raw copy would silently
        # drop. Switching to WAL would need every one of those copy sites
        # updated to checkpoint first (or copy -wal/-shm alongside); until
        # that happens, leave journal_mode at its default.
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")

        self._apply_schema()

    # -- setup ---------------------------------------------------------

    def _apply_schema(self) -> None:
        old_version = self._read_existing_version()

        # Migrate BEFORE running schema.sql, not after. schema.sql's own
        # CREATE TABLE IF NOT EXISTS is a no-op for a table that already
        # exists - but it also contains new indexes/triggers (e.g.
        # idx_tags_category) that reference columns a pre-v4 database's
        # `tags` table doesn't have yet. Migrating first means those
        # columns already exist by the time schema.sql's index/trigger
        # statements run against them.
        self._migrate(old_version)

        script = SCHEMA_PATH.read_text(encoding="utf-8")
        with self._lock:
            self._conn.executescript(script)
            self._conn.commit()

        with self._lock:
            self._conn.execute(
                "INSERT INTO schema_meta (key, value) VALUES ('schema_version', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (CURRENT_SCHEMA_VERSION,),
            )
            self._conn.commit()

    def _read_existing_version(self) -> str | None:
        """The version recorded *before* this run's schema.sql executes -
        None means a genuinely fresh database (schema_meta doesn't exist
        yet), in which case schema.sql alone already creates the current
        shape and there is nothing to migrate."""
        try:
            row = self.query_one("SELECT value FROM schema_meta WHERE key = 'schema_version'")
            return row["value"] if row else None
        except sqlite3.OperationalError:
            return None  # schema_meta itself doesn't exist yet

    def _migrate(self, old_version: str | None) -> None:
        """Runs whatever ALTER statements are needed to bring a database
        created under an older version up to CURRENT_SCHEMA_VERSION.
        schema.sql's CREATE TABLE IF NOT EXISTS handles brand-new tables
        on its own; this only exists for changes to a table that already
        existed in an older version - the same reason v1->v2 (purely
        additive new tables) never needed this, and v2->v3 (adding a
        column to the existing `fonts` table) does."""
        if old_version is None or old_version == CURRENT_SCHEMA_VERSION:
            return

        if old_version in ("1", "2"):
            self._add_column_if_missing("fonts", "collection_index", "INTEGER")

        if old_version in ("1", "2", "3"):
            self._add_column_if_missing(
                "font_tags", "importance", "INTEGER NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5)"
            )
            self._migrate_tags_table_to_categorized()

        if old_version in ("1", "2", "3", "4", "5"):
            # jobs has existed with the same shape since v1; every one of
            # these versions needs the same seven additive columns. Kept as
            # ADD COLUMN rather than a rename/rebuild (contrast
            # _migrate_tags_table_to_categorized below) because none of
            # them touch an existing CHECK constraint - `is_paused` is a
            # modifier column precisely so pausing a queued job never
            # requires widening the `status` CHECK, which would.
            self._add_column_if_missing("jobs", "params", "TEXT")
            self._add_column_if_missing("jobs", "priority", "INTEGER NOT NULL DEFAULT 0")
            self._add_column_if_missing("jobs", "depends_on", "TEXT")
            self._add_column_if_missing("jobs", "scheduled_for", "TEXT")
            self._add_column_if_missing("jobs", "result", "TEXT")
            self._add_column_if_missing("jobs", "workflow_run_id", "TEXT")
            self._add_column_if_missing("jobs", "is_paused", "INTEGER NOT NULL DEFAULT 0")

        if old_version in ("1", "2", "3", "4", "5", "6", "7", "8"):
            self._add_column_if_missing("fonts", "activated_at", "TEXT")

        if old_version in ("5", "6", "7", "8", "9"):
            self._migrate_moodboard_items_check_constraint()

        if old_version in ("7", "8", "9", "10"):
            self._migrate_ai_providers_provider_type_check()

        if old_version in ("1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11"):
            self._add_column_if_missing("fonts", "activation_count", "INTEGER NOT NULL DEFAULT 0")

        if old_version in ("1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12"):
            self._migrate_fonts_path_index()

        if old_version in ("1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13"):
            self._add_column_if_missing("fonts", "primary_script", "TEXT")

        if old_version in ("1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14"):
            self._add_column_if_missing("families", "category", "TEXT")
            self._add_column_if_missing("families", "category_version", "INTEGER")

        if old_version in ("1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16"):
            self._migrate_fonts_format_check()

    def _migrate_moodboard_items_check_constraint(self) -> None:
        """v10: the item_type CHECK on moodboard_items only allowed
        ('text', 'color', 'font_sample') in databases created before
        image uploads shipped - schema.sql was edited to include 'image'
        without a version bump, so old databases kept rejecting image
        items with `CHECK constraint failed` at insert time. SQLite can't
        widen a CHECK constraint in place, so this uses the same
        rename-recreate-copy-drop pattern as the v4 tags migration,
        rebuilding the table with the current shape from schema.sql.
        Idempotent: a database that already has the widened constraint
        (or a fresh one, where schema.sql creates it directly) is a
        no-op."""
        table_sql = self.query_one(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'moodboard_items'"
        )
        if not table_sql or "'image'" in (table_sql["sql"] or ""):
            return  # already the current shape (or schema.sql creates it next)

        with self._lock:
            self._conn.execute("ALTER TABLE moodboard_items RENAME TO moodboard_items_old")
            self._conn.execute(
                """CREATE TABLE moodboard_items (
                    id         TEXT PRIMARY KEY,
                    board_id   TEXT NOT NULL REFERENCES moodboard_boards(id) ON DELETE CASCADE,
                    item_type  TEXT NOT NULL CHECK (item_type IN ('text', 'color', 'font_sample', 'image')),
                    content    TEXT NOT NULL,
                    x          REAL NOT NULL DEFAULT 0,
                    y          REAL NOT NULL DEFAULT 0,
                    width      REAL NOT NULL DEFAULT 200,
                    height     REAL NOT NULL DEFAULT 120,
                    z_index    INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                )"""
            )
            self._conn.execute(
                """INSERT INTO moodboard_items
                       (id, board_id, item_type, content, x, y, width, height, z_index, created_at)
                   SELECT id, board_id, item_type, content, x, y, width, height, z_index, created_at
                     FROM moodboard_items_old"""
            )
            self._conn.execute("DROP TABLE moodboard_items_old")
            self._conn.commit()

    def _migrate_ai_providers_provider_type_check(self) -> None:
        """v11: the provider_type CHECK on ai_providers only allowed
        ('openai_compatible', 'anthropic', 'google') in databases created
        before Stage 9 shipped its local provider types - 'ollama' and
        'lmstudio' were added to the adapter registry but never to the
        schema, so every save attempt on either type failed with a raw
        IntegrityError the UI surfaced as a generic core-engine failure.

        ai_providers is a foreign-key parent (ai_conversations.provider_id
        REFERENCES ai_providers(id) ON DELETE SET NULL), so this cannot
        use the rename-recreate-copy-drop pattern the v4 tags and v10
        moodboard migrations use: SQLite would either rewrite the child's
        FK clause to follow the renamed parent, or - if the rename
        happened after the old table was dropped - leave
        ai_conversations pointing at a table that no longer exists. The
        rebuild instead creates the new shape under a fresh name, copies,
        drops the original with foreign keys OFF (no ON DELETE actions
        fire), and renames the fresh table with legacy_alter_table ON so
        no other table's FK clauses are rewritten. Both pragmas are
        restored immediately after; the connection is still single-app
        at startup, so the brief window is safe. Idempotent: a database
        that already has the widened constraint is a no-op."""
        table_sql = self.query_one(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ai_providers'"
        )
        if not table_sql or "'ollama'" in (table_sql["sql"] or ""):
            return  # already the current shape (or schema.sql creates it next)

        with self._lock:
            self._conn.execute("PRAGMA foreign_keys = OFF")
            try:
                self._conn.execute(
                    """CREATE TABLE ai_providers_new (
                        id                            TEXT PRIMARY KEY,
                        name                          TEXT NOT NULL,
                        provider_type                 TEXT NOT NULL
                                                      CHECK (provider_type IN ('openai_compatible', 'anthropic', 'google', 'ollama', 'lmstudio')),
                        api_base_url                  TEXT NOT NULL,
                        model                         TEXT NOT NULL,
                        has_api_key                   INTEGER NOT NULL DEFAULT 0,
                        temperature                   REAL NOT NULL DEFAULT 0.7,
                        max_tokens                    INTEGER NOT NULL DEFAULT 1024,
                        timeout_seconds               INTEGER NOT NULL DEFAULT 60,
                        retry_count                   INTEGER NOT NULL DEFAULT 1,
                        organization_id               TEXT,
                        custom_headers                TEXT,
                        enabled                       INTEGER NOT NULL DEFAULT 1,
                        max_tokens_per_request        INTEGER,
                        max_requests_per_hour         INTEGER,
                        max_requests_per_day          INTEGER,
                        daily_spending_limit_cents    INTEGER,
                        monthly_spending_limit_cents  INTEGER,
                        max_context_size              INTEGER,
                        max_attachment_size_bytes     INTEGER,
                        input_cost_per_1k_cents       REAL,
                        output_cost_per_1k_cents      REAL,
                        created_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                        updated_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                    )"""
                )
                self._conn.execute(
                    """INSERT INTO ai_providers_new
                           (id, name, provider_type, api_base_url, model, has_api_key, temperature,
                            max_tokens, timeout_seconds, retry_count, organization_id, custom_headers,
                            enabled, max_tokens_per_request, max_requests_per_hour, max_requests_per_day,
                            daily_spending_limit_cents, monthly_spending_limit_cents, max_context_size,
                            max_attachment_size_bytes, input_cost_per_1k_cents, output_cost_per_1k_cents,
                            created_at, updated_at)
                       SELECT id, name, provider_type, api_base_url, model, has_api_key, temperature,
                              max_tokens, timeout_seconds, retry_count, organization_id, custom_headers,
                              enabled, max_tokens_per_request, max_requests_per_hour, max_requests_per_day,
                              daily_spending_limit_cents, monthly_spending_limit_cents, max_context_size,
                              max_attachment_size_bytes, input_cost_per_1k_cents, output_cost_per_1k_cents,
                              created_at, updated_at
                         FROM ai_providers"""
                )
                self._conn.execute("DROP TABLE ai_providers")
                self._conn.execute("PRAGMA legacy_alter_table = ON")
                try:
                    self._conn.execute("ALTER TABLE ai_providers_new RENAME TO ai_providers")
                finally:
                    self._conn.execute("PRAGMA legacy_alter_table = OFF")
            finally:
                self._conn.execute("PRAGMA foreign_keys = ON")
            self._conn.commit()

    def _add_column_if_missing(self, table: str, column: str, sql_type: str) -> None:
        table_exists = self.query_one(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", (table,)
        )
        if not table_exists:
            # Nothing to migrate - schema.sql runs right after this and
            # will CREATE TABLE the current shape (column included) from
            # scratch, so there's no ALTER to make here.
            return

        existing = {row["name"] for row in self.query(f"PRAGMA table_info({table})")}
        if column not in existing:
            with self._lock:
                self._conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {sql_type}")
                self._conn.commit()

    def _migrate_fonts_path_index(self) -> None:
        """v13: idx_fonts_path was UNIQUE(library_id, file_path) - too
        narrow once collection_index exists, since every font inside a
        .ttc shares one file_path. Same reasoning as
        _migrate_moodboard_items_check_constraint above: schema.sql's
        CREATE UNIQUE INDEX IF NOT EXISTS idx_fonts_path is a no-op
        against a database that already has an index by that name, no
        matter how its column list has changed, so the old 2-column
        version would otherwise survive forever. Unlike a CHECK
        constraint this needs no table rebuild - SQLite drops and
        recreates indexes freely. Idempotent: a database that's already
        been migrated (or a fresh one, where schema.sql creates the
        widened index directly) just finds nothing to drop."""
        with self._lock:
            self._conn.execute("DROP INDEX IF EXISTS idx_fonts_path")
            self._conn.commit()

    _FONTS_COLUMNS = (
        "id, library_id, family_id, file_path, file_name, format, collection_index, "
        "style_name, weight, width, is_italic, is_variable, variable_axes, version, "
        "designer, foundry, license, language_coverage, unicode_coverage, opentype_features, "
        "glyph_count, file_size, file_hash, created_at, modified_at, indexed_at, is_favorite, "
        "rating, user_notes, manual_classification, computed_measurements, activated_at, "
        "activation_count, primary_script"
    )

    def _migrate_fonts_format_check(self) -> None:
        """v17: the format CHECK on fonts only allowed
        ('ttf', 'otf', 'woff2', 'ttc') - every .woff insert failed with an
        IntegrityError, so .woff files were silently left out of scans and
        plans. SQLite can't widen a CHECK in place: rebuild the table with
        the current shape (same pattern as
        _migrate_ai_providers_provider_type_check - foreign keys OFF for the
        drop, legacy_alter_table ON for the rename so no child FK clause is
        rewritten). The fonts_fts triggers are recreated by schema.sql right
        after this runs; the FTS content rows themselves survive (dropping a
        table doesn't fire its row-level DELETE triggers). Idempotent: a
        database that already allows 'woff' is a no-op."""
        table_sql = self.query_one(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'fonts'"
        )
        if not table_sql:
            return  # fresh database - schema.sql (runs next) creates the current shape
        if "'woff'" in (table_sql["sql"] or ""):
            return  # already widened

        # Old databases may lack columns added by later versions
        # (activation_count, primary_script, …): copy only the columns the
        # old table actually has - the rest take their defaults. Minimal
        # hand-built tables (see test_foundation's pre-v13 simulation) can
        # also hold NULLs where the real schema says NOT NULL, so those are
        # coalesced rather than copied raw.
        existing = {row["name"] for row in self.query("PRAGMA table_info(fonts)")}
        wanted = [c.strip() for c in self._FONTS_COLUMNS.split(",")]
        columns = [c for c in wanted if c in existing]
        if "format" not in columns:
            return  # no format column to widen - nothing to do here
        _COALESCE = {
            "is_italic": "COALESCE(is_italic, 0)",
            "is_variable": "COALESCE(is_variable, 0)",
            "is_favorite": "COALESCE(is_favorite, 0)",
            "activation_count": "COALESCE(activation_count, 0)",
            "created_at": "COALESCE(created_at, '1970-01-01T00:00:00.000Z')",
            "modified_at": "COALESCE(modified_at, '1970-01-01T00:00:00.000Z')",
        }
        select_list = ", ".join(f"{_COALESCE[c]} AS {c}" if c in _COALESCE else c for c in columns)

        with self._lock:
            self._conn.execute("PRAGMA foreign_keys = OFF")
            try:
                self._conn.execute(
                    """CREATE TABLE fonts_new (
                        id                 TEXT PRIMARY KEY,
                        library_id         TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
                        family_id          TEXT REFERENCES families(id) ON DELETE SET NULL,
                        file_path          TEXT NOT NULL,
                        file_name          TEXT NOT NULL,
                        format             TEXT NOT NULL CHECK (format IN ('ttf', 'otf', 'woff', 'woff2', 'ttc')),
                        collection_index   INTEGER,
                        style_name         TEXT,
                        weight             INTEGER,
                        width              INTEGER,
                        is_italic          INTEGER NOT NULL DEFAULT 0,
                        is_variable        INTEGER NOT NULL DEFAULT 0,
                        variable_axes      TEXT,
                        version             TEXT,
                        designer           TEXT,
                        foundry            TEXT,
                        license            TEXT,
                        language_coverage  TEXT,
                        unicode_coverage   TEXT,
                        opentype_features  TEXT,
                        glyph_count        INTEGER,
                        file_size          INTEGER,
                        file_hash          TEXT,
                        created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                        modified_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
                        indexed_at         TEXT,
                        is_favorite        INTEGER NOT NULL DEFAULT 0,
                        rating             INTEGER CHECK (rating BETWEEN 0 AND 5),
                        user_notes         TEXT,
                        manual_classification TEXT,
                        computed_measurements TEXT,
                        activated_at         TEXT,
                        activation_count     INTEGER NOT NULL DEFAULT 0,
                        primary_script       TEXT
                    )"""
                )
                self._conn.execute(
                    f"INSERT INTO fonts_new ({', '.join(columns)}) "
                    f"SELECT {select_list} FROM fonts"
                )
                self._conn.execute("DROP TABLE fonts")
                self._conn.execute("PRAGMA legacy_alter_table = ON")
                try:
                    self._conn.execute("ALTER TABLE fonts_new RENAME TO fonts")
                finally:
                    self._conn.execute("PRAGMA legacy_alter_table = OFF")
            finally:
                self._conn.execute("PRAGMA foreign_keys = ON")
            self._conn.commit()

    def _migrate_tags_table_to_categorized(self) -> None:
        """tags went from UNIQUE(name) to UNIQUE(name, category) in v4, so
        this can't be a plain ADD COLUMN - SQLite doesn't support altering
        a table's constraints directly. Uses the standard SQLite pattern:
        rename the old table aside, create the new shape, copy data across
        by id (preserving ids keeps every existing font_tags foreign key
        valid), drop the old one. Existing tags simply get category=NULL
        - "uncategorized," not lost."""
        table_exists = self.query_one(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tags'"
        )
        if not table_exists:
            return  # schema.sql (runs next) creates the current shape from scratch

        existing_columns = {row["name"] for row in self.query("PRAGMA table_info(tags)")}
        if "category" in existing_columns:
            return  # already migrated

        with self._lock:
            self._conn.execute("ALTER TABLE tags RENAME TO tags_old")
            self._conn.execute(
                """CREATE TABLE tags (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    category TEXT,
                    color TEXT,
                    notes TEXT,
                    UNIQUE (name, category)
                )"""
            )
            self._conn.execute("INSERT INTO tags (id, name, color) SELECT id, name, color FROM tags_old")
            self._conn.execute("DROP TABLE tags_old")
            self._conn.commit()

    # -- generic helpers -------------------------------------------------

    @staticmethod
    def new_id() -> str:
        return str(uuid.uuid4())

    def execute(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Cursor:
        with self._lock:
            cur = self._conn.execute(sql, params)
            self._conn.commit()
            return cur

    def execute_atomic(self, statements: Iterable[tuple[str, Iterable[Any]]]) -> None:
        """Runs every (sql, params) or none of them: one commit at the end, a rollback if any statement fails - so a
        batch can never be left half-applied."""
        with self._lock:
            try:
                for sql, params in statements:
                    self._conn.execute(sql, params)
                self._conn.commit()
            except BaseException:
                self._conn.rollback()
                raise

    def query(self, sql: str, params: Iterable[Any] = ()) -> list[sqlite3.Row]:
        with self._lock:
            cur = self._conn.execute(sql, params)
            return cur.fetchall()

    def query_one(self, sql: str, params: Iterable[Any] = ()) -> sqlite3.Row | None:
        with self._lock:
            cur = self._conn.execute(sql, params)
            return cur.fetchone()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def backup_to(self, dest_path: Path) -> None:
        """Stage 8's `database.backup` automation action uses this - a
        real SQLite online backup (safe to run against a live, in-use
        connection; it doesn't require exclusive access the way copying
        the file on disk would), not a placeholder. Kept as a method
        here rather than something automation reaches into `_conn` for,
        so the connection stays encapsulated."""
        dest_path.parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            dest_conn = sqlite3.connect(str(dest_path))
            try:
                self._conn.backup(dest_conn)
            finally:
                dest_conn.close()

    # -- schema introspection (used by system.getInfo) -------------------

    def schema_version(self) -> str:
        row = self.query_one("SELECT value FROM schema_meta WHERE key = 'schema_version'")
        return row["value"] if row else "unknown"

    def table_counts(self) -> Mapping[str, int]:
        tables = [
            "libraries", "families", "fonts", "tags", "collections", "jobs",
            "projects", "journal_entries", "font_relationships", "workflows", "ai_providers",
        ]
        counts: dict[str, int] = {}
        for table in tables:
            row = self.query_one(f"SELECT COUNT(*) AS n FROM {table}")
            counts[table] = row["n"] if row else 0
        return counts
