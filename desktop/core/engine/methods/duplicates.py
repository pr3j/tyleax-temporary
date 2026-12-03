"""RPC methods under the `duplicate.*` namespace - read-only reporting,
per Part 8: "Nothing is removed automatically." Resolution actions (Keep
Both, Merge, Archive, Ignore, Delete-with-confirmation) are a UI-layer
decision for the Organizer workspace to implement against this data,
not something this module decides on the user's behalf.
"""

from __future__ import annotations

from typing import Any

from core.fonts import duplicates as duplicates_module
from core.database.db import Database


def find(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    library_id = params.get("libraryId")
    exact = duplicates_module.find_exact_duplicates(db, library_id)
    near = duplicates_module.find_metadata_duplicates(db, library_id)
    return {"exactDuplicates": exact, "metadataDuplicates": near}


METHODS = {
    "duplicate.find": find,
}
