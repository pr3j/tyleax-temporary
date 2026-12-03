# Tyleax Core API Reference

Developer documentation for the RPC bridge between the frontend and the
Python core engine - one of the four things Part 19's Documentation
Strategy says no feature is finished without (user docs, developer docs,
API docs, architecture notes). This is the API-docs piece; architecture
notes live in `architecture.md`.

## The protocol

Every core method is invoked the same way, from the frontend's
`core/client.ts`, through Tauri's one generic `core_call` command
(`src-tauri/src/commands.rs`), to the Python `RpcServer` in
`engine/rpc_server.py`:

```ts
const result = await callCore("recovery.createBackup", { notes: "before a big cleanup" });
```

- **method** - `"<namespace>.<action>"`, e.g. `"recovery.createBackup"`.
  The namespace is which area owns it (recovery, search, ai, ...); Python
  resolves it via a single flat dict, `ALL_METHODS`
  (`engine/methods/__init__.py`), built by merging each namespace
  module's own `METHODS` dict.
- **params** - a plain JSON object, method-specific. Optional if the
  method takes none.
- **result** - whatever that method returns, always JSON-serializable.
  There's no separate success/failure envelope - a call either resolves
  with its result or rejects.

Every handler function has the same Python signature regardless of
namespace: `def method_name(db: Database, params: dict) -> dict`. `db`
is the one open `Database` connection for this run, injected by
`RpcServer` itself - no handler ever constructs its own. Some
namespaces (jobs, ai, recovery) need a second thing `(db, params)`
doesn't carry - a `JobManager`, a `data_dir` - and get it via a
`set_X()` call made once from `main.py` at startup, the same pattern
`engine/runtime_dirs.py` now centralizes for several older namespaces
too (see that module's docstring for exactly why that consolidation
happened in Stage 10).

### Errors

Handlers raise; they don't return an error shape. `engine/errors.py`
defines the vocabulary:

- **`InvalidParamsError(method, detail)`** - the caller sent something
  invalid (a missing required field, an unknown enum value).
- **`NotFoundError(kind, id)`** - a referenced id doesn't exist
  (`"Backup", backup_id` → *"Backup not found: `<id>`"*).
- **`CoreError(message, reason=, suggestion=, retryable=)`** - anything
  else, always with a plain-language `message` a UI can show directly,
  `reason` for detail, `suggestion` for what the user can do about it,
  and whether retrying makes sense.

`RpcServer` catches all three at the boundary and serializes them
consistently; a raw, unexpected exception is still caught too, but
reaches the frontend as a generic failure rather than one of the above.

### Events

Some methods also call `events.emit(db, "some.eventName", {...})`
(`engine/events.py`), writing a row to the `event_log` table that
Automation triggers, Journal's font-linked activity, and a few other
places read from independently of the RPC call that caused them. Not
every method emits one - only things another part of the app might
plausibly want to react to (`recovery.backupCreated`,
`library.scanCompleted`, and so on).

## Namespace index

149 methods across 35 namespaces, as of Stage 10. Where a namespace
mostly follows the obvious `create` / `get` / `list` / `update` /
`delete` shape, that's noted once rather than restated per method -
full parameter details for any method live in its source file's own
docstrings and are usually self-explanatory from the name and a glance
at the handler body.

