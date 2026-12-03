"""RPC methods under the `curation.*` namespace - manual, family-by-family
organizing (see core/fonts/curation.py)."""

from __future__ import annotations

from typing import Any

from core.database.db import Database
from core.engine.errors import InvalidParamsError, NotFoundError
from core.fonts import curation as curation_module


def _library_id(params: dict[str, Any], method: str) -> str:
    library_id = params.get("libraryId")
    if not library_id:
        raise InvalidParamsError(method, '"libraryId" is required')
    return library_id


def get_taxonomy(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    return curation_module.load_taxonomy(db)


def set_taxonomy(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    try:
        return curation_module.save_taxonomy(db, params.get("taxonomy"))
    except curation_module.CurationError as exc:
        raise InvalidParamsError("curation.setTaxonomy", str(exc)) from exc


def reset_taxonomy(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    try:
        return curation_module.save_taxonomy(db, curation_module.DEFAULT_TAXONOMY)
    except curation_module.CurationError as exc:
        raise InvalidParamsError("curation.resetTaxonomy", str(exc)) from exc


def list_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    library_id = _library_id(params, "curation.list")
    status_filter = params.get("filter") or "undecided"
    if status_filter not in ("undecided", "uncertain", "decided", "all"):
        raise InvalidParamsError("curation.list", '"filter" must be undecided, uncertain, decided or all')
    try:
        return curation_module.list_families(db, library_id, status_filter, params.get("query") or "")
    except curation_module.CurationError as exc:
        raise NotFoundError("Library", library_id) from exc


def family(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    family_id = params.get("familyId")
    if not family_id:
        raise InvalidParamsError("curation.family", '"familyId" is required')
    try:
        return curation_module.family_detail(db, family_id)
    except curation_module.CurationError as exc:
        raise NotFoundError("Family", family_id) from exc


def set_(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Sets (or, with decision null, clears) a family's decision; returns the
    previous one so the screen can undo."""
    family_id = params.get("familyId")
    if not family_id:
        raise InvalidParamsError("curation.set", '"familyId" is required')
    if "decision" not in params:
        raise InvalidParamsError("curation.set", '"decision" is required (use null to clear)')
    try:
        previous = curation_module.set_decision(db, family_id, params["decision"])
    except curation_module.CurationError as exc:
        raise InvalidParamsError("curation.set", str(exc)) from exc
    return {"familyId": family_id, "previous": previous}


def set_many(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    """Decides several families in one step, all or nothing: `decisions` is a list of `{familyId, decision}` (decision
    null clears). Returns each family's previous decision, in order, so the screen can undo the whole batch."""
    raw = params.get("decisions")
    if not isinstance(raw, list):
        raise InvalidParamsError("curation.setMany", '"decisions" must be a list of {familyId, decision}')
    changes: list[tuple[str, dict[str, Any] | None]] = []
    for item in raw:
        if not isinstance(item, dict) or not item.get("familyId") or "decision" not in item:
            raise InvalidParamsError("curation.setMany", 'each entry needs a "familyId" and a "decision" (null clears)')
        changes.append((item["familyId"], item["decision"]))
    try:
        previous = curation_module.set_decisions(db, changes)
    except curation_module.CurationError as exc:
        raise InvalidParamsError("curation.setMany", str(exc)) from exc
    return {"results": [{"familyId": fid, "previous": prev} for (fid, _), prev in zip(changes, previous)]}


def summary(db: Database, params: dict[str, Any]) -> dict[str, Any]:
    try:
        return curation_module.summary(db, _library_id(params, "curation.summary"))
    except curation_module.CurationError as exc:
        raise NotFoundError("Library", params.get("libraryId", "")) from exc


METHODS = {
    "curation.getTaxonomy": get_taxonomy,
    "curation.setTaxonomy": set_taxonomy,
    "curation.resetTaxonomy": reset_taxonomy,
    "curation.list": list_,
    "curation.family": family,
    "curation.set": set_,
    "curation.setMany": set_many,
    "curation.summary": summary,
}
