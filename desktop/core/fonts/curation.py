"""
Tyleax Core - Manual Curation

The "decide each family by hand" way of organizing, from FontFlow Studio:
look at one family at a time, press a key for its CATEGORY (stage A), then a
key for its TIER (stage B: Favorite / Primary / Secondary / Archive /
Testing). Over time that builds a very clean library, and it is the most
accurate way to organize because a person is judging.

How it fits with the automatic engine:

  * a decision is saved the moment it is made (so a session can stop and
    resume), and nothing moves on disk until the person reviews and applies a
    plan - the same safe plan/apply as everything else;
  * a family the person decided about is ALWAYS placed where they put it -
    manual decisions beat the engine in every mode;
  * for the families still undecided the person picks: leave them where they
    are (pure manual) or let the engine organize them (hybrid);
  * in manual mode the engine only SUGGESTS a category (one key accepts it).

The taxonomy defaults to the one from FontFlow (ten categories, five tiers,
a REVIEW_LATER folder for "not sure") and is editable.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from core.database.db import Database

TAXONOMY_SETTING_KEY = "curation.taxonomy"
MAX_CATEGORIES = 10  # number keys 1-9 and 0
MAX_TIERS = 9
_CATEGORY_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]
_TIER_KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"]
_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")

# FontFlow's own categories and tiers. `suggest` tells the engine which of ITS
# verdicts maps to a category (only a hint for the person to accept or ignore);
# a category with no hints is simply never suggested.
DEFAULT_TAXONOMY: dict[str, Any] = {
    "categories": [
        {"key": "1", "name": "Sans Serif - Modern", "folder": "01_Sans_Modern", "color": "#00ff88",
         "suggest": {"engine": ["sans"], "languages": []}},
        {"key": "2", "name": "Sans Serif - Classic", "folder": "02_Sans_Classic", "color": "#00ccff",
         "suggest": {"engine": [], "languages": []}},
        {"key": "3", "name": "Serif - Editorial", "folder": "03_Serif_Editorial", "color": "#ff6b6b",
         "suggest": {"engine": ["serif"], "languages": []}},
        {"key": "4", "name": "Serif - Display", "folder": "04_Serif_Display", "color": "#ffd93d",
         "suggest": {"engine": [], "languages": []}},
        {"key": "5", "name": "Display - Geometric", "folder": "05_Display_Geometric", "color": "#a8e6cf",
         "suggest": {"engine": [], "languages": []}},
        {"key": "6", "name": "Display - Decorative", "folder": "06_Display_Decorative", "color": "#ff9ff3",
         "suggest": {"engine": ["display"], "languages": []}},
        {"key": "7", "name": "Script & Handwritten", "folder": "07_Script", "color": "#95e1d3",
         "suggest": {"engine": ["script", "handwritten"], "languages": []}},
        {"key": "8", "name": "Monospace & Code", "folder": "08_Monospace", "color": "#f38181",
         "suggest": {"engine": ["monospaced"], "languages": []}},
        {"key": "9", "name": "Arabic & Persian", "folder": "09_Arabic_Persian", "color": "#aa96da",
         "suggest": {"engine": [], "languages": ["persian", "arabic"]}},
        {"key": "0", "name": "Experimental & Reject", "folder": "10_Experimental", "color": "#666666",
         "suggest": {"engine": ["symbols"], "languages": []}},
    ],
    "tiers": [
        {"key": "1", "name": "⭐ Favorite - Use Often", "folder": "A_Favorite"},
        {"key": "2", "name": "Primary - Professional", "folder": "B_Primary"},
        {"key": "3", "name": "Secondary - Occasional", "folder": "C_Secondary"},
        {"key": "4", "name": "Archive - Rarely Use", "folder": "D_Archive"},
        {"key": "5", "name": "Testing - Evaluate Later", "folder": "E_Testing"},
    ],
    # Families marked "not sure" go to this folder inside the library.
    "uncertainFolder": "REVIEW_LATER",
}


class CurationError(ValueError):
    """Invalid taxonomy or decision."""


def _legal_folder(name: Any, what: str) -> str:
    # Imported here: organizer.py imports this module, and the rule for a
    # legal folder name lives there.
    from core.fonts.organizer import _safe_segment

    if not isinstance(name, str) or not name.strip():
        raise CurationError(f"{what}: a folder name is required.")
    if _safe_segment(name) != name:
        raise CurationError(
            f'{what}: "{name}" is not a usable folder name '
            f'(try "{_safe_segment(name)}"): no / \\ : * ? " < > |, no leading or trailing dots or spaces.'
        )
    return name


def validate_taxonomy(raw: Any) -> dict[str, Any]:
    """Returns a normalized taxonomy or raises CurationError saying exactly
    what is wrong. Keys are fixed slots (categories 1-9 then 0; tiers 1-9) so
    they can be pressed on the keyboard."""
    if not isinstance(raw, dict):
        raise CurationError("The taxonomy must be an object.")
    categories_in, tiers_in = raw.get("categories"), raw.get("tiers")
    if not isinstance(categories_in, list) or not categories_in:
        raise CurationError("At least one category is required.")
    if len(categories_in) > MAX_CATEGORIES:
        raise CurationError(f"At most {MAX_CATEGORIES} categories (keys 1-9 and 0).")
    if not isinstance(tiers_in, list) or len(tiers_in) > MAX_TIERS:
        raise CurationError(f"Tiers must be a list of at most {MAX_TIERS}.")

    folders_seen: set[str] = set()

    def clean(item: Any, index: int, allowed_keys: list[str], what: str, with_color: bool) -> dict[str, Any]:
        if not isinstance(item, dict):
            raise CurationError(f"{what} {index + 1} is not an object.")
        key = str(item.get("key", ""))
        if key not in allowed_keys:
            raise CurationError(f'{what} {index + 1}: key "{key}" must be one of {", ".join(allowed_keys)}.')
        name = str(item.get("name", "")).strip()
        if not name or len(name) > 60:
            raise CurationError(f"{what} {key}: a name of 1-60 characters is required.")
        folder = _legal_folder(item.get("folder"), f"{what} {key}")
        out: dict[str, Any] = {"key": key, "name": name, "folder": folder}
        if with_color:
            color = str(item.get("color", "#888888"))
            if not _COLOR.match(color):
                raise CurationError(f'{what} {key}: color "{color}" must look like #1a2b3c.')
            out["color"] = color.lower()
            suggest = item.get("suggest") or {}
            out["suggest"] = {
                "engine": [str(x) for x in (suggest.get("engine") or [])],
                "languages": [str(x) for x in (suggest.get("languages") or [])],
            }
        return out

    categories = [clean(c, i, _CATEGORY_KEYS, "Category", True) for i, c in enumerate(categories_in)]
    tiers = [clean(t, i, _TIER_KEYS, "Tier", False) for i, t in enumerate(tiers_in)]
    for group, what in ((categories, "category"), (tiers, "tier")):
        keys = [g["key"] for g in group]
        if len(set(keys)) != len(keys):
            raise CurationError(f"Two {what}s use the same key.")
        folders = [g["folder"].lower() for g in group]
        if len(set(folders)) != len(folders):
            raise CurationError(f"Two {what}s use the same folder name.")
    uncertain = _legal_folder(raw.get("uncertainFolder") or DEFAULT_TAXONOMY["uncertainFolder"], "Uncertain folder")
    if uncertain.lower() in {c["folder"].lower() for c in categories}:
        raise CurationError("The uncertain folder must differ from every category folder.")
    return {"categories": categories, "tiers": tiers, "uncertainFolder": uncertain}


def load_taxonomy(db: Database) -> dict[str, Any]:
    """The saved taxonomy, or FontFlow's defaults. A saved value that no
    longer validates falls back to the defaults rather than breaking planning."""
    row = db.query_one("SELECT value FROM settings WHERE key = ?", (TAXONOMY_SETTING_KEY,))
    if row and row["value"]:
        try:
            return validate_taxonomy(json.loads(row["value"]))
        except (ValueError, TypeError):
            pass
    return validate_taxonomy(DEFAULT_TAXONOMY)


def save_taxonomy(db: Database, raw: Any) -> dict[str, Any]:
    """Validates and stores a taxonomy. Refuses to REMOVE a category or tier
    that families are filed under - their decisions would silently stop
    meaning anything."""
    taxonomy = validate_taxonomy(raw)
    current = load_taxonomy(db)
    for field, rows_key, label in (("category_key", "categories", "category"), ("tier_key", "tiers", "tier")):
        kept = {item["key"] for item in taxonomy[rows_key]}
        for old in current[rows_key]:
            if old["key"] in kept:
                continue
            used = db.query_one(
                f"SELECT COUNT(*) AS n FROM curation_decisions WHERE {field} = ? AND status = 'decided'", (old["key"],)
            )["n"]
            if used:
                raise CurationError(
                    f'{used} famil{"y is" if used == 1 else "ies are"} filed under the {label} "{old["name"]}" '
                    f"(key {old['key']}); move {'it' if used == 1 else 'them'} first, or keep that {label}."
                )
    db.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (TAXONOMY_SETTING_KEY, json.dumps(taxonomy, ensure_ascii=False)),
    )
    return taxonomy


def suggest_category(taxonomy: dict[str, Any], language_token: str | None, engine_category: str | None) -> str | None:
    """Which category the ENGINE would propose for a family - a language match
    wins (a Persian font is a Persian font whatever its shapes), then the
    engine's category. None when nothing in the taxonomy claims it."""
    for category in taxonomy["categories"]:
        if language_token and language_token in category["suggest"]["languages"]:
            return category["key"]
    for category in taxonomy["categories"]:
        if engine_category and engine_category in category["suggest"]["engine"]:
            return category["key"]
    return None


