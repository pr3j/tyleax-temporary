"""
Manual curation - the FontFlow-style "decide each family by hand" workflow.

  * decisions are saved immediately and return the previous one (undo);
  * the taxonomy defaults to FontFlow's (10 categories, 5 tiers,
    REVIEW_LATER) and is validated, so an edit can't break folder names or
    orphan families;
  * a family decided by hand is ALWAYS placed where the person put it, in
    every mode; `mode: "manual"` leaves undecided families untouched and
    `mode: "automatic"` lets the engine organize them;
  * nothing is ever lost, and a second run changes nothing.
"""

from __future__ import annotations

import hashlib
import json
import logging
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError
from core.engine.methods import curation as curation_methods
from core.engine.methods import library as library_methods
from core.fonts import curation
from core.fonts import organizer as organizer_module
from core.fonts import scanner
from core.fonts.transactions import TransactionManager

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
needs_fonts = pytest.mark.skipif(
    not (LIBERATION / "LiberationSans-Regular.ttf").exists(), reason="Liberation fonts not available"
)
SANS, SANS_BOLD, SERIF, MONO = (
    "LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSerif-Regular.ttf", "LiberationMono-Regular.ttf",
)


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def library(db, tmp_path):
    """A messy library: 4 files in 3 families, in odd folders."""
    root = tmp_path / "Lib"
    for rel in (f"a/{SANS}", f"a/{SANS_BOLD}", f"b/{SERIF}", f"c/{MONO}"):
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(LIBERATION / Path(rel).name, root / rel)
    library_id = library_methods.create(db, {"name": "Lib", "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    return library_id, root


def family_id(db, name):
    return db.query_one("SELECT id FROM families WHERE name = ?", (name,))["id"]


def decide(db, name, category=None, tier=None, status="decided"):
    decision = {"status": "uncertain"} if status == "uncertain" else {"status": "decided", "categoryKey": category, "tierKey": tier}
    return curation.set_decision(db, family_id(db, name), decision)


def fingerprint(*folders):
    seen: dict[str, int] = {}
    for folder in folders:
        for p in Path(folder).rglob("*"):
            if p.is_file() and p.name not in (organizer_module.REVIEW_MANIFEST, organizer_module.REVIEW_README):
                h = hashlib.sha256(p.read_bytes()).hexdigest()
                seen[h] = seen.get(h, 0) + 1
    return seen


def rel(path, root):
    return Path(path).relative_to(root).parts


# -- Taxonomy -----------------------------------------------------------------------------


def test_the_default_taxonomy_is_fontflows_own(db):
    taxonomy = curation.load_taxonomy(db)
    assert [c["key"] for c in taxonomy["categories"]] == list("1234567890")
    assert taxonomy["categories"][0] == {
        "key": "1", "name": "Sans Serif - Modern", "folder": "01_Sans_Modern", "color": "#00ff88",
        "suggest": {"engine": ["sans"], "languages": []},
    }
    assert [t["folder"] for t in taxonomy["tiers"]] == ["A_Favorite", "B_Primary", "C_Secondary", "D_Archive", "E_Testing"]
    assert taxonomy["uncertainFolder"] == "REVIEW_LATER"


def test_a_saved_taxonomy_is_used_and_the_default_comes_back_on_reset(db):
    custom = curation.load_taxonomy(db)
    custom["categories"] = custom["categories"][:2]
    custom["categories"][0]["name"] = "My Sans"
    custom["tiers"] = custom["tiers"][:1]
    saved = curation.save_taxonomy(db, custom)
    assert curation.load_taxonomy(db) == saved and len(saved["categories"]) == 2 and saved["categories"][0]["name"] == "My Sans"
    curation_methods.reset_taxonomy(db, {})
    assert len(curation.load_taxonomy(db)["categories"]) == 10


@pytest.mark.parametrize("mutate,message", [
    (lambda t: t["categories"][0].update(folder="bad/name"), "not a usable folder name"),
    (lambda t: t["categories"][0].update(folder="CON"), "not a usable folder name"),
    (lambda t: t["categories"][1].update(folder="01_sans_modern"), "same folder name"),
    (lambda t: t["categories"][1].update(key="1"), "same key"),
    (lambda t: t["categories"][0].update(key="x"), "must be one of"),
    (lambda t: t["categories"][0].update(color="green"), "must look like"),
    (lambda t: t["categories"][0].update(name=""), "name of 1-60"),
    (lambda t: t.update(categories=[]), "At least one category"),
    (lambda t: t.update(uncertainFolder="01_Sans_Modern"), "must differ"),
    (lambda t: t["tiers"][0].update(folder="B_Primary"), "same folder name"),
])
def test_a_bad_taxonomy_is_refused_with_the_reason(db, mutate, message):
    taxonomy = curation.load_taxonomy(db)
    mutate(taxonomy)
    with pytest.raises(curation.CurationError, match=message):
        curation.validate_taxonomy(taxonomy)
    with pytest.raises(InvalidParamsError):  # and the RPC reports it as a parameter problem
        curation_methods.set_taxonomy(db, {"taxonomy": taxonomy})


@needs_fonts
def test_a_category_or_tier_that_families_are_filed_under_cannot_be_removed(db, library):
    decide(db, "Liberation Sans", "1", "2")
    taxonomy = curation.load_taxonomy(db)
    without_category = {**taxonomy, "categories": taxonomy["categories"][1:]}
    with pytest.raises(curation.CurationError, match="1 family is filed under the category"):
        curation.save_taxonomy(db, without_category)
    without_tier = {**taxonomy, "tiers": [t for t in taxonomy["tiers"] if t["key"] != "2"]}
    with pytest.raises(curation.CurationError, match="filed under the tier"):
        curation.save_taxonomy(db, without_tier)
    renamed = {**taxonomy}
    renamed["categories"] = [dict(c) for c in taxonomy["categories"]]
    renamed["categories"][0]["folder"] = "01_Modern_Sans"  # renaming a folder is fine
    assert curation.save_taxonomy(db, renamed)["categories"][0]["folder"] == "01_Modern_Sans"


# -- Suggestions ---------------------------------------------------------------------------


@pytest.mark.parametrize("language,engine,expected", [
    ("persian", "sans", "9"),      # a Persian font is a Persian font whatever its shapes
    ("arabic", "serif", "9"),
    ("latin", "sans", "1"), ("latin", "serif", "3"), ("latin", "monospaced", "8"),
    ("latin", "script", "7"), ("latin", "handwritten", "7"), ("latin", "display", "6"),
    ("latin", "symbols", "0"),
    ("hebrew", "sans", "1"),
])
def test_the_engine_suggests_a_category_in_your_own_taxonomy(db, language, engine, expected):
    assert curation.suggest_category(curation.load_taxonomy(db), language, engine) == expected


def test_a_category_nobody_claims_is_never_suggested(db):
    taxonomy = curation.load_taxonomy(db)
    for category in taxonomy["categories"]:
        category["suggest"] = {"engine": [], "languages": []}
    assert curation.suggest_category(taxonomy, "latin", "sans") is None


# -- Decisions -------------------------------------------------------------------------------


@needs_fonts
def test_a_decision_is_saved_and_returns_the_previous_one_for_undo(db, library):
    fid = family_id(db, "Liberation Sans")
    assert curation.set_decision(db, fid, {"status": "decided", "categoryKey": "1", "tierKey": "2"}) is None
    assert curation.get_decision(db, fid) == {"status": "decided", "categoryKey": "1", "tierKey": "2"}
    previous = curation.set_decision(db, fid, {"status": "decided", "categoryKey": "3", "tierKey": None})
    assert previous == {"status": "decided", "categoryKey": "1", "tierKey": "2"}
    assert curation.set_decision(db, fid, previous) == {"status": "decided", "categoryKey": "3", "tierKey": None}  # undo
    assert curation.set_decision(db, fid, None) == previous  # clear
    assert curation.get_decision(db, fid) is None


@needs_fonts
def test_marking_a_family_uncertain_and_bad_decisions(db, library):
    fid = family_id(db, "Liberation Sans")
    curation.set_decision(db, fid, {"status": "uncertain", "categoryKey": "1"})
    assert curation.get_decision(db, fid) == {"status": "uncertain", "categoryKey": None, "tierKey": None}
    for bad in ({"status": "decided", "categoryKey": "7x"}, {"status": "decided", "categoryKey": "1", "tierKey": "9"},
                {"status": "maybe"}, {}):
        with pytest.raises(curation.CurationError):
            curation.set_decision(db, fid, bad)
    with pytest.raises(curation.CurationError):
        curation.set_decision(db, "no-such-family", None)
    with pytest.raises(InvalidParamsError):
        curation_methods.set_(db, {"familyId": fid})  # null must be explicit
    assert curation.get_decision(db, fid)["status"] == "uncertain"  # nothing changed


@needs_fonts
def test_decisions_survive_a_restart_of_the_session(db, library, tmp_path):
    _, _ = library
    decide(db, "Liberation Serif", "3", "1")
    db.close()
    reopened = Database(tmp_path / "tyleax-test.db")
    try:
        assert curation.get_decision(reopened, family_id(reopened, "Liberation Serif")) == {
            "status": "decided", "categoryKey": "3", "tierKey": "1",
        }
    finally:
        reopened.close()


# -- The queue ----------------------------------------------------------------------------------


@needs_fonts
def test_the_queue_is_alphabetical_with_progress_counts(db, library):
    library_id, _ = library
    listing = curation.list_families(db, library_id, "undecided")
    assert [i["name"] for i in listing["items"]] == ["Liberation Mono", "Liberation Sans", "Liberation Serif"]
    assert [i["fontCount"] for i in listing["items"]] == [1, 2, 1]
    assert listing["counts"] == {"total": 3, "decided": 0, "uncertain": 0, "undecided": 3}

    decide(db, "Liberation Mono", "8", "2")
    decide(db, "Liberation Sans", status="uncertain")
    assert [i["name"] for i in curation.list_families(db, library_id, "undecided")["items"]] == ["Liberation Serif"]
    assert [i["name"] for i in curation.list_families(db, library_id, "uncertain")["items"]] == ["Liberation Sans"]
    assert [i["name"] for i in curation.list_families(db, library_id, "decided")["items"]] == ["Liberation Mono"]
    assert len(curation.list_families(db, library_id, "all")["items"]) == 3
    assert curation.list_families(db, library_id, "undecided")["counts"] == {"total": 3, "decided": 1, "uncertain": 1, "undecided": 1}


@needs_fonts
def test_searching_the_queue_matches_family_names(db, library):
    library_id, _ = library
    names = [i["name"] for i in curation.list_families(db, library_id, "all", "MONO")["items"]]
    assert names == ["Liberation Mono"]
    with pytest.raises(NotFoundError):
        curation_methods.list_(db, {"libraryId": "nope"})
    with pytest.raises(InvalidParamsError):
        curation_methods.list_(db, {"libraryId": library_id, "filter": "bogus"})


@needs_fonts
def test_a_family_detail_shows_styles_the_engines_verdict_and_its_suggestion(db, library):
    detail = curation.family_detail(db, family_id(db, "Liberation Sans"))
    assert [f["styleName"] for f in detail["fonts"]] == ["Regular", "Bold"]
    assert [f["weight"] for f in detail["fonts"]] == [400, 700]
    assert detail["engine"] == {"category": "sans", "language": "Latin", "categoryName": "Sans Serif"}
    assert detail["suggestedCategoryKey"] == "1"
    assert detail["decision"] is None
    mono = curation.family_detail(db, family_id(db, "Liberation Mono"))
    assert mono["engine"]["category"] == "monospaced" and mono["suggestedCategoryKey"] == "8"
    decide(db, "Liberation Sans", "2", "3")
    assert curation.family_detail(db, family_id(db, "Liberation Sans"))["decision"]["categoryKey"] == "2"


@needs_fonts
def test_the_summary_counts_families_per_category_and_tier(db, library):
    library_id, _ = library
    decide(db, "Liberation Sans", "1", "2")
    decide(db, "Liberation Serif", "1", "1")
    decide(db, "Liberation Mono", "8", None)
    assert curation.summary(db, library_id) == {
        "counts": {"total": 3, "decided": 3, "uncertain": 0, "undecided": 0},
        "perCategory": {"1": 2, "8": 1}, "perTier": {"2": 1, "1": 1},
    }


# -- Planning: your decisions win ---------------------------------------------------------------


@needs_fonts
def test_a_family_decided_by_hand_goes_exactly_where_you_put_it(db, library, tmp_path):
    library_id, root = library
    decide(db, "Liberation Sans", "1", "2")
    decide(db, "Liberation Serif", "3", None)  # category only, no tier
    plan = organizer_module.plan_full(db, library_id, {"mode": "manual", "reviewFolder": str(tmp_path / "R")})
    targets = {Path(m["from"]).name: rel(m["to"], root) for m in plan["proposedMoves"]}
    assert targets[SANS] == ("01_Sans_Modern", "B_Primary", "Liberation Sans", SANS)
    assert targets[SANS_BOLD] == ("01_Sans_Modern", "B_Primary", "Liberation Sans", SANS_BOLD)
    assert targets[SERIF] == ("03_Serif_Editorial", "Liberation Serif", SERIF)


@needs_fonts
def test_manual_mode_leaves_undecided_families_exactly_where_they_are(db, library, tmp_path):
    library_id, root = library
    decide(db, "Liberation Sans", "1", "2")
    plan = organizer_module.plan_full(db, library_id, {"mode": "manual", "reviewFolder": str(tmp_path / "R")})
    assert {Path(m["from"]).name for m in plan["proposedMoves"]} == {SANS, SANS_BOLD}  # not Serif, not Mono
    assert plan["organizeMode"] == "manual"
    assert plan["curation"] == {"byHand": 1, "decided": 1, "uncertain": 0, "undecided": 2, "leftInPlace": 2}
    organizer_module.apply_plan(db, plan, TransactionManager(tmp_path / "txn"))
    assert (root / "b" / SERIF).exists() and (root / "c" / MONO).exists()  # untouched
    assert (root / "01_Sans_Modern/B_Primary/Liberation Sans" / SANS).exists()


@needs_fonts
def test_automatic_mode_organizes_the_rest_but_never_touches_what_you_decided(db, library, tmp_path):
    library_id, root = library
    decide(db, "Liberation Sans", "2", "4")  # YOU said Classic / Archive; the engine would say Sans Serif
    plan = organizer_module.plan_full(db, library_id, {"mode": "automatic", "reviewFolder": str(tmp_path / "R")})
    targets = {Path(m["from"]).name: rel(m["to"], root) for m in plan["proposedMoves"]}
    assert targets[SANS] == ("02_Sans_Classic", "D_Archive", "Liberation Sans", SANS)  # your decision beat the engine
    assert targets[SERIF] == ("Latin", "Serif", "Liberation Serif", SERIF)  # the engine placed the rest
    assert targets[MONO] == ("Latin", "Monospace", "Liberation Mono", MONO)
    assert plan["curation"]["undecided"] == 2 and plan["curation"]["leftInPlace"] == 0


@needs_fonts
def test_the_default_mode_is_automatic(db, library, tmp_path):
    library_id, _ = library
    plan = organizer_module.plan_full(db, library_id, {"reviewFolder": str(tmp_path / "R")})
    assert plan["organizeMode"] == "automatic" and plan["mode"] == "full"  # "mode" still marks the plan type
    assert len(plan["proposedMoves"]) == 4


@needs_fonts
def test_uncertain_families_go_to_the_review_later_folder(db, library, tmp_path):
    library_id, root = library
    decide(db, "Liberation Mono", status="uncertain")
    plan = organizer_module.plan_full(db, library_id, {"mode": "manual", "reviewFolder": str(tmp_path / "R")})
    [move] = plan["proposedMoves"]
    assert rel(move["to"], root) == ("REVIEW_LATER", "Liberation Mono", MONO)
    assert plan["curation"]["uncertain"] == 1


@needs_fonts
def test_a_custom_taxonomy_changes_the_folders(db, library, tmp_path):
    library_id, root = library
    taxonomy = curation.load_taxonomy(db)
    taxonomy["categories"][0]["folder"] = "Sans (modern)"
    taxonomy["tiers"][1]["folder"] = "Main"
    taxonomy["uncertainFolder"] = "Not sure"
    curation.save_taxonomy(db, taxonomy)
    decide(db, "Liberation Sans", "1", "2")
    decide(db, "Liberation Mono", status="uncertain")
    plan = organizer_module.plan_full(db, library_id, {"mode": "manual", "reviewFolder": str(tmp_path / "R")})
    targets = {Path(m["from"]).name: rel(m["to"], root)[:-1] for m in plan["proposedMoves"]}
    assert targets[SANS] == ("Sans (modern)", "Main", "Liberation Sans")
    assert targets[MONO] == ("Not sure", "Liberation Mono")


@needs_fonts
def test_a_decision_whose_category_was_removed_counts_as_undecided(db, library, tmp_path):
    library_id, root = library
    decide(db, "Liberation Sans", "5", None)
    db.execute("DELETE FROM curation_decisions")  # (removal is blocked by the API, so simulate old data)
    decide(db, "Liberation Sans", "5", None)
    taxonomy = curation.load_taxonomy(db)
    db.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (curation.TAXONOMY_SETTING_KEY,
         json.dumps({**taxonomy, "categories": [c for c in taxonomy["categories"] if c["key"] != "5"]})),
    )
    plan = organizer_module.plan_full(db, library_id, {"mode": "manual", "reviewFolder": str(tmp_path / "R")})
    assert plan["proposedMoves"] == [] and plan["curation"]["undecided"] == 3


@needs_fonts
def test_changing_your_mind_moves_the_family_and_tidies_the_old_folder(db, library, tmp_path):
    library_id, root = library
    options = {"mode": "manual", "reviewFolder": str(tmp_path / "R"), "cleanupEmptyDirs": True}
    decide(db, "Liberation Sans", "1", "2")
    organizer_module.apply_plan(db, organizer_module.plan_full(db, library_id, options), TransactionManager(tmp_path / "t1"))
    decide(db, "Liberation Sans", "2", "1")  # Classic / Favorite instead
    plan = organizer_module.plan_full(db, library_id, options)
    organizer_module.apply_plan(db, plan, TransactionManager(tmp_path / "t2"))
    assert (root / "02_Sans_Classic/A_Favorite/Liberation Sans" / SANS).exists()
    assert not (root / "01_Sans_Modern/B_Primary").exists()  # the now-empty folders went; nothing else did
    for row in db.query("SELECT file_path FROM fonts"):
        assert Path(row["file_path"]).exists()


@needs_fonts
def test_curated_runs_lose_nothing_and_a_second_run_changes_nothing(db, library, tmp_path):
    library_id, root = library
    shutil.copy2(LIBERATION / SANS, root / "a" / "Copy of Sans.ttf")  # an exact duplicate
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    decide(db, "Liberation Sans", "1", "2")
    decide(db, "Liberation Mono", "8", "1")
    review = tmp_path / "Review"
    before = fingerprint(root)
    options = {"mode": "automatic", "reviewFolder": str(review)}

    plan = organizer_module.plan_full(db, library_id, options)
    result = organizer_module.apply_plan(db, plan, TransactionManager(tmp_path / "txn"))

    assert result["skipped"] == [] and not result["cancelled"]
    assert fingerprint(root, review) == before  # not a byte lost, duplicates included
    again = organizer_module.plan_full(db, library_id, options)
    assert (again["proposedMoves"], again["duplicateMoves"], again["conflictMoves"]) == ([], [], [])


@needs_fonts
def test_a_licence_beside_one_curated_family_moves_into_its_folder(db, tmp_path):
    root = tmp_path / "Lib"
    (root / "Sans").mkdir(parents=True)
    for name in (SANS, SANS_BOLD):
        shutil.copy2(LIBERATION / name, root / "Sans" / name)
    (root / "Sans" / "OFL.txt").write_text("license", encoding="utf-8")
    library_id = library_methods.create(db, {"name": "Lib", "rootPath": str(root)})["library"]["id"]
    scanner.scan_library(db, library_id, logging.getLogger("test"))
    decide(db, "Liberation Sans", "1", "2")
    plan = organizer_module.plan_full(db, library_id, {"mode": "manual", "reviewFolder": str(tmp_path / "R")})
    organizer_module.apply_plan(db, plan, TransactionManager(tmp_path / "txn"))
    assert (root / "01_Sans_Modern/B_Primary/Liberation Sans/OFL.txt").read_text(encoding="utf-8") == "license"
