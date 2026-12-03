"""
Tyleax Core - Logging

Two things get logged, deliberately kept separate:

1. Developer/debug logs (this module) - human-readable rotating text logs
   for troubleshooting, written to data/logs/core.log. Rotates by size and
   gzip-compresses old segments, the same trade-off FontFlow's LogRotator
   made (large libraries can generate a lot of log lines quickly).

2. The structured event log (see engine/events.py) - one row per meaningful
   action (font imported, job completed, ...) written to SQLite so the UI's
   History and Automation features can query it directly.

Nothing here ever prints font file paths or user data to stdout - stdout is
reserved entirely for the JSON-RPC protocol the Rust bridge reads.
"""

from __future__ import annotations

import gzip
import logging
import logging.handlers
import shutil
from pathlib import Path

LOG_FORMAT = "%(asctime)s | %(levelname)-8s | %(name)s | %(message)s"
MAX_BYTES = 10 * 1024 * 1024  # 10MB, matches FontFlow's default
BACKUP_COUNT = 10


def _gzip_rotator(source: str, dest: str) -> None:
    with open(source, "rb") as f_in, gzip.open(f"{dest}.gz", "wb") as f_out:
        shutil.copyfileobj(f_in, f_out)
    Path(source).unlink(missing_ok=True)


def _gzip_namer(name: str) -> str:
    return name  # the .gz suffix is added by _gzip_rotator once compression is done


def configure_logging(data_dir: Path, *, level: int = logging.INFO) -> logging.Logger:
    """Configure the root 'tyleax' logger. Safe to call more than once."""
    log_dir = data_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)

    logger = logging.getLogger("tyleax")
    logger.setLevel(level)

    if logger.handlers:
        return logger  # already configured (e.g. re-entered during tests)

    handler = logging.handlers.RotatingFileHandler(
        log_dir / "core.log",
        maxBytes=MAX_BYTES,
        backupCount=BACKUP_COUNT,
        encoding="utf-8",
    )
    handler.rotator = _gzip_rotator
    handler.namer = _gzip_namer
    handler.setFormatter(logging.Formatter(LOG_FORMAT))
    logger.addHandler(handler)

    return logger