# -- Decisions -----------------------------------------------------------------------------------


def _decision_from_row(row: Any) -> dict[str, Any] | None:
    if row is None:
        return None
    return {"status": row["status"], "categoryKey": row["category_key"], "tierKey": row["tier_key"]}


def get_decision(db: Database, family_id: str) -> dict[str, Any] | None:
    return _decision_from_row(
        db.query_one("SELECT status, category_key, tier_key FROM curation_decisions WHERE family_id = ?", (family_id,))
    )


def load_decisions(db: Database, library_id: str) -> dict[str, dict[str, Any]]:
    return {
        r["family_id"]: _decision_from_row(r)  # type: ignore[misc]
        for r in db.query(
            "SELECT family_id, status, category_key, tier_key FROM curation_decisions WHERE library_id = ?",
            (library_id,),
        )
    }


MAX_BATCH = 5000  # families decided in one call (a very large library, "select everything")


def _write_for(
    db: Database, family_id: str, decision: dict[str, Any] | None, taxonomy: dict[str, Any] | None
) -> tuple[str, tuple[Any, ...]]:
    """Checks one decision and returns the statement that stores it - nothing is written here, so a batch can check
    every entry before touching anything. `taxonomy` is passed in so a batch reads it once."""
    family = db.query_one("SELECT id, library_id FROM families WHERE id = ?", (family_id,))
    if family is None:
        raise CurationError(f"Family not found: {family_id}")
    if decision is None:
        return "DELETE FROM curation_decisions WHERE family_id = ?", (family_id,)

    status = decision.get("status")
    if status == "uncertain":
        category_key, tier_key = None, None
    elif status == "decided":
        taxonomy = taxonomy if taxonomy is not None else load_taxonomy(db)
        category_key = decision.get("categoryKey")
        if category_key not in {c["key"] for c in taxonomy["categories"]}:
            raise CurationError(f'Unknown category "{category_key}".')
        tier_key = decision.get("tierKey") or None
        if tier_key is not None and tier_key not in {t["key"] for t in taxonomy["tiers"]}:
            raise CurationError(f'Unknown tier "{tier_key}".')
    else:
        raise CurationError('A decision needs a status of "decided" or "uncertain".')

    return (
        "INSERT INTO curation_decisions (family_id, library_id, status, category_key, tier_key) VALUES (?, ?, ?, ?, ?) "
        "ON CONFLICT(family_id) DO UPDATE SET status = excluded.status, category_key = excluded.category_key, "
        "tier_key = excluded.tier_key, decided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
        (family_id, family["library_id"], status, category_key, tier_key),
    )


