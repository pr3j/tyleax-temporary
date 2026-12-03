#!/usr/bin/env python3
"""
Tyleax Core - entry point.

This process is spawned once by the Tauri shell (see src-tauri/src/bridge.rs)
and lives for as long as the application window is open. It:

  1. resolves a per-user data directory (Stage 10: via platformdirs, an
     OS-standard location, rather than a repo-relative folder)
  2. configures logging
  3. recovers any file-operation transactions left pending by a crash
  4. applies a staged disaster-recovery restore, if one is waiting -
     *before* the database below is opened, since a staged restore
     replaces that exact file (Stage 10; see core/recovery)
  5. opens (and initializes, if new) the SQLite database
  6. registers every RPC method namespace
  7. serves requests from stdin until stdin closes

Nothing in here is Tauri-specific: the same entry point could back a CLI or
a headless server later, exactly as Part 15 intends for the core engine.
"""

from __future__ import annotations

import sys
from pathlib import Path

import platformdirs

# Allow `python core/main.py` to resolve `core.*` imports regardless of the
# working directory Tauri happens to launch it from.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from core.database.db import Database, resolve_db_path
from core.ai import engine as ai_engine
from core.ai import prompts as ai_prompts
from core.automation import plugins as plugin_module
from core.automation.engine import AutomationEngine
from core.automation.scheduler import Scheduler
from core.engine import events
from core.engine import runtime_dirs
from core.engine.logging_setup import configure_logging
from core.engine.methods import ALL_METHODS
from core.engine.methods import ai as ai_methods
from core.engine.methods import automation as automation_methods
from core.engine.methods import jobs as jobs_methods
from core.engine.methods import recovery as recovery_methods
from core.engine.rpc_server import RpcServer
from core.fonts.transactions import TransactionManager
from core.jobs.handlers import JOB_HANDLERS
from core.jobs.manager import JobManager
from core.recovery import apply_staged_restore
from core.recovery import register_untracked_backups
from core.security.credentials import CredentialStore


def resolve_data_dir() -> Path:
    """
    Stage 10: switches from Stage 1's repo-relative `data/` folder (kept
    for development convenience up to this point) to the OS-standard
    per-user application data directory, so an installed build doesn't
    write next to its own binary - e.g. ~/Library/Application
    Support/Tyleax on macOS, %APPDATA%\\Tyleax on Windows, and
    ~/.local/share/Tyleax on Linux. `appauthor=False` skips platformdirs'
    extra publisher-name subfolder, since Tyleax isn't shipped under a
    separate company name - that folder would just repeat "Tyleax" twice.

    The `--data-dir=` override still wins over both, unchanged - every
    test and smoke script already passes it explicitly, so this switch
    changes real installed/dev-mode behavior without touching a single
    existing test.
    """
    override = None
    if len(sys.argv) > 1 and sys.argv[1].startswith("--data-dir="):
        override = sys.argv[1].split("=", 1)[1]

    if override:
        return Path(override).expanduser().resolve()

    return Path(platformdirs.user_data_dir("Tyleax", appauthor=False))


