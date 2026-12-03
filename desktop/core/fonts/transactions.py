"""
Tyleax Core - Transaction-Safe File Operations

Part 8's safety principle is explicit: "Every destructive action requires
confirmation. Undo is available whenever technically possible. Optional
automatic backups are created before large operations." This module is
what makes that true for the Organizer and Repair tools, adapted from the
same write-ahead-logging pattern FontFlow already proved out (see its
utils/transaction_manager.py) - log the intent to disk *before* touching
a file, so a crash mid-operation is recoverable rather than silent data
loss.

This is deliberately not the same thing as Recovery Center (Stage 7).
Recovery Center is the *UI* for reviewing and reverting history. This is
the underlying mechanism that makes every individual move/copy safe in
the first place - it needs to exist now, not once that workspace is built.
"""

from __future__ import annotations

import json
import logging
import shutil
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Literal

Operation = Literal["MOVE", "COPY"]
Status = Literal["PENDING", "COMMITTED", "ROLLED_BACK", "FAILED"]


@dataclass
class Transaction:
    id: str
    operation: Operation
    source_path: str
    target_path: str
    context: str  # human-readable label - a family name, a job id, etc.
    timestamp: float
    status: Status = "PENDING"
    error_message: str = ""

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> "Transaction":
        return cls(**data)


class TransactionError(Exception):
    """Raised when a transaction cannot be safely completed. The caller
    (organizer.py, repair.py) is responsible for translating this into a
    proper CoreError with the usual what/why/how-to-fix shape."""


