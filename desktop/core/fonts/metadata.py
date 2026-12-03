"""
Tyleax Core - Font Metadata Extraction

The one module in the whole engine that actually parses a font file's
binary structure, via fontTools. Everything else in core/fonts/ works
with the results of this - scanning, duplicate detection, previews, and
conversion all call into here rather than touching TTFont directly, so
there's exactly one place that needs to know fontTools' API.
"""

from __future__ import annotations

import bisect
import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fontTools.ttLib import TTCollection, TTFont, TTLibError

# A handful of representative codepoints per script - enough to answer
# "does this font support X" without walking the entire cmap for a full
# linguistic analysis, which belongs to a much later, more specialized
# feature. Persian gets its own entry distinct from generic Arabic (Part
# 6 lists them as separate writing systems, and Persian adds letters
# outside the Arabic core block - پ چ ژ گ - so a font can cover Arabic
# without actually covering Persian).
SCRIPT_PROBES: dict[str, list[int]] = {
    "latin": [0x0041, 0x0061],  # A a
    "cyrillic": [0x0410, 0x0430],  # А а
    "greek": [0x0391, 0x03B1],  # Α α
    "arabic": [0x0627, 0x0628],  # ا ب
    "persian": [0x067E, 0x0686, 0x0698, 0x06AF],  # پ چ ژ گ
    "hebrew": [0x05D0, 0x05D1],  # א ב
    "devanagari": [0x0905, 0x0915],  # अ क
    "thai": [0x0E01, 0x0E02],  # ก ข
    "cjk": [0x4E2D, 0x65E5],  # 中 日
}

# Unicode blocks used to decide a font's DOMINANT script - which script most
# of its characters belong to. SCRIPT_PROBES above only answers "does the
# font have at least one letter of X?", which is true for most large Latin
# fonts of Hebrew, Greek and Cyrillic (and Arial-style fonts of Arabic and
# Persian), so it cannot say what a font is *for*. Counting characters per
# script can: Arial has ~600 Latin and ~450 Arabic-script characters (a
# Latin font); Vazirmatn has the reverse (a Persian font).
SCRIPT_BLOCKS: dict[str, list[tuple[int, int]]] = {
    "latin": [(0x0041, 0x005A), (0x0061, 0x007A), (0x00C0, 0x024F), (0x1E00, 0x1EFF), (0x2C60, 0x2C7F), (0xA720, 0xA7FF)],
    "cyrillic": [(0x0400, 0x052F), (0x1C80, 0x1C8F), (0x2DE0, 0x2DFF), (0xA640, 0xA69F)],
    "greek": [(0x0370, 0x03FF), (0x1F00, 0x1FFF)],
    "arabic": [(0x0600, 0x06FF), (0x0750, 0x077F), (0x08A0, 0x08FF), (0xFB50, 0xFDFF), (0xFE70, 0xFEFF)],
    "hebrew": [(0x0590, 0x05FF), (0xFB1D, 0xFB4F)],
    "devanagari": [(0x0900, 0x097F)],
    "thai": [(0x0E00, 0x0E7F)],
    "cjk": [(0x2E80, 0x2FDF), (0x3040, 0x30FF), (0x3400, 0x4DBF), (0x4E00, 0x9FFF), (0xAC00, 0xD7AF), (0xF900, 0xFAFF)],
}
# Thresholds, tuned on real fonts (Persian: Vazirmatn, Sahel, Samim, Shabnam,
# Lalezar; Arabic/Hebrew/Devanagari/Thai Noto; Roboto, Open Sans, Poppins,
# Mukta, Liberation, DejaVu, FreeSerif, IPAGothic, Unifont, Loma):
#   * Persian/Arabic fonts have 0.97x-5x as many Arabic-script characters as
#     Latin ones; Latin fonts that merely *also* cover Arabic sit near 0.5x
#     (DejaVu Sans / Mono) - so Arabic script must reach 0.75x of Latin.
#   * Hebrew/Devanagari/Thai/CJK must reach 0.6x: a real Thai font (Loma) is
#     0.72x, Latin-first Devanagari fonts (Poppins, Mukta) are ~0.4x.
#   * A font covering two or more of those scripts is a pan-script font
#     (Arial, Tahoma, DejaVu Sans, FreeSerif, Unifont) - filed under Latin.
#   * Cyrillic / Greek are companions of Latin in nearly every Latin family
#     (Roboto has 275 Cyrillic vs 363 Latin), so they only win when they
#     clearly outweigh Latin (GFS Baskerville: Greek only).
_DISTINCT_SCRIPTS = ("arabic", "hebrew", "devanagari", "thai", "cjk")
_MIN_SCRIPT_CHARS = 20          # fewer than this and a script isn't "in" the font
_MIN_DISTINCT_CHARS = 50        # a script counts as a real second script from here
_MIN_COMPANION_CHARS = 60       # Cyrillic/Greek need at least this to be primary
_PAN_SCRIPT_MIN_LATIN = 100
_DISTINCT_RATIO = {"arabic": 0.75, "hebrew": 0.6, "devanagari": 0.6, "thai": 0.6, "cjk": 0.6}
_COMPANION_RATIO = 1.5
OTHER_SCRIPT = "other"          # symbols / icons / emoji - no script dominates


