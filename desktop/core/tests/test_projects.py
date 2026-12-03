"""Stage 3 tests: Projects - the cross-cutting container with no
dedicated workspace of its own, surfaced through the Dashboard."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import CoreError
from core.engine.methods import projects as project_methods


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def test_create_and_list(db: Database):
    created = project_methods.create(db, {"name": "Rebrand 2026", "description": "New brand type system"})
    assert created["project"]["name"] == "Rebrand 2026"
    assert created["project"]["status"] == "active"

    listed = project_methods.list_(db, {})
    assert len(listed["projects"]) == 1


def test_create_requires_name(db: Database):
    with pytest.raises(CoreError):
        project_methods.create(db, {"description": "no name given"})


def test_update_status(db: Database):
    created = project_methods.create(db, {"name": "X"})
    updated = project_methods.update_status(db, {"id": created["project"]["id"], "status": "completed"})
    assert updated["project"]["status"] == "completed"


def test_update_status_rejects_invalid_value(db: Database):
    created = project_methods.create(db, {"name": "X"})
    with pytest.raises(CoreError):
        project_methods.update_status(db, {"id": created["project"]["id"], "status": "not-a-status"})


def test_delete(db: Database):
    created = project_methods.create(db, {"name": "X"})
    project_methods.delete(db, {"id": created["project"]["id"]})
    assert project_methods.list_(db, {})["projects"] == []
