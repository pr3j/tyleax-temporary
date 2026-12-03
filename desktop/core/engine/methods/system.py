"""RPC methods under the `system.*` namespace."""

from __future__ import annotations

import os
import platform
import sys
import time
from typing import Any

from core.database.db import Database

try:
    import psutil
except ImportError:  # pragma: no cover - psutil ships in requirements.txt
    psutil = None

_START_TIME = time.monotonic()
CORE_VERSION = "0.1.0-stage10"


def ping(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return {"ok": True, "message": "pong"}


def get_info(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    memory_mb = None
    if psutil is not None:
        process = psutil.Process(os.getpid())
        memory_mb = round(process.memory_info().rss / (1024 * 1024), 1)

    return {
        "coreVersion": CORE_VERSION,
        "pythonVersion": sys.version.split()[0],
        "platform": platform.system(),
        "uptimeSeconds": round(time.monotonic() - _START_TIME, 1),
        "memoryMb": memory_mb,
        "dbPath": str(db.db_path),
        "schemaVersion": db.schema_version(),
        "tableCounts": db.table_counts(),
    }


METHODS = {
    "system.ping": ping,
    "system.getInfo": get_info,
}
