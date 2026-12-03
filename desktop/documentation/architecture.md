# Tyleax - Stage 1 (Foundation) Architecture

This document explains what Stage 1 actually built and why, so later
stages (and later you) don't have to reverse-engineer the decisions.
It maps directly to the Stage 1 objectives from the development plan:

> Create repository structure · Configure Tauri · Configure React +
> TypeScript · Configure Tailwind CSS · Build Python Core · Create SQLite
> schema · Build communication layer · Logging · Error handling
> - Milestone: **a stable application shell.**

## The three layers, and where they live

```
tyleax/
├── frontend/                 Tauri + React 19 + TypeScript + Tailwind v4
│   ├── src/                  UI: layout shell, workspace stubs, Dashboard
│   └── src-tauri/            Rust: spawns and talks to the Python core
├── core/                     Python: the application engine
│   ├── database/             SQLite schema + connection
│   ├── engine/                RPC server, errors, logging, events
│   └── (fonts/ search/ organizer/ automation/ jobs/ recovery/)
│       empty on purpose - reserved for the stages that own them
├── plugins/                  reserved for the plugin SDK (later stage)
├── data/                     per-user runtime data (db, logs) - gitignored
└── documentation/            you are here
```

Frontend never touches the database, never parses a font, never does
anything heavier than rendering - exactly the split Part 15 describes.
Everything that isn't UI lives in `core/`.

## The communication layer

Tauri's Rust shell and the Python core are two separate OS processes.
They speak one small protocol over the core's stdin/stdout: line-delimited
JSON, no framing beyond a newline.

```
Rust  → Python   {"id": "<uuid>", "method": "system.ping", "params": {}}
Python → Rust    {"id": "<uuid>", "result": {...}}
Python → Rust    {"id": "<uuid>", "error": {code, message, reason, suggestion, retryable}}
Python → Rust    {"event": "library.created", "data": {...}}     (unsolicited, no id)
```

- `core/engine/rpc_server.py` owns the Python side: it reads stdin
  line-by-line, dispatches to a registered method, and writes exactly one
  response line back. A method that raises `CoreError` gets turned into a
  structured `error` response; anything else unexpected is caught too -
  **a single bad request can never crash the process.**
- `frontend/src-tauri/src/bridge.rs` owns the Rust side: it spawns
  `python3 core/main.py`, keeps a `HashMap<request_id, oneshot::Sender>` for
  in-flight calls, and forwards unsolicited `event` messages straight to
  the frontend via Tauri's event system.
- `frontend/src/core/client.ts` is the one door the UI uses:
  `callCore('library.create', { name, rootPath })`. Adding a new RPC
  method on the Python side never requires touching Rust - only
  `core/engine/methods/__init__.py` and, if you want a typed wrapper, a TS
  interface.

Why stdio instead of a local HTTP server? No port to pick or collide with,
nothing to listen on the network even loopback-only, and it matches the
project's "runs entirely offline, nothing exposed" posture from Part 1.

**Not done yet, on purpose:** in dev this shells out to a `python3` on
PATH. Before a real bundled release, package the core with PyInstaller
and register it as a Tauri external binary (sidecar) so end users don't
need Python installed - that's Stage 10 (Polish) work.

## The database

`core/database/schema.sql` is applied idempotently on every startup
(`CREATE TABLE IF NOT EXISTS` throughout), with a `schema_meta` table
tracking a version number for future real migrations. Stage 1's schema
covers only what a stable shell needs to exist:

`libraries`, `families`, `fonts`, `tags` / `font_tags`, `collections` /
`collection_fonts`, `settings`, `event_log`, `jobs`.

**Deliberately absent:** Font DNA, the typography graph, Projects,
Moodboards, Brand Systems, the Typography Journal. Those are Stage 3's
("the knowledge engine exists") job, and they'll arrive as additive
migrations - nothing in the Stage 1 shape needs to be redesigned to fit
them.

`fonts` and `families` exist now but nothing populates them yet - no
scanning code has been written. That's the Font Engine, Stage 4.

## The one working vertical slice: `library.*`

Stage 1 needed proof that the whole stack - React → Rust bridge → Python
→ SQLite → back - actually round-trips, not just that each piece compiles
in isolation. `library.create` / `library.list` are that proof: the
Dashboard workspace lets you register a name + folder path and see it
persist. It intentionally does **not** scan the folder for fonts; it only
proves storage and the bridge work end to end.

## Error philosophy, enforced structurally

Every error crossing the bridge - from a Python method, a bad write, or
the bridge itself timing out - has the same four fields: `message` (what
happened), `reason` (why), `suggestion` (how to fix it), `retryable`
(whether trying again makes sense). `core/engine/errors.py` defines the
base `CoreError` and a handful of concrete errors; `bridge.rs` produces
the same shape natively for transport-level failures (core not started
yet, write failed, no response). The frontend's `CoreCallError` class
carries all four fields through to the UI, so no component has to invent
copy for "something went wrong."

## Logging vs. the event log - two different things

- **`data/logs/core.log`** - developer/debug text log, rotated at 10MB
  (gzip-compressed on rotation, 10 backups kept), for troubleshooting.
  Never written to stdout, since stdout is reserved for the RPC protocol.
- **`event_log` table** - structured, queryable history (`library.created`,
  and everything later stages add). This is what Automation (Stage 8),
  History, and any future audit view will read from.

## Design tokens (Tailwind v4 `@theme`, `frontend/src/index.css`)

Dark is the primary workspace; light exists via `[data-theme="light"]`
overriding the same CSS custom properties, toggled from the top toolbar.
Brass/gold (`--color-brass`) is the one accent, used only for active
states, focus rings, and the primary action button - never as a wash.
Type is self-hosted (IBM Plex Sans for UI text, IBM Plex Mono - same
family, same DNA - for file paths, hashes, and counts) via `@fontsource`,
so nothing calls out to a font CDN at runtime.

## What "done" means for Stage 1, precisely

Verified in this environment:
- Python core: 14/14 tests pass (`core/tests/test_foundation.py`);
  the stdio protocol was exercised against a **real subprocess**, not
  just in-process calls.
- Frontend: `tsc --noEmit` is clean; `vite build` produces a working
  production bundle.

**Not verified here** (no display server, and Tauri's Rust dependency
tree is too heavy to compile in this sandbox in reasonable time): the
Rust side has not been compiled. Run `npm run tauri dev` inside
`frontend/` on your machine as the first real test - if `cargo` reports
anything, it'll be a small, specific fix (this was hand-written against
Tauri v2's API from memory, not against the crate's actual type
signatures).

## Setting up on your machine

```bash
# Python core
cd core
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
pytest tests/ -v

# Frontend + Tauri (needs Rust + the Tauri v2 system dependencies for your OS)
cd ../frontend
npm install
npm run tauri dev
```

## What Stage 2 inherits

- A `jobs` table with no scheduler yet - Stage 2's background job engine
  writes rows here.
- A workspace **registry** (`frontend/src/workspaces/index.tsx`), not yet
  a workspace **framework** - Stage 2's "workspace system" objective is to
  turn this into something plugin-like (registration, per-workspace state,
  panel docking) rather than a static array.
- No command palette, no keyboard-driven navigation yet - both are Stage
  2 objectives, deliberately left out here rather than half-built.

---

# Stage 2 - Core Framework

Objectives from the plan: **Workspace system, Object model, Command
palette, Event system, Background job engine, Theme engine, Settings
framework, Window management** - milestone "the application framework is
complete."

## A real bug Stage 2 found in Stage 1

Before any of the above: Tauri v2's permission system requires a
**capabilities file** granting the frontend permission to invoke each
command. Stage 1 never created one - `frontend/src-tauri/capabilities/`
didn't exist. Every `core_call` invoke (which the entire Dashboard depends
on) may well have been rejected at runtime despite compiling fine, since
this is a runtime permission check, not a compile-time one. Fixed now in
`capabilities/default.json`, granting `core:default` plus the window
commands used and `tyly:allow-core-call`.

**Update, Stage 10:** that capabilities entry was only half the fix - a
permission *string* with nothing defining it. `permissions/core-call.toml`
(new this stage) defines `allow-core-call` against the one command the
whole frontend calls through (`commands::core_call`), discovered
automatically by `build.rs`'s `tauri_build::build()`.