class TransactionManager:
    def __init__(self, data_dir: Path, logger: logging.Logger | None = None):
        self.data_dir = Path(data_dir)
        self.pending_dir = self.data_dir / "pending"
        self.archive_dir = self.data_dir / "archive"
        for d in (self.pending_dir, self.archive_dir):
            d.mkdir(parents=True, exist_ok=True)
        self.logger = logger or logging.getLogger("tyleax")

    # -- write-ahead log --------------------------------------------------

    def _log_path(self, transaction_id: str) -> Path:
        return self.pending_dir / f"{transaction_id}.json"

    def _save(self, txn: Transaction) -> None:
        self._log_path(txn.id).write_text(json.dumps(txn.to_dict(), indent=2), encoding="utf-8")

    def _archive(self, txn: Transaction) -> None:
        prefix = "FAILED_" if txn.status in ("ROLLED_BACK", "FAILED") else ""
        stamp = time.strftime("%Y%m%d_%H%M%S")
        dest = self.archive_dir / f"{prefix}{txn.id}_{stamp}.json"
        src = self._log_path(txn.id)
        if src.exists():
            shutil.move(str(src), str(dest))

    # -- the actual safe operation ----------------------------------------

    def move(self, source: Path, target: Path, *, context: str) -> Transaction:
        """Moves a file safely: logs intent first, verifies the target
        doesn't already exist (never silently overwrites), performs the
        move, then commits. On any failure, rolls back and re-raises as
        TransactionError with the original cause attached."""
        if not source.exists():
            raise TransactionError(f"Source file does not exist: {source}")
        if target.exists():
            raise TransactionError(f"Target already exists, refusing to overwrite: {target}")

        txn = Transaction(
            id=str(uuid.uuid4()),
            operation="MOVE",
            source_path=str(source),
            target_path=str(target),
            context=context,
            timestamp=time.time(),
        )
        self._save(txn)  # written BEFORE the move - this is the "write-ahead" part
        self.logger.info("Transaction %s started: MOVE %s -> %s", txn.id, source, target)

        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.move(str(source), str(target))
        except Exception as exc:
            txn.status = "ROLLED_BACK"
            txn.error_message = str(exc)
            self._save(txn)
            self._archive(txn)
            self.logger.error("Transaction %s failed, rolled back: %s", txn.id, exc)
            raise TransactionError(f"Move failed: {exc}") from exc

        txn.status = "COMMITTED"
        self._save(txn)
        self._archive(txn)
        self.logger.info("Transaction %s committed", txn.id)
        return txn

    def copy(self, source: Path, target: Path, *, context: str) -> Transaction:
        """Same safety shape as move(), but for operations that must
        preserve the original (format conversion, "repair to a new
        file")."""
        if not source.exists():
            raise TransactionError(f"Source file does not exist: {source}")
        if target.exists():
            raise TransactionError(f"Target already exists, refusing to overwrite: {target}")

        txn = Transaction(
            id=str(uuid.uuid4()),
            operation="COPY",
            source_path=str(source),
            target_path=str(target),
            context=context,
            timestamp=time.time(),
        )
        self._save(txn)

        try:
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(str(source), str(target))
        except Exception as exc:
            txn.status = "ROLLED_BACK"
            txn.error_message = str(exc)
            self._save(txn)
            self._archive(txn)
            raise TransactionError(f"Copy failed: {exc}") from exc

        txn.status = "COMMITTED"
        self._save(txn)
        self._archive(txn)
        return txn

    # -- crash recovery, run once at core startup --------------------------

    def recover_pending(self) -> list[Transaction]:
        """Finds transactions left PENDING by a previous crash (the
        process died between _save() and the operation completing) and
        resolves each deterministically: if the target already exists,
        the operation actually finished before the crash - commit it. If
        only the source exists, it never started - roll back cleanly.
        Call this once, at core startup, before anything else touches
        the filesystem.
        """
        recovered = []
        for log_file in self.pending_dir.glob("*.json"):
            try:
                txn = Transaction.from_dict(json.loads(log_file.read_text(encoding="utf-8")))
            except (json.JSONDecodeError, TypeError, KeyError) as exc:
                self.logger.error("Unreadable transaction log %s: %s", log_file, exc)
                continue

            target = Path(txn.target_path)
            source = Path(txn.source_path)

            if target.exists():
                txn.status = "COMMITTED"
                self.logger.info("Recovered transaction %s: target exists, marking committed", txn.id)
            elif source.exists():
                txn.status = "ROLLED_BACK"
                txn.error_message = "Recovered after crash: operation never completed"
                self.logger.warning("Recovered transaction %s: source intact, marking rolled back", txn.id)
            else:
                txn.status = "FAILED"
                txn.error_message = "Recovered after crash: neither source nor target exists"
                self.logger.error("Recovered transaction %s: BOTH source and target missing", txn.id)

            self._save(txn)
            self._archive(txn)
            recovered.append(txn)

        return recovered

    # -- history browsing and undo, for Time Machine --------------------

    def list_history(self, limit: int = 100) -> list[Transaction]:
        """Returns committed transactions plus any FAILED crash-recovery
        entries, most recent first - the data Time Machine's UI lists.
        ROLLED_BACK transactions are excluded: those genuinely never
        changed anything on disk, so there's nothing to show or undo.
        FAILED is different - it means neither the source nor the target
        could be found after a crash, which is potential silent data
        loss the person should know about even though there's no file
        left to move back. Hiding those the same way as a harmless
        rollback would mean a font could simply vanish with nothing in
        the UI ever saying so.
        """
        entries = []
        for log_file in self.archive_dir.glob("*.json"):
            try:
                data = json.loads(log_file.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                continue
            if data.get("status") in ("COMMITTED", "FAILED"):
                entries.append(Transaction.from_dict(data))

        entries.sort(key=lambda t: t.timestamp, reverse=True)
        return entries[:limit]

    def get(self, transaction_id: str) -> Transaction | None:
        """Looks up a transaction from the archive by id, regardless of
        how far back it is - unlike list_history(), which is limited and
        newest-first. timemachine.py needs this before calling undo():
        it has to know the *original* transaction's context (which font,
        which kind of move) to keep fonts.file_path in sync afterward,
        and undo() itself returns a new transaction logged under its own
        "undo:<id>" context, not the original's."""
        return self._find_archived(transaction_id)

    def undo(self, transaction_id: str) -> Transaction:
        """Reverses a committed MOVE by moving the file back from
        target_path to source_path - itself performed as a new,
        ordinary, write-ahead-logged move (undoing is not a special,
        less-safe code path; it's the same move() with source and
        target swapped, which means an undo can itself be recovered from
        a crash exactly like any other operation).

        Refuses if the file has moved on since (target_path no longer
        holds it) or if source_path is no longer free - both mean the
        world has changed since this transaction, and blindly reversing
        it could overwrite something the user did in between.
        """
        original = self._find_archived(transaction_id)
        if original is None:
            raise TransactionError(f"No transaction found with id {transaction_id}")
        if original.status != "COMMITTED":
            raise TransactionError(f"Transaction {transaction_id} was not committed - nothing to undo")
        if original.operation != "MOVE":
            raise TransactionError(f"Only MOVE transactions can be undone (this was {original.operation})")

        current_target = Path(original.target_path)
        current_source = Path(original.source_path)
        if not current_target.exists():
            raise TransactionError("The file is no longer at its post-move location - cannot undo safely")
        if current_source.exists():
            raise TransactionError("Something now exists at the original location - cannot undo without overwriting it")

        return self.move(current_target, current_source, context=f"undo:{transaction_id}")

    def _find_archived(self, transaction_id: str) -> Transaction | None:
        for log_file in self.archive_dir.glob(f"*{transaction_id}*.json"):
            try:
                return Transaction.from_dict(json.loads(log_file.read_text(encoding="utf-8")))
            except (json.JSONDecodeError, OSError, TypeError, KeyError):
                continue
        return None
