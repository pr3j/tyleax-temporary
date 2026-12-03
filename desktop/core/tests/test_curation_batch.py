"""Deciding several families at once (`curation.setMany`).

The promise is the same as for one family - saved at once, the previous decisions handed back so the screen can undo
- plus one more: a batch is ALL or NOTHING. A bad entry anywhere in it must leave every family as it was.
"""
from __future__ import annotations

import pytest

from core.database.db import Database
from core.engine.errors import InvalidParamsError
from core.engine.methods import curation as curation_methods
from core.fonts import curation

SANS = {"status": "decided", "categoryKey": "1", "tierKey": "2"}
SERIF = {"status": "decided", "categoryKey": "3"}
UNSURE = {"status": "uncertain"}


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "t.db")
    database.execute("INSERT INTO libraries (id, name, root_path) VALUES ('lib', 'Lib', '/lib')")
    for n in range(6):
        database.execute("INSERT INTO families (id, library_id, name) VALUES (?, 'lib', ?)", (f"fam-{n}", f"Family {n}"))
    yield database
    database.close()


def decisions(db):
    return {fid: curation.get_decision(db, fid) for fid in (f"fam-{n}" for n in range(6))}


# ── the atomic write underneath ─────────────────────────────────────────────────────────────────────────────────────

def test_execute_atomic_writes_everything_or_nothing(db):
    good = ("INSERT INTO curation_decisions (family_id, library_id, status) VALUES (?, 'lib', 'uncertain')", ("fam-0",))
    bad = ("INSERT INTO no_such_table VALUES (1)", ())
    with pytest.raises(Exception):
        db.execute_atomic([good, bad])
    assert curation.get_decision(db, "fam-0") is None          # the first statement was undone
    db.execute_atomic([good])
    assert curation.get_decision(db, "fam-0") == UNSURE | {"categoryKey": None, "tierKey": None}


# ── the module ──────────────────────────────────────────────────────────────────────────────────────────────────────

def test_a_batch_sets_every_family_and_returns_each_previous_decision_in_order(db):
    curation.set_decision(db, "fam-1", SERIF)
    previous = curation.set_decisions(db, [("fam-0", SANS), ("fam-1", UNSURE), ("fam-2", None)])
    assert previous == [None, {"status": "decided", "categoryKey": "3", "tierKey": None}, None]
    got = decisions(db)
    assert got["fam-0"] == {"status": "decided", "categoryKey": "1", "tierKey": "2"}
    assert got["fam-1"]["status"] == "uncertain"
    assert got["fam-2"] is None


def test_a_batch_can_clear_decisions(db):
    curation.set_decisions(db, [("fam-0", SANS), ("fam-1", SANS)])
    previous = curation.set_decisions(db, [("fam-0", None), ("fam-1", None)])
    assert [p["categoryKey"] for p in previous] == ["1", "1"]
    assert decisions(db)["fam-0"] is None and decisions(db)["fam-1"] is None


def test_a_batch_is_the_same_as_deciding_one_by_one(db, tmp_path):
    changes = [("fam-0", SANS), ("fam-3", SERIF), ("fam-4", UNSURE), ("fam-5", None)]
    other = Database(tmp_path / "other.db")
    other.execute("INSERT INTO libraries (id, name, root_path) VALUES ('lib', 'Lib', '/lib')")
    for n in range(6):
        other.execute("INSERT INTO families (id, library_id, name) VALUES (?, 'lib', ?)", (f"fam-{n}", f"Family {n}"))
    singles = [curation.set_decision(other, fid, d) for fid, d in changes]
    batch = curation.set_decisions(db, changes)
    assert batch == singles
    assert decisions(db) == decisions(other)
    other.close()


@pytest.mark.parametrize("bad, message", [
    (("no-such-family", SANS), "Family not found"),
    (("fam-3", {"status": "decided", "categoryKey": "99"}), 'Unknown category "99"'),
    (("fam-3", {"status": "decided", "categoryKey": "1", "tierKey": "zz"}), 'Unknown tier "zz"'),
    (("fam-3", {"status": "maybe"}), "status"),
])
def test_one_bad_entry_refuses_the_whole_batch_and_changes_nothing(db, bad, message):
    curation.set_decision(db, "fam-2", SERIF)
    before = decisions(db)
    with pytest.raises(curation.CurationError, match=message):
        curation.set_decisions(db, [("fam-0", SANS), ("fam-1", UNSURE), bad, ("fam-4", SANS)])
    assert decisions(db) == before                              # not even the valid entries before it were applied


def test_an_empty_batch_does_nothing(db):
    assert curation.set_decisions(db, []) == []


def test_a_family_listed_twice_is_refused_rather_than_guessed(db):
    with pytest.raises(curation.CurationError, match="more than once"):
        curation.set_decisions(db, [("fam-0", SANS), ("fam-0", SERIF)])
    assert decisions(db)["fam-0"] is None


def test_an_oversized_batch_is_refused(db):
    too_many = [(f"fam-{n % 6}", SANS) for n in range(curation.MAX_BATCH + 1)]
    with pytest.raises(curation.CurationError, match="at most"):
        curation.set_decisions(db, too_many)


# ── the RPC ─────────────────────────────────────────────────────────────────────────────────────────────────────────

def test_the_rpc_applies_a_batch_and_returns_the_previous_decisions(db):
    curation.set_decision(db, "fam-1", SERIF)
    result = curation_methods.set_many(db, {"decisions": [
        {"familyId": "fam-0", "decision": SANS},
        {"familyId": "fam-1", "decision": None},
    ]})
    assert result == {"results": [
        {"familyId": "fam-0", "previous": None},
        {"familyId": "fam-1", "previous": {"status": "decided", "categoryKey": "3", "tierKey": None}},
    ]}
    assert decisions(db)["fam-1"] is None


@pytest.mark.parametrize("params", [
    {}, {"decisions": "nope"}, {"decisions": [{"decision": SANS}]}, {"decisions": [{"familyId": "fam-0"}]}, {"decisions": ["fam-0"]},
])
def test_the_rpc_rejects_malformed_requests(db, params):
    with pytest.raises(InvalidParamsError):
        curation_methods.set_many(db, params)


def test_the_rpc_turns_a_refused_batch_into_a_clear_error_and_changes_nothing(db):
    with pytest.raises(InvalidParamsError) as refused:
        curation_methods.set_many(db, {"decisions": [
            {"familyId": "fam-0", "decision": SANS},
            {"familyId": "fam-1", "decision": {"status": "decided", "categoryKey": "99"}},
        ]})
    assert 'Unknown category "99"' in refused.value.reason          # the person is told what was wrong
    assert decisions(db)["fam-0"] is None


def test_the_method_is_registered():
    assert curation_methods.METHODS["curation.setMany"] is curation_methods.set_many