def set_decision(db: Database, family_id: str, decision: dict[str, Any] | None) -> dict[str, Any] | None:
    """Stores (or, with None, clears) a family's decision and returns the
    PREVIOUS one - which is all an undo needs. `{"status": "decided",
    "categoryKey": "1", "tierKey": "2"}` or `{"status": "uncertain"}`."""
    statement = _write_for(db, family_id, decision, None)
    previous = get_decision(db, family_id)
    db.execute_atomic([statement])
    return previous


def set_decisions(db: Database, changes: list[tuple[str, dict[str, Any] | None]]) -> list[dict[str, Any] | None]:
    """Decides many families at once and returns each one's PREVIOUS decision, in the same order (what an undo needs).
    All or nothing: every entry is checked before anything is written, and the writes are one atomic step, so a bad
    entry anywhere leaves every family as it was. A family may be listed only once (which of two decisions would win
    is not something to guess)."""
    if len(changes) > MAX_BATCH:
        raise CurationError(f"Decide at most {MAX_BATCH} families at once ({len(changes)} given).")
    ids = [family_id for family_id, _ in changes]
    if len(set(ids)) != len(ids):
        repeated = next(i for i in ids if ids.count(i) > 1)
        raise CurationError(f"Family {repeated} is listed more than once.")
    if not changes:
        return []

    taxonomy = load_taxonomy(db)
    statements = [_write_for(db, family_id, decision, taxonomy) for family_id, decision in changes]
    previous = [get_decision(db, family_id) for family_id in ids]
    db.execute_atomic(statements)
    return previous


