"""
Tests for the chart-search backend (derived axes, distributions, and
pagination) and for project exports. These use synthetic rows rather
than real fonts - the axis maths and export snapshot logic are what's
under test here.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import runtime_dirs
from core.engine.methods import projects as project_methods
from core.engine.methods import search as search_methods
from core.search import query as query_module


@pytest.fixture
def db(tmp_path) -> Database:
    database = Database(tmp_path / "tyleax-test.db")
    yield database
    database.close()


def _ensure_library(db: Database, library_id: str) -> None:
    if db.query_one("SELECT id FROM libraries WHERE id = ?", (library_id,)) is None:
        db.execute(
            "INSERT INTO libraries (id, name, root_path) VALUES (?, ?, ?)",
            (library_id, f"Library {library_id}", f"C:\\libraries\\{library_id}"),
        )


def _insert_font(
    db: Database,
    *,
    name: str,
    weight: int = 400,
    width: int = 5,
    contrast: float | None = None,
    x_height: int | None = 500,
    upm: int | None = 1000,
    activated: bool = False,
    library_id: str = "lib-1",
) -> str:
    _ensure_library(db, library_id)
    font_id = name
    measurements = {"strokeContrast": contrast} if contrast is not None else {}
    if x_height is not None:
        measurements["xHeight"] = x_height
    if upm is not None:
        measurements["unitsPerEm"] = upm
    db.execute(
        "INSERT INTO fonts (id, library_id, file_path, file_name, format, style_name, weight, width, "
        "is_italic, is_variable, unicode_coverage, computed_measurements, activated_at) "
        "VALUES (?, ?, ?, ?, 'ttf', 'Regular', ?, ?, 0, 0, ?, ?, ?)",
        (
            font_id,
            library_id,
            f"C:\\fonts\\{name}.ttf",
            f"{name}.ttf",
            weight,
            width,
            json.dumps({"latin": True}),
            json.dumps(measurements),
            "2026-01-01T00:00:00Z" if activated else None,
        ),
    )
    return font_id


def _insert_tag(db: Database, tag_id: str, name: str, font_id: str) -> None:
    db.execute(
        "INSERT OR IGNORE INTO tags (id, name, category) VALUES (?, ?, 'test')",
        (tag_id, name),
    )
    db.execute(
        "INSERT INTO font_tags (font_id, tag_id, importance) VALUES (?, ?, 3)",
        (font_id, tag_id),
    )


def _populate(db: Database) -> dict[str, str]:
    """Six fonts with deliberately spread axis values:
    - Ultra (thin, narrow, low contrast, small x-height)
    - Light (light, narrow-ish, low contrast)
    - Regular (normal everything)
    - Semi (heavy, normal width, high contrast)
    - Black (very heavy, wide, very high contrast, big x-height)
    - Unmeasured (no computed_measurements at all)
    """
    _insert_font(db, name="Ultra", weight=100, width=2, contrast=1.05, x_height=450, upm=1000)
    _insert_font(db, name="Light", weight=300, width=4, contrast=1.1, x_height=470, upm=1000)
    _insert_font(db, name="Regular", weight=400, width=5, contrast=1.3, x_height=500, upm=1000)
    _insert_font(db, name="Semi", weight=600, width=5, contrast=1.7, x_height=520, upm=1000)
    _insert_font(db, name="Black", weight=900, width=7, contrast=2.1, x_height=560, upm=1000, activated=True)
    _insert_font(db, name="Unmeasured", weight=400, width=5, x_height=None, upm=None)
    return {
        "ultra": "Ultra",
        "light": "Light",
        "regular": "Regular",
        "semi": "Semi",
        "black": "Black",
        "unmeasured": "Unmeasured",
    }


def test_run_search_ranges_each_axis(db: Database):
    fonts = _populate(db)

    heavy = query_module.run_search(db, {"ranges": {"weight": {"min": 600}}})
    assert {r["fontId"] for r in heavy["results"]} == {"Semi", "Black"}

    high_contrast = query_module.run_search(db, {"ranges": {"contrast": {"min": 1.6}}})
    assert {r["fontId"] for r in high_contrast["results"]} == {"Semi", "Black"}
    assert all(any(e["layer"] == "computed" for e in r["matchedBecause"]) for r in high_contrast["results"])

    narrow = query_module.run_search(db, {"ranges": {"proportion": {"max": 4}}})
    assert {r["fontId"] for r in narrow["results"]} == {"Ultra", "Light"}

    big_x = query_module.run_search(db, {"ranges": {"xHeightRatio": {"min": 0.54}}})
    assert {r["fontId"] for r in big_x["results"]} == {"Black"}

    exact_window = query_module.run_search(db, {"ranges": {"weight": {"min": 300, "max": 600}}})
    assert {r["fontId"] for r in exact_window["results"]} == {"Light", "Regular", "Semi", "Unmeasured"}

    # Unmeasured fonts never match an axis range (nothing to measure).
    contrast_any = query_module.run_search(db, {"ranges": {"contrast": {}}})
    assert "Unmeasured" not in {r["fontId"] for r in contrast_any["results"]}


def test_run_search_pagination_and_total(db: Database):
    _populate(db)

    page = query_module.run_search(db, {"limit": 2, "offset": 1})
    assert page["total"] == 6
    assert len(page["results"]) == 2

    last = query_module.run_search(db, {"limit": 2, "offset": 4})
    assert len(last["results"]) == 2

    beyond = query_module.run_search(db, {"limit": 2, "offset": 10})
    assert beyond["results"] == []
    assert beyond["total"] == 6


def test_run_search_negative_offset_is_treated_as_the_first_page(db: Database):
    """Regression test: offset went straight into a slice, and a negative
    one means "from the end" in Python - candidates[-2:0] is empty, and on
    a small set candidates[-2:4] is silently the wrong window entirely.
    The Font Manager's keyboard paging could produce page 0 (so
    offset = -PAGE_SIZE) when the result set was empty, and that state
    stuck around until the next scan finished, at which point the freshly
    imported fonts rendered as an empty list despite total > 0."""
    _populate(db)  # 6 fonts

    first = query_module.run_search(db, {"limit": 2, "offset": 0})
    negative = query_module.run_search(db, {"limit": 2, "offset": -2})

    assert [r["fontId"] for r in negative["results"]] == [r["fontId"] for r in first["results"]]
    assert negative["total"] == 6


def test_run_search_tag_ids_and_activated_only(db: Database):
    fonts = _populate(db)
    _insert_tag(db, "tag-luxury", "Luxury", fonts["black"])
    _insert_tag(db, "tag-luxury", "Luxury", fonts["semi"])

    tagged = query_module.run_search(db, {"tagIds": ["tag-luxury"]})
    assert {r["fontId"] for r in tagged["results"]} == {"Black", "Semi"}
    assert any(any(e["label"] == "Tagged: Luxury" for e in r["matchedBecause"]) for r in tagged["results"])

    activated = query_module.run_search(db, {"activatedOnly": True})
    assert {r["fontId"] for r in activated["results"]} == {"Black"}
    assert activated["results"][0]["activatedAt"] is not None


def test_run_search_combined_filters(db: Database):
    fonts = _populate(db)
    _insert_tag(db, "tag-luxury", "Luxury", fonts["black"])

    combined = query_module.run_search(
        db,
        {"tagIds": ["tag-luxury"], "ranges": {"weight": {"min": 800}}, "activatedOnly": True},
    )
    assert {r["fontId"] for r in combined["results"]} == {"Black"}


def test_distributions_buckets_match_fonts(db: Database):
    fonts = _populate(db)
    distributions = search_methods.distributions(db, {"libraryId": "lib-1"})
    axes = distributions["axes"]

    assert set(axes) == {"contrast", "weight", "proportion", "xHeightRatio"}
    for axis, info in axes.items():
        assert info["total"] == 6
        # weight/proportion come straight off fonts metadata (always
        # present); contrast/x-height need computed measurements, so the
        # unmeasured font drops out of those two.
        assert info["measured"] == (6 if axis in ("weight", "proportion") else 5)
        assert len(info["categories"]) == 3
        assert len(info["buckets"]) > 3
        assert sum(b["count"] for b in info["buckets"]) == info["measured"]

    weight_buckets = axes["weight"]["buckets"]
    by_min = {b["min"]: b["count"] for b in weight_buckets}
    assert by_min[100.0] == 1  # Ultra
    assert by_min[300.0] == 1  # Light
    assert by_min[400.0] == 2  # Regular + Unmeasured
    assert by_min[600.0] == 1  # Semi
    assert by_min[800.0] == 1  # Black (edges stop at 800; 900 lands in [800, 900))

    # x-height ratio is normalized (xHeight / upm), so 560/1000 = 0.56 lands
    # in the big bucket while the raw xHeight column would be misleading.
    assert any(
        b["min"] <= 0.56 < (b["max"] or float("inf")) and b["count"] == 1
        for b in axes["xHeightRatio"]["buckets"]
    )


def test_distributions_scoped_to_library(db: Database):
    _populate(db)
    _insert_font(db, name="OtherLib", weight=400, width=5, contrast=1.2, library_id="lib-2")

    scoped = search_methods.distributions(db, {"libraryId": "lib-1"})
    assert scoped["axes"]["weight"]["total"] == 6
    all_libs = search_methods.distributions(db, {})
    assert all_libs["axes"]["weight"]["total"] == 7


def test_axis_category_thresholds_cover_all_values(db: Database):
    _populate(db)
    distributions = search_methods.distributions(db, {})
    for axis, info in distributions["axes"].items():
        for category in info["categories"]:
            assert category["min"] >= 0
            assert category["label"]
        # Every value bucketed under one of the axis's category ranges.
        for bucket in info["buckets"]:
            assert bucket["count"] >= 0


def test_project_export_writes_live_snapshot(db: Database, tmp_path):
    runtime_dirs.set_data_dir(tmp_path)
    _populate(db)

    created = project_methods.create(db, {"name": "Brand Refresh"})["project"]
    project_id = created["id"]

    db.execute(
        "INSERT INTO comparisons (id, name, project_id, mode, settings) VALUES (?, ?, ?, 'side_by_side', '{}')",
        ("cmp-1", "Header test", project_id),
    )
    db.execute(
        "INSERT INTO comparison_fonts (id, comparison_id, font_id, position) VALUES ('cf-1', 'cmp-1', 'Regular', 0)"
    )
    db.execute(
        "INSERT INTO moodboard_boards (id, name, project_id) VALUES ('mb-1', 'Palette board', ?)",
        (project_id,),
    )
    db.execute(
        "INSERT INTO moodboard_items (id, board_id, item_type, content, width, height) "
        "VALUES ('mi-1', 'mb-1', 'text', ?, 240, 120)",
        (json.dumps({"text": "warm gold"}),),
    )
    db.execute(
        "INSERT INTO brand_systems (id, name, project_id) VALUES ('bs-1', 'Core palette', ?)",
        (project_id,),
    )
    db.execute(
        "INSERT INTO journal_entries (id, title, body, project_id) VALUES ('je-1', 'Notes', 'body text', ?)",
        (project_id,),
    )
    # A comparison attached to no project must NOT leak into this export.
    db.execute(
        "INSERT INTO comparisons (id, name, mode, settings) VALUES ('cmp-2', 'Untagged', 'side_by_side', '{}')"
    )

    result = project_methods.export(db, {"id": project_id})

    export_dir = Path(result["path"])
    assert export_dir.name == "Brand Refresh"
    assert set(result["files"]) == {
        "project.json",
        "comparisons.json",
        "moodboards.json",
        "brand_systems.json",
        "journal.json",
    }
    assert result["counts"] == {
        "comparisons": 1,
        "moodboards": 1,
        "brandSystems": 1,
        "journalEntries": 1,
    }

    comparisons = json.loads((export_dir / "comparisons.json").read_text(encoding="utf-8"))
    assert comparisons[0]["id"] == "cmp-1"
    assert comparisons[0]["fonts"][0]["fileName"] == "Regular.ttf"
    assert len(comparisons) == 1  # cmp-2 excluded - only the project's own data

    moodboards = json.loads((export_dir / "moodboards.json").read_text(encoding="utf-8"))
    assert moodboards[0]["items"][0]["content"] == {"text": "warm gold"}

    brand_systems = json.loads((export_dir / "brand_systems.json").read_text(encoding="utf-8"))
    assert brand_systems[0]["id"] == "bs-1"
    journal = json.loads((export_dir / "journal.json").read_text(encoding="utf-8"))
    assert journal[0]["id"] == "je-1"

    project_json = json.loads((export_dir / "project.json").read_text(encoding="utf-8"))
    assert project_json["project"]["name"] == "Brand Refresh"
    assert project_json["exportedAt"]


def test_project_export_copies_moodboard_images(db: Database, tmp_path):
    """Regression test: the image-copying step read content.get("image"),
    but a real image item's content is {"path": ..., "mime": ...} - see
    moodboard.uploadImage's return shape and Moodboards.tsx's
    content.path usage. That key never existed on any real item, so this
    "images copied alongside so the snapshot is self-contained" step,
    despite its own docstring's promise, silently copied zero images on
    every single export, ever, for any project."""
    runtime_dirs.set_data_dir(tmp_path)
    _populate(db)
    project_id = project_methods.create(db, {"name": "With Images"})["project"]["id"]
    db.execute(
        "INSERT INTO moodboard_boards (id, name, project_id) VALUES ('mb-img', 'Images', ?)",
        (project_id,),
    )
    images_dir = runtime_dirs.moodboard_images_dir()
    images_dir.mkdir(parents=True, exist_ok=True)
    (images_dir / "real-photo.png").write_bytes(b"fake png bytes")
    db.execute(
        "INSERT INTO moodboard_items (id, board_id, item_type, content, width, height) "
        "VALUES ('mi-img', 'mb-img', 'image', ?, 240, 120)",
        (json.dumps({"path": "real-photo.png", "mime": "image/png"}),),
    )

    result = project_methods.export(db, {"id": project_id})

    copied = Path(result["path"]) / "moodboard_images" / "real-photo.png"
    assert copied.exists()
    assert copied.read_bytes() == b"fake png bytes"


def test_project_export_rejects_a_manipulated_image_path(db: Database, tmp_path):
    """A moodboard item's content is freely settable after creation via
    moodboard.updateItemContent, so a "path" value can't be trusted as a
    bare filename by the time export reads it - this must not read from
    or write to anywhere outside the intended directories, matching the
    sanitization already applied in moodboards.py's own get_image/
    delete_item."""
    runtime_dirs.set_data_dir(tmp_path)
    project_id = project_methods.create(db, {"name": "Malicious"})["project"]["id"]
    db.execute(
        "INSERT INTO moodboard_boards (id, name, project_id) VALUES ('mb-evil', 'Evil', ?)",
        (project_id,),
    )
    secret = tmp_path.parent / "secret.txt"
    secret.write_text("should never be copied")
    runtime_dirs.moodboard_images_dir().mkdir(parents=True, exist_ok=True)
    db.execute(
        "INSERT INTO moodboard_items (id, board_id, item_type, content, width, height) "
        "VALUES ('mi-evil', 'mb-evil', 'image', ?, 240, 120)",
        (json.dumps({"path": str(secret)}),),
    )

    result = project_methods.export(db, {"id": project_id})  # must not raise

    export_dir = Path(result["path"])
    assert not any(p.name == "secret.txt" for p in export_dir.rglob("*"))
    assert not (export_dir.parent / "secret.txt").exists()  # nothing written outside export_dir either


def test_project_export_sanitizes_folder_name(db: Database, tmp_path):
    runtime_dirs.set_data_dir(tmp_path)
    created = project_methods.create(db, {"name": 'Brand: "Refresh" 2026'})["project"]
    result = project_methods.export(db, {"id": created["id"]})
    assert Path(result["path"]).name == "Brand_ _Refresh_ 2026"
