"""
The rename from the old internal name to Tyleax changed two identifiers
that real installs already have data under:

  * the SQLite file  tyly.db            -> tyleax.db
  * the OS-keychain service that holds saved AI provider keys
                     tyly-ai-provider   -> tyleax-ai-provider

A plain rename would silently orphan a user's whole database and every
saved API key, so both are migrated. The old names are written out as
literals below on purpose - they are the on-disk / in-keychain reality of
existing installs, not something to follow a constant.
"""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database import db as db_module
from core.database.db import Database, resolve_db_path
from core.security import credentials as credentials_module
from core.security.credentials import CredentialStore

LOG = logging.getLogger("test-rename")


# -- Database filename ----------------------------------------------------------


def _make_legacy_db(data_dir: Path) -> None:
    database = Database(data_dir / "tyly.db")
    database.execute("INSERT INTO settings (key, value) VALUES (?, ?)", ("probe", '"kept"'))
    database.close()


def test_existing_legacy_database_is_renamed_and_its_data_survives(tmp_path):
    _make_legacy_db(tmp_path)

    path = resolve_db_path(tmp_path, LOG)

    assert path == tmp_path / "tyleax.db"
    assert path.exists() and not (tmp_path / "tyly.db").exists()
    reopened = Database(path)
    row = reopened.query_one("SELECT value FROM settings WHERE key = 'probe'")
    reopened.close()
    assert row is not None and row["value"] == '"kept"'


def test_sidecar_files_move_with_the_database(tmp_path):
    _make_legacy_db(tmp_path)
    (tmp_path / "tyly.db-journal").write_bytes(b"hot journal")

    resolve_db_path(tmp_path, LOG)

    assert (tmp_path / "tyleax.db-journal").read_bytes() == b"hot journal"
    assert not (tmp_path / "tyly.db-journal").exists()


def test_fresh_install_gets_the_new_name_and_no_legacy_file(tmp_path):
    assert resolve_db_path(tmp_path, LOG) == tmp_path / "tyleax.db"
    assert not (tmp_path / "tyly.db").exists()


def test_when_both_exist_the_new_one_wins_and_the_old_one_is_left_alone(tmp_path):
    _make_legacy_db(tmp_path)
    Database(tmp_path / "tyleax.db").close()
    legacy_bytes = (tmp_path / "tyly.db").read_bytes()

    assert resolve_db_path(tmp_path, LOG) == tmp_path / "tyleax.db"
    assert (tmp_path / "tyly.db").read_bytes() == legacy_bytes


def test_a_failed_rename_is_rolled_back_and_the_legacy_file_keeps_being_used(tmp_path, monkeypatch):
    _make_legacy_db(tmp_path)
    (tmp_path / "tyly.db-journal").write_bytes(b"hot journal")
    real_rename = os.rename

    def flaky_rename(src, dst):
        if str(src).endswith("-journal"):
            raise PermissionError("simulated failure on the second file")
        return real_rename(src, dst)

    monkeypatch.setattr(db_module.os, "rename", flaky_rename)

    path = resolve_db_path(tmp_path, LOG)

    assert path == tmp_path / "tyly.db"  # still on the old name...
    assert (tmp_path / "tyly.db").exists() and (tmp_path / "tyly.db-journal").exists()
    assert not (tmp_path / "tyleax.db").exists()  # ...and never split across two names
    reopened = Database(path)
    assert reopened.query_one("SELECT value FROM settings WHERE key = 'probe'")["value"] == '"kept"'
    reopened.close()


def test_main_resolves_the_database_path_through_the_migration():
    source = (Path(__file__).resolve().parent.parent / "main.py").read_text(encoding="utf-8")
    assert "resolve_db_path(data_dir" in source
    # It must run before a staged restore targets the path.
    assert source.index("resolve_db_path(data_dir") < source.index("apply_staged_restore(data_dir")


# -- Keychain service name ------------------------------------------------------


class _FakeKeyring:
    """In-memory stand-in for the `keyring` module."""

    def __init__(self):
        self.items: dict[tuple[str, str], str] = {}
        self.fail_set_for: set[str] = set()

    def get_password(self, service, username):
        return self.items.get((service, username))

    def set_password(self, service, username, password):
        if service in self.fail_set_for:
            raise RuntimeError("keychain write refused")
        self.items[(service, username)] = password

    def delete_password(self, service, username):
        if (service, username) not in self.items:
            raise KeyError("not found")
        del self.items[(service, username)]


@pytest.fixture
def keychain(monkeypatch, tmp_path):
    fake = _FakeKeyring()
    monkeypatch.setitem(sys.modules, "keyring", fake)
    store = CredentialStore(tmp_path)
    assert store.backend_name() == "os-keychain"
    return fake, store


def test_the_current_service_name_is_the_renamed_one():
    assert credentials_module.SERVICE_NAME == "tyleax-ai-provider"


def test_a_key_saved_under_the_old_service_is_found_and_moved(keychain):
    fake, store = keychain
    fake.items[("tyly-ai-provider", "provider-1")] = "sk-secret"

    assert store.get_secret("provider-1") == "sk-secret"

    assert fake.items[("tyleax-ai-provider", "provider-1")] == "sk-secret"
    assert ("tyly-ai-provider", "provider-1") not in fake.items
    assert store.get_secret("provider-1") == "sk-secret"  # and keeps working afterwards


def test_a_failed_copy_still_returns_the_key_and_keeps_the_old_entry(keychain):
    fake, store = keychain
    fake.items[("tyly-ai-provider", "provider-1")] = "sk-secret"
    fake.fail_set_for.add("tyleax-ai-provider")

    assert store.get_secret("provider-1") == "sk-secret"
    assert fake.items[("tyly-ai-provider", "provider-1")] == "sk-secret"  # nothing lost


def test_the_new_service_wins_over_a_stale_old_entry(keychain):
    fake, store = keychain
    fake.items[("tyly-ai-provider", "provider-1")] = "old"
    fake.items[("tyleax-ai-provider", "provider-1")] = "new"

    assert store.get_secret("provider-1") == "new"


def test_saving_a_key_clears_any_old_copy(keychain):
    fake, store = keychain
    fake.items[("tyly-ai-provider", "provider-1")] = "old"

    store.set_secret("provider-1", "fresh")

    assert fake.items == {("tyleax-ai-provider", "provider-1"): "fresh"}


def test_deleting_a_key_removes_it_everywhere_so_it_cannot_come_back(keychain):
    fake, store = keychain
    fake.items[("tyly-ai-provider", "provider-1")] = "old"
    fake.items[("tyleax-ai-provider", "provider-1")] = "new"

    store.delete_secret("provider-1")

    assert fake.items == {}
    assert store.get_secret("provider-1") is None


def test_a_missing_key_is_just_none(keychain):
    _, store = keychain
    assert store.get_secret("nope") is None