# -- The queue the person works through ----------------------------------------------------------------


def list_families(db: Database, library_id: str, status_filter: str = "undecided", query: str = "") -> dict[str, Any]:
    """Families of a library, alphabetical, filtered by decision state, with
    library-wide progress counts. `status_filter`: undecided | uncertain |
    decided | all."""
    library = db.query_one("SELECT root_path FROM libraries WHERE id = ?", (library_id,))
    if library is None:
        raise CurationError(f"Library not found: {library_id}")
    root = str(library["root_path"])
    rows = db.query(
        """SELECT fa.id, fa.name, COUNT(fo.id) AS font_count,
                  cd.status, cd.category_key, cd.tier_key
           FROM families fa
           JOIN fonts fo ON fo.family_id = fa.id AND substr(fo.file_path, 1, ?) = ?
           LEFT JOIN curation_decisions cd ON cd.family_id = fa.id
           WHERE fa.library_id = ?
           GROUP BY fa.id
           ORDER BY LOWER(fa.name), fa.id""",
        (len(root), root, library_id),
    )
    counts = {"total": len(rows), "decided": 0, "uncertain": 0, "undecided": 0}
    needle = (query or "").strip().lower()
    items: list[dict[str, Any]] = []
    for row in rows:
        state = row["status"] or "undecided"
        counts[state] += 1
        if status_filter != "all" and state != status_filter:
            continue
        if needle and needle not in (row["name"] or "").lower():
            continue
        items.append({
            "id": row["id"], "name": row["name"], "fontCount": row["font_count"],
            "status": state, "categoryKey": row["category_key"], "tierKey": row["tier_key"],
        })
    return {"items": items, "counts": counts}


def family_detail(db: Database, family_id: str) -> dict[str, Any]:
    """Everything the curation screen shows for one family: its styles, the
    engine's verdict, the category the engine SUGGESTS in the person's own
    taxonomy, and any decision already made."""
    # Imported here: organizer.py imports this module.
    from core.fonts import category as category_module
    from core.fonts import metadata as metadata_module
    from core.fonts import organizer as organizer_module

    family = db.query_one("SELECT id, name, library_id FROM families WHERE id = ?", (family_id,))
    if family is None:
        raise CurationError(f"Family not found: {family_id}")
    rows = organizer_module._font_rows(db, family["library_id"], family_id)
    if not rows:
        raise CurationError(f"Family has no fonts: {family_id}")

    for row in rows:  # fill in a missing script for just this family
        if row["primary_script"] is None:
            script = metadata_module.font_primary_script(Path(row["file_path"]), row["collection_index"])
            if script is not None:
                db.execute("UPDATE fonts SET primary_script = ? WHERE id = ?", (script, row["id"]))
    rows = organizer_module._font_rows(db, family["library_id"], family_id)
    engine_category = organizer_module._fill_family_categories(db, family["library_id"], rows)[family_id]
    representative = category_module.representative(rows)
    language = organizer_module._primary_language(representative)
    taxonomy = load_taxonomy(db)
    token = {v: k for k, v in organizer_module.LANGUAGE_NAMES.items()}.get(language)

    fonts = sorted(rows, key=lambda r: ((r["weight"] or 400), "italic" in (r["style_name"] or "").lower(), r["file_name"]))
    return {
        "id": family["id"],
        "name": family["name"],
        "fonts": [
            {"id": r["id"], "styleName": r["style_name"], "weight": r["weight"] or 400,
             "isItalic": "italic" in (r["style_name"] or "").lower() or "oblique" in (r["style_name"] or "").lower(),
             "fileName": r["file_name"], "format": r["format"], "filePath": r["file_path"]}
            for r in fonts
        ],
        "engine": {"category": engine_category, "language": language,
                   "categoryName": category_module.CATEGORY_FOLDER_NAMES[engine_category]},
        "suggestedCategoryKey": suggest_category(taxonomy, token, engine_category),
        "decision": get_decision(db, family_id),
    }


def summary(db: Database, library_id: str) -> dict[str, Any]:
    """Progress and how many families sit in each category / tier."""
    listing = list_families(db, library_id, "all")
    per_category: dict[str, int] = {}
    per_tier: dict[str, int] = {}
    for item in listing["items"]:
        if item["status"] == "decided":
            per_category[item["categoryKey"]] = per_category.get(item["categoryKey"], 0) + 1
            if item["tierKey"]:
                per_tier[item["tierKey"]] = per_tier.get(item["tierKey"], 0) + 1
    return {"counts": listing["counts"], "perCategory": per_category, "perTier": per_tier}