| Namespace | Methods | Source | What it covers |
|---|---|---|---|
| `ai` | 3 | `engine/methods/ai.py` | Context Builder sources, provider type metadata, usage/cost summaries |
| `automation` | 2 | `engine/methods/automation.py` | Metadata: available trigger and action types for the Workflow Builder |
| `brandsystem` | 6 | `engine/methods/brandsystems.py` | Standard CRUD + `exportTokens` (Part 7's Design Tokens export) |
| `classification` | 5 | `engine/methods/classification.py` | Part 5 Layer 2 - manual tags and categories |
| `collection` | 6 | `engine/methods/collections.py` | Standard CRUD + font membership |
| `comparison` | 8 | `engine/methods/comparisons.py` | Comparison Studio: CRUD, font membership, per-font style overrides |
| `conversation` | 11 | `engine/methods/ai.py` | AI conversation CRUD, sending a message, JSON/Markdown export+import, linking a conversation to a font/project |
| `duplicate` | 1 | `engine/methods/duplicates.py` | `find` - read-only duplicate-font report |
| `events` | 1 | `engine/methods/*` (events.py core module) | `recent` - tail of the event log |
| `font` | 5 | `engine/methods/fonts.py` | `list`/`get`, `getPreview`, `getFontFace` (live `@font-face` data URI), `convert` |
| `fontdna` | 2 | `engine/methods/fontdna.py` | A font's characterized "DNA" traits; `setManualTraits` for corrections |
| `graph` | 1 | `engine/methods/relationships.py` | `getRelated` - the relationship graph for one font |
| `jobs` | 7 | `engine/methods/jobs.py` | Background job control: list/get/start/cancel/pause/resume/retry |
| `journal` | 9 | `engine/methods/journal.py` | Typography Journal CRUD + linking entries to fonts in both directions |
| `knowledge` | 1 | `engine/methods/knowledge.py` | `getFontProfile` - Stage 7's cross-source aggregation for one font |
| `library` | 3 | `engine/methods/library.py` | Library CRUD (scanning itself is a job - see `jobs.start`) |
| `measurement` | 2 | `engine/methods/measurements.py` | Part 5 Layer 3 - computed measurements, `compute`/`get` |
| `moodboard` | 7 | `engine/methods/moodboards.py` | Board CRUD, item CRUD, drag-position updates |
| `organizer` | 3 | `engine/methods/organizer.py` | Analyze a library, plan a by-family reorganization, apply the plan |
| `performance` | 3 | `engine/methods/performance.py` | **Stage 10** - see below |
| `plugin` | 5 | `engine/methods/plugins.py` | Stage 8 Plugin SDK: discover/list/enable/set permissions/manually run an action |
| `project` | 4 | `engine/methods/projects.py` | Project CRUD + status updates |
| `prompt` | 5 | `engine/methods/ai.py` | Prompt Library CRUD + `render` (fill a template's variables) |
| `provider` | 6 | `engine/methods/ai.py` | AI provider CRUD + `testConnection` (a real, minimal live call) |
| `recovery` | 8 | `engine/methods/recovery.py` | **Stage 10** - see below |
| `relationship` | 3 | `engine/methods/relationships.py` | Manually create/delete a font relationship; list for one font |
| `repair` | 2 | `engine/methods/repair.py` | `diagnose` (read-only) / `apply` (transaction-logged, undoable via Time Machine) |
| `schedule` | 4 | `engine/methods/automation.py` | Workflow schedule CRUD + enable/disable |
| `search` | 4 | `engine/methods/search.py` | `run` (now performance-instrumented - Stage 10), saved-search CRUD |
| `settings` | 3 | `engine/methods/settings.py` | A simple local key/value store - `get`/`getAll`/`set` |
| `similarity` | 1 | `engine/methods/similarity.py` | `findSimilar` - ranked similar-font search |
| `system` | 2 | `engine/methods/system.py` | `ping`, `getInfo` (version, uptime, memory) |
| `template` | 4 | `engine/methods/templates.py` | Comparison template CRUD + `applyComparison` |
| `timemachine` | 2 | `engine/methods/timemachine.py` | Stage 7 undo: `listHistory` / `undo` |
| `workflow` | 10 | `engine/methods/automation.py` | Workflow CRUD, `run`, run history, per-step trace, JSON import/export |

## Stage 10 in detail

### `recovery.*` - Disaster Recovery

Business logic lives in `core/recovery/`, not in this methods file
directly - see that module's own docstring for the full design
rationale (especially why staged restore is a JSON marker file, not a
database row).

| Method | Params | Returns | Notes |
|---|---|---|---|
| `recovery.checkIntegrity` | *(none)* | `{ ok: bool, issues: string[] }` | Runs `PRAGMA integrity_check` against the live database |
| `recovery.createBackup` | `{ notes?: string }` | `{ backup: Backup }` | Emits `recovery.backupCreated` |
| `recovery.listBackups` | *(none)* | `{ backups: Backup[] }` | Newest first; each row includes `fileExists` in case a backup file was moved or deleted externally |
| `recovery.deleteBackup` | `{ id: string }` | `{ id: string }` | Removes both the DB row and the file |
| `recovery.verifyBackup` | `{ id: string }` | `{ ok: bool, issues: string[] }` | Same integrity check, against one specific backup file rather than the live database |
| `recovery.stageRestore` | `{ id: string }` | `{ staged: true, backupId, backupPath }` | Re-verifies the backup before staging; rejects a corrupted one |
| `recovery.getStagedRestore` | *(none)* | `{ staged: StagedRestore \| null }` | |
| `recovery.cancelStagedRestore` | *(none)* | `{ cancelled: bool }` | |

`Backup` shape: `{ id, filePath, sizeBytes, checksum, appVersion, dbSchemaVersion, source, notes, createdAt, fileExists }`.
`source` is `"manual" | "automation" | "safety"` - `"safety"` backups are
written automatically by `apply_staged_restore()` right before it
overwrites the live database, never created directly through the API.

### `performance.*` - Performance Profiler

Business logic lives in `core/performance/` - a `measure()` context
manager anything slow wraps itself in (currently `search.run` and the
library scan job), plus `snapshot_memory()` for on-demand readings.
Every measurement lands in the `performance_metrics` table regardless
of whether the wrapped operation succeeded or raised.

| Method | Params | Returns | Notes |
|---|---|---|---|
| `performance.getSummary` | *(none)* | `{ avgScanMs, avgSearchMs, currentMemoryMb }` | Averages are `null` until at least one measurement of that category exists |
| `performance.getHistory` | `{ limit?: number, category?: "scan" \| "search" \| "memory" }` | `{ history: Metric[] }` | Newest first |
| `performance.captureSnapshot` | `{ label?: string }` | `{ id, memoryMb }` | The Profiler's manual "Capture Snapshot" button |

`Metric` shape: `{ id, category, label, durationMs, memoryMb, meta, createdAt }`.
`meta` is small and JSON-serializable (e.g. `{ "resultCount": 12 }`,
`{ "filesFound": 40, "indexed": 38 }`) - never a full result payload.

## Plugin API

Stage 8's Plugin SDK (`core/automation/plugins.py`, exposed via the
`plugin.*` namespace above) is functionally documented through its own
code - `plugin.discover`'s docstring and the example plugin at
`plugins/pangram-notes/` together cover the manifest schema and the
action-handler contract a plugin author needs. A dedicated
plugin-author-facing guide (separate from this internal API reference,
written for someone who's never read this codebase) does not exist yet
- flagged here rather than quietly left off this document, since the
release checklist calls it out specifically ("Plugin API documented")
as distinct from general API documentation.
