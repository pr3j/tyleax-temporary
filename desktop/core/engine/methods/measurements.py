"""RPC methods under the `measurement.*` namespace - Part 5's Layer 3,
Computed Typography Analysis."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from core.database.db import Database
from core.engine import runtime_dirs
from core.engine.errors import CoreError, InvalidParamsError, NotFoundError
from core.search import measurements as measurements_module


def compute(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("measurement.compute", '"id" is required')

    row = db.query_one("SELECT * FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)

    try:
        result = measurements_module.compute_measurements(
            Path(row["file_path"]), collection_index=row["collection_index"], cache_dir=runtime_dirs.preview_cache_dir()
        )
    except measurements_module.MeasurementError as exc:
        raise CoreError(
            "Could not analyze this font.",
            reason=str(exc),
            suggestion="The font file may be corrupted - try Repair from the Organizer first.",
            retryable=False,
        ) from exc

    db.execute(
        "UPDATE fonts SET computed_measurements = ? WHERE id = ?",
        (json.dumps(result), font_id),
    )
    return {"fontId": font_id, "measurements": result}


def get(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    font_id = params.get("id")
    if not font_id:
        raise InvalidParamsError("measurement.get", '"id" is required')
    row = db.query_one("SELECT computed_measurements FROM fonts WHERE id = ?", (font_id,))
    if row is None:
        raise NotFoundError("Font", font_id)
    measurements = json.loads(row["computed_measurements"]) if row["computed_measurements"] else None
    return {"fontId": font_id, "measurements": measurements}


METHODS = {
    "measurement.compute": compute,
    "measurement.get": get,
}
