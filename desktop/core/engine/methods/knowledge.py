"""RPC methods under the `knowledge.*` namespace.

Part 9's "Font History" is explicit about what this should aggregate:
"First Imported, Last Used, Projects, Comparisons, Moodboards, Brand
Systems, Collections, ... Notes, ... Knowledge Entries. The more Tyleax
is used, the richer every font becomes." This module is that aggregation
- it doesn't own any data itself, just reads from tables Stages 3-6
already built (font_dna, font_tags, journal_entry_fonts,
font_relationships, comparison_fonts, moodboard_items, brand_systems,
collection_fonts) and assembles one profile.
"""

from __future__ import annotations

import json
from typing import Any

from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError
from core.search import classification as classification_module
from core.search import similarity as similarity_module


def get_font_profile(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("fontId")
    if not font_id:
        raise InvalidParamsError("knowledge.getFontProfile", '"fontId" is required')

    font_row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if font_row is None:
        raise NotFoundError("Font", font_id)

    dna_row = db.query_one("SELECT * FROM font_dna WHERE font_id = ?", (font_id,))
    dna = {
        "computedTraits": json.loads(dna_row["computed_traits"]) if dna_row and dna_row["computed_traits"] else {},
        "manualTraits": json.loads(dna_row["manual_traits"]) if dna_row and dna_row["manual_traits"] else {},
        "computedMeasurements": json.loads(font_row["computed_measurements"]) if font_row["computed_measurements"] else {},
    }

    tags = classification_module.get_font_tags(db, font_id)

    journal_entries = db.query(
        """SELECT je.id, je.title, je.updated_at FROM journal_entries je
           JOIN journal_entry_fonts jef ON jef.journal_entry_id = je.id
           WHERE jef.font_id = ? ORDER BY je.updated_at DESC""",
        (font_id,),
    )

    relationships = db.query(
        "SELECT * FROM font_relationships WHERE font_id_a = ? OR font_id_b = ?", (font_id, font_id)
    )
    manual_relationships = [
        {
            "relatedFontId": r["font_id_b"] if r["font_id_a"] == font_id else r["font_id_a"],
            "relationshipType": r["relationship_type"],
            "notes": r["notes"],
        }
        for r in relationships
    ]
    computed_similar = similarity_module.find_similar(db, font_id, limit=5)

    used_in_comparisons = db.query(
        """SELECT DISTINCT c.id, c.name FROM comparisons c
           JOIN comparison_fonts cf ON cf.comparison_id = c.id WHERE cf.font_id = ?""",
        (font_id,),
    )
    used_in_collections = db.query(
        """SELECT DISTINCT col.id, col.name FROM collections col
           JOIN collection_fonts cf ON cf.collection_id = col.id WHERE cf.font_id = ?""",
        (font_id,),
    )
    used_in_brand_systems = db.query(
        """SELECT id, name FROM brand_systems
           WHERE primary_font_id = ? OR secondary_font_id = ? OR accent_font_id = ?""",
        (font_id, font_id, font_id),
    )
    # Moodboard items store the font reference inside a JSON `content`
    # blob (item_type = 'font_sample'), not a foreign key column, so this
    # one can't be a plain WHERE clause - filtered in Python instead.
    all_font_sample_items = db.query(
        "SELECT board_id, content FROM moodboard_items WHERE item_type = 'font_sample'"
    )
    used_in_board_ids = {
        row["board_id"] for row in all_font_sample_items if json.loads(row["content"]).get("fontId") == font_id
    }
    used_in_moodboards = (
        db.query(
            f"SELECT id, name FROM moodboard_boards WHERE id IN ({','.join('?' for _ in used_in_board_ids)})",
            list(used_in_board_ids),
        )
        if used_in_board_ids
        else []
    )

    return {
        "fontId": font_id,
        "fileName": font_row["file_name"],
        "firstImported": font_row["created_at"],
        "lastIndexed": font_row["indexed_at"],
        "dna": dna,
        "tags": tags,
        "journalEntries": [
            {"id": r["id"], "title": r["title"], "updatedAt": r["updated_at"]} for r in journal_entries
        ],
        "relationships": {"manual": manual_relationships, "computedSimilar": computed_similar},
        "usedIn": {
            "comparisons": [dict(r) for r in used_in_comparisons],
            "collections": [dict(r) for r in used_in_collections],
            "brandSystems": [dict(r) for r in used_in_brand_systems],
            "moodboards": [dict(r) for r in used_in_moodboards],
        },
    }


METHODS = {
    "knowledge.getFontProfile": get_font_profile,
}
