"""Undoing a move of a font COLLECTION (.ttc) must put every member back.

One .ttc file backs several font rows. Applying an organize plan updates the path of all of them; Time Machine's undo
used to restore only the one row named in the transaction's context, leaving the others pointing at a path that no
longer exists.
"""
from __future__ import annotations

import logging
import shutil
from pathlib import Path

import pytest
from fontTools.ttLib import TTCollection, TTFont

from core.database.db import Database
from core.engine.methods import library as library_methods
from core.engine.methods import timemachine as timemachine_methods
from core.fonts import organizer as organizer_module
from core.fonts import scanner
from core.fonts.transactions import TransactionManager

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
pytestmark = pytest.mark.skipif(not (LIBERATION / "LiberationSans-Regular.ttf").exists(), reason="Liberation fonts not available")


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "t.db")
    yield database
    database.close()


@pytest.fixture
def collection_library(db, tmp_path):
    root = tmp_path / "Lib"
    (root / "loose").mkdir(parents=True)
    collection = TTCollection()
    collection.fonts = [TTFont(str(LIBERATION / "LiberationSans-Regular.ttf")), TTFont(str(LIBERATION / "LiberationSans-Bold.ttf"))]
    collection.save(str(root / "loose" / "Sans.ttc"))
    library_id = library_methods.create(db, {"name": "Lib", "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    return library_id, root


def _paths(db, library_id):
    return sorted(r["file_path"] for r in db.query("SELECT file_path FROM fonts WHERE library_id = ?", (library_id,)))


def test_undoing_a_collection_move_restores_every_member(db, collection_library, tmp_path, monkeypatch):
    library_id, root = collection_library
    txn_dir = tmp_path / "txn"
    monkeypatch.setattr(timemachine_methods.runtime_dirs, "transactions_dir", lambda: txn_dir)
    rows = db.query("SELECT id, file_path FROM fonts WHERE library_id = ?", (library_id,))
    assert len(rows) == 2 and rows[0]["file_path"] == rows[1]["file_path"]          # one file, two rows
    original = rows[0]["file_path"]
    target = str(root / "Sans" / "Sans.ttc")

    manager = TransactionManager(txn_dir)
    plan = {"mode": "full", "proposedMoves": [{"fontId": rows[0]["id"], "fontIds": [r["id"] for r in rows], "from": original, "to": target}]}
    organizer_module.apply_plan(db, plan, manager)
    assert _paths(db, library_id) == [target, target]                                # apply_plan moved both rows

    moved = next(t for t in manager.list_history() if t.context.startswith("organize:"))
    timemachine_methods.undo(db, {"id": moved.id})

    assert Path(original).exists() and not Path(target).exists()
    assert _paths(db, library_id) == [original, original]                            # BOTH members point back at the file
