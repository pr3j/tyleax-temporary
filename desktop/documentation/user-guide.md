# Tyleax User Guide

Tyleax is a local-first typography workspace: a font library manager,
search engine, and set of design tools that run entirely on your own
machine. Nothing here requires an account or a network connection,
except the AI workspace, which only ever talks to a provider you've
explicitly added.

This guide covers what each workspace does and how to use it. It's
organized in the same order the sidebar is.

## Getting started

Add a **Library** first - a folder on disk containing font files.
Tyleax scans it, extracts metadata directly from each font file
(family, style, weight, variable-axis ranges, and so on), and indexes
everything into a local database. A scan is a background job, visible
in **Automation → Jobs**, so you can keep working while a large library
finishes indexing.

## Font Manager

Browse every font Tyleax knows about. Filter by library, family, or
style; open a font to see its full extracted metadata and a live
preview rendered directly from the font file.

## Search & Search Playground

**Search** is the everyday tool: type what you're looking for, filter
by weight range, italic/variable status, tags, or measurements, and
save searches you use often. Every result comes with a plain-language
explanation of *why* it matched.

**Search Playground** (new in Stage 10) is the same search engine from
a different angle - for when you want to see the query itself, not
just a form. Edit the raw JSON query directly, run it, and see every
match's explanation broken out and color-coded by which of the three
layers it came from:

- **metadata** - read straight from the font file
- **manual tag** - something you (or a plugin) tagged by hand
- **computed** - measured automatically (contrast, x-height ratio, and
  so on)

Turn on **Compare two queries** to run two different queries side by
side - useful for understanding exactly what changes when you add or
remove a filter.

## Comparison Studio

Set fonts side by side at matched sizes to compare shape, rhythm, and
texture directly, rather than from metadata alone. Save a comparison as
a reusable **template** to quickly re-apply the same layout to a new
set of fonts later.

## Collections, Projects, Moodboards, Brand Systems

Four ways of organizing fonts around real work rather than around the
library they came from:

- **Collections** - simple, flat groupings ("Client X's fonts").
- **Projects** - track status (active/archived/etc.) alongside a
  font set.
- **Moodboards** - a freeform visual board for fonts, images, and notes.
- **Brand Systems** - a font set plus a color palette, exportable as
  design tokens (CSS custom properties) for use outside Tyleax.

## Typography Journal

A running log of notes, findings, and decisions, optionally linked to
specific fonts. Stage 7's **Knowledge Base** (see below) pulls Journal
entries into a font's aggregated profile automatically whenever they're
linked.

## Knowledge Base

For any font, a single aggregated view pulling together everything
Tyleax knows about it from every other workspace: manual tags,
computed measurements, relationships to other fonts, and linked Journal
entries. Read-only - it's a lens over data that lives elsewhere, not a
separate store of its own.

## Automation

Three tabs:

- **Workflows** - build a trigger → condition → action pipeline (e.g.
  "when a font is added to Library X, tag it and add it to Collection
  Y"). Export/import a workflow as JSON to share it or move it between
  machines.
- **Jobs** - every background operation (a scan, a scheduled backup, a
  workflow run) and its live progress, with pause/resume/retry/cancel.
- **Plugins** - Stage 8's Plugin SDK. Discover, enable, and set
  granted permissions for third-party plugins; `plugins/pangram-notes/`
  is a working example plugin to read if you're writing your own.

## AI

Entirely opt-in - nothing in this workspace runs unless you add a
provider yourself, and nothing is sent anywhere without you explicitly
building context and sending a message. Four tabs: **Conversations**
(with a Context Builder to attach specific fonts/projects/searches to a
message), **Providers** (bring your own API key - OpenAI-compatible or
Anthropic), **Prompts** (a reusable prompt library with fill-in
variables), and **Cost** (usage and spend tracking per provider).

## Recovery Center

Two tabs, covering two different kinds of "undo":

- **Time Machine** (Stage 7) - undoes a single file operation. Every
  move the Organizer or Repair tools perform is logged first, so you
  can always put a file back exactly where it was.
- **Disaster Recovery** (new in Stage 10) - whole-database backup and
  restore, separate from per-file undo:
  - **Create Backup** any time, or add a *Database Backup* action to an
    Automation workflow to take them on a schedule.
  - **Run check** verifies the live database's integrity on demand.
  - **Restore** a backup by staging it - it doesn't happen
    immediately. The restore is applied automatically the *next* time
    Tyleax starts, and a safety copy of whatever's currently there is
    always taken first, so staging a restore is itself undoable right
    up until you actually restart. A staged restore can be cancelled
    at any time before that restart.
  - A **file missing** badge appears if a backup's file has been moved
    or deleted outside Tyleax since it was created.

## Performance Profiler

New in Stage 10. Three live numbers - average scan time, average
search time, current memory usage - backed by real measurements from
every scan and search Tyleax has actually run, not estimates. **Capture
Snapshot** takes an on-demand memory reading. The activity list below
shows recent measurements with their duration and any relevant context
(how many files a scan found and indexed, how many results a search
returned).

## Settings

Local key/value app preferences (theme, and whatever else individual
workspaces choose to store there).

---

## Accessibility

Every workspace is operable without a mouse: all interactive controls
are real, focusable, keyboard-activatable elements, focus is always
visible (a ring appears on keyboard focus specifically, not on every
click), and animations respect your system's reduced-motion setting
automatically. Icon-only buttons throughout the app carry a screen
reader label even where no visible text caption is shown. Search
Playground's layer coloring is never the only signal - each match
explanation also carries a text label (`metadata` / `manual tag` /
`computed`) alongside its color, so the distinction doesn't depend on
being able to see the color at all.

## Backing up before you experiment

If you're about to try something you're not sure about - a large
Organizer reorganization, an Automation workflow you haven't tested,
importing an unfamiliar plugin - **Recovery Center → Disaster
Recovery → Create Backup** first. It takes a few seconds and gives you
an exact point to restore to regardless of what Time Machine's
per-file undo does or doesn't cover.
