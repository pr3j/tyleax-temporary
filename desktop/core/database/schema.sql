-- Tyleax Database Schema
-- Stage 1 (Foundation) - the minimum structure needed for a stable application
-- shell: libraries, the font/family skeleton, tags, collections, settings, the
-- event log, and a jobs table for the background worker system.
--
-- This intentionally does NOT yet include Font DNA, the Typography Graph,
-- Projects, Moodboards, Brand Systems, or the Typography Journal. Those belong
-- to Stage 3 (Database / "the knowledge engine exists") and later stages, and
-- will arrive as additive migrations so nothing here has to be redesigned.
--
-- Every table uses TEXT ids (UUID v4 strings) rather than INTEGER AUTOINCREMENT
-- so that ids are stable across export/import and merges between libraries.

PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;

-- ---------------------------------------------------------------------------
-- Schema metadata - lets the core detect and run migrations safely.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Libraries - a user may manage several independent libraries (personal,
-- purchased, client work, Google Fonts, Adobe Fonts, archives, temporary
-- project scratch space) that share the same engine but keep separate roots.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS libraries (
    id              TEXT PRIMARY KEY,
    name            TEXT NOT NULL,
    root_path       TEXT NOT NULL,
    library_type    TEXT NOT NULL DEFAULT 'personal'
                    CHECK (library_type IN (
                        'personal', 'purchased', 'client',
                        'google_fonts', 'adobe_fonts', 'archived', 'temporary'
                    )),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    last_scanned_at TEXT
);

-- ---------------------------------------------------------------------------
-- Families - a group of related font styles (e.g. "Inter", weights 100-900).
-- Populated by the Organizer/Font Engine in later stages; the table exists
-- now so nothing upstream of it needs to change shape later.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS families (
    id          TEXT PRIMARY KEY,
    library_id  TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    foundry     TEXT,
    designer    TEXT,
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    modified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    category         TEXT,    -- organizer category (sans, serif, monospaced, script, handwritten, display, symbols); NULL = not computed yet
    category_version INTEGER  -- rule-set version that produced `category`; an older one is recomputed
);
CREATE INDEX IF NOT EXISTS idx_families_library ON families(library_id);

-- ---------------------------------------------------------------------------
-- Fonts - one row per font file/style. Mirrors the metadata fields called
-- out in Part 4 (Library Engine & Database Architecture). Scanning/metadata
-- extraction itself is Stage 4 work; this is the destination shape for it.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS fonts (
    id                 TEXT PRIMARY KEY,
    library_id         TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    family_id          TEXT REFERENCES families(id) ON DELETE SET NULL,
    file_path          TEXT NOT NULL,
    file_name          TEXT NOT NULL,
    format             TEXT NOT NULL CHECK (format IN ('ttf', 'otf', 'woff', 'woff2', 'ttc')),
    collection_index   INTEGER,          -- position within a .ttc file; NULL for non-collection formats
    style_name         TEXT,
    weight             INTEGER,
    width              INTEGER,
    is_italic          INTEGER NOT NULL DEFAULT 0,
    is_variable        INTEGER NOT NULL DEFAULT 0,
    variable_axes      TEXT,              -- JSON
    version             TEXT,
    designer           TEXT,
    foundry            TEXT,
    license            TEXT,
    language_coverage  TEXT,              -- JSON list of language/script tags
    unicode_coverage   TEXT,              -- JSON summary
    opentype_features  TEXT,              -- JSON list
    glyph_count        INTEGER,
    file_size          INTEGER,
    file_hash          TEXT,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    modified_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    indexed_at         TEXT,
    is_favorite        INTEGER NOT NULL DEFAULT 0,
    rating             INTEGER CHECK (rating BETWEEN 0 AND 5),
    user_notes         TEXT,
    manual_classification TEXT,           -- JSON - human-assigned tags/category
    computed_measurements TEXT,           -- JSON - engine-derived measurements
    activated_at         TEXT,            -- ISO 8601 timestamp when activated via per-user Windows install
    activation_count     INTEGER NOT NULL DEFAULT 0, -- how many times this font has been activated ("most used")
    primary_script       TEXT                        -- script the font is for (latin, persian, cyrillic, … or other); NULL = not computed yet
);
CREATE INDEX IF NOT EXISTS idx_fonts_library ON fonts(library_id);
CREATE INDEX IF NOT EXISTS idx_fonts_family  ON fonts(family_id);
CREATE INDEX IF NOT EXISTS idx_fonts_hash    ON fonts(file_hash);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fonts_path ON fonts(library_id, file_path, collection_index);

