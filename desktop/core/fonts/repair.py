"""
Tyleax Core - Repair

Part 8 lists nine repair operations; Stage 4 ships the one that's both
genuinely common and safe to automate end to end: missing/incomplete
name-table entries (a font with no readable family name, or a style
name that's just "Regular" for every weight because the source never
filled in the typographic name records). The rest - folder
reconstruction, family reconstruction, broken link repair, database
rebuild - depend on the Organizer's file-moving logic maturing past a
single "organize by family" action, or don't need automating at all
(cache regeneration is just re-running the scan).

Every repair is diagnose-then-fix, and fixing always writes a *new*
file by default ("preview and rollback" from Part 8, in its safest
possible form: nothing is touched until the new file already exists and
has been verified). Replacing the original is a separate, explicit,
confirmation-gated step using transactions.py.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fontTools.ttLib import TTFont, newTable

from core.fonts.metadata import get_name


class RepairError(Exception):
    pass


_ISSUE_MISSING_NAME_TABLE = "Missing name table entirely"
_ISSUE_NO_FAMILY_NAME = "No family name (name IDs 1 and 16 both empty)"
_ISSUE_NO_STYLE_NAME = "No style name (name IDs 2 and 17 both empty)"
_ISSUE_NO_POSTSCRIPT_NAME = "No PostScript name (name ID 6 empty) - may cause activation issues in some apps"

# What repair_to_new_file() below actually claims to fix. Used after a
# repair to confirm it worked, rather than trusting a lack of exceptions
# to mean success - diagnose()'s other issues (missing OS/2, missing
# cmap) are out of scope for this repair and expected to still show up.
_NAME_TABLE_ISSUES = {
    _ISSUE_MISSING_NAME_TABLE,
    _ISSUE_NO_FAMILY_NAME,
    _ISSUE_NO_STYLE_NAME,
    _ISSUE_NO_POSTSCRIPT_NAME,
}


def diagnose(font_path: Path) -> dict[str, Any]:
    """Read-only: reports what's wrong without changing anything."""
    try:
        font = TTFont(str(font_path), lazy=True)
    except Exception as exc:
        return {"path": str(font_path), "readable": False, "issues": [f"Could not open file: {exc}"]}

    issues = []
    try:
        if font.get("name") is None:
            issues.append(_ISSUE_MISSING_NAME_TABLE)
        else:
            if not get_name(font, 1) and not get_name(font, 16):
                issues.append(_ISSUE_NO_FAMILY_NAME)
            if not get_name(font, 2) and not get_name(font, 17):
                issues.append(_ISSUE_NO_STYLE_NAME)
            if not get_name(font, 6):
                issues.append(_ISSUE_NO_POSTSCRIPT_NAME)

        if font.get("OS/2") is None:
            issues.append("Missing OS/2 table - weight/width will default to 400/5 rather than reflect the design")

        if font.get("cmap") is None:
            issues.append("Missing cmap table - no characters are mapped, the font can't render text at all")

        return {
            "path": str(font_path),
            "readable": True,
            "issues": issues,
            "isHealthy": len(issues) == 0,
        }
    finally:
        font.close()


def repair_to_new_file(font_path: Path, output_path: Path) -> dict[str, Any]:
    """Fixes what diagnose() can detect and writes the result to
    output_path (never font_path itself). Currently handles: filling a
    missing family/style name from whatever partial name data exists,
    and regenerating a PostScript name if one is missing. Returns the
    diagnosis of the *repaired* file so the caller can confirm it
    actually helped."""
    if output_path.exists():
        raise RepairError(f"Output already exists, refusing to overwrite: {output_path}")

    try:
        font = TTFont(str(font_path))
    except Exception as exc:
        raise RepairError(f"Could not open {font_path.name}: {exc}") from exc

    try:
        name_table = font.get("name")
        if name_table is None:
            # The table doesn't exist at all - diagnose()'s worst case.
            # Create a fresh one rather than silently doing nothing: a
            # font with zero name records can't offer even the file-name
            # fallback via getDebugName(), so every field below counts as
            # "missing" and gets filled in from scratch.
            name_table = newTable("name")
            name_table.names = []
            font["name"] = name_table

        # Mirrors extract_metadata()'s own fallback chain: if the name
        # table has genuinely nothing usable, fall back to the file
        # name rather than leaving the font family-less. Recovering
        # *something* usable beats leaving it broken, and this is
        # exactly what a human would type in by hand in this case.
        family = get_name(font, 1) or get_name(font, 16) or font_path.stem
        style = get_name(font, 2) or get_name(font, 17) or "Regular"

        if not get_name(font, 1):
            name_table.setName(family, 1, 3, 1, 0x409)
        if not get_name(font, 2):
            name_table.setName(style, 2, 3, 1, 0x409)
        if not get_name(font, 6):
            postscript_name = f"{family}-{style}".replace(" ", "")
            name_table.setName(postscript_name, 6, 3, 1, 0x409)

        output_path.parent.mkdir(parents=True, exist_ok=True)
        font.save(str(output_path))
    except Exception as exc:
        raise RepairError(f"Repair failed: {exc}") from exc
    finally:
        font.close()

    diagnosis = diagnose(output_path)
    if not diagnosis["readable"]:
        raise RepairError(f"Repair produced an unreadable file: {'; '.join(diagnosis['issues'])}")
    still_broken = set(diagnosis["issues"]) & set(_NAME_TABLE_ISSUES)
    if still_broken:
        # repair_to_new_file() only ever claims to fix name-table gaps -
        # anything else diagnose() flags (missing OS/2, missing cmap) is
        # out of scope and expected to still show up here. But if a
        # name-table issue survives repair, the fix above has a real gap
        # worth knowing about rather than reporting a silent success.
        raise RepairError(
            "Repair did not resolve: " + "; ".join(sorted(still_broken))
        )
    return diagnosis
