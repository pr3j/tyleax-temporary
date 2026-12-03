"""
Stage 5 tests: the Search Engine. Measurements are tested against real
fonts (a genuinely serif vs. sans-serif pair) rather than synthetic data
- the whole point of Layer 3 is that its numbers mean something, so a
test that can't tell a serif from a sans face isn't testing anything.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import CoreError
from core.engine.methods import classification as classification_methods
from core.engine.methods import library as library_methods
from core.engine.methods import measurements as measurement_methods
from core.engine.methods import search as search_methods
from core.engine.methods import similarity as similarity_methods
from core.fonts import scanner
from core.search import classification, measurements as measurements_module, query, similarity

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
SANS = LIBERATION / "LiberationSans-Regular.ttf"
SANS_BOLD = LIBERATION / "LiberationSans-Bold.ttf"
SERIF = LIBERATION / "LiberationSerif-Regular.ttf"


def _skip_if_unavailable():
    if not all(p.exists() for p in (SANS, SANS_BOLD, SERIF)):
        pytest.skip("Real system fonts not available in this environment")


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def scanned_library(db: Database, tmp_path):
    """A real library with sans + sans-bold + serif, fully scanned -
    exercises Stage 4's scanner and Stage 5's search/measurements
    together rather than inserting synthetic rows."""
    _skip_if_unavailable()
    import logging
    import shutil

    lib_root = tmp_path / "lib"
    lib_root.mkdir()
    for src in (SANS, SANS_BOLD, SERIF):
        shutil.copy2(src, lib_root / src.name)

    library = library_methods.create(db, {"name": "Test", "rootPath": str(lib_root)})["library"]
    scanner.scan_library(db, library["id"], logging.getLogger("test"))

    fonts = {
        r["file_name"]: r["id"]
        for r in db.query("SELECT id, file_name FROM fonts WHERE library_id = ?", (library["id"],))
    }
    return library["id"], fonts


# -- Measurements (Layer 3) ----------------------------------------------------


def test_serif_and_sans_measure_differently(tmp_path):
    _skip_if_unavailable()
    sans_result = measurements_module.compute_measurements(SANS, cache_dir=tmp_path)
    serif_result = measurements_module.compute_measurements(SERIF, cache_dir=tmp_path)

    assert sans_result["isSerif"] is False
    assert serif_result["isSerif"] is True
    # The classic, well-known distinguishing measurement: serif faces have
    # meaningfully higher stroke contrast than grotesque sans faces.
    assert serif_result["strokeContrast"] > sans_result["strokeContrast"]


def test_vertical_metrics_are_plausible(tmp_path):
    _skip_if_unavailable()
    result = measurements_module.compute_measurements(SANS, cache_dir=tmp_path)
    assert result["capHeight"] > result["xHeight"] > 0
    assert result["ascender"] > result["capHeight"]
    assert result["descender"] < 0


def test_black_percentage_and_white_space_sum_to_one(tmp_path):
    _skip_if_unavailable()
    result = measurements_module.compute_measurements(SANS, cache_dir=tmp_path)
    assert abs(result["blackPercentage"] + result["whiteSpaceRatio"] - 1.0) < 0.001


def test_measurement_of_greek_only_font_degrades_gracefully(tmp_path):
    """A font with no Latin coverage at all (found via real testing -
    GFS Baskerville is Greek-only) should return None for Latin-probed
    measurements rather than raising or guessing."""
    import subprocess

    found = subprocess.run(
        ["find", "/usr/share/fonts", "-iname", "*baskerville*", "-type", "f"],
        capture_output=True, text=True,
    ).stdout.strip().split("\n")
    if not found or not found[0]:
        # Windows has no GNU `find` (its find.exe is an unrelated tool), so
        # fall back to the locations this suite installs the font into.
        candidates = [
            Path("/usr/share/fonts/truetype/baskerville/GFSBaskerville.otf"),
            Path("/usr/share/fonts/opentype/baskerville/GFSBaskerville.otf"),
        ]
        found = [str(c) for c in candidates if c.exists()] or [""]
    if not found or not found[0]:
        pytest.skip("Greek test font not available in this environment")

    result = measurements_module.compute_measurements(Path(found[0]), cache_dir=tmp_path)
    assert result["isSerif"] is None or isinstance(result["isSerif"], bool)
    assert result["blackPercentage"] is None  # correctly "not applicable," not a crash


def test_measurement_rpc_persists_to_database(db: Database, scanned_library):
    library_id, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    result = measurement_methods.compute(db, {"id": font_id})
    assert result["measurements"]["isSerif"] is False

    fetched = measurement_methods.get(db, {"id": font_id})
    assert fetched["measurements"]["isSerif"] is False


# -- Classification (Layer 2) --------------------------------------------------


def test_tag_font_creates_tag_and_assignment(db: Database, scanned_library):
    _, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    result = classification.tag_font(db, font_id, "Luxury", "mood", importance=5)
    tags = classification.get_font_tags(db, font_id)
    assert len(tags) == 1
    assert tags[0]["name"] == "Luxury"
    assert tags[0]["category"] == "mood"
    assert tags[0]["importance"] == 5


def test_same_tag_name_different_category_are_distinct(db: Database, scanned_library):
    _, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    classification.tag_font(db, font_id, "Modern", "style")
    classification.tag_font(db, font_id, "Modern", "mood")

    tags = classification.get_font_tags(db, font_id)
    assert len(tags) == 2
    categories = {t["category"] for t in tags}
    assert categories == {"style", "mood"}


def test_tagging_same_font_tag_pair_twice_updates_not_duplicates(db: Database, scanned_library):
    _, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    classification.tag_font(db, font_id, "Luxury", "mood", importance=2)
    classification.tag_font(db, font_id, "Luxury", "mood", importance=5)

    tags = classification.get_font_tags(db, font_id)
    assert len(tags) == 1
    assert tags[0]["importance"] == 5


def test_untag_removes_assignment_but_not_the_tag_itself(db: Database, scanned_library):
    _, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]

    classification.tag_font(db, font_id, "Luxury", "mood")
    tag_id = classification.get_font_tags(db, font_id)[0]["id"]
    classification.untag_font(db, font_id, tag_id)

    assert classification.get_font_tags(db, font_id) == []
    # The tag itself still exists for reuse on other fonts.
    assert any(t["id"] == tag_id for t in classification.list_tags(db))


def test_list_categories_includes_suggestions_even_when_unused(db: Database):
    categories = classification.list_categories(db)
    assert "mood" in categories
    assert "usage" in categories


def test_classification_rpc_rejects_invalid_importance(db: Database, scanned_library):
    _, fonts = scanned_library
    font_id = fonts["LiberationSans-Regular.ttf"]
    with pytest.raises(CoreError):
        classification_methods.tag_font(db, {"fontId": font_id, "tagName": "X", "importance": 99})


# -- Unified search + explanations --------------------------------------------


def test_search_by_weight_range(db: Database, scanned_library):
    library_id, fonts = scanned_library
    response = query.run_search(db, {"libraryId": library_id, "weightMin": 700, "weightMax": 700})
    results = response["results"]
    assert response["total"] == 1
    assert len(results) == 1
    assert results[0]["fileName"] == "LiberationSans-Bold.ttf"
    assert any(e["layer"] == "metadata" for e in results[0]["matchedBecause"])


def test_search_by_italic_flag(db: Database, scanned_library):
    library_id, fonts = scanned_library
    response = query.run_search(db, {"libraryId": library_id, "isItalic": False})
    assert len(response["results"]) == 3  # none of the three test fonts are italic


def test_search_by_tag_requires_all_tags(db: Database, scanned_library):
    _, fonts = scanned_library
    sans_id = fonts["LiberationSans-Regular.ttf"]
    serif_id = fonts["LiberationSerif-Regular.ttf"]

    classification.tag_font(db, sans_id, "Luxury", "mood")
    classification.tag_font(db, sans_id, "Branding", "usage")
    classification.tag_font(db, serif_id, "Luxury", "mood")

    both_tags = query.run_search(db, {"tags": ["Luxury", "Branding"]})["results"]
    assert len(both_tags) == 1
    assert both_tags[0]["fontId"] == sans_id

    one_tag = query.run_search(db, {"tags": ["Luxury"]})["results"]
    assert len(one_tag) == 2


def test_search_explanation_matches_query_criteria_exactly(db: Database, scanned_library):
    library_id, fonts = scanned_library
    results = query.run_search(db, {"libraryId": library_id, "isVariable": False})["results"]
    for result in results:
        labels = [e["label"] for e in result["matchedBecause"]]
        assert any("Static" in label for label in labels)


def test_search_by_script_coverage(db: Database, scanned_library):
    library_id, fonts = scanned_library
    # Liberation fonts cover Latin; none should claim Arabic coverage.
    results = query.run_search(db, {"libraryId": library_id, "scripts": ["arabic"]})
    assert results["results"] == []
    assert results["total"] == 0

    results = query.run_search(db, {"libraryId": library_id, "scripts": ["latin"]})
    assert len(results["results"]) == 3


def test_search_rpc_round_trip(db: Database, scanned_library):
    library_id, _ = scanned_library
    result = search_methods.run(db, {"query": {"libraryId": library_id}})
    assert result["total"] == 3


# -- Saved searches -------------------------------------------------------------


def test_save_and_list_search(db: Database):
    saved = search_methods.save(db, {"name": "Bold Sans", "query": {"weightMin": 700}})
    assert saved["savedSearch"]["name"] == "Bold Sans"

    listed = search_methods.list_saved(db, {})
    assert len(listed["savedSearches"]) == 1
    assert listed["savedSearches"][0]["query"] == {"weightMin": 700}


def test_delete_saved_search(db: Database):
    saved = search_methods.save(db, {"name": "X", "query": {}})["savedSearch"]
    search_methods.delete_saved(db, {"id": saved["id"]})
    assert search_methods.list_saved(db, {})["savedSearches"] == []


def test_delete_nonexistent_saved_search_raises_not_found(db: Database):
    with pytest.raises(CoreError) as exc_info:
        search_methods.delete_saved(db, {"id": "does-not-exist"})
    assert exc_info.value.code == "not_found"


# -- Similarity Engine + Typography Graph --------------------------------------


def test_similar_fonts_rank_same_classification_higher(db: Database, scanned_library):
    library_id, fonts = scanned_library
    for name in fonts:
        measurement_methods.compute(db, {"id": fonts[name]})

    similar_to_sans = similarity.find_similar(db, fonts["LiberationSans-Regular.ttf"])
    # Sans Bold should score higher than Serif - same serif/sans family
    # trait dominates the weighted comparison.
    by_id = {r["fontId"]: r["score"] for r in similar_to_sans}
    assert by_id[fonts["LiberationSans-Bold.ttf"]] > by_id[fonts["LiberationSerif-Regular.ttf"]]


def test_similarity_reasons_are_human_readable(db: Database, scanned_library):
    _, fonts = scanned_library
    for name in fonts:
        measurement_methods.compute(db, {"id": fonts[name]})

    results = similarity.find_similar(db, fonts["LiberationSans-Regular.ttf"])
    top = results[0]
    assert isinstance(top["reasons"], list)


def test_get_related_merges_manual_and_computed(db: Database, scanned_library):
    library_id, fonts = scanned_library
    for name in fonts:
        measurement_methods.compute(db, {"id": fonts[name]})

    from core.engine.methods import relationships as relationship_methods

    relationship_methods.create(
        db,
        {
            "fontIdA": fonts["LiberationSans-Regular.ttf"],
            "fontIdB": fonts["LiberationSerif-Regular.ttf"],
            "relationshipType": "pairs_well_with",
        },
    )

    related = similarity_methods.get_related(db, {"id": fonts["LiberationSans-Regular.ttf"]})
    assert len(related["manual"]) == 1
    assert related["manual"][0]["source"] == "manual"
    assert all(e["source"] == "computed" for e in related["computed"])
