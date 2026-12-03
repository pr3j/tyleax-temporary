"""RPC methods under the `timemachine.*` namespace.

Reads and acts on the same transaction archive the Organizer and Repair
tools have been writing to since Stage 4 - Time Machine doesn't own any
new storage, it's the first UI onto safety infrastructure that already
existed.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from core.engine import runtime_dirs
from core.engine.errors import CoreError, InvalidParamsError
from core.fonts.transactions import TransactionError, TransactionManager

# Move contexts (see organizer.py / fonts.py's rename) that correspond to
# a font's own file_path - as opposed to, say, "license:<fontId>", which
# moves a license file sitting *next to* a font, not the font itself, or
# "repair-backup:"/"repair-replace:", where fonts.file_path deliberately
# never changes across the pair of moves in the first place. Undoing one
# of these three is the only case where the reverted file's new location
# needs writing back to fonts.file_path - otherwise the database keeps
# pointing at the since-vacated post-move location while the real file
# sits, fully disconnected from the app, back at its original path.
_FONT_PATH_CONTEXTS = ("organize-duplicate:", "organize:", "rename:")


def _txn_to_dict(txn) -> dict[str, Any]:
    return {
        "id": txn.id,
        "operation": txn.operation,
        "sourcePath": txn.source_path,
        "targetPath": txn.target_path,
        "context": txn.context,
        "timestamp": txn.timestamp,
        "status": txn.status,
    }


def list_history(db, params: dict[str, Any]) -> dict[str, Any]:
    manager = TransactionManager(runtime_dirs.transactions_dir())
    history = manager.list_history(limit=params.get("limit", 100))
    return {"history": [_txn_to_dict(t) for t in history]}


def undo(db, params: dict[str, Any]) -> dict[str, Any]:
    transaction_id = params.get("id")
    if not transaction_id:
        raise InvalidParamsError("timemachine.undo", '"id" is required')

    manager = TransactionManager(runtime_dirs.transactions_dir())
    original = manager.get(transaction_id)
    try:
        result = manager.undo(transaction_id)
    except TransactionError as exc:
        raise CoreError(
            "Could not undo this operation.",
            reason=str(exc),
            suggestion="The file may have been moved again since, or something now occupies its original location.",
            retryable=False,
        ) from exc

    if original is not None:
        for prefix in _FONT_PATH_CONTEXTS:
            if original.context.startswith(prefix):
                font_id = original.context[len(prefix):]
                reverted_path = Path(result.target_path)
                # One file can back several font rows (a .ttc collection) and the transaction names only one of
                # them, so restore every row that pointed at the file's post-move location, not just that one.
                if prefix == "rename:":
                    db.execute(
                        "UPDATE fonts SET file_path = ?, file_name = ? WHERE id = ? OR file_path = ?",
                        (str(reverted_path), reverted_path.name, font_id, original.target_path),
                    )
                else:
                    db.execute(
                        "UPDATE fonts SET file_path = ? WHERE id = ? OR file_path = ?",
                        (str(reverted_path), font_id, original.target_path),
                    )
                break

    return _txn_to_dict(result)


METHODS = {
    "timemachine.listHistory": list_history,
    "timemachine.undo": undo,
}