def main() -> None:
    # The Rust bridge speaks UTF-8 JSON on our stdin/stdout, but on Windows
    # Python's piped text streams default to the ANSI codepage (e.g. cp1252)
    # rather than UTF-8. Left alone, a Persian sample text sent from the
    # frontend arrives as mojibake before json.loads even sees it - and
    # writing non-ASCII responses back raises UnicodeEncodeError. The
    # frontend saves what it sent only if it survives this decode, so every
    # RPC carrying non-Latin text (comparison sample text, journal notes,
    # moodboard notes, search queries) corrupted on its way in. Reconfigure
    # both streams to UTF-8 before any protocol I/O happens. (Outbound
    # json.dumps already escapes to ASCII, but events like
    # application.started pass through _write the same way, so both
    # directions get pinned here.)
    if sys.stdin is not None:
        sys.stdin.reconfigure(encoding="utf-8")
    if sys.stdout is not None:
        sys.stdout.reconfigure(encoding="utf-8")

    data_dir = resolve_data_dir()
    # Stage 10 cross-platform audit: this is now the single source every
    # RPC method that needs a transactions or preview-cache directory
    # reads from (timemachine.py, repair.py, organizer.py, fonts.py,
    # measurements.py, jobs/handlers.py) - set as early as possible,
    # before anything that might call one of them.
    runtime_dirs.set_data_dir(data_dir)
    logger = configure_logging(data_dir)
    logger.info("Starting Tyleax core engine (data_dir=%s)", data_dir)

    txn_manager = TransactionManager(data_dir / "transactions", logger)
    recovered = txn_manager.recover_pending()
    if recovered:
        logger.warning("Recovered %d pending file-operation transaction(s) from a previous run", len(recovered))

    # Stage 10 - Disaster Recovery. Must run before Database(db_path)
    # below: a staged restore replaces that exact file, so checking
    # after opening it would mean either restoring over a connection
    # that already has it open, or reading the pre-restore database for
    # this entire run. See core/recovery's module docstring.
    db_path = resolve_db_path(data_dir, logger)
    if apply_staged_restore(data_dir, db_path, logger):
        logger.warning("Applied a staged disaster-recovery restore before opening the database")

    db = Database(db_path)
    logger.info("Database ready at %s (schema v%s)", db.db_path, db.schema_version())

    recovery_methods.set_directories(data_dir)
    newly_tracked = register_untracked_backups(db)
    if newly_tracked:
        logger.info(
            "Registered %d backup file(s) found on disk without a database record "
            "(most likely a pre-restore safety copy from before a Database connection existed)",
            len(newly_tracked),
        )

    server = RpcServer(db, logger)
    server.register_all(ALL_METHODS)

    job_manager = JobManager(db, logger)
    job_manager.register_all(JOB_HANDLERS)
    jobs_methods.set_manager(job_manager)
    # Stage 8: jobs now sit `queued` until this loop dispatches them (see
    # core/jobs/manager.py's module docstring on why - priority and
    # dependencies only mean anything if dispatch isn't immediate).
    # Forgetting this line would mean every job in the app silently never runs.
    job_manager.start_dispatch_loop()

    automation_engine = AutomationEngine(db, logger, job_manager)
    events.add_subscriber(automation_engine.on_event)
    automation_methods.set_engine(automation_engine)

    scheduler = Scheduler(db, logger, automation_engine)
    automation_methods.set_scheduler(scheduler)

    discovered = plugin_module.discover(db)
    if discovered:
        logger.info("Discovered %d plugin(s): %s", len(discovered), ", ".join(discovered))
    plugin_module.load_enabled(db)

    # Stage 9 - AI. The credential store never touches the database;
    # see core/security/credentials.py for the OS-keychain-with-a-
    # tested-fallback design.
    credential_store = CredentialStore(data_dir)
    logger.info("AI credential storage backend: %s", credential_store.backend_name())
    ai_engine.set_credential_store(credential_store)
    ai_methods.set_job_manager(job_manager)
    job_manager.register("ai.sendMessage", ai_engine.send_message_job)
    seeded = ai_prompts.seed_builtin_prompts(db)
    if seeded:
        logger.info("Seeded %d built-in AI prompt(s)", seeded)

    # scheduler.start() is deliberately this late, not right after the
    # Scheduler is constructed above: its background thread ticks
    # immediately on start, with no initial delay, and a tick can fire an
    # already-overdue schedule (entirely plausible - the app simply
    # wasn't open at the scheduled time) straight into a workflow action.
    # Starting it any earlier than every subsystem a workflow action can
    # reach - plugins loaded, AI credentials wired up - reopens exactly
    # the gap the comment below already closes for the application.started
    # *event*: a schedule can fire its own trigger independently of that
    # event, so the same "everything's ready" guarantee has to hold for it
    # too, not just for event-driven triggers.
    scheduler.start()

    # Fired only after every subsystem above is wired up, so an
    # "Application Started" workflow trigger can actually rely on
    # jobs/automation/plugins/AI all being ready to act on it.
    events.emit(db, "application.started", {})

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        logger.info("Interrupted, shutting down")
    finally:
        scheduler.stop()
        job_manager.shutdown()
        db.close()


if __name__ == "__main__":
    main()