-- ---------------------------------------------------------------------------
-- Tags - manual classification (Part 5's "Layer 2: Human Classification").
-- Every search result that matches a tag can point back at "Manual Tag" as
-- its explanation (Explainable Results). `category` groups tags the way
-- Part 5 describes (Mood, Usage, Style, Emotion, or any user-defined
-- category - "nothing is hardcoded") without needing a separate table per
-- category. `importance` lives on the assignment itself (font_tags), not
-- the tag, since the same tag can matter more for one font than another.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tags (
    id       TEXT PRIMARY KEY,
    name     TEXT NOT NULL,
    category TEXT,             -- 'mood', 'usage', 'style', 'emotion', or any custom string
    color    TEXT,
    notes    TEXT,
    UNIQUE (name, category)
);
CREATE INDEX IF NOT EXISTS idx_tags_category ON tags(category);
CREATE TABLE IF NOT EXISTS font_tags (
    font_id    TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
    tag_id     TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
    importance INTEGER NOT NULL DEFAULT 3 CHECK (importance BETWEEN 1 AND 5),
    PRIMARY KEY (font_id, tag_id)
);

-- ---------------------------------------------------------------------------
-- Collections - user-curated groups of fonts (distinct from families).
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS collections (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS collection_fonts (
    collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    font_id       TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
    PRIMARY KEY (collection_id, font_id)
);

-- ---------------------------------------------------------------------------
-- Settings - a simple local key/value store. Everything belongs to the user;
-- nothing here is ever synced anywhere unless the user explicitly exports it.
-- ---------------------------------------------------------------------------
-- ---------------------------------------------------------------------------
-- Manual curation (the FontFlow-style "decide each family by hand" workflow).
-- One row per family the person has decided about; no row = still undecided.
-- Decisions are saved the moment they are made, so a session can stop and
-- resume at any time, and they always win over the automatic engine.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS curation_decisions (
    family_id    TEXT PRIMARY KEY REFERENCES families(id) ON DELETE CASCADE,
    library_id   TEXT NOT NULL REFERENCES libraries(id) ON DELETE CASCADE,
    status       TEXT NOT NULL CHECK (status IN ('decided', 'uncertain')),
    category_key TEXT,   -- key into the curation taxonomy (NULL when uncertain)
    tier_key     TEXT,   -- optional second stage (Favorite / Primary / …)
    decided_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_curation_library ON curation_decisions(library_id, status);

CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT
);

-- ---------------------------------------------------------------------------
-- Event log - the backbone of the internal event system described in Part 15
-- (Font Imported, Project Created, Job Completed, ...). Automation, plugins,
-- and history views all read from this table rather than each other.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS event_log (
    id         TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    payload    TEXT,             -- JSON
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_event_log_type    ON event_log(event_type);
CREATE INDEX IF NOT EXISTS idx_event_log_created ON event_log(created_at);

-- ---------------------------------------------------------------------------
-- Jobs - scaffolding for the background worker system. Populated for real
-- by Stage 2's JobManager (core/jobs/manager.py). Stage 8 (Automation)
-- adds params/priority/depends_on/scheduled_for/result/workflow_run_id
-- so the engine can support a real queue, dependencies, retry, and
-- scheduled dispatch rather than submitting to the executor immediately -
-- see "What Stage 8 inherits" in documentation/architecture.md for why
-- `is_paused` is a modifier column rather than a new `status` value.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS jobs (
    id              TEXT PRIMARY KEY,
    job_type        TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'queued'
                    CHECK (status IN ('queued', 'running', 'complete', 'failed', 'cancelled')),
    progress        INTEGER NOT NULL DEFAULT 0,
    total           INTEGER,
    message         TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    params          TEXT,                      -- JSON - the original invocation params, so retry can replay them
    priority        INTEGER NOT NULL DEFAULT 0, -- higher dispatches first among eligible queued jobs
    depends_on      TEXT,                      -- JSON array of job ids that must complete first
    scheduled_for   TEXT,                      -- ISO datetime; NULL means eligible for dispatch now
    result          TEXT,                      -- JSON - the handler's return value, persisted (not just emitted)
    workflow_run_id TEXT,                      -- traces back to the automation run that launched this job, if any
    is_paused       INTEGER NOT NULL DEFAULT 0  -- queued jobs only - see architecture.md on why running jobs can't be
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
CREATE INDEX IF NOT EXISTS idx_jobs_scheduled_for ON jobs(scheduled_for);

-- =============================================================================
-- Stage 3 (Database) - "the knowledge engine exists". Projects and the
-- Typography Journal are genuinely usable today (neither depends on a
-- font ever being scanned). Font DNA and font_relationships are the
-- destination shape for Stage 4/5/7 - same "schema now, populated later"
-- trade-off Stage 1 made for `fonts`/`families` itself.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Projects - a container that Comparison Studio, Moodboards, and Brand
-- Systems will all hang work off of once they exist (Stage 6). No
-- dedicated workspace of its own in the nav - it's cross-cutting, so it
-- surfaces through the Dashboard for now.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS projects (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT,
    status      TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'completed')),
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS project_fonts (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    font_id    TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
    PRIMARY KEY (project_id, font_id)
);

-- ---------------------------------------------------------------------------
-- Typography Journal - a running log of typographic notes and decisions.
-- Pure user-authored content; the one Stage 3 concept that's fully real
-- with zero dependency on the Font Engine existing.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS journal_entries (
    id         TEXT PRIMARY KEY,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_journal_project ON journal_entries(project_id);
CREATE TABLE IF NOT EXISTS journal_entry_fonts (
    journal_entry_id TEXT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
    font_id          TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
    PRIMARY KEY (journal_entry_id, font_id)
);

-- ---------------------------------------------------------------------------
-- Font relationships - the "graph relationships" objective. Deliberately
-- free-text `relationship_type` (not a fixed enum) since pairing/similarity/
-- alternative relationships are meant to grow organically as Search
-- (Stage 5) and the Relationship Explorer (Stage 7) start writing to it.
-- Empty until Stage 4 populates real fonts to relate.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS font_relationships (
    id                TEXT PRIMARY KEY,
    font_id_a         TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
    font_id_b         TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
    relationship_type TEXT NOT NULL,
    notes             TEXT,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    CHECK (font_id_a != font_id_b)
);
CREATE INDEX IF NOT EXISTS idx_font_rel_a ON font_relationships(font_id_a);
CREATE INDEX IF NOT EXISTS idx_font_rel_b ON font_relationships(font_id_b);

-- ---------------------------------------------------------------------------
-- Font DNA - a font's characterized "identity": computed traits (from
-- Stage 4/5's analysis of the actual file) alongside manually-assigned
-- ones. One row per font, created on demand.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS font_dna (
    font_id         TEXT PRIMARY KEY REFERENCES fonts(id) ON DELETE CASCADE,
    computed_traits TEXT,   -- JSON - populated once Stage 4/5 can analyze real files
    manual_traits   TEXT,   -- JSON - user-assigned characterization, usable today
    updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ---------------------------------------------------------------------------
-- Search indexes - FTS5 full-text tables for fonts and families, kept in
-- sync by triggers so Stage 5's search engine has a working index to
-- query from day one rather than needing to build indexing itself. A
-- standalone (non "external content") FTS5 table is used deliberately:
-- `fonts`/`families` use TEXT primary keys, and external-content FTS5
-- tables key off SQLite's integer rowid, which would mean mapping back
-- and forth between rowid and the real id on every query. Storing the id
-- directly as an UNINDEXED column avoids that indirection entirely.
-- ---------------------------------------------------------------------------
CREATE VIRTUAL TABLE IF NOT EXISTS fonts_fts USING fts5(
    font_id UNINDEXED, file_name, style_name, user_notes
);
CREATE TRIGGER IF NOT EXISTS fonts_fts_insert AFTER INSERT ON fonts BEGIN
    INSERT INTO fonts_fts(font_id, file_name, style_name, user_notes)
    VALUES (new.id, new.file_name, new.style_name, new.user_notes);
END;
CREATE TRIGGER IF NOT EXISTS fonts_fts_update AFTER UPDATE ON fonts BEGIN
    UPDATE fonts_fts SET file_name = new.file_name, style_name = new.style_name,
        user_notes = new.user_notes WHERE font_id = new.id;
END;
CREATE TRIGGER IF NOT EXISTS fonts_fts_delete AFTER DELETE ON fonts BEGIN
    DELETE FROM fonts_fts WHERE font_id = old.id;
END;

CREATE VIRTUAL TABLE IF NOT EXISTS families_fts USING fts5(
    family_id UNINDEXED, name, foundry, designer, notes
);
CREATE TRIGGER IF NOT EXISTS families_fts_insert AFTER INSERT ON families BEGIN
    INSERT INTO families_fts(family_id, name, foundry, designer, notes)
    VALUES (new.id, new.name, new.foundry, new.designer, new.notes);
END;
CREATE TRIGGER IF NOT EXISTS families_fts_update AFTER UPDATE ON families BEGIN
    UPDATE families_fts SET name = new.name, foundry = new.foundry,
        designer = new.designer, notes = new.notes WHERE family_id = new.id;
END;
CREATE TRIGGER IF NOT EXISTS families_fts_delete AFTER DELETE ON families BEGIN
    DELETE FROM families_fts WHERE family_id = old.id;
END;

-- =============================================================================
-- Stage 5 (Search Engine) - "the world's best offline typography search
-- experience". Search Profiles / Saved Searches: a named, reusable query.
-- The query itself is stored as JSON rather than normalized columns since
-- its shape (text + metadata filters + tag filters + measurement ranges)
-- is inherently open-ended - Part 5 is explicit that "nothing limits
-- classification," and a saved search should be able to combine anything
-- the search engine itself supports without a schema change every time
-- that surface grows.
-- =============================================================================
CREATE TABLE IF NOT EXISTS saved_searches (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    query      TEXT NOT NULL,   -- JSON: { text, filters: {...}, measurementRanges: {...} }
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- =============================================================================
-- Stage 6 (Design Workspaces) - "daily creative workflow is complete".
-- Typography never exists alone (Part 7) - these tables are where fonts
-- meet color, layout, and the other fonts they're compared or paired with.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Comparison Studio. `settings` carries the shared/synced typography
-- controls (Part 6's "Synchronization": which of font/color/spacing sync
-- across cards vs. vary per-card); per-card overrides for anything NOT
-- synced live on comparison_fonts, not here.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comparisons (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    mode       TEXT NOT NULL DEFAULT 'side_by_side'
               CHECK (mode IN ('side_by_side', 'overlay', 'multi')),
    sample_text TEXT NOT NULL DEFAULT 'The quick brown fox jumps over the lazy dog',
    settings   TEXT,     -- JSON: { syncFont, syncColor, syncSpacing, fontSize, ... }
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS comparison_fonts (
    id            TEXT PRIMARY KEY,
    comparison_id TEXT NOT NULL REFERENCES comparisons(id) ON DELETE CASCADE,
    font_id       TEXT NOT NULL REFERENCES fonts(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL DEFAULT 0,
    overrides     TEXT     -- JSON: per-card values when not synced (size, weight, color, letterSpacing, lineHeight)
);
CREATE INDEX IF NOT EXISTS idx_comparison_fonts_comparison ON comparison_fonts(comparison_id);

-- ---------------------------------------------------------------------------
-- Moodboards. Part 7's vision is a full infinite canvas supporting image/
-- video/PDF/audio assets; this ships free-positioned text notes, color
-- swatches, and font specimens (referencing fonts already in the
-- library) - genuinely useful without needing an asset-upload pipeline,
-- which doesn't exist yet. item_type stays open (not a fixed format) so
-- image/video support can be added later without a schema change.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS moodboard_boards (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE IF NOT EXISTS moodboard_items (
    id         TEXT PRIMARY KEY,
    board_id   TEXT NOT NULL REFERENCES moodboard_boards(id) ON DELETE CASCADE,
    item_type  TEXT NOT NULL CHECK (item_type IN ('text', 'color', 'font_sample', 'image')),
    content    TEXT NOT NULL,   -- JSON, shape depends on item_type
    x          REAL NOT NULL DEFAULT 0,
    y          REAL NOT NULL DEFAULT 0,
    width      REAL NOT NULL DEFAULT 200,
    height     REAL NOT NULL DEFAULT 120,
    z_index    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_moodboard_items_board ON moodboard_items(board_id);

-- ---------------------------------------------------------------------------
-- Brand Systems. A scoped slice of Part 7's full Identity Builder:
-- typography roles, a named color palette, and brand voice fields -
-- exported as design tokens (JSON/CSS custom properties). Logo storage
-- and motion/iconography systems are out of scope until an asset
-- pipeline exists to back them.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS brand_systems (
    id                TEXT PRIMARY KEY,
    name              TEXT NOT NULL,
    project_id        TEXT REFERENCES projects(id) ON DELETE SET NULL,
    primary_font_id   TEXT REFERENCES fonts(id) ON DELETE SET NULL,
    secondary_font_id TEXT REFERENCES fonts(id) ON DELETE SET NULL,
    accent_font_id    TEXT REFERENCES fonts(id) ON DELETE SET NULL,
    colors            TEXT,   -- JSON: { primary: [...], secondary: [...], accent: [...], neutral: [...] }
    voice              TEXT,   -- JSON: { positioning, mission, tone, keywords: [...] }
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- ---------------------------------------------------------------------------
-- Templates. Part 7 describes eight template types building toward a
-- marketplace; this ships the one with an immediately concrete, valuable
-- use - saving a Comparison Studio setup for reuse - with `template_type`
-- left open so moodboard/brand templates can follow the same shape later.
-- `data` is a full snapshot (not a live reference), so deleting the
-- original comparison never breaks a template built from it.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS templates (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    template_type TEXT NOT NULL CHECK (template_type IN ('comparison', 'moodboard', 'brand')),
    data          TEXT NOT NULL,   -- JSON snapshot of the source's settings/shape
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- =============================================================================
-- Stage 8 (Automation) - "repetitive work becomes automated". A workflow is
-- a trigger, an optional nested condition tree (Part 12: "AND / OR / NOT ...
-- unlimited depth"), and an ordered list of actions. Execution rides on
-- Stage 2's existing job engine (a workflow run IS a job, job_type
-- 'automation.runWorkflow') rather than inventing a second concurrency
-- model - see core/automation/engine.py.
-- =============================================================================

CREATE TABLE IF NOT EXISTS workflows (
    id             TEXT PRIMARY KEY,
    name           TEXT NOT NULL,
    description    TEXT,
    trigger_type   TEXT NOT NULL,
    trigger_config TEXT,              -- JSON, shape depends on trigger_type (e.g. {jobType} for job.completed)
    condition_tree TEXT,              -- JSON nested {op, children} / {field, operator, value}; NULL = always run
    enabled        INTEGER NOT NULL DEFAULT 1,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_workflows_trigger ON workflows(trigger_type);

-- Ordered actions live as their own rows (matching comparison_fonts/
-- moodboard_items' precedent of an addressable, orderable child table)
-- rather than one opaque JSON array, so a single action can be reordered,
-- inspected, or reported on without deserializing and rewriting the whole list.
CREATE TABLE IF NOT EXISTS workflow_actions (
    id            TEXT PRIMARY KEY,
    workflow_id   TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    position      INTEGER NOT NULL DEFAULT 0,
    action_type   TEXT NOT NULL,
    action_config TEXT               -- JSON, shape depends on action_type
);
CREATE INDEX IF NOT EXISTS idx_workflow_actions_workflow ON workflow_actions(workflow_id);

CREATE TABLE IF NOT EXISTS workflow_runs (
    id              TEXT PRIMARY KEY,
    workflow_id     TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    status          TEXT NOT NULL DEFAULT 'running'
                    CHECK (status IN ('queued', 'running', 'complete', 'failed', 'cancelled')),
    trigger_source  TEXT NOT NULL CHECK (trigger_source IN ('manual', 'event', 'schedule')),
    trigger_payload TEXT,             -- JSON snapshot of whatever fired this run
    trigger_depth   INTEGER NOT NULL DEFAULT 0,   -- guards workflow -> job -> workflow trigger cycles
    job_id          TEXT,             -- the jobs.id this run executed as, if any
    error           TEXT,
    started_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_workflow ON workflow_runs(workflow_id);
CREATE INDEX IF NOT EXISTS idx_workflow_runs_started ON workflow_runs(started_at);

-- The Visual Debugger's data source - one row per condition check or
-- action taken during a run, so a past run can be stepped through
-- (Part 12: "Observe: Inputs, Outputs, Conditions, Variables, Execution
-- Path, Timing"), not just shown as a single pass/fail result.
CREATE TABLE IF NOT EXISTS workflow_run_steps (
    id          TEXT PRIMARY KEY,
    run_id      TEXT NOT NULL REFERENCES workflow_runs(id) ON DELETE CASCADE,
    step_index  INTEGER NOT NULL,
    step_type   TEXT NOT NULL CHECK (step_type IN ('condition', 'action')),
    label       TEXT NOT NULL,
    entity_id   TEXT,               -- e.g. the font id this step evaluated, for batch triggers
    status      TEXT NOT NULL DEFAULT 'running'
                CHECK (status IN ('running', 'complete', 'failed', 'skipped')),
    input       TEXT,    -- JSON - what the step evaluated against (context/config)
    output      TEXT,    -- JSON - what it produced or decided
    error       TEXT,
    started_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_run_steps_run ON workflow_run_steps(run_id);

CREATE TABLE IF NOT EXISTS schedules (
    id            TEXT PRIMARY KEY,
    workflow_id   TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
    schedule_type TEXT NOT NULL
                  CHECK (schedule_type IN
                      ('hourly', 'daily', 'weekly', 'monthly', 'interval', 'specific_date', 'startup')),
    config        TEXT,             -- JSON: { intervalMinutes, hour, minute, dayOfWeek, dayOfMonth, runAt }
    enabled       INTEGER NOT NULL DEFAULT 1,
    next_run_at   TEXT,
    last_run_at   TEXT,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_schedules_next_run ON schedules(next_run_at);
CREATE INDEX IF NOT EXISTS idx_schedules_workflow ON schedules(workflow_id);

-- Plugin SDK registry. Plugins are discovered on disk (plugins/<slug>/
-- manifest.json + plugin.py) and recorded here so enablement and granted
-- permissions persist independently of whether the plugin's files are
-- still present - a missing plugin shows as load_error rather than
-- silently vanishing from history. Disabled by default on discovery:
-- Part 12 is explicit that "users approve permissions explicitly."
CREATE TABLE IF NOT EXISTS plugins (
    id                    TEXT PRIMARY KEY,
    slug                  TEXT NOT NULL UNIQUE,
    name                  TEXT NOT NULL,
    version               TEXT NOT NULL,
    author                TEXT,
    description           TEXT,
    entry_path            TEXT NOT NULL,
    permissions_requested TEXT,    -- JSON list of permission strings
    permissions_granted   TEXT,    -- JSON list - the subset the user has approved
    enabled               INTEGER NOT NULL DEFAULT 0,
    load_error            TEXT,
    installed_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- =============================================================================
-- Stage 9 (AI) - "a knowledgeable collaborator, invited not automatic."
-- Part 10 is explicit that Tyleax works fully offline and AI is opt-in,
-- per-request, and never hidden. Provider credentials (API keys) never
-- live in this database at all - see core/security/credentials.py;
-- `ai_providers` stores only a `has_api_key` flag, everything else
-- about a profile, and never the secret itself.
-- =============================================================================

CREATE TABLE IF NOT EXISTS ai_providers (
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
    custom_headers                TEXT,     -- JSON object
    enabled                       INTEGER NOT NULL DEFAULT 1,
    max_tokens_per_request        INTEGER,
    max_requests_per_hour         INTEGER,
    max_requests_per_day          INTEGER,
    daily_spending_limit_cents    INTEGER,
    monthly_spending_limit_cents  INTEGER,
    max_context_size              INTEGER,
    max_attachment_size_bytes     INTEGER,
    -- User-supplied, never assumed: NULL means "cost tracking isn't
    -- configured for this provider," shown as unavailable rather than
    -- guessed at with a pricing table that would go stale.
    input_cost_per_1k_cents       REAL,
    output_cost_per_1k_cents      REAL,
    created_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at                    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ai_conversations (
    id          TEXT PRIMARY KEY,
    title       TEXT NOT NULL,
    favorite    INTEGER NOT NULL DEFAULT 0,
    pinned      INTEGER NOT NULL DEFAULT 0,
    provider_id TEXT REFERENCES ai_providers(id) ON DELETE SET NULL,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_updated ON ai_conversations(updated_at);

CREATE TABLE IF NOT EXISTS ai_conversation_tags (
    conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    tag_name        TEXT NOT NULL,
    PRIMARY KEY (conversation_id, tag_name)
);

-- What a conversation is linked to (Part 10: "Conversations can also be
-- linked to: Fonts, Projects, Moodboards, Brand Systems, Comparison
-- cards, Templates") - one polymorphic join rather than six separate
-- tables, since the shape is identical for all six kinds of link.
CREATE TABLE IF NOT EXISTS ai_conversation_links (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    entity_type     TEXT NOT NULL
                    CHECK (entity_type IN
                        ('font', 'project', 'moodboard', 'brand_system', 'comparison', 'template')),
    entity_id       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_conversation_links_conversation ON ai_conversation_links(conversation_id);
CREATE INDEX IF NOT EXISTS idx_ai_conversation_links_entity ON ai_conversation_links(entity_type, entity_id);

CREATE TABLE IF NOT EXISTS ai_messages (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
    content         TEXT NOT NULL,
    -- Exactly what was included when this message was sent (Part 10's
    -- Context Builder: "Only those items are sent") - kept per-message
    -- so a conversation's history shows what it actually knew at each
    -- turn, not just what's selected right now.
    context_items   TEXT,
    input_tokens    INTEGER,
    output_tokens   INTEGER,
    error           TEXT,     -- set if this turn failed rather than producing a reply
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation ON ai_messages(conversation_id);

-- The Cost Dashboard's data source, and what rate/spending limits are
-- checked against before a request is even sent - one row per attempt,
-- including blocked ones, so "why was I blocked just now" always has
-- a real answer rather than a guess.
CREATE TABLE IF NOT EXISTS ai_usage_log (
    id                    TEXT PRIMARY KEY,
    provider_id           TEXT REFERENCES ai_providers(id) ON DELETE SET NULL,
    conversation_id       TEXT REFERENCES ai_conversations(id) ON DELETE SET NULL,
    status                TEXT NOT NULL CHECK (status IN ('success', 'error', 'blocked')),
    input_tokens          INTEGER NOT NULL DEFAULT 0,
    output_tokens         INTEGER NOT NULL DEFAULT 0,
    estimated_cost_cents  REAL,
    block_reason          TEXT,
    error_message         TEXT,
    created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_ai_usage_log_provider_created ON ai_usage_log(provider_id, created_at);

-- Prompt Library. Part 10 describes this and a separate "AI Tools" list
-- (Summarize notes, Explain OpenType features, ...) as if they were two
-- systems; they're the same underlying thing - a reusable template with
-- variables - so built-in tools ship as `is_builtin` prompts rather
-- than a parallel mechanism. See "What's real vs. deferred" below.
CREATE TABLE IF NOT EXISTS ai_prompts (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    category    TEXT,
    prompt_text TEXT NOT NULL,
    variables   TEXT,    -- JSON array of {{variableName}} placeholders found in prompt_text
    is_builtin  INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- =============================================================================
-- STAGE 10 - POLISH
-- Disaster Recovery (Part 13's "Backup"/"Restore", the MVP's "Disaster
-- Recovery") and Performance Profiling. Both are purely additive new
-- tables, so - same as v5 and v7 before them - CURRENT_SCHEMA_VERSION
-- moves to "8" with no _migrate() step in db.py.
-- =============================================================================

-- One row per backup Tyleax has ever written, whether triggered manually
-- from Recovery Center, by the `database.backup` automation action, or
-- by Tyleax itself as a safety copy right before applying a staged
-- restore. Part 13's "Versioned Backups" section names exactly these
-- fields (date, version, app version, db version, size, checksum,
-- notes) as what every backup should record - a backup file sitting
-- alone on disk with none of this context is much harder to reason
-- about later, especially once there are several.
CREATE TABLE IF NOT EXISTS backups (
    id                 TEXT PRIMARY KEY,
    file_path          TEXT NOT NULL,
    size_bytes         INTEGER NOT NULL,
    checksum           TEXT NOT NULL,   -- sha256 of the backup file, for tamper/corruption detection
    app_version        TEXT NOT NULL,   -- system.CORE_VERSION at backup time
    db_schema_version  TEXT NOT NULL,
    source             TEXT NOT NULL DEFAULT 'manual'
                       CHECK (source IN ('manual', 'automation', 'safety')),
    notes              TEXT,
    created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_backups_created ON backups(created_at);

-- The Performance Profiler's data source. "scan" and "search" rows are
-- timed operations (duration_ms set, memory_mb captured alongside for
-- free); "memory" rows are on-demand snapshots (duration_ms always
-- NULL) from the Profiler's "Capture Snapshot" button. See
-- core/performance/__init__.py.
CREATE TABLE IF NOT EXISTS performance_metrics (
    id           TEXT PRIMARY KEY,
    category     TEXT NOT NULL CHECK (category IN ('scan', 'search', 'memory')),
    label        TEXT,
    duration_ms  REAL,
    memory_mb    REAL,
    meta         TEXT,   -- JSON - small context (e.g. {"resultCount": 12}), never full payloads
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_performance_metrics_category_created ON performance_metrics(category, created_at);
