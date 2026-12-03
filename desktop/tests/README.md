# tests/

Reserved for integration/end-to-end tests that exercise the full stack
(Rust shell + Python core + a real SQLite file), as distinct from
`core/tests/`, which covers the Python engine in isolation.

Still empty as of Stage 8. Not because there's nothing to test - a
real-subprocess smoke test each stage has driven `core/main.py` directly
over its actual stdin/stdout protocol, most recently exercising the full
Stage 8 automation loop end to end - but because the Rust/Tauri shell
itself has never been compiled in this environment (no display), so
nothing here can drive the *built app window* yet. Likely candidate once
one exists: Playwright or tauri-driver against a built dev binary.