**Update, same stage, a few hours later - corrected by a real build:** a
real `cargo`/`tauri dev` run (something this sandbox has never had a
Rust toolchain to do) reported the actual error: `Permission
Tyleax:allow-core-call not found, expected one of allow-core-call,
core:default, ...`. The guess written above was wrong - an app's own
custom-command permission (as opposed to a plugin's) resolves with
*no* namespace prefix at all, not the crate's package name the way a
plugin's would. `capabilities/default.json` now grants the bare
`allow-core-call`, not `tyly:allow-core-call` or any other prefixed
form. `permissions/core-call.toml` itself needed no change - its
`identifier = "allow-core-call"` was already correct; only the
capabilities reference to it was wrong. Left in place rather than
edited out: this is exactly the kind of thing "untested by an actual
compile" was flagging, and now there's a real error message to show
for it instead of a hedge.
**If `tauri dev` still reports a permission error, that error message
names the exact identifier it expected; compare it against this file
before assuming something else is wrong.**

## Background job engine (`core/jobs/`)

`jobs.start` only ever inserts a DB row and submits work to a
`ThreadPoolExecutor` - it returns in milliseconds regardless of the job's
actual duration, because the RPC dispatch loop handles one request at a
time and must never block on one. The job runs on a worker thread, which:

1. updates the `jobs` row (status, progress, message) as it goes
2. emits `job.started` / `job.progress` / `job.completed` / `job.failed`
   over the same stdio channel Stage 1 built

That second point mattered enough to fix a real bug: Stage 1's
`RpcServer._write()` wrote to stdout with no lock. A background thread
emitting a progress event at the same moment the main thread was
mid-write of a request's response could interleave two JSON objects onto
one line - invisible in Stage 1 (nothing ran on a second thread yet),
real the moment jobs went concurrent. Fixed with a `threading.Lock()`
around every stdout write. Verified by a subprocess smoke test that
deliberately starts a job and confirms every event and response arrives
as a clean, separately-parseable line, not just via in-process unit
tests.

The first real job type, `library.verify`, checks that every registered
library's folder still exists on disk. Deliberately not a synthetic
demo - it's genuinely useful on its own, and it proves the engine without
reaching into font parsing (Stage 4's job).

## Object model (`frontend/src/core/objectModel.ts` + `SelectionContext.tsx`)

A minimal, polymorphic `TyleaxObject { id, type, displayName, properties }`
shape - enough for the Inspector (a permanent empty placeholder since
Stage 1) to render something real for the first time, without needing to
know about every concrete domain type up front. `SelectionProvider` wraps
the app; clicking a library on the Dashboard calls `select(libraryToObject(lib))`
and the Inspector updates. Concrete types (Font, Project, Moodboard item)
plug into the same `properties` array once they exist - the Inspector
itself won't need to change.

## Command palette (`frontend/src/components/CommandPalette.tsx`)

Cmd/Ctrl+K opens a filterable list built from the workspace registry
(`Go to <workspace>`) plus a couple of global actions (theme toggle so
far). Cmd/Ctrl+1-9 jumps directly to a workspace by its position in the
nav. Both are wired at the `App.tsx` level via a single `keydown`
listener rather than per-component shortcuts, so they work regardless of
which workspace has focus.

## Event system - the frontend half arrives

Stage 1 built the event log (SQLite `event_log` table, `events.emit()`,
and the stdio broadcaster) but nothing ever read it back. Stage 2 exposes
`events.recent` as an RPC method and adds an Activity feed
(`components/ActivityFeed.tsx`) to the Dashboard, subscribed to the same
live events the job engine emits - the first genuinely closed loop from
database write to live UI update.

## Theme engine - from a hardcoded toggle to a real system

Stage 1 shipped exactly two palettes with `--color-brass` hardcoded into
both. Stage 2 renames the token to `--color-accent` / `--color-accent-soft`
throughout (index.css and every component that referenced brass
directly) and adds `core/accent.ts`: a curated set of six named accent
options, applied at runtime via `document.documentElement.style.setProperty`,
persisted through the new Settings framework. Curated rather than a free
color picker, deliberately - Part 3 asks for a customizable accent, not
one that can accidentally become illegible against either theme.

## Settings framework - the frontend catches up to Stage 1's backend

`settings.get` / `settings.set` / `settings.getAll` shipped in Stage 1
and had no caller until now. `core/useSettings.ts` wraps them with
optimistic local updates (a toggle feels instant; the write happens
underneath). The new Settings workspace is the first workspace besides
Dashboard to move from stub to real: theme mode and accent color, both
persisted. `ui.lastWorkspace` also lives in the same store - the app now
reopens on whichever workspace you were last using.

## Window management (Rust)

Two pieces, both in `frontend/src-tauri/src/lib.rs`:

- **`tauri-plugin-window-state`**, registered with `StateFlags::all()` -
  size, position, and maximized state persist across restarts with no
  custom code needed beyond registering the plugin.
- **Graceful core shutdown.** Stage 1's bridge relied entirely on
  `kill_on_drop(true)` - effective, but abrupt. `CoreBridge::shutdown()`
  now closes the pipe to the core's stdin on `WindowEvent::CloseRequested`;
  Python's `for line in sys.stdin` loop reads that as EOF, exits
  `serve_forever()` on its own, and runs its real `finally` block (job
  manager shutdown, database close) rather than being killed mid-write.

## What's verified here vs. what needs your machine (same honesty as Stage 1)

Verified in this environment:
- Python: 23/23 tests pass (`core/tests/test_foundation.py` +
  `core/tests/test_jobs.py`), including the job engine's threaded
  execution and its own event emissions.
- A second real-subprocess smoke test (not shipped - a one-off script)
  confirmed the concurrency fix: library events, `job.queued`,
  `job.started`, two `job.progress` ticks, and `job.completed` all
  arrived as clean, correctly-ordered, non-interleaved JSON lines while
  request/response traffic was also in flight.
- Frontend: `tsc --noEmit` clean, `vite build` produces a working bundle,
  and the generated CSS was spot-checked to confirm `bg-accent` /
  `text-accent` / `ring-offset-surface` compiled to the intended
  `var(--color-*)` references rather than colliding with Tailwind's
  built-in `accent-color` utility (they don't - different namespace).

**Still not verified:** the Rust side, for the same reason as Stage 1 (no
display, no time to compile Tauri's dependency tree in this sandbox).
This stage added a plugin dependency and a new capabilities file on top
of Stage 1's hand-written bridge code - more surface area than Stage 1
had, and the capabilities permission identifier specifically is a guess
pending confirmation on your machine.

## What Stage 3 inherits

- `fonts` and `families` tables that still hold zero rows - Stage 3
  ("the knowledge engine exists") adds Font DNA, the typography graph,
  Projects, and search indexes on top of the Stage 1 schema, and Stage 4
  is what actually populates `fonts`/`families` by scanning real files.
- A `TyleaxObject` shape ready for a `type: "font"` / `type: "project"`
  variant the moment those exist - the Inspector doesn't need to change,
  just the object-model mapping functions that produce them.
- A settings store with two keys in use (`theme.mode`, `theme.accent`,
  `ui.lastWorkspace`) and infrastructure for many more.

---

# Stage 3 - Database

Objectives from the plan: **Font database, Relationships, Projects,
Collections, Font DNA, Typography Journal, Graph relationships, Search
indexes** - milestone "the knowledge engine exists."

## A source-document inconsistency, handled deliberately

Collections, Font DNA, and Typography Journal each appear in **two**
different stages of Part 19's own dev plan - Stage 3 lists them, and so
do Stage 6 (Collections, under Design Workspaces) and Stage 7 (Font DNA
and Typography Journal, under Knowledge). This isn't a misreading; the
document genuinely lists them twice. The consistent way to resolve it,
matching the exact trade-off Stage 1 already made for `fonts`/`families`
(schema in Stage 1, populated by Stage 4): **the data layer and basic
CRUD ship in Stage 3; the full workspace experience ships in whichever
later stage actually names it.** Concretely:

- **Typography Journal** - built for real here, full workspace UI
  included. It's the one Stage 3 concept with zero dependency on the
  Font Engine existing (an entry is just user-authored text), so there
  was no reason to hold it back for Stage 7.
- **Collections** - schema existed since Stage 1; RPC methods
  (`collection.*`) ship now. No dedicated workspace yet - that's Stage
  6's "Design Workspaces" job (drag-and-drop, visual grids), and building
  a half-featured version now would just mean rebuilding it.
- **Font DNA** - schema + `fontdna.get`/`fontdna.setManualTraits` ship
  now, tested against synthetic font rows. `computedTraits` stays empty
  until Stage 4/5 can actually analyze a real file; `manualTraits` is
  usable today.

## Projects - no dedicated workspace, and that's intentional

Projects don't appear anywhere in Part 18's MVP workspace list - they're
cross-cutting, meant to tie together Comparison Studio, Moodboards, and
Brand Systems once Stage 6 builds those. Rather than inventing a nav item
the plan never asked for, Projects surface through a new Dashboard card
(`project.create`/`project.list`/`project.updateStatus`/`project.delete`),
the same way Libraries did in Stage 1.

## Graph relationships - schema ready, genuinely untestable end-to-end yet

`font_relationships` stores free-text `relationship_type` rather than a
fixed enum ("pairs_well_with", "similar_to", "alternative_for", ...),
deliberately - Search (Stage 5) and the Relationship Explorer (Stage 7)
are what will actually write meaningful relationships, and constraining
the vocabulary now would mean guessing what they'll need. Tested against
synthetic font rows (`core/tests/test_knowledge.py`) since real fonts
don't exist until Stage 4 scans a library - including that deleting a
font cascades to remove its relationships, not just orphan them.

## Search indexes - FTS5, built and proven, not just declared

`fonts_fts` and `families_fts` are real SQLite FTS5 virtual tables, kept
in sync by `AFTER INSERT/UPDATE/DELETE` triggers on `fonts`/`families` -
proven with tests that insert, update, and delete synthetic font rows and
confirm the index reflects each change, not just assumed. A standalone
FTS5 table (storing `font_id` as a plain `UNINDEXED` column) was used
instead of FTS5's "external content" mode, which keys off SQLite's
integer `rowid` - since `fonts`/`families` use TEXT (UUID) primary keys,
external content would mean translating between `rowid` and the real id
on every query. Storing the id directly avoids that indirection.

**One real thing this surfaced:** FTS5's query syntax parses an unquoted
hyphen as a column-filter operator, not literal text - a test searching
for `"x-height"` failed with `no such column: height` before being fixed
to use a hyphen-free term. The index itself was never the bug; a MATCH
query for a hyphenated word needs to be double-quoted as a phrase
(`'"x-height"'`) to search literally. Worth knowing now - building that
escaping into the actual query path is Stage 5's job, not Stage 3's.

## Workspace registry corrections

Building Stage 3 required re-checking the workspace `stage` tags assigned
back in Stage 1, which were based on Part 17's roadmap *phases* - a
different, looser sequencing than Part 19's dev *stages*, which is what's
actually being implemented in order. Found and fixed:

| Workspace | Was tagged | Now | Why |
|---|---|---|---|
| Typography Journal | Stage 7 | Stage 3, **implemented** | Built for real this stage (see above) |
| Brand Systems | Stage 7 | Stage 6 | Part 19 lists it under Design Workspaces, not Knowledge |
| Recovery Center | Stage 4 (Stage 2's fix) | Stage 7 | Matches Stage 7's "Time Machine" far better than anything in Stage 4 |
| Performance Profiler | Stage 9 | Stage 10 | Stage 9 is AI; "Performance optimization" is explicitly Stage 10 (Polish) |

This is the second time this reconciliation has been necessary (Recovery
Center was already moved once, in Stage 2). Rather than keep patching it
stage by stage, this pass cross-checked all sixteen workspaces against
Part 19 directly - the table above should be the last set of corrections
needed, short of the plan itself changing.

## What's verified here vs. what needs your machine

Verified in this environment: 48/48 Python tests pass (12 new: Projects,
Journal, Collections/Relationships/DNA/FTS5), plus a real-subprocess
smoke test of `project.*`, `journal.*`, and `collection.*` together,
confirming events, responses, and `system.getInfo`'s updated table counts
all arrive correctly over the actual protocol. Frontend `tsc --noEmit`
and `vite build` both clean. Also caught: `system.getInfo`'s `coreVersion`
was still hardcoded to `"0.1.0-stage1"` - fixed to track the current
stage.

**Still not verified:** the Rust side - unchanged this stage (Stage 3 is
schema/backend/frontend only, no new Rust surface), so it carries the
same status as Stage 2 rather than new risk.

## What Stage 4 inherits

- `fonts`/`families` with a complete schema and zero rows - Stage 4
  (Font Engine) is what actually scans a library and populates them, at
  which point `fonts_fts`/`families_fts` start reflecting real data
  automatically (the triggers already work; they just haven't had
  anything to index yet), and Font Organizer / Font Manager (already in
  the nav, tagged Stage 4) stop being stubs.
- `font_relationships` and `font_dna`, schema-complete and tested against
  synthetic data, ready for Stage 4/5's analysis to write real
  `computedTraits` without any redesign.
- Recovery Center, now correctly tagged for Stage 7 rather than Stage 4 -
  meaning Stage 4's Organizer and Repair system should still get their
  own transaction-safety story (crash-safe file operations, matching
  FontFlow's own transaction_manager.py pattern), just not necessarily
  under a "Recovery Center" workspace yet.

---

# Stage 4 - Font Engine

Objectives from the plan: **Library scanning, Metadata extraction,
Conversion, Organizer, Duplicate detection, Repair system, Preview
generation** - milestone "Professional font organization." This is the
stage that finally reads real font files rather than just having a
schema shaped for them.

## Reading Part 8 before building, not just Stage 4's own objective list

Part 8 (Organizer Engine, Font Repair System & Library Health) turned out
to matter a lot for scoping this correctly. Two lines in particular:

> "The Organizer Engine is non-destructive by default."
> "Every destructive action requires confirmation. Undo is available
> whenever technically possible. Optional automatic backups are created
> before large operations."

That's not "defer every file operation to Stage 7's Recovery Center" -
it's "build real operations, but make them safe now." So Stage 4 reuses
FontFlow's own proven pattern for that safety rather than inventing one:
write-ahead JSON logging of intent *before* touching a file
(`core/fonts/transactions.py`), so a crash mid-move is recoverable
instead of silent data loss. Every place this stage writes to an
existing file goes through it. Recovery Center (Stage 7) is the future
*UI* for reviewing that history - the safety mechanism underneath has to
exist before that UI has anything to show.

## Real font files, not synthetic data, for the first time

Every previous stage's tests used synthetic rows or mocked data - there
was nothing else to test against, since no font had ever been scanned.
Stage 4 is different: this sandbox has ~80 real font files already
installed (Liberation, DejaVu, Google Fonts, even a real variable font -
Lora). All 22 of this stage's new tests run against actual binary font
files, not fixtures - metadata extraction, preview rendering, and format
conversion are exactly the kind of thing that looks fine against a mock
and breaks against a real file.

This caught two genuine bugs before they shipped:
- **Repair's name-fallback gap**: a font with a *completely* empty name
  table (not just missing one field) couldn't have its family name
  recovered, while style still defaulted to "Regular" - an inconsistent,
  asymmetric behavior only obvious once tested against a font actually
  missing everything. Fixed to fall back to the file's own name, mirroring
  `extract_metadata()`'s existing fallback.
- **A code smell, not a bug**: `repair.py` was reaching into `metadata.py`'s
  underscore-prefixed (private-by-convention) `_name()` helper. Renamed
  to `get_name()` as proper shared API before it shipped, rather than
  leaving a cross-module private import in place.

## What each objective actually shipped

- **Library scanning + metadata extraction** (`core/fonts/scanner.py`,
  `metadata.py`) - walks a library, parses every `.ttf`/`.otf`/`.woff2`/
  `.ttc` via fontTools, and upserts `fonts`/`families`. One corrupt file
  logs an issue and the scan continues rather than aborting. `.ttc`
  collections get properly split into one row per contained font (the
  reason `fonts.collection_index` needed adding - see below). Runs as a
  Stage 2 background job (`library.scan`), so scanning a large library
  never blocks the UI.
- **Unicode/script coverage** includes a dedicated Persian probe distinct
  from generic Arabic (پ چ ژ گ, not just ا ب) - a font can cover Arabic
  without covering Persian, and Part 6 lists them as separate writing
  systems.
- **Duplicate detection** (`core/fonts/duplicates.py`) - hash-based
  (identical bytes) and metadata-based (same family/style/weight/width,
  different file - the case hash-matching alone misses). Both read-only;
  Part 8 is explicit that "nothing is removed automatically."
- **Preview generation** (`core/fonts/preview.py`) - Pillow renders a
  specimen directly from the font file; WOFF2 gets decompressed to a
  temp TTF first since Pillow can't load it directly. Returned as a
  base64 PNG data URI rather than a file path, specifically so the
  frontend needs zero Tauri asset-protocol configuration to display it.
- **Conversion** (`core/fonts/conversion.py`) - fontTools-based, always
  writes a new file. TTF→WOFF2 tested end to end against a real file
  (410KB → 147KB, and the result re-parses correctly).
- **Repair** (`core/fonts/repair.py`) - diagnose is read-only; the fix
  always writes to a new file by default. Replacing the original is a
  separate, explicit opt-in (`replaceOriginal: true`) that routes through
  the same transaction-safe move as the Organizer, backing up the
  original first.
- **Organizer** (`core/fonts/organizer.py`) - Part 8 lists eight folder-
  organization rules (by Family, Foundry, Designer, License, Category,
  Year, Language, Project); Stage 4 ships one, "by Family," properly
  rather than stubbing all eight. Strict plan/apply split: `plan_by_family()`
  never writes anything; `apply_plan()` is confirmation-gated
  (`organizer.apply` rejects without `confirm: true`) and skips - never
  overwrites - any destination that already exists.

## The first real (non-additive) schema migration

Every schema change through Stage 3 was purely additive - new tables,
which `CREATE TABLE IF NOT EXISTS` handles for free on an existing
database. Supporting `.ttc` files (which contain multiple fonts sharing
one file path) needed a new `collection_index` column on the *existing*
`fonts` table - schema.sql alone won't retroactively add a column to a
table that already exists from a prior stage's database.

`db.py` now reads the previously-recorded schema version *before*
running schema.sql, then runs whatever `ALTER TABLE` statements bridge
the gap (currently just the one column), then writes the new version.
Tested by literally constructing a database shaped like Stage 3 left it
(version "2", no `collection_index`) and confirming `Database()` migrates
it correctly on open - not a hand-rolled equivalent, the actual migration
path a real upgrade would take.

## What's verified here vs. what needs your machine

Verified in this environment: 71/71 Python tests pass (22 new, all
against real font files), plus a full real-subprocess smoke test driving
the entire pipeline in order - scan → list → preview → duplicates →
analyze → plan → confirmation-rejected-then-accepted apply → repair -
and a filesystem check afterward confirming the reorganized files
actually landed in the right folders on disk. Frontend `tsc --noEmit`
and `vite build` both clean (after fixing one JSX string-escaping bug
the type checker caught immediately).

**Still not verified:** the Rust side - unchanged this stage, same
status as Stage 2/3.

## What Stage 5 inherits

- Real, populated `fonts`/`families` tables (once a library is scanned)
  and a working FTS5 index actually reflecting them - Search's job is
  building the query experience on top of infrastructure that already works.
- `font_relationships`, still empty - Stage 5's Similarity Engine is a
  natural first writer to it.
- Duplicate detection currently reports only; resolving a duplicate
  (Keep Both / Merge / Archive / Delete) is still manual and out of
  scope - a reasonable next slice once Search can help decide which copy
  to keep.

---

# Stage 5 - Search Engine

Objectives from the plan: **Unified search, Search Playground,
Similarity engine, Typography Graph, Search explanations, Saved
searches** - milestone "the world's best offline typography search
experience."

## Deterministic by explicit requirement, not by default

Part 5 (Typography Intelligence Engine) doesn't leave this to
interpretation: **"NOT AI, NOT Machine Learning, NOT Cloud Computing. It
is a deterministic system."** Every measurement, every search match,
every similarity score in this stage has to be reconstructable by hand
from the font's own stored data - there's no embedding, no learned
model, no opaque "trust the algorithm" step anywhere in this stage.
Search results carry their own explanation; similarity scores carry
their own reasons. This shaped every implementation decision below,
including the one place it meant deliberately *not* implementing
something plausible-sounding (see Layer 3, below).

## The three layers (Part 5's own model)

- **Layer 1 (Metadata)** - already existed from Stage 4's scanner; this
  stage just makes it queryable.
- **Layer 2 (Human Classification)** - `core/search/classification.py`.
  Part 5: "unlimited custom categories... nothing is hardcoded." `tags`
  gained a `category` column (a plain string, not an enum) and
  `font_tags` gained per-assignment `importance` (1-5) - the same tag
  can matter more for one font than another.
- **Layer 3 (Computed Typography Analysis)** - `core/search/measurements.py`.
  Part 5 lists roughly 25 possible measurements. This stage implements a
  well-defined subset (vertical metrics, advance width, PANOSE-based
  serif detection, black percentage, roundness, stroke contrast, counter
  size) rather than faking the rest - every one has a one-sentence,
  checkable description of exactly how it's computed, in the module's
  own docstrings. `computed_measurements` (a JSON column, already on
  `fonts` since Stage 1) absorbs whatever gets added later without a
  schema change.

## Raster analysis instead of vector geometry, and what that traded away

The "obvious" way to measure stroke contrast, roundness, or counter size
is walking the glyph's actual bezier outline and computing curve
intersections. That's real, fiddly computational geometry with a lot of
room for subtle bugs. Instead, this stage renders the glyph via Pillow
(the same approach `preview.py` already uses for specimens) and measures
pixel patterns - black-pixel ratio for "how much ink," scanline run-
lengths for stroke thickness, flood-fill for enclosed counters. Simpler,
more robust, still 100% deterministic, still fully explainable - the
trade is a little precision against a lot of implementation risk.

**Found by testing against a real font, not assumed:** GFS Baskerville
(a real Greek Font Society typeface in this environment) has zero Latin
coverage - no glyph for 'O' at all. The raster measurements correctly
return `None` for it rather than crashing or guessing, but it surfaced a
real, honest limitation: every raster measurement currently probes Latin
letterforms. A font with no Latin coverage gets a thinner Layer 3
profile today. Documented directly in `measurements.py` rather than
shipped silently - Cyrillic/Greek equivalents (О / Ο are visually
round, same as Latin O) would be a natural next step; Arabic and CJK
would need a genuinely different approach given how contextual and
cursive those scripts are.

## Unified Search (`core/search/query.py`)

One query, all three layers: free text (via Stage 3's FTS5 index),
metadata filters (weight range, italic, variable), script/language
coverage, manual tags (AND across all requested - a font must have
*every* tag asked for for now; OR-across-tags is a reasonable future
refinement), and measurement ranges. `_filter_candidates()` and
`_explain_match()` are written to mirror each other criterion-for-
criterion on purpose - a result and its explanation can never drift
apart, because they're built from the same query object in the same pass.

## Similarity Engine & Typography Graph (`core/search/similarity.py`)

A weighted comparison across the same measurements every font already
has (serif/sans match, stroke contrast, roundness, counter size, black
percentage, width category), plus a small bonus for shared tags - not a
distance calculation over a learned embedding space. Every score comes
with the specific dimensions that drove it. Verified against real data.
Comparing "Liberation Sans Regular" to its own Bold weight and to
Liberation Serif Regular: Sans Bold scored 80, Serif scored 55 - the
weighting correctly favors the same-classification (sans vs. sans) pair
without needing to hardcode "sans fonts are similar to other sans
fonts" anywhere.

The Typography Graph itself (Stage 3's `font_relationships` table) is
fed from two sources, merged by `get_related()`: relationships a person
creates by hand, and this engine's own high-scoring pairs above a
threshold - tagged by source so a caller can tell which is which.

## Saved Searches (Part 5's "Search Profiles")

A new `saved_searches` table stores the query as JSON rather than
normalized columns - deliberately, since a query's shape (which filters,
which ranges) will keep growing as search itself grows, and a JSON blob
means adding a new filter type never needs a schema migration just to be
saveable.

## What's real vs. deferred this stage

- **Search** workspace: fully real - text, tags, italic/variable
  toggles, script pickers, save/load, and every result shows its
  explanation broken down by layer (color-coded: metadata / manual tag /
  computed).
- **Tagging** lives in Font Manager now (select a font, add a category +
  tag, optionally trigger measurement analysis) rather than a separate
  screen - classification needs to happen somewhere a person is already
  looking at fonts.
- **Search Playground** - still a stub. The engine it would sit on top
  of (query, explanations, saved searches) is what this stage actually
  needed to ship; a dedicated experimentation surface (live measurement-
  range sliders, side-by-side criteria comparison) is a refinement on top
  of working infrastructure, not a blocker to it existing.

## What's verified here vs. what needs your machine

Verified in this environment: 95/95 Python tests pass (23 new - measurement
correctness against real serif/sans fonts, the Greek-only degradation
case, classification, unified search with explanation-content checks,
saved searches, and similarity ranking), plus a full real-subprocess
smoke test: scan → compute measurements → tag → search-with-explanation
→ save search → find similar → get related graph. Also caught and fixed
along the way: a Pillow API deprecation (`getdata` → `get_flattened_data`,
ahead of its 2027 removal) and a real migration-robustness gap (the v3→v4
migration assumed `font_tags`/`tags` already existed, which broke against
a database old enough to predate them - fixed to skip gracefully and let
schema.sql create the current shape from scratch in that case).

**Still not verified:** the Rust side - unchanged this stage, same
status as Stages 2-4.

## What Stage 6 inherits

- A working Search engine that Comparison Studio, Collections, and
  Moodboards can all query against once they exist, rather than each
  needing their own filtering logic.
- Tags with real categories in place - Collections' full workspace
  (Stage 6) can filter/group by them immediately.
- The Similarity Engine as a ready building block for "find fonts that
  pair well with this one" inside Comparison Studio, without
  reimplementing comparison logic a second time.

---

# Stage 6 - Design Workspaces

Objectives from the plan: **Comparison Studio, Moodboards, Brand
Systems, Templates, Collections** - milestone "daily creative workflow
is complete."

## The scope problem, and how it got resolved

Part 7 (Moodboards, Projects & Brand Systems) describes something on the
order of Figma+Notion combined: an infinite canvas with free rotation/
scaling/layering, an eight-component Project System with snapshot-based
version history that branches and merges, a full brand Identity Builder
with logo storage and motion systems. None of that is achievable with
real depth in one pass, and building all of it shallowly would mean
every piece being simultaneously unfinished. So each objective got a
deliberate, honest scope cut rather than an even shallow pass across all
five:

- **Comparison Studio** - the deepest treatment, on the reasoning that
  it's the single most core daily-use feature this checklist named.
- **Collections** - schema and backend existed since Stage 3; this
  stage adds the missing font-membership methods (`addFont`/
  `removeFont`/`listFonts` - Stage 3 only built the container CRUD, since
  there was no workspace yet to exercise membership) and a real
  workspace.
- **Brand Systems** - a genuinely complete slice (typography roles,
  color palette, brand voice, token export) rather than the full
  Identity Builder. Logo storage needs an asset pipeline that doesn't
  exist yet.
- **Moodboards** - real free-positioning (actual pointer-drag, not a
  fixed grid), but scoped to text/color/font-sample content rather than
  image/video/PDF, which also needs an asset pipeline.
- **Templates** - one concrete, working slice (save/apply a Comparison
  Studio setup) instead of the eight-type marketplace-ready system Part
  7 describes. `template_type` stays open in the schema so moodboard/
  brand templates can follow the same shape later without a migration.

"Projects" itself - the full snapshot/branching/version-history system
Part 7 spends real space on - isn't one of Stage 6's five named
objectives, so it wasn't touched beyond what Stage 3 already built
(basic CRUD). Comparisons, boards, and brand systems all carry an
optional `project_id`, so linking them in is just a foreign key whenever
that fuller system does get built.

## A real bug caught by my own earlier accuracy, not by testing

While writing `comparison.addFont`, I hardcoded a limit of 8 fonts per
comparison. That directly contradicts something already established:
Part 6 explicitly says card count is unlimited ("Two cards... Ten
cards... Hundreds of cards. There is no fixed limit"), and this was
already confirmed to the user earlier in the same conversation, during
the feature checklist review. Caught on my own re-read before it
reached testing, not by a failing test - worth being honest that not
every bug here was caught by the test suite; some were caught by paying
attention to what I'd already told the person building this. The
backend now has no hard cap; a test
(`test_comparison_has_no_hard_font_limit`) adds ten cards to prove it.

## Comparison Studio: live typography, not static previews

Every other rendering in this project so far (Font Manager's grid,
moodboard font samples) uses server-generated preview images - fine for
browsing, wrong for a workspace whose entire point is *adjusting* size,
color, and spacing and seeing it update immediately. A new RPC method,
`font.getFontFace`, serves the actual font file bytes as a base64 data
URI; the frontend registers it via the browser's `FontFace` API and
renders real, live, instantly-editable text. `.ttc` collection members
get extracted to a standalone file first (same reasoning as
`preview.py`'s WOFF2 handling - `@font-face` has no equivalent of a
desktop app's "pick font N from this collection"). Verified: a real
Liberation Sans file round-trips through base64 encode/decode back to a
re-parseable font with its family name intact.

Three modes ship for real: side-by-side, overlay (with an opacity
slider and per-font color coding), and multi (a denser grid). Global
size/color apply to every card by default; any card can opt into its
own override - a lighter version of Part 6's full "sync font / sync
color / sync spacing independently" matrix, covering the two properties
(size, color) most worth varying per card in practice.

## What's real vs. deferred this stage

- **Comparison Studio**: fully real - create, three modes, live
  interactive typography, per-card overrides, save-as-template.
- **Collections**: fully real - create, add/remove fonts, browse.
- **Brand Systems**: fully real for its scoped surface - typography
  roles, color palette (add/edit/remove per role), voice fields, and a
  working JSON+CSS token export, verified to handle a brand system with
  no fonts set yet (missing references render as `null`, not an error).
- **Moodboards**: fully real drag-positioning (pointer-events based, not
  a canvas library), text/color/font-sample items only.
- **Templates**: the one comparison-focused slice, but genuinely
  complete - save, browse, apply (skipping any fonts deleted since
  saving, rather than failing the whole restore), delete.

## What's verified here vs. what needs your machine

Verified in this environment: 115/115 Python tests pass (20 new -
comparisons including the uncapped-count check, moodboard items and
cascading deletes, brand system updates and token export, template
save/apply/survive-source-deletion, and collection font membership),
plus a full real-subprocess smoke test exercising all five backends in
sequence against a real scanned library. Frontend `tsc --noEmit` and
`vite build` both clean on the first attempt this stage - no bugs
surfaced by the type checker this time, unlike most previous stages.

**Still not verified:** the Rust side - unchanged, same status as
Stages 2-5. Also genuinely not verified: the drag-positioning
interaction in Moodboards and the live `@font-face` rendering in
Comparison Studio are both real browser-API behavior (`FontFace`,
pointer capture) that this sandbox has no way to visually confirm
without a display - the RPC layer underneath both is tested, but
"does the drag feel right" and "does the overlay actually look
correct" are honestly open until you run it.

## What Stage 7 inherits

- `comparisons`, `moodboard_boards`, and `brand_systems` all accept an
  optional `project_id` - once Stage 7 (or whenever the fuller Project
  System arrives) exists, linking existing work into a project is
  additive, not a migration.
- A `templates` table shaped for more than comparisons
  (`template_type` already accepts other values) whenever moodboard or
  brand-system templates become worth building.
- Recovery Center (tagged Stage 7) now has real, non-trivial user-
  generated content across five new tables worth being able to undo -
  comparisons, moodboard arrangements, and brand systems are exactly
  the kind of creative work a person would want history on.

---

# Stage 7 - Knowledge

Objectives from the plan: **Font DNA, Typography Journal, Time Machine,
Knowledge Base, Relationship Explorer** - milestone "knowledge grows
with every project."

## No dedicated Part for three of the five objectives

Unlike every previous stage, Font DNA and Typography Journal are the
only two of Stage 7's five objectives with a dedicated deep-dive section
elsewhere in the document (and both already had substantial groundwork -
Typography Journal shipped fully in Stage 3, Font DNA's schema and
computed measurements arrived in Stages 3 and 5). Time Machine,
Knowledge Base, and Relationship Explorer are only ever named in the
Stage 19 objective list itself - there's no Part 12/13/14 elaborating on
them the way Part 6 elaborates Comparison Studio or Part 7 elaborates
Moodboards.

Rather than invent these from nothing, Part 9 (Font Manager Workspace) -
read for the first time this stage - turned out to already describe
exactly the shape needed. Its "Font Inspector" panel lists Manual Tags,
Computed Analysis, Typography Memory, Project Usage, and History as
things a font's detail view should show. Its "Font History" section is
even more direct: *"Every font records: First Imported, Last Used,
Projects, Comparisons, Moodboards, Brand Systems, Collections, ...
Notes, ... Knowledge Entries. The more Tyleax is used, the richer every
font becomes."* That sentence is essentially a spec for
`knowledge.getFontProfile` before it was written. Its "Font Pairing"
section ("save pairing presets, personal notes remain attached") is
the same shape Stage 3 already built as `font_relationships` - meaning
Relationship Explorer's backend already existed too; only the UI needed
building.

Design decision that follows from this: **Knowledge Base absorbs Font
DNA and Relationship Explorer as sections within one per-font profile
view**, rather than three separate disconnected screens. Time Machine
stays a separate workspace (Recovery Center), since it's about file
operations, not font knowledge, and the two don't share much surface.

## Knowledge Base: aggregation, not new storage

`knowledge.getFontProfile` (`core/engine/methods/knowledge.py`) owns no
data of its own - it reads from `font_dna`, `font_tags`,
`journal_entry_fonts`, `font_relationships`, and the cross-references in
`comparison_fonts`, `collection_fonts`, `brand_systems`, and
`moodboard_items` (Stages 3, 5, and 6), and assembles one profile. Tested
by deliberately touching every one of those sources for a single font in
one test and confirming the profile reflects all of them together - not
just whichever was implemented first, which is the failure mode an
aggregation like this could silently fall into.

One genuine wrinkle: moodboard items store their font reference inside a
JSON `content` blob (`item_type = 'font_sample'`), not a foreign-key
column, since Stage 6 kept that shape deliberately open-ended for future
item types. That means "which moodboards reference this font" can't be
a plain SQL `WHERE` clause - it's filtered in Python after fetching
every font-sample item. Fine at today's scale; worth revisiting if
moodboard item counts ever get large enough for that to matter.

## Typography Journal completed: the missing font links

`journal_entry_fonts` has existed in the schema since Stage 3 but never
had a caller - there was no reason to link a journal entry to a specific
font until Knowledge Base gave that link somewhere to surface. Three new
methods (`journal.linkFont`, `unlinkFont`, and both directions of lookup
- `listForFont` and `listFontsForEntry`) close that loop, and the
Journal workspace now has its own "linked fonts" panel.

**A performance decision caught while writing, not after:** the first
draft of the frontend's "load this entry's linked fonts" logic looped
over every font in the library, calling `journal.listForFont` on each to
check membership - an O(n) RPC pattern against the whole library just to
populate one entry's small tag list. Fixed before it shipped by adding
the missing reverse-lookup method (`journal.listFontsForEntry`) instead
of working around its absence. Worth naming as its own category of bug
distinct from the correctness bugs found in earlier stages - this one
would have worked fine in every test, and only shown up as the library
grew.

## Time Machine: a UI on safety infrastructure that already existed

Nothing new to store - `TransactionManager` (Stage 4) already
write-ahead-logs every move before performing it and archives the
outcome. Two additions make that browsable and reversible:

- **`list_history()`** reads the archive, returns committed transactions
  only (a rolled-back or failed one changed nothing on disk, so there's
  nothing to show or undo about it), most recent first.
- **`undo()`** reverses a committed MOVE by performing the same
  `move()` with source and target swapped - meaning the undo is itself
  write-ahead logged and crash-recoverable, not a separate, less-safe
  code path. It refuses (rather than guessing) if the file has moved
  again since, or if something now occupies the original location -
  both mean the world changed since the transaction, and blindly
  reversing it could overwrite something. Tested explicitly: undo
  succeeds when nothing has changed, refuses in both "changed since"
  cases without touching what's there, and - confirming the "just an
  ordinary move" design - undoing an undo moves the file right back
  again.

Verified over a real subprocess against a real file: Organizer moves a
font into a family folder, Time Machine lists that move, undo restores
it to its original location on disk, and the font is still correctly
resolvable through Knowledge Base afterward - the full loop, not just
the individual pieces.

## What's real vs. deferred this stage

- **Knowledge Base**: fully real - pick a font, see DNA, tags, linked
  journal entries, manual and computed relationships, and every
  comparison/collection/brand-system/moodboard that references it.
- **Recovery Center (Time Machine)**: fully real for MOVE operations -
  list history, undo with the safety checks above. Repair's
  `replaceOriginal` path performs two moves (backup, then replace);
  undoing that specific compound operation isn't wired up yet - a
  reasonable next slice, since the underlying single-move undo it would
  compose from is already correct and tested.
- **Typography Journal**: the font-linking piece Stage 3 was missing.

## What's verified here vs. what needs your machine

Verified in this environment: 128/128 Python tests pass (13 new -
journal-font linking both directions, the full-aggregation Knowledge
Base test touching every source table, an empty-profile case, the
moodboard JSON-filter correctness case, and five Time Machine tests
specifically targeting undo's safety guarantees), plus a real-subprocess
smoke test driving the complete organize → undo → re-verify loop against
an actual file on disk. Frontend `tsc --noEmit` and `vite build` both
clean.

**Still not verified:** the Rust side, unchanged this stage, same status
as Stages 2-6.

## What Stage 8 inherits

- A `knowledge.getFontProfile` shape that Automation (Stage 8) can read
  from directly when deciding what a rule should trigger on ("if a font
  is tagged X and has no journal entries yet...").
- A working, tested undo primitive that Automation's own file operations
  (if it performs any) can reuse rather than needing their own safety
  story from scratch.
- Every cross-workspace reference table (comparisons, collections, brand
  systems, moodboards, journal) now genuinely wired together through one
  aggregation point, rather than each being an island only Search could
  cross - Automation rules that span workspaces have real data to work
  with.

# Stage 8 - Automation

Part 12's objectives: Workflow Builder, Scheduler, Plugin SDK, a
Background Job Engine with real lifecycle controls, and a Visual
Debugger. Part 12 itself is one of the largest single Parts in the
plan - a full node-graph workflow editor with unlimited nested
condition groups, a marketplace-ready plugin ecosystem with digital
signatures, sixteen-odd named action types, and a step-by-step replay
system. Building all of it as written was never the plan for one
stage; the plan was to decide, deliberately and in writing, which
slice gets real depth and which gets a named, honest deferral - the
same approach every stage since Stage 3 has taken with its own
oversized spec.

## The scope problem, and how it got resolved

Four pieces got the deep treatment:

1. **The workflow engine itself** - trigger matching against the real
   event system (not a simulated one), a nested AND/OR/NOT condition
   evaluator with unlimited depth exactly as Part 12 asks, and an
   ordered action chain. This is the one piece with no honest way to
   half-build it; a workflow engine that doesn't actually evaluate
   conditions or run actions isn't a smaller version of Part 12, it's
   a mockup of it.
2. **The job engine extension** - Stage 2 shipped `start`, `list`, and
   progress events; nothing else. Part 12 asks for a real queue,
   priority, dependencies, pause, resume, retry, and cancel. All of it
   got built for real rather than stubbed, because Automation's own
   execution model (a workflow run *is* a job) depends on the queue
   actually working - a fake priority queue would make every claim
   about workflow execution order fake too.
3. **The Plugin SDK loop, proven once, end to end** - manifest
   discovery, permission storage, a constrained context object, and one
   real shipped plugin (`plugins/pangram-notes/`) that a workflow can
   actually call. Not a marketplace, not signing, not sandboxing beyond
   permission gating - see "What's real vs. deferred" below for exactly
   where that line sits and why.
4. **A working Visual Debugger** - every run, not a placeholder run
   log. `workflow_run_steps` records what each condition check compared
   and what each action returned, for every run, from the first one.

What got a smaller, still-real slice instead of the full spec:

- **The Workflow Builder's visual form.** Part 12 describes a drag-and-
  drop node canvas. The builder here is a structured form - trigger,
  condition tree, ordered action list - rendered with real add/remove/
  reorder controls, not a free-form 2D graph with arbitrary node-to-node
  connections. The condition tree editor genuinely recurses to
  unlimited depth (it's the same recursive structure
  `core/automation/conditions.py` evaluates, not a flattened
  approximation of it); what's scoped down is the *canvas*, not the
  logic underneath it. A full node-graph editor is a real, separate
  frontend undertaking - closer in size to Stage 6's Moodboards canvas
  than to anything that fits alongside three other Stage 8 objectives.
- **Twelve actions, not sixteen-plus.** Every action either calls
  straight into an already-tested Stage 1-7 method (`organizer.
  organizeByFamily` runs the real plan-then-apply chain Stage 4 built,
  including its transaction-logged undo; `font.repair` reuses Stage 4's
  repair path, defaulting to non-destructive since an unattended
  workflow is a higher-stakes actor than a person clicking through
  Repair Center) or does small, genuinely new work (`database.backup`,
  `notification.create`, `variable.set`, `delay`). Actions with no
  underlying implementation to call yet (convert formats as a
  standalone action, generate previews) are left out rather than faked.
- **Portability means one workflow's JSON, not a package system.**
  `workflow.export`/`workflow.import` round-trip a single workflow.
  Part 13's full import/export/backup system (which Part 12's
  "Portability" section leans on) isn't scheduled in Part 19's own
  stage list before this point, so this stage didn't reach for it -
  see Stage 3's note on Part 17's roadmap phases vs. Part 19's dev
  stages being two different sequences.
- **Plugins run in-process.** The permission system gates what a
  plugin's `register()` function is handed (a `PluginContext` scoped to
  exactly its granted permissions) - it is not a sandbox, and doesn't
  pretend to be one. Real process isolation, signing, and a
  marketplace are future work; Part 12 already tags Digital Signature
  as "(future)," and faking isolation with a thin wrapper that
  wouldn't actually contain a misbehaving plugin would be worse than
  being direct about the gap.

## Why `is_paused` is a column, not a new job status

Part 12 lists Pause and Resume as separate job-engine capabilities.
The obvious implementation adds `'paused'` to `jobs.status`'s existing
CHECK constraint - except SQLite can't alter a CHECK constraint
in place; it requires the rename-rebuild-copy dance
`_migrate_tags_table_to_categorized` already uses in `db.py`. Before
reaching for that, it's worth asking what "pause" can honestly mean
here: a *queued* job hasn't started anything yet, so skipping it is
trivial and completely safe. A *running* job is a Python thread already
executing a handler; there's no safe way to suspend it mid-flight with
a `ThreadPoolExecutor`, and pretending otherwise would be a promise the
architecture can't keep. Once pause only ever means "don't dispatch
this yet," it's a modifier on the queued state, not a new state - hence
`is_paused INTEGER`, no CHECK constraint changes, no table rebuild.
Cancel gets the same honest split: immediate for queued/paused (nothing
is running to interrupt), cooperative for running (a `should_cancel()`
flag on the progress reporter that only Stage 8's own new handlers
check - Stage 2-7's `scan_library`, `compute_measurements`, and
`verify_libraries` don't, and cancelling one of those today simply
doesn't stop it early). Both limits are stated directly in
`core/jobs/manager.py`'s module docstring, not left for someone to
discover by trying it.

## The recursion guard: two mechanisms for one risk

A workflow's action can cause the very event that re-triggers a
workflow - including itself. `tag.assign` calls `classification.
tagFont`, which emits `classification.tagged`; a workflow with no
narrowing condition, triggered by that event, whose action re-tags the
same font, re-emits the same event. Separately, `job.launch` (and the
convenience actions built on it) starts a second job on a *different*
worker thread; that job's own completion emits `job.completed`, which
another - or the same - workflow could be listening for. Both are
real, not hypothetical: the test suite reproduces the first one
directly (`test_recursive_trigger_chain_is_capped_by_depth_guard`) by
having a workflow tag a font in reaction to its own tag being applied,
and confirms the chain runs exactly `MAX_TRIGGER_DEPTH + 1` times and
then genuinely stops, not just slows down.

The two cases don't share a call stack, so one mechanism doesn't cover
both. A thread-local (`core/automation/engine.py`'s `_run_context`) is
set for the duration of a run's own execution; anything that emits an
event synchronously from inside that run's actions sees the current
depth directly and increments it. For the cross-thread case, every job
row already carries the `workflow_run_id` of whatever run launched it
(added specifically for this); when that job completes on its own
thread, the event handler looks up the *launching* run's depth via
that column rather than assuming zero. Either path refuses - logging a
warning, not raising - once depth exceeds a fixed ceiling. A `trigger_
depth` of 0 always means a person or the scheduler started this
directly.

## Deriving `font.added` from a batch event, not firing one per font

There was no per-font event at all before this stage - fonts only ever
enter the database through `scanner.scan_library()`, and nothing there
emitted anything. Part 12's "Font Added" trigger needed a real source,
so `scan_library` now emits one `library.scanCompleted` event per scan,
carrying the list of genuinely new font ids (`_upsert_font` now
reports whether it inserted or matched an existing row, so a re-scan
of unchanged files never appears as "added"). A `font.added` workflow
iterates that list *inside one run* rather than firing a run per font;
a first scan of a few thousand fonts would otherwise write a few
thousand event_log rows and a few thousand run records for something
that happened once. The trade-off is that "Font Added" is a derived
trigger, not a first-class event of its own - stated directly in
`core/automation/engine.py`'s `BATCH_FONT_TRIGGERS` table rather than
left implicit.

## Two bugs a review caught, not tests written after the fact

**A circular import.** `core/automation/actions.py` needs four
existing RPC methods (`classification.tagFont`, `collections.addFont`,
`organizer.planByFamily`/`apply`, `repair.apply`) to avoid
re-implementing logic Stage 4/5 already tested. Importing any of them
at this file's top level forces Python to first fully load the
`core.engine.methods` package - which aggregates every RPC namespace,
including this stage's own `methods/automation.py`, which needs
`actions.py`'s `ACTIONS` dict. The cycle only shows up at runtime
(`ImportError: cannot import name 'ACTIONS'`), not from reading either
file in isolation. Fixed by deferring those four imports to call time
inside the specific action handlers that need them - a small, standard
pattern, documented directly in `actions.py`'s module docstring so the
next person extending this file doesn't reintroduce it by moving an
import back to the top out of habit.

**A plugin permission check with an incomplete condition.** The first
version of `run_plugin_action` only checked for missing permissions
inside the `if not row["enabled"]` branch - so a plugin that was
enabled but had been granted only *some* of what it requested fell
through to a plain "action not found," which is a confusing thing to
see when the real problem is a missing grant. Caught by
`test_plugin_action_blocked_without_granted_permission`, which enables
a plugin without granting anything and asserts specifically on
`PluginPermissionError`, not just "raises." The fix computes `missing`
once and checks `not enabled or missing` together, so both paths to
"this isn't authorized yet" produce the same, correct error.

A third issue was really a bug in this stage's own shipped example: the
`pangram-notes` plugin's manifest requested only `database.write`,
which is what its code touches, but not `automation.actions` - the
separate permission that actually makes a plugin's registered actions
visible to the Workflow Builder at all. Nothing in the plugin's own
code was wrong; its action simply never appeared, silently, until
`test_the_shipped_pangram_notes_example_plugin_works_end_to_end` - which
deliberately discovers and runs the real file in `plugins/`, not a
synthetic fixture - failed with the actions dict empty. A reminder that
an example is only proof of something once it's actually run by the
same test suite as everything else, not just read.

## What's real vs. deferred this stage

**Real, tested, and exercised end to end** (including over the actual
subprocess stdin/stdout protocol, not just in-process): condition
evaluation (leaf comparisons, nested AND/OR/NOT to unlimited depth,
explicit trace output for the debugger); the twelve built-in actions;
trigger matching against real events (`library.scanCompleted`,
`job.completed`/`failed`, `classification.tagged`, and five more);
the recursion guard, both mechanisms; the scheduler's interval math
for all seven schedule types (hourly/daily/weekly/monthly/interval/
specific_date/startup), independent of any real clock; job priority,
dependencies, pause, resume, cancel, retry; the plugin loader,
permission gating, and one real plugin; workflow export/import.

**Explicitly deferred, not faked:**
- A free-form node-graph canvas for the builder (see above).
- Actions with no underlying implementation yet (format conversion,
  preview generation as standalone automation actions - the
  RPC methods exist for direct use, just not wired as workflow
  actions this stage).
- The full Part 13 import/export/backup system (workflow export is a
  single JSON document, not a package).
- Plugin marketplace, distribution, and signing.
- True OS-level pause of a *running* job (architectural limit of a
  thread-pool model, documented rather than hidden).
- Per-job resource usage (psutil is available and used for the
  general `system.getInfo` snapshot already; attributing CPU/memory to
  one job specifically isn't meaningful under Python's GIL with shared
  worker threads, so Job Monitor doesn't claim a number it can't back
  up).
- Retrofitting cooperative cancellation into Stage 2-7's existing job
  handlers (`scan_library`, `compute_measurements`, `verify_libraries`)
  - new Stage 8+ handlers check `should_cancel()`; the older ones don't
  yet.

## What's verified here vs. what needs your machine

**Verified in this environment:** all 184 Python tests pass - 19 in
`test_jobs.py` (the original 9 from Stage 2, plus 10 covering this
stage's priority/dependency/pause/cancel/retry additions) and 46 in a
new `test_automation.py` covering conditions, context building, the
scheduler's pure interval math, end-to-end trigger firing against real
fonts, the recursion guard, and the plugin loader - the rest carried
over unchanged from Stages 1-7. A real-subprocess smoke test - not
shipped, a one-off script, same as every previous stage's - drove
the actual `core/main.py` process over its real stdin/stdout protocol:
created a library, scanned a real font file, watched the job actually
dispatch through the new priority queue, created a workflow over the
wire, triggered it with a second scan, and confirmed the tag landed -
all through the same interface the Tauri shell will use, not shortcuts
available only to an in-process test. Frontend `tsc --noEmit` and
`npm run build` both clean.

**Still not verified:** the Rust side, unchanged this stage, same
status as Stages 2-7.

## What Stage 9 inherits

- A real event stream with real subscribers - an AI feature that wants
  to react to library activity (Part 10 mentions this) has a working
  pattern to hook into, not just a design for one.
- The job engine's queue, priority, and dependency support are general
  purpose now, not Automation-specific; an AI workspace that needs to
  queue and sequence its own long-running calls doesn't need to build
  that twice.
- A permission-gating pattern (`PluginContext`, granted vs. requested,
  explicit approval) that Part 14's broader Settings > Permissions
  page - and any AI provider credentials needing the same "ask before
  it can act" treatment - can extend rather than invent from scratch.
- Twelve real, callable actions an AI feature could plausibly choose
  from directly, if "let the assistant configure a workflow" ever
  becomes a real feature rather than a Part 10 example.

# Stage 9 - AI

Part 10's objectives: bring-your-own AI provider, Provider Profiles,
usage limits that actually prevent surprise bills, a Context Builder
that sends only what's explicitly selected, AI Conversations as real
project assets, a Prompt Library, and a Cost Dashboard. Part 10 opens
with a governing principle every other paragraph in it circles back
to: "AI is fully optional... Tyleax works completely offline without any
AI features enabled... No hidden automation. No background AI
requests." That sentence shaped more of this stage's design than any
individual feature request did - see "Invited, not automatic" below.

## The scope problem, and how it got resolved

What got the deep, real treatment:

1. **Two working provider adapters, proven against an actual local
   HTTP server.** OpenAI-compatible (which, by Part 10's own list,
   covers OpenAI, DeepSeek, Grok, OpenRouter, Ollama, LM Studio, and
   any custom endpoint - seven of nine named options share one wire
   format) and Anthropic, whose `/v1/messages` shape is different
   enough - a separate `system` field, `x-api-key` instead of a Bearer
   token, typed content blocks in the response - to need its own
   adapter. Google/Gemini is a third real shape this abstraction
   supports adding; not built this stage, and named as a deferral
   rather than pretended away.
2. **Credential storage that never touches the database, for real, in
   both directions.** The OS keychain via `keyring` when available;
   confirmed directly (not assumed) that this sandbox has no Secret
   Service daemon, so it exercises the encrypted-file fallback every
   time. Both paths are implemented and tested, not one real path and
   one aspirational one.
3. **Usage limits enforced before a request reaches the network**, not
   just noted afterward - max tokens per request, hourly/daily request
   caps, daily/monthly spending limits, all checked in
   `core/ai/usage.py` ahead of the provider call, with the blocked
   attempt still logged and still visible as a message in the
   conversation itself.
4. **A Context Builder that assembles real text from real Stage 1-7
   data** - fonts, projects, moodboards, brand systems, comparisons,
   templates, journal entries - reachable only by explicit selection,
   never gathered automatically.
5. **Conversations as first-class data**: tags, favorites, pins, links
   to six other entity kinds, and both markdown and JSON export/import
   - not just a message log.

What got a smaller, still-real slice instead of the full spec:

- **No built-in pricing table.** Part 10 asks for cost estimates; it
  doesn't ask Tyleax to ship a table of per-model prices that would be
  wrong within months of any release. `input_cost_per_1k_cents` and
  `output_cost_per_1k_cents` are fields the user fills in per provider
  profile. Unset, the Cost Dashboard shows real token counts and an
  honest "cost tracking not configured" rather than a number that
  looks precise and isn't.
- **One Prompt Library, not two systems.** Part 10 describes a Prompt
  Library and a separate "AI Tools" list (Summarize Notes, Explain
  OpenType Features, Compare Licensing Text, ...) as if they were
  different mechanisms. They're the same thing - a template with
  `{{variables}}` - so the thirteen named examples across both
  sections ship as `is_builtin` prompts in one table
  (`core/ai/prompts.py`), not a parallel "tools" abstraction that
  would duplicate the rendering and variable-filling logic for no
  real benefit.
- **No token-by-token streaming.** A response comes back whole, once
  the provider finishes. Real streaming means a different transport
  for both the adapters and the job/event system carrying partial
  output to the frontend - a genuine separate undertaking, not a
  one-line addition to what's here.
- **No attachments.** Part 10 mentions a max-attachment-size limit;
  the field exists on a provider profile (`max_attachment_size_bytes`)
  for when this is built, but no code path currently produces or sends
  an attachment. The Context Builder only ever assembles text.
- **No process isolation for the one thing that touches the
  filesystem beyond the database**: `plugin.run` calling into an
  AI-provider-backed action would run with the same in-process trust
  model Stage 8 already documented for plugins generally - Stage 9
  doesn't add a second security model on top of it.

## Invited, not automatic

Every other stage's automation-adjacent decision got easier by asking
"does this reuse an existing pattern?" Stage 9 had one place where the
answer mattered more than usual: Stage 8's event system was built
specifically so other things could subscribe to it, and "What Stage 9
inherits" (above) even names this directly as something available.
The one AI-to-event integration this stage does *not* build is an AI
feature that listens to `core.engine.events` and reacts on its own -
Part 10 rules that out explicitly ("No hidden automation. No
background AI requests"), and building it would mean this stage
quietly contradicting the spec it's implementing.

The integration that *is* built instead is `ai.sendPrompt`, one new
entry in Stage 8's `ACTIONS` registry. A workflow that includes this
action still only runs because a person built that workflow and
enabled it - the same authorship-as-consent the rest of Automation
already relies on. The distinction is really about who initiated the
watching, not who initiated the individual call: a person watching for
"Font Added" and choosing to include an AI step is categorically
different from AI watching the library on its own. `ai.sendPrompt`
runs synchronously inside the workflow's own job thread (like
`job.launch(wait=True)` already does), reusing `send_message()` end to
end rather than a second code path - see
`core/automation/actions.py`'s docstring on `_ai_send_prompt`.

## Why every provider call is a job

An LLM call can take anywhere from under a second to well over a
minute. Stage 2's founding rule - the RPC dispatch loop must never
block on one request - applies here exactly as it did to Stage 8's
workflow runs: `conversation.sendMessage` queues a job
(`ai.sendMessage`) and returns a job id immediately; the actual HTTP
call happens in `core/ai/engine.py`'s `send_message_job`, on a job
worker thread. This is also what makes Job Monitor a genuine, useful
place to watch a slow provider respond, for free, without AI-specific
UI for it.

## Two things worth naming precisely, since they're easy to get subtly wrong

**A blocked request is not a failed request, and both are not silence.**
`send_message()` has three real outcomes - success, error (the network
call happened and the provider or the connection failed), and blocked
(a limit refused the call before it ever reached the network) - and
each one leaves both a `ai_usage_log` row *and* a visible message in
the conversation, with the specific reason as that message's `error`
field. The alternative (a toast that appears once and vanishes) is
exactly the kind of thing Part 10's "the reason is shown clearly"
requirement is guarding against, and toasts don't survive being looked
at five minutes later.

**Updating a provider profile must never require re-sending the API
key, and must still allow deliberately clearing it.** `provider.update`
distinguishes "the `apiKey` field is absent from this call" (leave the
stored key alone) from "`apiKey` is present but empty" (delete it) by
checking `"apiKey" in params`, not by treating a falsy value as
"nothing to do." Getting this backwards either forces a person to
retype a secret every time they change the temperature, or makes a
key impossible to deliberately remove - both are real usability bugs
that particular field naming avoids entirely.

## What's real vs. deferred this stage

**Real, tested end to end** (including over the real subprocess
stdin/stdout protocol): both provider adapters against a genuine local
HTTP server exercising success, 401, 429, and malformed-response
paths; the OS-keychain-or-encrypted-file credential store, with the
encrypted-file path's actual behavior confirmed rather than assumed;
the context builder for all seven entity types; every usage limit
(per-request tokens, hourly/daily requests, daily/monthly spend); cost
estimation from user-supplied rates and its absence when none are
set; prompt variable extraction and rendering, including that a
missing variable stays visibly unfilled rather than disappearing;
the full `send_message` engine across success, error, and blocked
paths, each leaving a real record; provider/conversation/prompt CRUD
over RPC, including that an API key is never once present in a
response; and the `ai.sendPrompt` automation action, proven with a
real workflow run against a real local server.

**Explicitly deferred, not faked:**
- Google/Gemini adapter (the registry supports adding it; not built).
- Token-by-token streaming.
- Attachments (the size-limit field exists; no code path uses it yet).
- A built-in model pricing table (cost fields are user-supplied,
  deliberately, so nothing here can silently go stale and mislead).
- Process isolation for AI-related plugin actions, beyond what Stage
  8's Plugin SDK already provides.
- An AI feature that reacts to library events on its own - ruled out
  by Part 10 itself, not a scope cut.

## What's verified here vs. what needs your machine

**Verified in this environment:** all 230 Python tests pass (184
carried over from Stages 1-8 unchanged, plus 45 new in `test_ai.py`
and one new integration test in `test_automation.py` for
`ai.sendPrompt`). A real-subprocess smoke test drove the actual
`core/main.py` process over its real protocol: created a provider
profile (confirming the API key is genuinely never echoed back over
the wire), started a conversation, sent a message that queued and
executed through the real job dispatch loop against a local mock
provider, and confirmed the reply and the usage summary both reflect
what actually happened. Frontend `tsc --noEmit` and `npm run build`
both clean.

**Still not verified:** the Rust side, unchanged this stage, same
status as every stage before it. Also unverified here specifically:
the OS-keychain code path itself - this sandbox has no Secret Service
daemon, so only the encrypted-file fallback has actually run; the
keychain branch is straightforward `keyring` API usage but hasn't
executed for real anywhere in this environment.

## What Stage 10 inherits

- A working, tested example of "bring your own X with a pluggable
  adapter layer" (the provider registry) that Polish's own goals
  (Part 17/19 mention broader import/export and integrations) can
  follow rather than invent a different pattern for.
- A credential-storage primitive (`core/security/credentials.py`) that
  is not AI-specific - anything Stage 10 needs to keep secret can use
  the same store, the same OS-keychain-with-fallback design, and the
  same guarantee that nothing sensitive reaches the sqlite database.
- Every workspace except two placeholders (Search Playground,
  Performance Profiler) is now real - Stage 10 is genuinely "polish
  what exists" rather than "build most of it," matching what Part 19's
  own plan describes for the final stage.

# Stage 10 - Polish

Objectives from the plan: **Accessibility, Performance optimization,
Recovery testing, Documentation, UI refinement, Cross-platform
testing** - milestone "Release Candidate." This pass covers Performance
optimization and Recovery testing fully, Cross-platform testing and
Documentation partially, and does not yet touch Accessibility or a
general UI refinement pass - those remain open for whoever picks this
back up.

## A naming correction, first

The project's name is **Tyleax**. The older internal name **TYLY** had
propagated into `CORE_VERSION`'s stage label, every log message, the Tauri
window title, `productName`, and the bundle `identifier`; those were fixed
first. A later pass finished the rename everywhere else:

- **Prose, comments and UI strings:** every remaining "TYLY" is now
  "Tyleax".
- **Internal identifiers:** logger names (`tyleax.*`), thread-name
  prefixes, the drag-and-drop MIME types, the `TyleaxObject` type, the npm
  package name, and the Cargo package / library names (`tyleax` /
  `tyleax_lib`). The permission string stayed the bare `allow-core-call`
  - an app's own commands resolve with no crate-name prefix (see the Stage
  10 correction above) - so the crate rename did not change it.
- **Two stored identifiers that needed a migration, not just a rename**,
  because real installs already hold data under the old names:
  - the SQLite file `tyly.db` is now `tyleax.db`. At startup
    (`core/database/db.py::resolve_db_path`) an existing `tyly.db` (plus
    any `-journal`/`-wal`/`-shm` sidecars) is renamed in place; if any step
    fails it is rolled back and the old file keeps being used, so a failed
    migration can never leave a database split across two names.
  - the OS-keychain service that holds saved AI provider keys was
    `tyly-ai-provider` and is now `tyleax-ai-provider`
    (`core/security/credentials.py`). A key found only under the old
    service is copied to the new one on first read and the old entry is
    removed after the copy succeeds; deleting a key removes both.
- Not compiled: the Rust rename (`Cargo.toml`, `Cargo.lock`, `main.rs`) was
  made without a Rust toolchain, so it is unverified until a real
  `cargo check` / `tauri dev` run.

Historical passages elsewhere in this document that quote the old names
(for example the permission-prefix correction above) are deliberately left
as written.

## Disaster Recovery (`core/recovery/`, `components/recovery/`)

Time Machine (Stage 7) undoes one file operation; this is the
coarser-grained safety net Part 13 calls "Backup"/"Restore" - whole-
database backup, integrity verification (`PRAGMA integrity_check`,
handling both ways SQLite reports corruption: descriptive rows for
mild damage, a raised `DatabaseError` for severe damage), and a staged-
restore flow. Staging a restore can't be a database row - by the time
anything would read one, the database it'd be reading is the one about
to be replaced - so it's a JSON marker (`staged_restore.json`) next to
the database instead, applied in `main.py` *before* `Database(...)` is
constructed, always taking a safety backup of whatever's currently
there first. `RecoveryCenter.tsx` splits into a tab shell (matching
`Automation.tsx`'s existing pattern) over the extracted
`TimeMachinePanel` and the new `DisasterRecoveryPanel`. The
`database.backup` automation action (Stage 8) now registers its output
in the `backups` table via this module too, instead of writing an
untracked file to a path that Stage 10's own platformdirs switch would
otherwise have quietly made stale.

## Performance instrumentation (`core/performance/`)

A single `measure()` context manager, wrapping `search.run` and the
library scan job, recording to a new `performance_metrics` table
(schema v8) whether the wrapped block succeeds or raises - a slow
*failed* operation is exactly what a profiler should be able to show,
not silently drop. `PerformanceProfiler.tsx` is the first real consumer:
average scan/search time and a live memory reading as summary cards, a
manual snapshot button, and a recent-activity list.

## Search Playground (`SearchPlayground.tsx`)

Planned back in Part 19's Stage 5 objectives, built now alongside the
Profiler and Recovery Center rather than earlier, since all three are
required MVP workspaces per Part 18's checklist. Deliberately a
different angle from `Search.tsx`'s production query builder: a raw,
JSON-editable query (transparency over the query shape itself) with
every match explanation broken out and color-coded by which of Part
5's three layers it came from (metadata, manual tag, computed
measurement), plus an optional second panel to compare two queries
side by side.

## Cross-platform data directory (`resolve_data_dir()`)

Stage 1's repo-relative `data/` folder was always a development
convenience with a docstring TODO pointing at `platformdirs` for
later. Later is now: an installed build gets the real OS-standard
per-user app data directory instead of writing next to its own binary.
The `--data-dir=` override every test already passes explicitly is
untouched, so this changes real launch behavior without touching a
single existing test.

## The Stage 2 capabilities gap, actually closed

Every stage's "not verified" note mentioned the same open risk:
`capabilities/default.json` granted a permission, but nothing in the
repository ever *defined* it - Tauri has no way to resolve a
permission string with no backing definition, compile or not.
`src-tauri/permissions/core-call.toml` is that definition now, tied to
`commands::core_call`. First written with a guessed namespace prefix
(reasoned from how plugin permissions work, but this isn't a plugin);
a real `tauri dev` run supplied the actual error and corrected it -
an app's own command permission has no prefix at all, so
`capabilities/default.json` now grants the bare `allow-core-call`. See
"A real bug Stage 2 found in Stage 1" above for the full account,
including the exact error message.

## A second cross-platform finding: six stale hardcoded paths

The audit that led to the capabilities fix above also went looking for
Unix-specific assumptions more broadly - font-extension case handling
(already correct: `scanner.py` lowercases before comparing), `chmod`
usage (`credentials.py`'s fallback file permissions have no real
effect on Windows; documented in place rather than papered over, since
a proper fix needs Windows-native ACLs this environment can't test),
subprocess calls, line-ending handling. Those came back clean. This one
didn't: `timemachine.py`, `repair.py`, `organizer.py`, `fonts.py`,
`measurements.py`, and `jobs/handlers.py` each independently hardcoded
their own transactions or preview-cache directory via
`Path(__file__).resolve().parent...parent / "data"` - a guess at repo
layout that was always a little fragile, and one this stage's
platformdirs switch broke for real. Left alone, Time Machine's undo
history and Repair's transaction log would have silently pointed at
the *old* repo-relative path while `main.py`'s own `TransactionManager`
wrote to the *new* platformdirs one - no error, just Time Machine
quietly showing nothing. `engine/runtime_dirs.py` is the one shared fix
for all six; see its docstring for the full account. Caught by testing
`import core.main` and the full suite after the platformdirs change,
not by inspection - the kind of regression that's easy to miss reading
one file at a time and hard to miss once something exercises the
actual startup path.

## Accessibility (Part 19's "reviewed," not the full Part 11 settings vision)

Part 11 describes an eventual Settings-panel vision - high-contrast
mode, UI scale, reduced-motion toggle, custom shortcuts - that's a
larger, separate undertaking than "polish." The release checklist's
actual bar is narrower: *"Accessibility reviewed."* That review found
the foundations already solid (semantic `<nav>`/`<main>`/`<aside>`
landmarks, a global `:focus-visible` ring, and a `prefers-reduced-motion`
rule were all already in place from earlier stages) and one real,
repeated gap: icon-only buttons with no accessible name anywhere a
screen reader could find one. Fixed everywhere found - 13 buttons
across `ConversationsPanel`, `ProviderForm`, `PromptsPanel`,
`TopToolbar`, `Comparison`, `Journal`, and `Search`, plus the same gap
in this stage's own new components. Also added: `role="status"` /
`role="alert"` on every dynamic success/error message across the new
Recovery/Performance/Search-Playground panels (nothing in the app used
either before), proper `role="tablist"/"tab"/"tabpanel"` semantics
applied consistently to all three tab-shell workspaces (Automation, AI,
Recovery Center - previously just styled buttons, functional but
unannounced as tabs to a screen reader), and a keyboard-focus-visibility
fix on Comparison's remove-card button, which only became visible on
mouse hover before. Search Playground's layer coloring was designed
color-blind-safe from the start - every colored match explanation
carries a text label alongside it, never color alone.

## Documentation

`user-guide.md` (every workspace, written for someone who's never seen
the codebase) and `api-reference.md` (the RPC protocol, a full
namespace/method index across all 149 methods, and full detail on
`recovery.*`/`performance.*`) are both new this stage - the release
checklist's *"Documentation complete"* and *"Plugin API documented"*
lines had nothing behind them before. The plugin API specifically is
noted in `api-reference.md` as functionally covered by
`plugin.discover`'s docstring and the example plugin, but without a
dedicated plugin-author guide - flagged as still open rather than
quietly implied to be done.

**Verified in this environment:** all 264 Python tests pass (230
carried over from Stages 1-9 unchanged, plus 34 new in
`test_polish.py`, including a genuine byte-level SQLite corruption
test and a real Liberation-fonts library scan confirming a "scan"
metric actually lands in the database), confirmed stable across
multiple runs both before and after the `runtime_dirs` fix. A new
`tests/conftest.py` autouse fixture keeps every test's `runtime_dirs`
state isolated per test, so introducing that shared module didn't
require touching any pre-existing test. Frontend `tsc --noEmit` and
`npm run build` both clean after every round of changes this stage,
including the accessibility pass.

**Verified on a real machine, not just in this sandbox:** the user ran
the actual test suite on Windows (Python 3.11, pytest 8.3.4) -
194 passed, 70 skipped, 0 failed. The skips are all the same
"real system fonts not available" guard the tests already used in this
sandbox too, now just because Liberation fonts specifically aren't
installed on that machine - expected, not a gap. Also real: a `tauri
dev` run, which is what actually caught the wrong capabilities
namespace prefix (see above) - a genuine compile attempt succeeded at
finding that bug where this sandbox's reasoning-without-compiling
couldn't have. Full success of `tauri dev` after that fix hasn't been
confirmed back yet.

**Still not verified:** whether `tauri dev` now succeeds end to end
after the capabilities fix above - that needs a re-run, not more
reasoning. What's left of Stage 10's stated scope: a general UI
refinement pass beyond what the accessibility work touched incidentally
(this environment can't render the app to do a visual pass), and the
plugin-author guide noted above.

## A third real bug from the same real build: `python3`

The same Windows test run that found the capabilities prefix issue
surfaced a second one once that was fixed and `tauri dev` actually
launched the window: `bridge.rs` hardcoded `Command::new("python3")`.
Windows' official Python installer registers `python.exe` and usually
`py.exe` - not `python3.exe`. Fine on macOS/Linux, broken on Windows
even with Python correctly installed, which is exactly what happened -
the app compiled and ran, and the core engine still couldn't start.
`spawn_python_process()` now tries `python3`, `python`, then `py` in
order rather than assuming either platform's naming convention.

## Real branding, not a placeholder

The app icon was a generic placeholder before - including a genuinely
missing `icon.icns` (referenced in `tauri.conf.json`, never generated,
which would have surfaced as a build problem on macOS specifically).
Both fixed at once using the actual Tauri CLI's icon generator
(`tauri icon`) against a provided logo, which produces every platform's
icon format from one source rather than hand-rolling ICO/ICNS
generation. The sidebar's placeholder "T" badge is now that same logo,
switching between light/dark variants to match the app's own theme -
the one piece of this that needed application code, not just asset
generation, since Tauri's icon system covers the OS-level app icon but
not anything drawn inside the UI itself.

## System tray, close-to-tray, and start-minimized

Added directly from a feature request, not from Part 19's Stage 10
list - genuinely new scope, not something this stage's plan called for.
Settings had been stuck at Appearance-only since Stage 2 (the page
still said so, literally); this is its first real expansion, plus
`src-tauri/src/tray.rs` on the Rust side (tray icon and menu,
close-to-tray window handling) and the official `tauri-plugin-autostart`
for launch-at-login. See that module's own docstring for the full
design, especially why Rust needs its own small copy of two of the
three preferences (`close_to_tray`, `start_minimized`) pushed to it
from the frontend rather than reading Python's settings store
directly - the third, launch-at-login, is treated differently on
purpose: its source of truth is the OS's own registration, read live
through the plugin, not a separately stored value that could drift out
of sync with what's actually registered.

Same caveat as the capabilities and `python3` fixes above, stated
plainly rather than glossed over: written carefully, reasoned through
using real Tauri v2 conventions, but not compiled here - including one
specific guess (the `autostart:default` permission identifier) less
certain than the rest. Given how directly the previous two rounds of
"reasoned but unverified" led to a real, fixable error rather than a
silent failure, that trade seemed worth making again rather than
holding this back until it could be compiled somewhere first.

**Verified in this environment:** frontend `tsc --noEmit` and
`npm run build` both clean with the Settings expansion, the tray-prefs
wiring, and the new `@tauri-apps/plugin-autostart` dependency. All 264
Python tests still pass, unaffected by any of this (none of it touches
the core engine). **Not verified:** the Rust side, for the reason
stated above.







## Font Organizer - what was wrong, and what it does now

A real run of the Organizer on a real library went badly. Reproducing it on
scratch libraries found four independent problems, each now fixed and pinned
by a regression test (`core/tests/test_organizer_safety.py`,
`core/tests/test_language_folders.py`):

1. **It froze the whole app.** `organizer.apply` ran inside the RPC request,
   and the RPC loop handles one request at a time. woff2 conversion costs
   about 1.3 s per font (measured), so converting 2,000 fonts blocked
   *everything* for ~45 minutes with no progress and no way to stop.
   Applying a plan is now the background job `organizer.apply`
   (`core/jobs/handlers.py`): it reports progress per file, can be cancelled
   between files (what is already done stays done and is undoable from Time
   Machine), runs one-at-a-time under a lock, and the Organizer UI shows a
   progress bar with a Cancel button and picks the job back up if you leave
   the workspace and return. The synchronous RPC remains only for scripts
   and tests. A cancelled job now keeps its partial result (the job manager
   used to discard it).
2. **The Language folder was almost random.** The old rule took the first
   script (Persian, Arabic, Hebrew, … Latin last) with even one probe glyph
   present, so on a real set of 188 fonts only 5 landed under "Latin"; 106
   went to "Greek", 24 to "Hebrew", 17 to "Cyrillic", 10 (DejaVu Sans among
   them) to "Persian". The folder is now the script the font is *for*,
   from per-script character counts (`metadata.dominant_script_from_codepoints`,
   stored as `fonts.primary_script`, schema v14). Pan-script fonts (two or
   more extra scripts) are Latin; a single extra script wins only if it
   clearly rivals Latin (Arabic/Persian ≥ 0.75×, others ≥ 0.6×); Cyrillic and
   Greek win only when they clearly outweigh Latin. Tuned and checked on real
   fonts - Vazirmatn, Sahel, Samim, Shabnam, Lalezar, Noto Arabic/Hebrew/
   Devanagari/Thai, Roboto, Open Sans, Poppins, Mukta, Liberation, DejaVu,
   FreeSerif, Unifont, IPAGothic, GFS Baskerville - all classified as
   expected. Existing libraries are filled in on demand at the next plan
   (about 4 ms per font, once, then cached); no rescan needed.
3. **Unrelated files were treated as licenses.** Any file whose *name
   started with* "mit", "apache", "ofl", "gpl", … counted, so a personal
   "Apache Pro - notes.txt" was moved, renamed "<font> license.txt" and
   copied beside other fonts while the real OFL.txt was left behind. A
   license now has to be license-shaped from start to end (keyword plus
   only filler words / version numbers, and a text-like extension).
4. **Converted files landed in the wrong folder, and could be converted from
   the wrong file.** With a Format folder in the structure, `Font.woff2` was
   written into `…/ttf/`; it now goes to its own `…/woff2/`. After a
   *skipped* move, conversions still ran from the planned destination - i.e.
   converted whatever unrelated file sat there; they now run only from files
   that actually moved.

Front-end: the "Done" summary was cleared the instant it was set (the
rescan wiped it), so nothing ever told you what happened; editing options
after previewing left the old plan on screen and applied the old plan;
errors showed only the generic headline, and non-core errors showed nothing.
All fixed.

Open design questions (deliberately not changed): the structure is
`Language › Category › Weight › Format` with **no Family level**, so a large
library puts thousands of files in one folder and splits a family across
weight folders; a license file in a folder of many unrelated fonts is copied
next to every one of them; a duplicates folder located *inside* the library
gets re-scanned as part of it.

## Font Manager - review findings (pass 28)

`FontManager.tsx` (the biggest, most-used screen) was read end to end and
exercised with real-component tests. Fixed:

- **Only the first library was ever shown.** The view was pinned to the
  first library with no way to change it, and importing a new folder
  silently switched to it, so other libraries' fonts "disappeared". It now
  shows **All libraries** by default, with a library picker when there is
  more than one (importing keeps your current view). The chart panel's
  "Measure all fonts" job accepts no `libraryId` to mean every library.
- **A failed or cancelled scan left "Scanning…" stuck** (the button stays
  disabled until the app restarts); only `job.completed` ended it.
- **Wasted searches:** two searches on every mount (all libraries, then
  re-pinned to the first) and one per keystroke. Now one on mount, and the
  list follows the text ~250 ms after you stop typing.
- **Silent failures:** a font that fails to activate did nothing visible;
  a failed search showed "No fonts found" (now an error with *Try again*);
  the "Add to…" menu's loads could fail silently.
- **Creating a library** reported failure (and re-opened the dialog) when
  only the follow-up scan couldn't start, which would create it twice on
  retry.
- **Brand roles (backend):** a font could hold two roles in one brand
  system at once (Primary → Secondary left both) and the menu then showed
  the old one; roles are now exclusive per font, and an unknown role name
  is refused instead of silently clearing every role.

**Front-end tests now exist.** `npm test` runs vitest + jsdom component
tests (`src/workspaces/FontManager.test.tsx`, `Organizer.test.tsx`) that
mount the real components with the core mocked. Every test fails against
the original components (measured on the original: 2 searches on mount, 6
searches for 6 keystrokes). Dev dependencies only; the app build and the
Tauri dev server are unaffected.

## Font Organizer - a library you can browse by hand (pass 29)

Goal: after organizing, anyone can find a font quickly **without Tyleax**, and
**nothing is ever deleted**.

**Layout** (all levels are options; these are the defaults):

    <library>/<Language>/<Category>/[<A-Z>/]<Family>/[<Weight>/][<Format>/]<file>
    e.g.  Latin/Sans Serif/R/Roboto/Roboto-Bold.ttf

- **Language and category are decided once per *family***, from its regular
  member, so a family's files always stay together. Weight and Format
  folders ("700 Bold", "TTF") are opt-in extras *inside* the family folder.
- **A-Z index:** `auto` (default) adds letter folders only inside a
  language/category that holds more than 40 families, so no folder listing is
  ever long; `always` / `never` are available.
- Folder names are legal on Windows, macOS and Linux but stay readable
  ("Mr. Dafoe", Persian names survive); category folders are "Sans Serif",
  "Serif", "Monospace", "Script", "Handwriting", "Display", "Symbols".

**Nothing is deleted.** Anything that doesn't belong in the library is moved
to a **review folder the person chooses** (it must be outside the library, so
it isn't re-scanned): `Duplicates/` (the copy already in the right place is
kept, otherwise the shallowest path - deterministic), `Similar files/`
(optional), `Name conflicts/` (a different file already has that name in the
destination - this used to be skipped silently), and `Unreadable/` (corrupt,
truncated or empty font files, keeping their original folder structure; a
good font that simply isn't scanned yet is only *counted*, never moved). Each
run appends to `REVIEW_MANIFEST.csv` (when, why, original location, new
location, kept copy; UTF-8 with BOM so Excel reads Persian names) and writes a
README. Without a review folder those files stay where they are and the plan
says exactly how many are waiting for one. The only thing ever removed is a
folder left completely empty. Licenses move into the family folder **once**,
only when everything beside them is one family; otherwise they stay and are
listed (they used to be copied beside every font).

**Classification fixed** (`core/fonts/category.py`; each rule has a test):
OS/2 `sFamilyClass` was read by its low byte (the subclass); PANOSE styles 14-15
(flared / rounded *sans*) counted as serif; "serif" was the catch-all, so
Roboto, Poppins, Open Sans, Carlito, FreeSans and Helvetica clones landed in
Serif and emoji fonts in Monospace. Order now: symbols → name keywords
(camelCase split) → font tables → **glyph shape** (stem width vs. foot width of
"H"; measured sans = 1.00×, serif = 2.6-3.1× on every real font tested; Greek
and Cyrillic fonts use their own capital) → "sans". A family's category is
cached (`families.category`, schema v15) and the slow analysis runs as the job
`organizer.prepare` (~19 ms per family, once) so previews are instant.

**Verified end to end** on 221 real fonts in deliberately messy folders plus
planted duplicates, a corrupt file and an empty file: 221 files before, 221
after (library + review), no content lost, database paths all valid, and a
second run proposes nothing.

## Curate by hand - the screen (pass 31)

The front-end for the manual-curation backend (pass 30). `frontend/src/workspaces/Curate.tsx` is "FontFlow Studio inside Tyleax":
one family at a time, a live preview, and every decision saved the moment it is made. It is a tab of the Organizer
(**Organize | Curate by hand**), not a separate workspace, because deciding and applying are one workflow.

**How it works**
- **Queue.** `curation.list` is read once per (library, filter, search) and then kept *static*: deciding a family does not
  make it vanish from under the cursor. "Next" means the next family still waiting that has not been dealt with this
  session (`findNext`), wrapping round to the start; skipped / "not sure" families are *not* nagged about again, but the
  "all done" screen offers "Go through the N left". In the *decided* / *everything* views "next" is simply the next row.
- **Keys.** Category key → tier key (stage B). **Enter** in stage A takes the engine's suggestion (→ stage B); **Enter** in
  stage B files the category with *no* tier; **Esc** goes back; **Space** skips (writes nothing); **/** marks "not sure";
  **← →** move without deciding; **Ctrl+Z / Ctrl+Y** undo / redo; **W / L / P** weights / logo / Persian preview;
  **[ ]** slow down / speed up the cycling; **↑ ↓** step through styles. Shortcuts are ignored while typing in a text box,
  while the categories editor is open, and while another tab is showing (`active=false`).
- **Saving is optimistic and strictly ordered.** A key press updates the screen and moves on at once; the `curation.set`
  calls run one after another in a promise chain so quick presses never overtake each other. If the core refuses one, the
  screen reports it, rolls that family back, takes you back to it, and drops it from the undo stack - a decision is never
  shown as saved when it is not. Undo/redo are a stack of `{familyId, before, after}`; undo is `curation.set` with `before`.
- **Preview.** Each style is drawn from the font file's own bytes (`useFontFace`). Normal mode cycles through the styles
  (FontFlow's own 1000 ms default, 200 ms-3 s). Weight test = heaviest style as headline, regular as body, lightest as
  small UI text, Persian paragraph RTL; logo test = editable text (FontFlow default "PARSEGAN" / "پارسگان"); Persian stress.
  Sample texts are FontFlow's `config.yaml` ones.
- **Categories & tiers editor** → `curation.setTaxonomy`; the core's own refusal text (e.g. removing a category that
  families are filed under) is shown as-is and the editor stays open. "Reset" is a two-step button.
- **Organizer side:** a select *"Families you haven't decided by hand: organize automatically (hybrid) / leave where they
  are (pure manual)"* sends `options.mode`; the plan review shows `plan.curation` ("12 families placed by your decisions,
  30 left in place."). "Review & apply my decisions →" in Curate returns to Organize with *pure manual* preselected and
  discards any old plan (changing the mode always does).

**Decisions made while building it**
- **One library picker**, in the Organizer header, shared by both tabs (the spec had a second one inside Curate).
- **Curate mounts lazily** (first visit) and then stays mounted. Mounting it eagerly while hidden made every Organizer
  open query the library and classify a family (and write `primary_script` / category to the DB) for a tab nobody opened.
- Palette / tier buttons swallow `mousedown` so keyboard focus never sits on a button - otherwise **Space** (skip) would
  also "click" the button last pressed with the mouse.
- `describeError` moved to `frontend/src/core/describeError.ts` (Organizer and Curate share it).

**Not built (deliberately, listed in the handbook):** "apply as I go" (decisions only move files when applied, in the
Organize tab), batch-assigning several families, FontFlow's side-by-side comparison panel.

**Verification:** 32 component tests (`Curate.test.tsx`) + 8 Organizer tests; 9 + 5 deliberate breakages of the component
were each caught by the test written for them. **Not verified:** never run in a real Tauri window - real font rendering,
layout/scrolling, and keyboard focus behaviour in the real WebView are untested (jsdom has none of them).

## Front-end review, pass 32

Eleven screens were read end to end, mounted as the REAL component in vitest with `../core/client` mocked, and every suspected problem was turned into a test that
failed on the original code before it was fixed (then each fix was broken on purpose to prove its test notices). Test files: `Dashboard`, `Comparison`, `Moodboards`,
`AI`, `Templates`, `Collections`, `BrandSystems`, `Automation`, `KnowledgeBase`, `components/fonts/ChartSearch`, `components/layout/UnhandledErrorBanner` (`*.test.tsx`).

**The shape of the app that drives most of the bugs:** `App.tsx` mounts every workspace once and hides inactive ones with CSS (so filters, pagination and plans survive a
switch). Consequences, all handled now: (1) nothing remounts, so a screen must be told when it becomes active again - `core/useOnActivate.ts`, used by Templates, Comparison,
Collections and KnowledgeBase; (2) anything on `window` (Curate's shortcuts, FontManager's) must stand down when its workspace is not active - `active` prop;
(3) a mount-time query runs at app launch for every screen, so it must be small - KnowledgeBase now takes a first page of 200 fonts plus a search box instead of the whole library.

**Conventions used by the reviewed screens (copy them):**
- Failures: `describeError(err)` (core/describeError.ts) shows the core's *reason*, not just its headline; the banner sits where it is visible even when nothing is open.
- Stale answers: a ref holds the id/request number of what is on screen; an answer for anything else is dropped. Switching clears the old data first, so the previous item is never
  shown under the new name while loading or after a failed load.
- Typing/sliders: update the screen at once, write once ~0.4 s after the last change (`SAVE_DELAY_MS`), bind pending edits to the item they were made in, flush before
  switching item / exporting / leaving the screen / changing mode. A refused save reports the reason and reloads what is really saved.
- Omitted vs null: the core treats a MISSING field as "leave as it was"; to clear something, send `null` explicitly (provider limits; pinned by `test_provider_update_limits_missing_means_keep_and_null_means_clear`).
- Destructive actions ask first (`window.confirm`); deleting the open item clears the screen. Names are asked for in the page, not with `window.prompt`.
- `UnhandledErrorBanner` (mounted in `App`) is the net under all of this: any unhandled rejection becomes a visible, dismissible, de-duplicated message.

**Not covered:** `Journal`, `RecoveryCenter` (+ DisasterRecovery / TimeMachine), `PerformanceProfiler`, `Settings`, `JobsPanel` (next task in the handbook); and nothing has been run in a real window.
Dead code, confirmed unimported: `workspaces/Search.tsx`, `SearchPlayground.tsx`, `WorkspaceStub.tsx` - **deleted in pass 34** (`documentation/architecture.md` sections about them are historical).

## Front-end review, pass 33 (round 2, shared hooks, progress throttle)

Journal, RecoveryCenter (Time Machine, Disaster Recovery), PerformanceProfiler, Settings, JobsPanel, ConditionEditor and the hooks `useFontFace`, `useSettings`, `useJobs` were reviewed the same way (read → real component
with `../core/client` mocked → red against the original → fix → mutation-check). Conventions added to those of pass 32:

- **Editors that autosave** (Journal): the editor owns the text; saves go through one ordered promise chain; "changed?" is compared with what was last SAVED (a ref map), never with a list that may be stale; text typed
  while a save is in flight is written afterwards; every way of leaving an entry (switch, create, delete, leave screen) flushes it first, and deleting discards that entry's pending text.
- **Inputs that coerce** (ConditionEditor): keep the user's raw text in the box and re-sync it only when the stored value stops meaning that text (`parse(text) !== value`); never key uncontrolled inputs by array index.
- **Lists the core evaluates**: send the shape the core expects (`in` needs a list), and pin that expectation with a Python test.
- **Failure vs empty**: a failed load must never render the "empty" state or nothing at all - show the error with *Try again* (Disaster Recovery, Time Machine, PerformanceProfiler).
- **Hooks**: `useFontFace` never caches a failure and bounds memory (LRU, `MAX_LOADED_FACES`); `useSettings` retries a failed launch-time load and treats `loaded` as "settled"; `useJobs` coalesces `job.progress` refreshes.
- **Core**: `ProgressReporter` throttles `job.progress` (0.2 s; first and final report always delivered). Handlers may call `report_progress` per item.

Not covered: `BasketPanel`, `ActivityFeed`, `ThemeSection`, `useCoreConnection`, `ProjectPicker` (indirect only), `windowPrefs`; the three dead modules; and nothing has run in a real window.

**Pass 33, last pieces.** `useSettings` returns `{settings, set, loaded, fromCore}`: `loaded` = settled (may be true after giving up, so startup effects can proceed with defaults); `fromCore` = the settings were really read.
Anything persisting its own data in the settings table (BasketProvider) must key on `fromCore`, or a failed load would be written back over saved data. `useCoreConnection` stays "connecting" with quick retries until the core first answers.
`BasketPanel` rows report what each click did; `ActivityFeed` distinguishes "nothing happened" from "could not load". Reviewed and left alone: `ThemeSection` (already handles import errors, confirms delete), `windowPrefs` (thin Tauri wrappers).
