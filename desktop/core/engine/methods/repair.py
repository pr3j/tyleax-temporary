"""RPC methods under the `repair.*` namespace. diagnose is read-only;
apply always writes to a new file (never the original) unless the
caller explicitly passes replaceOriginal, which then routes through
transactions.py's safe move rather than an in-place overwrite."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from core.database.db import Database
from core.engine import runtime_dirs
from core.engine.errors import CoreError, InvalidParamsError, NotFoundError
from core.fonts import repair as repair_module
from core.fonts import scanner
from core.fonts.transactions import TransactionError, TransactionManager


def diagnose(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("repair.diagnose", '"id" is required')
    row = db.query_one("SELECT file_path FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)
    return repair_module.diagnose(Path(row["file_path"]))


def apply(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    replace_original = bool(params.get("replaceOriginal", False))
    if not font_id:
        raise InvalidParamsError("repair.apply", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    source = Path(row["file_path"])
    new_file = source.with_name(f"{source.stem}_repaired{source.suffix}")

    try:
        result = repair_module.repair_to_new_file(source, new_file)
    except repair_module.RepairError as exc:
        raise CoreError(
            "Could not repair this font.",
            reason=str(exc),
            suggestion="The file may be too damaged to repair automatically.",
            retryable=False,
        ) from exc

    if not replace_original:
        return {"outputPath": str(new_file), "replacedOriginal": False, "diagnosis": result}

    # Explicit opt-in only: swap the repaired file into the original's
    # place using the same transaction-safe move the Organizer uses.
    txn_manager = TransactionManager(runtime_dirs.transactions_dir())
    backup_path = source.with_name(f"{source.stem}_backup{source.suffix}")
    first_txn = None
    try:
        first_txn = txn_manager.move(source, backup_path, context=f"repair-backup:{font_id}")
        txn_manager.move(new_file, source, context=f"repair-replace:{font_id}")
    except TransactionError as exc:
        # If the backup move succeeded but swapping the repaired file in
        # didn't, the original is left sitting at backup_path with
        # nothing at `source` - exactly where fonts.file_path still
        # points. Left alone, that's a font that just vanished: Font
        # Manager would report it missing, and the message below would
        # have wrongly reassured the user "nothing was overwritten" when
        # something plainly was. Undo the first move so the original
        # ends up back where it started before anything is reported.
        restored = False
        if first_txn is not None and not source.exists() and backup_path.exists():
            try:
                txn_manager.undo(first_txn.id)
                restored = True
            except TransactionError:
                pass
        raise CoreError(
            "Could not safely replace the original file.",
            reason=str(exc),
            suggestion=(
                "The repaired copy is still available separately; the original file was restored "
                "to its place - nothing was lost."
                if restored
                else "The repaired copy is still available separately, but the original could not "
                f"be restored automatically - look for it at {backup_path.name} next to the font, "
                "or undo the move from Time Machine."
            ),
            retryable=True,
        ) from exc

    db.execute(
        "UPDATE fonts SET file_hash = NULL, modified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') "
        "WHERE id = ?",
        (font_id,),
    )
    # The file on disk is fixed, but the DB row (family, style, everything
    # Font Manager and search actually read) still reflects the pre-repair
    # metadata until something re-extracts it. A full library scan would
    # do that, but is overkill for one file - refresh just this row.
    scanner.rescan_one(db, row["library_id"], font_id)
    return {
        "outputPath": str(source),
        "replacedOriginal": True,
        "backupPath": str(backup_path),
        "diagnosis": result,
    }


METHODS = {
    "repair.diagnose": diagnose,
    "repair.apply": apply,
}
