"""Stage 3 tests: Collections (backend only - full workspace is Stage 6),
font_relationships (the graph), Font DNA, and the FTS5 search indexes.

None of these have real data to work with yet - Stage 4 is what actually
scans a library into `fonts`/`families`. Tests here insert synthetic rows
directly via SQL (exactly the shape Stage 4's scanner will eventually
produce) so the mechanisms are still genuinely proven, not just present.
"""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import CoreError
from core.engine.methods import collections as collection_methods
from core.engine.methods import fontdna as fontdna_methods
from core.engine.methods import relationships as relationship_methods


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _make_font(db: Database, file_name: str, style_name: str = "Regular", notes: str = "") -> str:
    """Inserts a synthetic library + family + font, returning the font id."""
    lib_id = Database.new_id()
    db.execute(
        "INSERT INTO libraries (id, name, root_path) VALUES (?, 'Test Lib', '/tmp')", (lib_id,)
    )
    family_id = Database.new_id()
    db.execute(
        "INSERT INTO families (id, library_id, name) VALUES (?, ?, ?)",
        (family_id, lib_id, file_name.split(".")[0]),
    )
    font_id = Database.new_id()
    db.execute(
        "INSERT INTO fonts (id, library_id, family_id, file_path, file_name, format, "
        "style_name, user_notes) VALUES (?, ?, ?, ?, ?, 'ttf', ?, ?)",
        (font_id, lib_id, family_id, f"/tmp/{file_name}", file_name, style_name, notes),
    )
    return font_id


# -- Collections --------------------------------------------------------------


def test_collection_create_and_list(db: Database):
    created = collection_methods.create(db, {"name": "Favorites", "description": "The good stuff"})
    assert created["collection"]["name"] == "Favorites"
    assert len(collection_methods.list_(db, {})["collections"]) == 1


def test_collection_create_requires_name(db: Database):
    with pytest.raises(CoreError):
        collection_methods.create(db, {})


def test_collection_delete(db: Database):
    created = collection_methods.create(db, {"name": "X"})
    collection_methods.delete(db, {"id": created["collection"]["id"]})
    assert collection_methods.list_(db, {})["collections"] == []


# -- Font relationships (the graph) -------------------------------------------


def test_relationship_create_and_list_for_font(db: Database):
    font_a = _make_font(db, "Inter-Regular.ttf")
    font_b = _make_font(db, "SourceSans-Regular.ttf")

    created = relationship_methods.create(
        db,
        {"fontIdA": font_a, "fontIdB": font_b, "relationshipType": "pairs_well_with", "notes": "Both grotesques"},
    )
    assert created["relationship"]["relationshipType"] == "pairs_well_with"

    # Findable from either side of the relationship.
    from_a = relationship_methods.list_for_font(db, {"fontId": font_a})["relationships"]
    from_b = relationship_methods.list_for_font(db, {"fontId": font_b})["relationships"]
    assert len(from_a) == 1
    assert len(from_b) == 1


def test_relationship_rejects_self_reference(db: Database):
    font_a = _make_font(db, "Inter-Regular.ttf")
    with pytest.raises(CoreError):
        relationship_methods.create(
            db, {"fontIdA": font_a, "fontIdB": font_a, "relationshipType": "similar_to"}
        )


def test_relationship_cascades_on_font_delete(db: Database):
    font_a = _make_font(db, "A.ttf")
    font_b = _make_font(db, "B.ttf")
    relationship_methods.create(db, {"fontIdA": font_a, "fontIdB": font_b, "relationshipType": "similar_to"})

    db.execute("DELETE FROM fonts WHERE id = ?", (font_a,))
    assert relationship_methods.list_for_font(db, {"fontId": font_b})["relationships"] == []


# -- Font DNA -------------------------------------------------------------------


def test_fontdna_get_before_any_traits_set_returns_empty_shape(db: Database):
    font_a = _make_font(db, "A.ttf")
    result = fontdna_methods.get(db, {"fontId": font_a})
    assert result == {"fontId": font_a, "computedTraits": {}, "manualTraits": {}, "updatedAt": None}


def test_fontdna_set_and_get_manual_traits(db: Database):
    font_a = _make_font(db, "A.ttf")
    fontdna_methods.set_manual_traits(db, {"fontId": font_a, "manualTraits": {"mood": "geometric", "era": "modern"}})

    result = fontdna_methods.get(db, {"fontId": font_a})
    assert result["manualTraits"] == {"mood": "geometric", "era": "modern"}
    assert result["computedTraits"] == {}  # untouched - Stage 4/5's job


def test_fontdna_set_twice_overwrites_not_duplicates(db: Database):
    font_a = _make_font(db, "A.ttf")
    fontdna_methods.set_manual_traits(db, {"fontId": font_a, "manualTraits": {"mood": "geometric"}})
    fontdna_methods.set_manual_traits(db, {"fontId": font_a, "manualTraits": {"mood": "humanist"}})

    row_count = db.query_one("SELECT COUNT(*) AS n FROM font_dna WHERE font_id = ?", (font_a,))["n"]
    assert row_count == 1
    assert fontdna_methods.get(db, {"fontId": font_a})["manualTraits"] == {"mood": "humanist"}


# -- FTS5 search indexes --------------------------------------------------------


def test_fonts_fts_stays_in_sync_on_insert(db: Database):
    font_id = _make_font(db, "Garamond-Italic.ttf", style_name="Italic", notes="classic oldstyle serif")

    matches = db.query("SELECT font_id FROM fonts_fts WHERE fonts_fts MATCH 'Garamond'")
    assert any(row["font_id"] == font_id for row in matches)

    matches = db.query("SELECT font_id FROM fonts_fts WHERE fonts_fts MATCH 'oldstyle'")
    assert any(row["font_id"] == font_id for row in matches)


def test_fonts_fts_stays_in_sync_on_update(db: Database):
    # Deliberately no hyphen in the search term here: FTS5's query syntax
    # parses an unquoted hyphen as a column-filter operator, not literal
    # text (confirmed - an earlier version of this test used "x-height"
    # and got `OperationalError: no such column: height`). Escaping
    # hyphenated queries with double-quoted phrases is Stage 5's job
    # (building the actual search query); this test only needs to prove
    # the sync trigger fires on UPDATE, so a hyphen-free term is correct.
    font_id = _make_font(db, "Placeholder.ttf")
    db.execute("UPDATE fonts SET user_notes = 'geometric sans with a large aperture' WHERE id = ?", (font_id,))

    matches = db.query("SELECT font_id FROM fonts_fts WHERE fonts_fts MATCH 'aperture'")
    assert any(row["font_id"] == font_id for row in matches)


def test_fonts_fts_stays_in_sync_on_delete(db: Database):
    font_id = _make_font(db, "Temporary.ttf")
    db.execute("DELETE FROM fonts WHERE id = ?", (font_id,))

    matches = db.query("SELECT font_id FROM fonts_fts WHERE fonts_fts MATCH 'Temporary'")
    assert matches == []


def test_families_fts_stays_in_sync(db: Database):
    lib_id = Database.new_id()
    db.execute("INSERT INTO libraries (id, name, root_path) VALUES (?, 'Lib', '/tmp')", (lib_id,))
    family_id = Database.new_id()
    db.execute(
        "INSERT INTO families (id, library_id, name, foundry, designer) VALUES (?, ?, 'Neue Haas Grotesk', 'Monotype', 'Max Miedinger')",
        (family_id, lib_id),
    )

    matches = db.query("SELECT family_id FROM families_fts WHERE families_fts MATCH 'Miedinger'")
    assert any(row["family_id"] == family_id for row in matches)
