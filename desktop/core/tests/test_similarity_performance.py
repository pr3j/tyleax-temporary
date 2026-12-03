"""find_similar must give the same answers as before, in a constant number of queries.

It used to ask the database for BOTH fonts' tags once per candidate (two queries per font in the library) and
re-parse the target's measurements every time. `_reference_*` below is the original algorithm, kept verbatim so the
rewrite is checked against something independent of itself.
"""
from __future__ import annotations

import json
import random

import pytest

from core.database.db import Database
from core.search import similarity

# ── the original algorithm (reference) ──────────────────────────────────────────────────────────────────────────────


def _reference_tags_of(db, font_id):
    rows = db.query("SELECT t.name FROM tags t JOIN font_tags ft ON ft.tag_id = t.id WHERE ft.font_id = ?", (font_id,))
    return {r["name"] for r in rows}


def _reference_compare(db, a, b):
    ma = json.loads(a["computed_measurements"]) if a["computed_measurements"] else {}
    mb = json.loads(b["computed_measurements"]) if b["computed_measurements"] else {}
    keys = ["isSerif", "strokeContrast", "roundness", "counterSize", "blackPercentage"]
    va = {k: ma.get(k) for k in keys} | {"widthCategory": a["width"]}
    vb = {k: mb.get(k) for k in keys} | {"widthCategory": b["width"]}
    reasons, total, used = [], 0.0, 0.0
    for key, weight in similarity.DIMENSION_WEIGHTS.items():
        x, y = va[key], vb[key]
        if x is None or y is None:
            continue
        if key == "isSerif":
            s = 1.0 if x == y else 0.0
        elif key == "widthCategory":
            s = 1.0 if x == y else max(0.0, 1 - abs(x - y) / 8)
        else:
            s = max(0.0, 1 - abs(x - y) / (3.0 if key == "strokeContrast" else 1.0))
        total += s * weight
        used += weight
        if s > 0.8:
            reasons.append(f"Similar {key} ({x} vs {y})")
    shared = _reference_tags_of(db, a["id"]) & _reference_tags_of(db, b["id"])
    reasons += [f'Both tagged "{t}"' for t in shared]
    base = (total / used) if used > 0 else 0.0
    return {"score": round(min(1.0, base * 0.85 + min(0.15, len(shared) * 0.05)) * 100), "reasons": reasons}


def _reference_find_similar(db, font_id, limit=10):
    target = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if target is None:
        return []
    scored = []
    for other in db.query("SELECT * FROM fonts WHERE id != ?", (font_id,)):
        c = _reference_compare(db, target, other)
        if c["score"] > 0:
            scored.append({"fontId": other["id"], "fileName": other["file_name"], "score": c["score"], "reasons": c["reasons"]})
    scored.sort(key=lambda r: r["score"], reverse=True)
    return scored[:limit]


# ── a seeded library with gaps in the data ──────────────────────────────────────────────────────────────────────────

TAGS = ["geometric", "humanist", "display", "text", "retro", "clean"]


def _build(db: Database, count: int, seed: int = 7) -> list[str]:
    rng = random.Random(seed)
    db.execute("INSERT INTO libraries (id, name, root_path) VALUES ('lib', 'Lib', '/lib')")
    for name in TAGS:
        db.execute("INSERT INTO tags (id, name, category) VALUES (?, ?, 'test')", (f"t-{name}", name))
    ids = []
    for i in range(count):
        measurements: dict = {}
        if i % 7 != 0:  # every 7th font is entirely unmeasured
            for key in ("strokeContrast", "roundness", "counterSize", "blackPercentage"):
                if rng.random() < 0.85:  # …and the rest miss a value now and then
                    measurements[key] = round(rng.uniform(0.0, 3.0 if key == "strokeContrast" else 1.0), 3)
            if rng.random() < 0.9:
                measurements["isSerif"] = rng.random() < 0.5
        font_id = f"font-{i:03d}"
        db.execute(
            "INSERT INTO fonts (id, library_id, file_path, file_name, format, style_name, weight, width, is_italic, is_variable, "
            "computed_measurements) VALUES (?, 'lib', ?, ?, 'ttf', 'Regular', 400, ?, 0, 0, ?)",
            (font_id, f"/lib/{font_id}.ttf", f"{font_id}.ttf", rng.choice([None, 3, 4, 5, 5, 6, 7]),
             json.dumps(measurements) if i % 11 != 0 else None),
        )
        for tag in rng.sample(TAGS, rng.randint(0, 4)):
            db.execute("INSERT INTO font_tags (font_id, tag_id, importance) VALUES (?, ?, 3)", (font_id, f"t-{tag}"))
        ids.append(font_id)
    return ids


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "t.db")
    yield database
    database.close()