# Sorted, non-overlapping (start, end, script) table so a font's thousands of
# characters are bucketed with one bisect each instead of a nested loop.
_BLOCK_TABLE = sorted((lo, hi, script) for script, blocks in SCRIPT_BLOCKS.items() for lo, hi in blocks)
_BLOCK_STARTS = [row[0] for row in _BLOCK_TABLE]
assert all(_BLOCK_TABLE[i][1] < _BLOCK_TABLE[i + 1][0] for i in range(len(_BLOCK_TABLE) - 1)), "script blocks overlap"


def _count_script_characters(codepoints: set[int]) -> dict[str, int]:
    counts = dict.fromkeys(SCRIPT_BLOCKS, 0)
    for cp in codepoints:
        i = bisect.bisect_right(_BLOCK_STARTS, cp) - 1
        if i >= 0 and cp <= _BLOCK_TABLE[i][1]:
            counts[_BLOCK_TABLE[i][2]] += 1
    return counts


def dominant_script_from_codepoints(codepoints: set[int]) -> str:
    """The script a font is *for*: "latin", "persian", "arabic", "hebrew",
    "devanagari", "thai", "cyrillic", "greek" or "cjk", or "other" for
    symbol/emoji fonts. Arabic-script fonts are "persian" when they carry
    the Persian-only letters پ چ ژ گ, "arabic" otherwise. Counts characters
    per script rather than just asking "is at least one letter present",
    which is true of most large Latin fonts for Hebrew, Greek and Cyrillic."""
    counts = _count_script_characters(codepoints)
    if max(counts.values()) < _MIN_SCRIPT_CHARS:
        return OTHER_SCRIPT
    latin = counts["latin"]

    distinct = {sc: counts[sc] for sc in _DISTINCT_SCRIPTS if counts[sc] >= _MIN_DISTINCT_CHARS}
    if len(distinct) >= 2 and latin >= _PAN_SCRIPT_MIN_LATIN:
        return "latin"
    if distinct:
        best = max(distinct, key=lambda sc: distinct[sc])
        if distinct[best] >= _DISTINCT_RATIO[best] * latin:
            if best == "arabic" and all(cp in codepoints for cp in SCRIPT_PROBES["persian"]):
                return "persian"
            return best

    companion = max(("cyrillic", "greek"), key=lambda sc: counts[sc])
    if counts[companion] >= _MIN_COMPANION_CHARS and counts[companion] >= _COMPANION_RATIO * latin:
        return companion
    return "latin" if latin >= _MIN_SCRIPT_CHARS else OTHER_SCRIPT


def font_primary_script(path: Path, collection_index: int | None = None) -> str | None:
    """Reads only the cmap of the font file at `path`; None if unreadable."""
    try:
        font = TTFont(str(path), fontNumber=collection_index if collection_index is not None else -1, lazy=True)
        try:
            return dominant_script_from_codepoints(set((font.getBestCmap() or {}).keys()))
        finally:
            font.close()
    except Exception:  # noqa: BLE001 - an unreadable font simply has no known primary script
        return None


EXTENSION_TO_FORMAT = {".ttf": "ttf", ".otf": "otf", ".woff": "woff", ".woff2": "woff2", ".ttc": "ttc"}


class FontParseError(Exception):
    """Raised when a font file can't be parsed at all - corrupt,
    truncated, or not actually a font despite its extension. Callers
    (scanner.py) catch this and record it as a scan issue rather than
    letting one bad file stop an entire library scan."""


@dataclass
class FontMetadata:
    format: str
    collection_index: int | None
    family_name: str
    typographic_family_name: str | None
    style_name: str
    weight: int
    width: int
    is_italic: bool
    is_variable: bool
    variable_axes: list[dict[str, Any]]
    version: str | None
    designer: str | None
    foundry: str | None
    license: str | None
    glyph_count: int
    unicode_coverage: dict[str, bool]
    # The script the font is *for* (see dominant_script_from_codepoints).
    primary_script: str
    opentype_features: list[str]
    file_size: int
    file_hash: str


def hash_file(path: Path) -> str:
    """SHA-256 of file contents - the basis for exact duplicate detection."""
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def get_name(font: TTFont, name_id: int) -> str | None:
    """Reads one name-table entry via fontTools' platform/encoding
    fallback logic. Public - repair.py's diagnostics reuse this rather
    than re-implementing name lookup."""
    table = font.get("name")
    if table is None:
        return None
    value = table.getDebugName(name_id)
    return value.strip() if value else None


