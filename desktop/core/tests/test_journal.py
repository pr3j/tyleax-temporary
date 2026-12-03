"""Stage 3 tests: the Typography Journal - the one Stage 3 concept built
as a fully real, usable workspace rather than schema-only."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import CoreError
from core.engine.methods import journal as journal_methods
from core.engine.methods import projects as project_methods


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def test_create_list_get(db: Database):
    created = journal_methods.create(db, {"title": "First impressions", "body": "Found a lovely grotesque today."})
    entry_id = created["entry"]["id"]

    listed = journal_methods.list_(db, {})
    assert len(listed["entries"]) == 1

    fetched = journal_methods.get(db, {"id": entry_id})
    assert fetched["entry"]["title"] == "First impressions"


def test_create_requires_title(db: Database):
    with pytest.raises(CoreError):
        journal_methods.create(db, {"body": "no title"})


def test_create_defaults_body_to_empty_string(db: Database):
    created = journal_methods.create(db, {"title": "Just a title"})
    assert created["entry"]["body"] == ""


def test_update_changes_only_provided_fields(db: Database):
    created = journal_methods.create(db, {"title": "Draft", "body": "v1"})
    entry_id = created["entry"]["id"]

    updated = journal_methods.update(db, {"id": entry_id, "body": "v2"})
    assert updated["entry"]["title"] == "Draft"  # unchanged
    assert updated["entry"]["body"] == "v2"


def test_update_missing_entry_raises_not_found(db: Database):
    with pytest.raises(CoreError) as exc_info:
        journal_methods.update(db, {"id": "does-not-exist", "body": "x"})
    assert exc_info.value.code == "not_found"


def test_delete(db: Database):
    created = journal_methods.create(db, {"title": "Temp"})
    journal_methods.delete(db, {"id": created["entry"]["id"]})
    assert journal_methods.list_(db, {})["entries"] == []


def test_entry_can_be_linked_to_a_project(db: Database):
    project = project_methods.create(db, {"name": "Rebrand"})["project"]
    entry = journal_methods.create(
        db, {"title": "Notes", "body": "...", "projectId": project["id"]}
    )["entry"]
    assert entry["projectId"] == project["id"]
