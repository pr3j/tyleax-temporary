"""
Tyleax Core - Runtime Directories (Stage 10)

Found during Stage 10's cross-platform audit: `engine/methods/timemachine.py`,
`repair.py`, and `organizer.py` each independently computed their own
`TRANSACTIONS_DIR` via a hardcoded `Path(__file__).resolve().parent...parent
/ "data"`, and `fonts.py`, `measurements.py`, and `jobs/handlers.py` did the
same for a preview `CACHE_DIR`. All six were silently relying on Stage 1's
repo-relative `data/` layout matching whatever `main.py` happened to use -
fragile even before this stage (each one guessed its own nesting depth via
a chain of `.parent`s).

Stage 10's platformdirs switch (see `main.py`'s `resolve_data_dir()`) broke
that assumption for real: the live `data_dir` moved to the OS-standard
per-user location, while these six kept pointing at the old repo-relative
path. Left unfixed, Time Machine's undo history, Repair's transaction log,
and cached previews would all have silently split from the live database's
directory the moment this shipped - Time Machine would look functional
(no errors) while quietly showing nothing, because it would be reading a
transactions folder main.py's own `TransactionManager` had stopped writing
to.

One shared setter, called once from `main.py` right after
`resolve_data_dir()` runs, replaces all six hardcoded constants.
"""

from __future__ import annotations

from pathlib import Path

_data_dir: Path | None = None


def set_data_dir(data_dir: Path) -> None:
    global _data_dir
    _data_dir = data_dir


def data_dir() -> Path:
    """Read access for code that needs to hand the configured location to
    a child process (e.g. measurement job workers initialized via a
    ProcessPoolExecutor initializer, which must call set_data_dir in each
    worker before touching any *_dir() getter)."""
    return _require_data_dir()


def _require_data_dir() -> Path:
    if _data_dir is None:
        raise RuntimeError("runtime_dirs.set_data_dir() was never called")
    return _data_dir


def transactions_dir() -> Path:
    """Shared by timemachine.py, repair.py, and organizer.py - all three
    read and write the same transaction log main.py's own
    TransactionManager recovers from at startup, so all four must agree
    on exactly one directory."""
    return _require_data_dir() / "transactions"


def preview_cache_dir() -> Path:
    """Shared by fonts.py, measurements.py, and jobs/handlers.py's scan
    job - a cache is only useful if the thing that populates it and the
    things that read from it agree on where it is."""
    return _require_data_dir() / "cache" / "previews"


def plans_dir() -> Path:
    """Where a reviewed organizer plan is parked between Preview and Apply.
    A real library's plan is tens of thousands of moves (tens of megabytes);
    sending that through the line-delimited JSON pipe crashed the engine on
    the first real run (OSError 22 on the giant stdout write). The RPC reply
    is a small preview plus a plan id; the full plan stays here on disk and
    the apply job loads it by that id."""
    return _require_data_dir() / "plans"


def moodboard_images_dir() -> Path:
    """Stores uploaded images for moodboard items. Each image is a
    standalone file; the moodboard_items table's content JSON references
    it by its relative path within this directory."""
    return _require_data_dir() / "moodboard_images"


def exports_dir() -> Path:
    """Project exports land here, one folder per project (named after the
    project). Each folder is a plain, portable snapshot of everything the
    project owns - comparisons, moodboards, brand systems, journal
    entries - that a person can open, copy, or zip up as-is."""
    return _require_data_dir() / "exports"
