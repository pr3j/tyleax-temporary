"""
Tyleax Core - Errors

Part 3's Error Philosophy is explicit: never surface "Operation failed."
Every error the core raises carries what happened, why, and how to fix it,
plus whether the frontend should offer a retry. RPC responses always carry
this shape so the UI never has to invent an explanation on the fly.
"""

from __future__ import annotations

from typing import Any


class CoreError(Exception):
    """Base class for every error the engine can raise across the bridge.

    Attributes mirror the four questions Part 3 asks every error to answer:
    what happened (message), why (reason), how to fix it (suggestion), and
    whether trying again makes sense (retryable).
    """

    code = "core_error"

    def __init__(
        self,
        message: str,
        *,
        reason: str = "",
        suggestion: str = "",
        retryable: bool = False,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(message)
        self.message = message
        self.reason = reason
        self.suggestion = suggestion
        self.retryable = retryable
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        return {
            "code": self.code,
            "message": self.message,
            "reason": self.reason,
            "suggestion": self.suggestion,
            "retryable": self.retryable,
            "details": self.details,
        }


class MethodNotFoundError(CoreError):
    code = "method_not_found"

    def __init__(self, method: str):
        super().__init__(
            f'Unknown method "{method}".',
            reason="The frontend asked the core engine for a method that isn't registered.",
            suggestion="This usually means the frontend and core versions are out of sync. Restart Tyleax.",
            retryable=False,
            details={"method": method},
        )


class InvalidParamsError(CoreError):
    code = "invalid_params"

    def __init__(self, method: str, detail: str):
        super().__init__(
            f'"{method}" received invalid parameters.',
            reason=detail,
            suggestion="Check the values sent from the frontend for this action.",
            retryable=False,
            details={"method": method},
        )


class NotFoundError(CoreError):
    code = "not_found"

    def __init__(self, what: str, identifier: str):
        super().__init__(
            f"{what} not found.",
            reason=f'No {what.lower()} exists with id "{identifier}".',
            suggestion="Refresh the list - it may have been removed in another window.",
            retryable=True,
            details={"id": identifier},
        )


class DatabaseError(CoreError):
    code = "database_error"

    def __init__(self, detail: str):
        super().__init__(
            "Tyleax's local database could not complete that operation.",
            reason=detail,
            suggestion="Check data/logs for the full error. If this keeps happening, "
            "use Recovery Center to run an integrity check once it's available.",
            retryable=True,
        )


class PluginPermissionError(CoreError):
    code = "plugin_permission_denied"

    def __init__(self, plugin_name: str, missing: list[str]):
        super().__init__(
            f'"{plugin_name}" needs a permission it hasn\'t been granted.',
            reason=f"Missing permission(s): {', '.join(missing)}.",
            suggestion="Open Plugin Manager and grant the requested permissions, or leave the plugin disabled.",
            retryable=False,
            details={"plugin": plugin_name, "missing": missing},
        )


def unexpected_error(exc: Exception) -> CoreError:
    """Wrap any exception the dispatcher didn't anticipate.

    Keeps the "never expose a raw stack trace to the UI" rule from Part 3
    while still logging the real exception server-side (see rpc_server.py).
    """
    return CoreError(
        "Tyleax's core engine hit an unexpected problem.",
        reason=str(exc) or exc.__class__.__name__,
        suggestion="Check data/logs for details. Restarting Tyleax usually clears transient issues.",
        retryable=True,
    )