class _CountingDb:
    """Wraps a Database and counts the queries sent through it."""

    def __init__(self, inner: Database):
        self.inner, self.queries = inner, 0

    def query(self, sql, params=()):
        self.queries += 1
        return self.inner.query(sql, params)

    def query_one(self, sql, params=()):
        self.queries += 1
        return self.inner.query_one(sql, params)

    def __getattr__(self, name):
        return getattr(self.inner, name)


def _comparable(results):
    """Same fonts, same scores, same order; a result's reasons compared as a set of lines (the tag lines used to come out in
    arbitrary set order)."""
    return [(r["fontId"], r["fileName"], r["score"], sorted(r["reasons"])) for r in results]


# ── tests ───────────────────────────────────────────────────────────────────────────────────────────────────────────


def test_gives_the_same_ranking_as_the_original_algorithm(db):
    ids = _build(db, 80)
    for target in (ids[0], ids[1], ids[13], ids[40], ids[79]):  # incl. unmeasured fonts (multiples of 7 / 11)
        assert _comparable(similarity.find_similar(db, target, limit=1000)) == _comparable(_reference_find_similar(db, target, limit=1000))


def test_compare_fonts_is_unchanged_for_any_pair(db):
    ids = _build(db, 40)
    rows = {i: db.query_one("SELECT * FROM fonts WHERE id = ?", (i,)) for i in ids}
    for a, b in [(ids[0], ids[1]), (ids[2], ids[9]), (ids[7], ids[14]), (ids[22], ids[22]), (ids[30], ids[11])]:
        got, want = similarity.compare_fonts(db, rows[a], rows[b]), _reference_compare(db, rows[a], rows[b])
        assert got["score"] == want["score"] and sorted(got["reasons"]) == sorted(want["reasons"])


def test_the_limit_and_the_best_first_order_are_kept(db):
    ids = _build(db, 60)
    got = similarity.find_similar(db, ids[5], limit=7)
    assert len(got) == 7
    assert [r["score"] for r in got] == sorted((r["score"] for r in got), reverse=True)
    assert _comparable(got) == _comparable(_reference_find_similar(db, ids[5], limit=7))


def test_an_unknown_font_has_no_similar_fonts(db):
    _build(db, 5)
    assert similarity.find_similar(db, "no-such-font") == []


def test_the_number_of_queries_does_not_grow_with_the_library(db):
    ids = _build(db, 150)
    counting = _CountingDb(db)
    similarity.find_similar(counting, ids[3], limit=10)
    # 150 fonts used to cost 1 + 1 + 2*149 queries (two tag lookups per candidate); now a handful, whatever the size.
    assert counting.queries <= 4, f"{counting.queries} queries for 150 fonts"


def test_shared_tag_reasons_come_out_in_a_fixed_order(db):
    ids = _build(db, 60)
    for target in ids[:10]:
        for result in similarity.find_similar(db, target, limit=50):
            tag_lines = [r for r in result["reasons"] if r.startswith("Both tagged")]
            assert tag_lines == sorted(tag_lines)


def test_get_related_still_works_through_the_new_path(db):
    ids = _build(db, 30)
    related = similarity.get_related(db, ids[2], similarity_threshold=0)
    assert related["fontId"] == ids[2]
    assert {e["fontId"] for e in related["computed"]} == {r["fontId"] for r in _reference_find_similar(db, ids[2], limit=20)}
