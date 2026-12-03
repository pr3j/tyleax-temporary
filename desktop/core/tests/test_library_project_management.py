"""Tests for renaming/editing/deleting libraries and projects from the
Dashboard - previously the backend could delete but not update, and the UI
offered neither, so a typo'd library or a finished project was stuck forever.
Also pins the Font Manager's "add a new font folder" dialog to a valid
library type ("fonts" is not one - it failed with an IntegrityError).
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import InvalidParamsError
from core.engine.methods import library as library_methods
from core.engine.methods import projects as project_methods


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def test_library_update_renames_and_retypes(db: Database, tmp_path):
    lib = library_methods.create(
        db, {"name": "Old name", "rootPath": str(tmp_path), "libraryType": "personal"}
    )["library"]
    updated = library_methods.update(
        db, {"id": lib["id"], "name": "New name", "libraryType": "archived"}
    )["library"]
    assert updated["name"] == "New name"
    assert updated["libraryType"] == "archived"
    assert updated["rootPath"] == str(tmp_path)  # the folder never moves


def test_library_update_rejects_bad_input(db: Database, tmp_path):
    lib = library_methods.create(
        db, {"name": "L", "rootPath": str(tmp_path)}
    )["library"]
    with pytest.raises(InvalidParamsError):
        library_methods.update(db, {"id": lib["id"], "name": "   "})
    with pytest.raises(InvalidParamsError):
        library_methods.update(db, {"id": lib["id"], "libraryType": "fonts"})
    with pytest.raises(InvalidParamsError):
        library_methods.update(db, {"id": lib["id"]})
    with pytest.raises(InvalidParamsError):
        library_methods.update(db, {"name": "x"})


def test_library_delete_removes_the_row_but_not_the_folder(db: Database, tmp_path):
    target = tmp_path / "some.ttf"
    target.write_bytes(b"fake")
    lib = library_methods.create(
        db, {"name": "L", "rootPath": str(tmp_path)}
    )["library"]
    assert library_methods.delete(db, {"id": lib["id"]}) == {"id": lib["id"]}
    assert db.query_one("SELECT id FROM libraries WHERE id = ?", (lib["id"],)) is None
    assert target.exists()


def test_project_update_renames_edits_and_restatuses(db: Database):
    project = project_methods.create(db, {"name": "Old"})["project"]
    updated = project_methods.update(
        db,
        {"id": project["id"], "name": "New", "description": "hello", "status": "archived"},
    )["project"]
    assert (updated["name"], updated["description"], updated["status"]) == (
        "New", "hello", "archived",
    )


def test_project_update_rejects_bad_input(db: Database):
    project = project_methods.create(db, {"name": "P"})["project"]
    with pytest.raises(InvalidParamsError):
        project_methods.update(db, {"id": project["id"], "name": ""})
    with pytest.raises(InvalidParamsError):
        project_methods.update(db, {"id": project["id"], "status": "done"})
    with pytest.raises(InvalidParamsError):
        project_methods.update(db, {"id": project["id"]})
    with pytest.raises(InvalidParamsError):
        project_methods.update(db, {"name": "x"})


def test_project_delete_removes_the_row(db: Database):
    project = project_methods.create(db, {"name": "P"})["project"]
    assert project_methods.delete(db, {"id": project["id"]}) == {"id": project["id"]}
    assert project_methods.list_(db, {})["projects"] == []