def _extract_weight_width_italic(font: TTFont) -> tuple[int, int, bool]:
    weight, width, italic = 400, 5, False

    os2 = font.get("OS/2")
    if os2 is not None:
        weight = getattr(os2, "usWeightClass", 400) or 400
        width = getattr(os2, "usWidthClass", 5) or 5
        fs_selection = getattr(os2, "fsSelection", 0)
        italic = bool(fs_selection & 0x01)

    head = font.get("head")
    if head is not None:
        mac_style = getattr(head, "macStyle", 0)
        italic = italic or bool(mac_style & 0x02)

    return weight, width, italic


def _extract_variable_axes(font: TTFont) -> list[dict[str, Any]]:
    if "fvar" not in font:
        return []
    axes = []
    for axis in font["fvar"].axes:
        axis_name = get_name(font, axis.axisNameID) or axis.axisTag
        axes.append(
            {
                "tag": axis.axisTag,
                "name": axis_name,
                "min": axis.minValue,
                "default": axis.defaultValue,
                "max": axis.maxValue,
            }
        )
    return axes


def _extract_unicode_coverage(font: TTFont) -> dict[str, bool]:
    try:
        cmap = font.getBestCmap() or {}
    except Exception:  # noqa: BLE001 - a malformed cmap shouldn't fail the whole scan
        cmap = {}
    codepoints = set(cmap.keys())
    return {
        script: any(cp in codepoints for cp in probes) for script, probes in SCRIPT_PROBES.items()
    }


def _extract_primary_script(font: TTFont) -> str:
    try:
        cmap = font.getBestCmap() or {}
    except Exception:  # noqa: BLE001 - a malformed cmap shouldn't fail the whole scan
        cmap = {}
    return dominant_script_from_codepoints(set(cmap.keys()))


def _extract_opentype_features(font: TTFont) -> list[str]:
    tags: set[str] = set()
    for table_name in ("GSUB", "GPOS"):
        table = font.get(table_name)
        if table is None:
            continue
        try:
            for record in table.table.FeatureList.FeatureRecord:
                tags.add(record.FeatureTag)
        except AttributeError:
            continue
    return sorted(tags)


def _glyph_count(font: TTFont) -> int:
    maxp = font.get("maxp")
    if maxp is not None:
        return int(getattr(maxp, "numGlyphs", 0))
    return len(font.getGlyphOrder())


def extract_metadata(path: Path, *, collection_index: int | None = None) -> FontMetadata:
    """Parses one font (or one font within a .ttc collection) and returns
    its full metadata. Raises FontParseError on anything unreadable."""
    file_format = EXTENSION_TO_FORMAT.get(path.suffix.lower())
    if file_format is None:
        raise FontParseError(f"Unrecognized font file extension: {path.suffix}")

    try:
        font = TTFont(str(path), fontNumber=collection_index or 0, lazy=True)
    except Exception as exc:  # fontTools raises assorted exceptions on corrupt input
        raise FontParseError(f"Could not parse {path.name}: {exc}") from exc

    try:
        try:
            typographic_family = get_name(font, 16)
            family_name = typographic_family or get_name(font, 1) or path.stem
            typographic_subfamily = get_name(font, 17)
            style_name = typographic_subfamily or get_name(font, 2) or "Regular"

            weight, width, is_italic = _extract_weight_width_italic(font)
            variable_axes = _extract_variable_axes(font)

            stat = path.stat()

            return FontMetadata(
                format=file_format,
                collection_index=collection_index,
                family_name=family_name,
                typographic_family_name=typographic_family,
                style_name=style_name,
                weight=weight,
                width=width,
                is_italic=is_italic,
                is_variable=bool(variable_axes),
                variable_axes=variable_axes,
                version=get_name(font, 5),
                designer=get_name(font, 9),
                foundry=get_name(font, 8),
                license=get_name(font, 13),
                glyph_count=_glyph_count(font),
                unicode_coverage=_extract_unicode_coverage(font),
                primary_script=_extract_primary_script(font),
                opentype_features=_extract_opentype_features(font),
                file_size=stat.st_size,
                file_hash=hash_file(path),
            )
        except Exception as exc:
            raise FontParseError(f"Could not read metadata from {path.name}: {exc}") from exc
    finally:
        font.close()


def count_collection_fonts(path: Path) -> int:
    """Returns how many fonts a .ttc file actually contains.

    This has to go through TTCollection, not a plain TTFont(path) -
    opening a real .ttc through TTFont without an explicit fontNumber
    doesn't return something with a fonts-count attribute to read, it
    unconditionally raises TTLibFileIsCollectionError. That meant this
    function's `except Exception: return 1` fallback fired on every
    single genuine collection file ever scanned, silently reporting 1
    font no matter how many the file actually held - scan_library's
    `for idx in range(count)` loop then only ever ran once, so every
    collection member past the first was never even attempted.
    """
    try:
        collection = TTCollection(str(path), lazy=True)
        try:
            return len(collection.fonts)
        finally:
            collection.close()
    except Exception:
        return 1
