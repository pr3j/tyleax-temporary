"""
Tyleax Core - RPC Server (the communication layer)

The frontend never talks to Python directly. Tauri's Rust shell spawns this
process and speaks a small line-delimited JSON protocol over stdin/stdout:

    Rust -> Python (request), one line of JSON on stdin:
        {"id": "<uuid>", "method": "system.ping", "params": {}}

    Python -> Rust (response), one line of JSON on stdout:
        {"id": "<uuid>", "result": {...}}
        {"id": "<uuid>", "error": {"code": ..., "message": ..., "reason": ...,
                                     "suggestion": ..., "retryable": ...}}

    Python -> Rust (event, unsolicited - no "id"), one line of JSON on stdout:
        {"event": "job.progress", "data": {...}}

stdout is reserved exclusively for this protocol. Every log line goes to
data/logs/core.log instead (see logging_setup.py) so it never corrupts the
stream Rust is parsing. Anything unexpected raised by a method handler is
converted to a CoreError and reported as a normal error response - the
process itself should never crash because a single request failed.
"""

from __future__ import annotations

import json
import sys
import threading
import traceback
from typing import Any, Callable

from core.database.db import Database
from core.engine import events
from core.engine.errors import CoreError, InvalidParamsError, MethodNotFoundError, unexpected_error

Handler = Callable[[Database, dict[str, Any]], Any]


class RpcServer:
    def __init__(self, db: Database, logger):
        self.db = db
        self.logger = logger
        self._methods: dict[str, Handler] = {}
        self._stdout_lock = threading.Lock()
        events.set_broadcaster(self._emit_event)

    def register(self, name: str, handler: Handler) -> None:
        if name in self._methods:
            raise ValueError(f'RPC method "{name}" registered twice')
        self._methods[name] = handler

    def register_all(self, methods: dict[str, Handler]) -> None:
        for name, handler in methods.items():
            self.register(name, handler)

    # -- outgoing -----------------------------------------------------

    def _write(self, obj: dict[str, Any]) -> bool:
        """Never raises. A write to the stdout pipe failed once in a way that
        killed the whole engine: the first real `organizer.planFull` reply was
        tens of megabytes of JSON, `sys.stdout.write` came back with
        `OSError: [Errno 22] Invalid argument`, that exception escaped the
        error-response write (which failed the same way) and took the process
        down with it. Payloads are kept small by design now (see
        core/fonts/organizer.py's preview caps), and even a failed write only
        costs one message - never the engine."""
        try:
            line = json.dumps(obj, default=str) + "\n"
        except (TypeError, ValueError) as exc:
            self.logger.error("Could not serialise an outgoing message: %s", exc)
            return False
        with self._stdout_lock:
            try:
                sys.stdout.write(line)
                sys.stdout.flush()
                return True
            except (OSError, ValueError) as exc:
                self.logger.error("Failed to write to stdout: %s", exc)
                return False

    def _emit_event(self, event_type: str, data: dict[str, Any]) -> None:
        self._write({"event": event_type, "data": data})

    # -- dispatch -------------------------------------------------------

    def _handle_line(self, line: str) -> None:
        try:
            request = json.loads(line)
        except json.JSONDecodeError as exc:
            self.logger.warning("Received non-JSON line on stdin: %r (%s)", line, exc)
            return

        request_id = request.get("id")
        method = request.get("method", "")
        params = request.get("params") or {}

        try:
            if not isinstance(params, dict):
                raise InvalidParamsError(method, "params must be a JSON object")
            handler = self._methods.get(method)
            if handler is None:
                raise MethodNotFoundError(method)

            result = handler(self.db, params)
            self._write({"id": request_id, "result": result})

        except CoreError as exc:
            self.logger.info("Handled error in %s: %s", method, exc.message)
            self._write({"id": request_id, "error": exc.to_dict()})

        except Exception as exc:  # noqa: BLE001 - last line of defense, by design
            self.logger.error("Unhandled exception in %s:\n%s", method, traceback.format_exc())
            self._write({"id": request_id, "error": unexpected_error(exc).to_dict()})

    def serve_forever(self) -> None:
        self.logger.info("Tyleax core engine ready, listening on stdin")
        self._write({"event": "core.ready", "data": {}})

        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            self._handle_line(line)

        self.logger.info("stdin closed, shutting down")
