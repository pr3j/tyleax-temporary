"""
Stage 6 tests: Design Workspaces. Uses a real scanned library (same
pattern as Stages 4-5) so comparisons/brand systems reference actual
fonts rather than synthetic ids.
"""

from __future__ import annotations

import logging
import shutil
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine.errors import CoreError
from core.engine.methods import brandsystems as brandsystem_methods
from core.engine.methods import collections as collection_methods
from core.engine.methods import comparisons as comparison_methods
from core.engine.methods import library as library_methods
from core.engine.methods import moodboards as moodboard_methods
from core.engine.methods import templates as template_methods
from core.fonts import scanner

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
FONT_FILES = ["LiberationSans-Regular.ttf", "LiberationSans-Bold.ttf", "LiberationSerif-Regular.ttf"]


def _skip_if_unavailable():
    if not all((LIBERATION / f).exists() for f in FONT_FILES):
        pytest.skip("Real system fonts not available in this environment")


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


@pytest.fixture
def scanned_fonts(db: Database, tmp_path):
    _skip_if_unavailable()
    lib_root = tmp_path / "lib"
    lib_root.mkdir()
    for name in FONT_FILES:
        shutil.copy2(LIBERATION / name, lib_root / name)

    library = library_methods.create(db, {"name": "Test", "rootPath": str(lib_root)})["library"]
    scanner.scan_library(db, library["id"], logging.getLogger("test"))
    return {
        r["file_name"]: r["id"]
        for r in db.query("SELECT id, file_name FROM fonts WHERE library_id = ?", (library["id"],))
    }


# -- Comparison Studio ----------------------------------------------------------


def test_create_comparison_and_add_fonts(db: Database, scanned_fonts):
    created = comparison_methods.create(db, {"name": "Sans vs Serif", "mode": "side_by_side"})
    comparison_id = created["comparison"]["id"]

    comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})
    result = comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": scanned_fonts["LiberationSerif-Regular.ttf"]})

    assert len(result["fonts"]) == 2
    assert result["fonts"][0]["position"] == 0
    assert result["fonts"][1]["position"] == 1


def test_comparison_has_no_hard_font_limit(db: Database, scanned_fonts):
    """Part 6 is explicit: no fixed limit on card count. Confirms the
    backend doesn't reject beyond some arbitrary count (unlike an
    earlier draft of this method, which briefly capped at 8 before
    being caught and fixed during review)."""
    created = comparison_methods.create(db, {"name": "Many"})
    comparison_id = created["comparison"]["id"]

    for _ in range(10):
        result = comparison_methods.add_font(
            db, {"comparisonId": comparison_id, "fontId": scanned_fonts["LiberationSans-Regular.ttf"]}
        )
    assert len(result["fonts"]) == 10


def test_invalid_mode_rejected(db: Database):
    with pytest.raises(CoreError):
        comparison_methods.create(db, {"name": "X", "mode": "not_a_real_mode"})


def test_set_overrides_persists_per_card(db: Database, scanned_fonts):
    created = comparison_methods.create(db, {"name": "X"})
    comparison_id = created["comparison"]["id"]
    comparison_methods.add_font(
        db, {"comparisonId": comparison_id, "fontId": scanned_fonts["LiberationSans-Regular.ttf"]}
    )
    fetched = comparison_methods.get(db, {"id": comparison_id})
    card_id = fetched["fonts"][0]["cardId"]

    comparison_methods.set_overrides(db, {"cardId": card_id, "overrides": {"fontSize": 64, "color": "#ff0000"}})
    fetched_again = comparison_methods.get(db, {"id": comparison_id})
    assert fetched_again["fonts"][0]["overrides"] == {"fontSize": 64, "color": "#ff0000"}


def test_remove_font_from_comparison(db: Database, scanned_fonts):
    created = comparison_methods.create(db, {"name": "X"})
    comparison_id = created["comparison"]["id"]
    comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})
    fetched = comparison_methods.get(db, {"id": comparison_id})
    card_id = fetched["fonts"][0]["cardId"]

    result = comparison_methods.remove_font(db, {"cardId": card_id})
    assert result["fonts"] == []


def test_add_font_to_a_missing_comparison_or_font_is_a_clean_not_found(db: Database, scanned_fonts):
    """Regression test: a since-deleted comparison or font used to escape
    as a raw FOREIGN KEY IntegrityError (generic "unexpected error" over
    RPC, cryptic inside an automation run) instead of a NotFoundError."""
    from core.engine.errors import NotFoundError

    comparison_id = comparison_methods.create(db, {"name": "X"})["comparison"]["id"]
    real_font = scanned_fonts["LiberationSans-Regular.ttf"]

    with pytest.raises(NotFoundError):
        comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": "no-such-font"})
    with pytest.raises(NotFoundError):
        comparison_methods.add_font(db, {"comparisonId": "no-such-comparison", "fontId": real_font})


