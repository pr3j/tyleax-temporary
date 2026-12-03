# Tyleax - a local-first typography workspace

Tyleax organizes, searches, compares, and documents type libraries - fully
offline, with nothing required to leave your machine. This repository is
**Stage 9 of 10** on the project's own development plan: AI, built on
Stages 1-8's foundation, framework, database, font engine, search
engine, design workspaces, knowledge layer, and automation engine.

Only Stage 10 (final polish) remains. See
[`documentation/architecture.md`](documentation/architecture.md) for
exactly what each stage does and doesn't include, and why.

## What's here right now

**From Stages 1-6** - the three-process architecture, a Font Engine
that scans/organizes/repairs real files, a deterministic Search Engine,
and Design Workspaces (Comparison Studio, Collections, Brand Systems,
Moodboards, Templates).

**From Stage 7** - Knowledge Base (a real per-font profile pulling
together DNA, tags, journal links, relationships, and every reference
across the app), Recovery Center (genuine file-move undo), and
font-linked Journal entries.

**From Stage 8** - Workflow Builder (nested AND/OR/NOT conditions,
twelve real actions), a real Scheduler, a Job Monitor with priority/
dependencies/pause/resume/cancel/retry, a working Plugin SDK, and a
step-by-step Visual Debugger.

**New in Stage 9 - "a knowledgeable collaborator, invited not
automatic":**
- **Bring-your-own AI provider** - OpenAI-compatible (covers OpenAI,
  DeepSeek, Grok, OpenRouter, Ollama, LM Studio, and any custom
  endpoint - one adapter, since they share a wire format) and
  Anthropic, both real and tested against a local mock server that
  speaks each one's actual protocol, not a simulated Python call.
  Google/Gemini is a third shape this abstraction supports adding -
  deliberately not built this stage.
- **API keys never touch the database.** They go through the OS
  keychain when available, or a tested, genuinely encrypted local file
  otherwise - see `core/security/credentials.py`. Every RPC response
  about a provider returns `hasApiKey: true/false`, never the key.
- **A real Context Builder.** Nothing is sent to a provider unless it's
  explicitly selected - fonts, projects, moodboards, brand systems,
  comparisons, templates, journal entries - assembled as plain text
  from data Stages 1-7 already store. No font file, image, or video is
  ever in scope to send in the first place.
- **Usage limits that actually block before spending anything** - per-
  request token ceilings, hourly/daily request limits, daily/monthly
  spending limits, all checked before a request reaches the network,
  all still logged (including blocked attempts) so "why didn't that
  work" always has a real answer in the conversation itself. Cost
  estimates are computed from rates you supply per provider, never a
  built-in pricing table that would silently go stale.
- **Conversations as real project assets** - tags, favorites, pins,
  links to fonts/projects/moodboards/brand systems/comparisons/
  templates, and markdown/JSON export+import.
- **One Prompt Library, not two mechanisms** - Part 10 describes a
  Prompt Library and a separate "AI Tools" list; both are the same
  underlying thing (a template with `{{variables}}`), so built-in tools
  ship as prompts rather than a parallel system.
- **One new automation action, `ai.sendPrompt`** - a workflow a person
  explicitly built can call a provider as one step. Still "invited, not
  automatic": the AI never decides on its own to run.
- Every provider call runs as a job (`ai.sendMessage`), reusing Stage
  8's queue rather than blocking the RPC dispatch thread for however
  long a model takes to answer.

Every workspace is now real - Search Playground and Performance
Profiler, the last two placeholders, arrived in Stage 10.

## Quick start

**Requirements:** Python 3.11+, Node 20+, Rust + the [Tauri v2 system
dependencies](https://v2.tauri.app/start/prerequisites/) for your OS.

```bash
# 1. Python core - sanity-check it on its own first
cd core
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
pytest tests/ -v

# 2. Frontend + Tauri shell
cd ../frontend
npm install
npm run tauri dev
```

`tauri dev` builds the Rust shell (first run takes a while - it's
compiling Tauri's dependency tree), starts Vite, and launches the app
window. The Rust side has **not** been compiled in the environment this
was built in (no display, no time to spare on a multi-minute Tauri
build). If `cargo` reports a permission error mentioning `core_call`,
see the Stage 2 / Stage 10 notes in `documentation/architecture.md` -
`src-tauri/permissions/core-call.toml` should already cover it, but
that file has never been compiled against either.

**Try it once running:** scan a library, run the Organizer's "organize
by family," then open Recovery Center and undo it - the files move back.
Check Knowledge Base for any of those fonts to see its full profile.
Then open Automation, create a workflow on the "Font Added" trigger
with a "Tag Font" action, and scan a library with a new font in it -
the tag appears without touching anything else. Finally, open AI, add
a provider (even a local Ollama endpoint works - no API key needed for
that one), and start a conversation with a font attached as context.

## Repository layout

```
frontend/     React + TypeScript + Tailwind v4 UI, and the Rust/Tauri shell in src-tauri/
core/         Python engine: database, RPC server, background jobs, font engine, search engine,
              automation engine (core/automation/), AI provider adapters (core/ai/),
              credential storage (core/security/)
plugins/      the Plugin SDK's local discovery folder - see plugins/pangram-notes/ for a real, working example
data/         your local database, logs, encrypted credentials (if no OS keychain is available), and
              transaction safety log - gitignored, never shipped
documentation/  architecture notes (one section per stage), the user guide, and the API reference
```

## Status

Stage 10 - Polish. Milestone target: *Release Candidate.* Disaster
Recovery, Performance Profiler, Search Playground, an accessibility
review and fixes, a real cross-platform bug found and fixed, and full
user/API documentation are all done. What's left: a visual UI
refinement pass (this environment can't render the app to do one),
genuine testing on Windows/macOS (can't launch either from here), and
a dedicated plugin-author guide. See `documentation/architecture.md`'s
Stage 10 section for the full picture.