def test_card_positions_stay_distinct_after_removing_a_middle_card(db: Database, scanned_fonts):
    """Regression test: add_font used COUNT(*) as the next position, but
    remove_font deletes a card without renumbering - so after removing a
    middle card, the next add was handed a position an existing card
    already held (two cards at position 2). Card order only stayed right
    because SQLite happens to break ORDER BY ties in scan order, which it
    doesn't promise to keep doing."""
    comparison_id = comparison_methods.create(db, {"name": "X"})["comparison"]["id"]
    regular = scanned_fonts["LiberationSans-Regular.ttf"]
    bold = scanned_fonts["LiberationSans-Bold.ttf"]
    serif = scanned_fonts["LiberationSerif-Regular.ttf"]

    comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": regular})
    bold_card = comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": bold})["cardId"]
    comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": serif})
    comparison_methods.remove_font(db, {"cardId": bold_card})
    fonts = comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": bold})["fonts"]

    positions = [f["position"] for f in fonts]
    assert len(set(positions)) == len(positions), f"duplicate positions: {positions}"
    # The re-added card belongs at the end, after the two that stayed.
    assert [f["fontId"] for f in fonts] == [regular, serif, bold]


def test_delete_comparison_cascades_to_cards(db: Database, scanned_fonts):
    created = comparison_methods.create(db, {"name": "X"})
    comparison_id = created["comparison"]["id"]
    comparison_methods.add_font(db, {"comparisonId": comparison_id, "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})

    comparison_methods.delete(db, {"id": comparison_id})
    with pytest.raises(CoreError):
        comparison_methods.get(db, {"id": comparison_id})


# -- Moodboards -----------------------------------------------------------------


def test_create_board_and_add_items(db: Database):
    board = moodboard_methods.create_board(db, {"name": "Luxury Direction"})["board"]

    moodboard_methods.add_item(
        db, {"boardId": board["id"], "itemType": "color", "content": {"hex": "#C9A227"}, "x": 10, "y": 10}
    )
    moodboard_methods.add_item(
        db, {"boardId": board["id"], "itemType": "text", "content": {"text": "Feels expensive"}, "x": 200, "y": 10}
    )

    items = moodboard_methods.list_items(db, {"boardId": board["id"]})["items"]
    assert len(items) == 2
    assert items[0]["zIndex"] == 0
    assert items[1]["zIndex"] == 1


def test_image_item_upload_add_round_trip(db: Database, tmp_path):
    """Regression test for the v10 bug: moodboard image items could never
    be added because old databases had a CHECK constraint on item_type
    that only allowed ('text', 'color', 'font_sample'). Fresh databases
    (schema.sql) must accept 'image' end to end."""
    import base64

    from core.engine import runtime_dirs

    runtime_dirs.set_data_dir(tmp_path)
    board = moodboard_methods.create_board(db, {"name": "X"})["board"]
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    )
    content = moodboard_methods.upload_image(
        db, {"data": base64.b64encode(png).decode("ascii"), "extension": "png"}
    )["content"]

    item = moodboard_methods.add_item(db, {"boardId": board["id"], "itemType": "image", "content": content})["item"]
    assert item["itemType"] == "image"

    fetched = moodboard_methods.list_items(db, {"boardId": board["id"]})["items"]
    assert fetched[0]["content"]["path"] == content["path"]

    data_uri = moodboard_methods.get_image(db, {"path": content["path"]})["dataUri"]
    assert data_uri.startswith("data:image/png;base64,")

    stored = (runtime_dirs.moodboard_images_dir() / content["path"]).read_bytes()
    assert stored == png


def test_get_image_rejects_path_escaping_the_images_directory(db: Database, tmp_path):
    """Regression test: get_image() used to join the caller-supplied
    `path` directly onto moodboard_images_dir() with no sanitization.
    Path(base) / "/etc/passwd" silently discards `base` and returns
    "/etc/passwd" outright under pathlib's own semantics, and a
    "../../etc/passwd" segment escapes just as easily once the OS
    resolves ".." on open() - making this an arbitrary-file-read via a
    single RPC call. Confirmed exploitable before fixing."""
    from core.engine import runtime_dirs
    from core.engine.errors import NotFoundError

    runtime_dirs.set_data_dir(tmp_path)
    secret = tmp_path.parent / "secret.txt"
    secret.write_text("TOP SECRET")

    with pytest.raises(NotFoundError):
        moodboard_methods.get_image(db, {"path": str(secret)})
    with pytest.raises(NotFoundError):
        moodboard_methods.get_image(db, {"path": "../secret.txt"})


def test_delete_item_rejects_path_escaping_the_images_directory(db: Database, tmp_path):
    """Regression test: delete_item() had the same unsanitized join as
    get_image(), but for deletion - a moodboard item whose stored
    content.path was manipulated to an absolute or ../-laden path (e.g.
    via a crafted import) would delete an arbitrary file on unlink(),
    not just its own uploaded image."""
    from core.engine import runtime_dirs

    runtime_dirs.set_data_dir(tmp_path)
    victim = tmp_path.parent / "victim.txt"
    victim.write_text("do not delete me")

    board = moodboard_methods.create_board(db, {"name": "X"})["board"]
    item = moodboard_methods.add_item(
        db,
        {
            "boardId": board["id"],
            "itemType": "image",
            "content": {"path": str(victim)},
        },
    )["item"]

    moodboard_methods.delete_item(db, {"id": item["id"]})
    assert victim.exists(), "delete_item must never touch a file outside moodboard_images_dir()"


def test_upload_image_extension_cannot_escape_the_images_directory(db: Database, tmp_path):
    """Regression test: upload_image()'s `extension` param was
    concatenated directly into the saved filename with no sanitization -
    a "/"-laden extension like "png/../../outside/evil" was parsed as
    multiple path segments by the same join, landing attacker-controlled
    upload bytes anywhere on disk the process could write. This is
    arbitrary file *write*, the most severe of the three."""
    import base64

    from core.engine import runtime_dirs

    runtime_dirs.set_data_dir(tmp_path)
    outside = tmp_path.parent / "outside"
    outside.mkdir()

    result = moodboard_methods.upload_image(
        db, {"data": base64.b64encode(b"malicious").decode(), "extension": "png/../../outside/evil"}
    )

    assert not (outside / "evil").exists()
    saved_path = runtime_dirs.moodboard_images_dir() / result["content"]["path"]
    assert saved_path.exists()
    assert saved_path.parent == runtime_dirs.moodboard_images_dir()


def test_v10_migration_widens_item_type_check(tmp_path):
    """Databases created before the image-support schema edit kept the
    old CHECK (text/color/font_sample only) and rejected every image
    item insert with an IntegrityError - the version was never bumped
    alongside the schema.sql edit, so no migration ever fixed them.
    Opening such a database must rebuild moodboard_items with the
    widened constraint."""
    import base64
    import sqlite3

    from core.database.db import Database
    from core.engine import runtime_dirs

    db_path = tmp_path / "old-v9.db"
    conn = sqlite3.connect(str(db_path))
    conn.executescript(
        """
        CREATE TABLE schema_meta (key TEXT PRIMARY KEY, value TEXT);
        INSERT INTO schema_meta (key, value) VALUES ('schema_version', '9');
        CREATE TABLE moodboard_boards (
            id         TEXT PRIMARY KEY,
            name       TEXT NOT NULL,
            project_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE moodboard_items (
            id         TEXT PRIMARY KEY,
            board_id   TEXT NOT NULL,
            item_type  TEXT NOT NULL CHECK (item_type IN ('text', 'color', 'font_sample')),
            content    TEXT NOT NULL,
            x          REAL NOT NULL DEFAULT 0,
            y          REAL NOT NULL DEFAULT 0,
            width      REAL NOT NULL DEFAULT 200,
            height     REAL NOT NULL DEFAULT 120,
            z_index    INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );
        INSERT INTO moodboard_boards (id, name, created_at, updated_at) VALUES ('b1', 'Old', 'x', 'x');
        INSERT INTO moodboard_items
            (id, board_id, item_type, content, x, y, width, height, z_index, created_at)
            VALUES ('i1', 'b1', 'text', '{"text":"kept"}', 0, 0, 200, 120, 0, 'x');
        """
    )
    conn.commit()
    conn.close()

    db = Database(db_path)
    try:
        from core.database.db import CURRENT_SCHEMA_VERSION

        assert db.schema_version() == CURRENT_SCHEMA_VERSION
        table_sql = db.query_one(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'moodboard_items'"
        )["sql"]
        assert "'image'" in table_sql

        # pre-existing rows survived the rebuild
        kept = db.query_one("SELECT * FROM moodboard_items WHERE id = 'i1'")
        assert kept["item_type"] == "text"

        # and image items now insert successfully
        runtime_dirs.set_data_dir(tmp_path)
        png = base64.b64decode(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        )
        content = moodboard_methods.upload_image(
            db, {"data": base64.b64encode(png).decode("ascii"), "extension": "png"}
        )["content"]
        moodboard_methods.add_item(db, {"boardId": "b1", "itemType": "image", "content": content})
        assert db.query_one("SELECT COUNT(*) AS n FROM moodboard_items")["n"] == 2
    finally:
        db.close()


def test_font_sample_item_references_real_font(db: Database, scanned_fonts):
    board = moodboard_methods.create_board(db, {"name": "X"})["board"]
    item = moodboard_methods.add_item(
        db,
        {
            "boardId": board["id"], "itemType": "font_sample",
            "content": {"fontId": scanned_fonts["LiberationSans-Regular.ttf"], "text": "Aa"},
        },
    )["item"]
    assert item["content"]["fontId"] == scanned_fonts["LiberationSans-Regular.ttf"]


def test_update_item_position_only_changes_requested_fields(db: Database):
    board = moodboard_methods.create_board(db, {"name": "X"})["board"]
    item = moodboard_methods.add_item(
        db, {"boardId": board["id"], "itemType": "text", "content": {"text": "note"}, "x": 10, "y": 20}
    )["item"]

    updated = moodboard_methods.update_item_position(db, {"id": item["id"], "x": 99})["item"]
    assert updated["x"] == 99
    assert updated["y"] == 20


def test_invalid_item_type_rejected(db: Database):
    board = moodboard_methods.create_board(db, {"name": "X"})["board"]
    with pytest.raises(CoreError):
        moodboard_methods.add_item(db, {"boardId": board["id"], "itemType": "video", "content": {}})


def test_delete_board_cascades_to_items(db: Database):
    board = moodboard_methods.create_board(db, {"name": "X"})["board"]
    moodboard_methods.add_item(db, {"boardId": board["id"], "itemType": "text", "content": {"text": "x"}})

    moodboard_methods.delete_board(db, {"id": board["id"]})
    assert moodboard_methods.list_items(db, {"boardId": board["id"]})["items"] == []


# -- Brand Systems ----------------------------------------------------------------


def test_create_and_update_brand_system(db: Database, scanned_fonts):
    created = brandsystem_methods.create(db, {"name": "Acme Rebrand"})["brandSystem"]

    updated = brandsystem_methods.update(
        db,
        {
            "id": created["id"],
            "primaryFontId": scanned_fonts["LiberationSans-Regular.ttf"],
            "colors": {"primary": ["#111111"], "accent": ["#C9A227"]},
            "voice": {"tone": "confident, warm"},
        },
    )["brandSystem"]

    assert updated["primaryFontId"] == scanned_fonts["LiberationSans-Regular.ttf"]
    assert updated["colors"]["accent"] == ["#C9A227"]
    assert updated["voice"]["tone"] == "confident, warm"


def test_export_tokens_produces_json_and_css(db: Database, scanned_fonts):
    created = brandsystem_methods.create(db, {"name": "X"})["brandSystem"]
    brandsystem_methods.update(
        db,
        {
            "id": created["id"],
            "primaryFontId": scanned_fonts["LiberationSans-Regular.ttf"],
            "colors": {"primary": ["#111111"], "accent": ["#C9A227", "#E0BD52"]},
        },
    )

    tokens = brandsystem_methods.export_tokens(db, {"id": created["id"]})
    assert tokens["json"]["typography"]["primary"] == "LiberationSans-Regular.ttf"
    assert tokens["json"]["colors"]["accent"] == ["#C9A227", "#E0BD52"]
    assert "--color-accent-1: #C9A227;" in tokens["css"]
    assert "--color-accent-2: #E0BD52;" in tokens["css"]
    assert tokens["css"].startswith(":root {")


def test_export_tokens_handles_missing_fonts_gracefully(db: Database):
    created = brandsystem_methods.create(db, {"name": "Empty"})["brandSystem"]
    tokens = brandsystem_methods.export_tokens(db, {"id": created["id"]})
    assert tokens["json"]["typography"]["primary"] is None


# -- Templates --------------------------------------------------------------------


def test_save_and_apply_comparison_template(db: Database, scanned_fonts):
    comparison = comparison_methods.create(db, {"name": "Original", "mode": "overlay"})["comparison"]
    comparison_methods.add_font(
        db, {"comparisonId": comparison["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]}
    )

    template = template_methods.save_from_comparison(
        db, {"name": "My Template", "comparisonId": comparison["id"]}
    )["template"]
    assert template["data"]["mode"] == "overlay"
    assert len(template["data"]["fonts"]) == 1

    applied = template_methods.apply_comparison_template(
        db, {"templateId": template["id"], "name": "New From Template"}
    )
    new_comparison = comparison_methods.get(db, {"id": applied["comparisonId"]})
    assert new_comparison["comparison"]["mode"] == "overlay"
    assert len(new_comparison["fonts"]) == 1
    assert applied["skippedFonts"] == []


def test_template_survives_original_comparison_deletion(db: Database, scanned_fonts):
    """The whole point of storing a snapshot rather than a live
    reference: deleting the source must not break the template."""
    comparison = comparison_methods.create(db, {"name": "X"})["comparison"]
    comparison_methods.add_font(
        db, {"comparisonId": comparison["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]}
    )
    template = template_methods.save_from_comparison(db, {"name": "T", "comparisonId": comparison["id"]})["template"]

    comparison_methods.delete(db, {"id": comparison["id"]})

    applied = template_methods.apply_comparison_template(db, {"templateId": template["id"], "name": "Revived"})
    assert applied["skippedFonts"] == []
    new_comparison = comparison_methods.get(db, {"id": applied["comparisonId"]})
    assert len(new_comparison["fonts"]) == 1


def test_apply_template_skips_fonts_deleted_since_saving(db: Database, scanned_fonts):
    comparison = comparison_methods.create(db, {"name": "X"})["comparison"]
    comparison_methods.add_font(
        db, {"comparisonId": comparison["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]}
    )
    template = template_methods.save_from_comparison(db, {"name": "T", "comparisonId": comparison["id"]})["template"]

    db.execute("DELETE FROM fonts WHERE id = ?", (scanned_fonts["LiberationSans-Regular.ttf"],))

    applied = template_methods.apply_comparison_template(db, {"templateId": template["id"], "name": "Revived"})
    assert applied["skippedFonts"] == [scanned_fonts["LiberationSans-Regular.ttf"]]
    new_comparison = comparison_methods.get(db, {"id": applied["comparisonId"]})
    assert new_comparison["fonts"] == []


# -- Collections (font membership, the piece Stage 3 left out) -------------------


def test_add_and_list_fonts_in_collection(db: Database, scanned_fonts):
    collection = collection_methods.create(db, {"name": "Favorites"})["collection"]
    collection_methods.add_font(db, {"collectionId": collection["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})
    collection_methods.add_font(db, {"collectionId": collection["id"], "fontId": scanned_fonts["LiberationSerif-Regular.ttf"]})

    fonts = collection_methods.list_fonts(db, {"collectionId": collection["id"]})["fonts"]
    assert len(fonts) == 2


def test_add_same_font_twice_does_not_duplicate(db: Database, scanned_fonts):
    collection = collection_methods.create(db, {"name": "X"})["collection"]
    collection_methods.add_font(db, {"collectionId": collection["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})
    collection_methods.add_font(db, {"collectionId": collection["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})

    fonts = collection_methods.list_fonts(db, {"collectionId": collection["id"]})["fonts"]
    assert len(fonts) == 1


def test_add_font_to_a_missing_collection_or_font_is_a_clean_not_found(db: Database, scanned_fonts):
    """Regression test: INSERT OR IGNORE only covers UNIQUE/PK conflicts -
    SQLite's ON CONFLICT clause explicitly doesn't apply to FOREIGN KEY
    violations, so a since-deleted collection or font used to escape as a
    raw IntegrityError (a generic "unexpected error" over RPC; inside an
    automation run, the cryptic "FOREIGN KEY constraint failed"). Must
    be a proper NotFoundError like project.addFont already gives."""
    from core.engine.errors import NotFoundError

    collection = collection_methods.create(db, {"name": "X"})["collection"]
    real_font = scanned_fonts["LiberationSans-Regular.ttf"]

    with pytest.raises(NotFoundError):
        collection_methods.add_font(db, {"collectionId": collection["id"], "fontId": "no-such-font"})
    with pytest.raises(NotFoundError):
        collection_methods.add_font(db, {"collectionId": "no-such-collection", "fontId": real_font})

    assert collection_methods.list_fonts(db, {"collectionId": collection["id"]})["fonts"] == []


def test_remove_font_from_collection(db: Database, scanned_fonts):
    collection = collection_methods.create(db, {"name": "X"})["collection"]
    collection_methods.add_font(db, {"collectionId": collection["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})
    collection_methods.remove_font(db, {"collectionId": collection["id"], "fontId": scanned_fonts["LiberationSans-Regular.ttf"]})

    assert collection_methods.list_fonts(db, {"collectionId": collection["id"]})["fonts"] == []
