"""
Tyleax Core - Computed Typography Analysis (Part 5's "Layer 3")

Part 5 is explicit: this is deterministic, not AI/ML, not cloud. "Every
search result must be explainable... nothing is guessed." Part 5 lists
~25 possible measurements; this module implements a well-defined subset
computed with an actual, checkable formula rather than a plausible-
sounding guess for all of them. The `computed_measurements` JSON column
(already on `fonts` since Stage 1) is where the result lands, so adding
more measurements later never needs a schema change.

Two computation strategies, chosen per measurement:
  - Direct table reads (cap height, x-height, ascender, descender,
    average advance width, PANOSE-based serif detection) - exact values
    the font itself already declares, zero ambiguity.
  - Raster analysis (black percentage, roundness, stroke contrast,
    counter size) - render the glyph via Pillow (the same approach
    preview.py already uses) and measure pixel patterns. This trades a
    little precision for being vastly simpler and more robust than
    walking bezier outlines and computing curve intersections by hand,
    while still being 100% deterministic and explainable: every number
    here has a one-sentence description of exactly how it was measured.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

from core.fonts.metadata import get_name
from core.fonts.preview import get_loadable_path

RENDER_SIZE = 200  # px em-square-ish reference size for raster measurements


class MeasurementError(Exception):
    pass


# -- Layer 1-adjacent direct measurements (exact, from font tables) ----------


def _measure_vertical_metrics(font: TTFont) -> dict[str, int | None]:
    os2 = font.get("OS/2")
    hhea = font.get("hhea")

    cap_height = getattr(os2, "sCapHeight", None) if os2 else None
    x_height = getattr(os2, "sxHeight", None) if os2 else None
    ascender = getattr(hhea, "ascent", None) if hhea else None
    descender = getattr(hhea, "descent", None) if hhea else None

    return {"capHeight": cap_height or None, "xHeight": x_height or None,
            "ascender": ascender, "descender": descender}


def _measure_average_advance_width(font: TTFont) -> float | None:
    hmtx = font.get("hmtx")
    cmap = font.getBestCmap() if font.get("cmap") else None
    if hmtx is None or not cmap:
        return None

    widths = []
    for ch in "abcdefghijklmnopqrstuvwxyz":
        glyph_name = cmap.get(ord(ch))
        if glyph_name and glyph_name in hmtx.metrics:
            widths.append(hmtx.metrics[glyph_name][0])

    return round(sum(widths) / len(widths), 1) if widths else None


# PANOSE byte[1] (family kind, for Latin Text) - values group into serif
# families (2-10, 14-15) vs sans-serif (11-13). 0/1 mean "not specified."
_PANOSE_SANS_VALUES = {11, 12, 13}
_PANOSE_SERIF_VALUES = {2, 3, 4, 5, 6, 7, 8, 9, 10, 14, 15}


def _detect_serif_via_panose(font: TTFont) -> bool | None:
    os2 = font.get("OS/2")
    if os2 is None or not hasattr(os2, "panose"):
        return None
    family_kind = getattr(os2.panose, "bFamilyType", 0)
    if family_kind != 2:  # 2 = Latin Text; PANOSE means something else for other kinds
        return None
    serif_style = getattr(os2.panose, "bSerifStyle", 0)
    if serif_style in _PANOSE_SANS_VALUES:
        return False
    if serif_style in _PANOSE_SERIF_VALUES:
        return True
    return None  # 0 or 1: "any" / "no fit" - PANOSE itself declines to say


def _is_monospace(font: TTFont) -> bool:
    post = font.get("post")
    return bool(getattr(post, "isFixedPitch", 0)) if post else False


_SERIF_FLARE_THRESHOLD = 1.4  # empirically: real serif feet run ~1.7-3x the stem; a plain stem stays ~1.0x


def _detect_serif_via_raster(mask: Image.Image) -> bool | None:
    """Fallback for when PANOSE doesn't say - which is common: plenty of
    real-world fonts (unlike the curated Google Fonts set) ship with
    PANOSE left at all-zeros. Renders 'I' and compares the ink width in
    a thin band at the very top/bottom (where a serif foot flares out)
    to the width at the vertical middle (the plain stem). A serif face's
    feet run 1.7-3x the stem width in practice; a sans face's 'I' stays
    within a few percent top to bottom.

    Deliberately not used for monospace fonts (see caller): many give
    'I' small serif-like ticks purely to disambiguate it from 'l' and
    '1' at fixed width, regardless of whether the typeface itself has
    serifs - every monospace font tested during development triggered a
    false positive on this probe alone.
    """
    width, height = mask.width, mask.height
    if width < 4 or height < 10:
        return None

    def ink_width(row: int) -> int:
        pixels = list(mask.crop((0, row, width, row + 1)).get_flattened_data())
        return sum(1 for v in pixels if v >= 128)

    band = max(2, height // 8)
    top_width = max(ink_width(r) for r in range(0, band))
    bottom_width = max(ink_width(r) for r in range(height - band, height))
    mid_width = ink_width(height // 2)
    if mid_width <= 0:
        return None

    return (max(top_width, bottom_width) / mid_width) >= _SERIF_FLARE_THRESHOLD


# -- Raster-based measurements -------------------------------------------------


def _render_glyph_mask(face: ImageFont.FreeTypeFont, text: str) -> Image.Image | None:
    """Renders `text` and returns a tightly-cropped, single-channel alpha
    mask (255 = ink, 0 = background) - the basis every raster measurement
    below works from."""
    dummy = Image.new("L", (1, 1))
    bbox = ImageDraw.Draw(dummy).textbbox((0, 0), text, font=face)
    width, height = bbox[2] - bbox[0], bbox[3] - bbox[1]
    if width <= 0 or height <= 0:
        return None

    image = Image.new("L", (width, height), 0)
    draw = ImageDraw.Draw(image)
    draw.text((-bbox[0], -bbox[1]), text, font=face, fill=255)
    return image


def _black_percentage(mask: Image.Image) -> float:
    histogram = mask.histogram()
    ink_pixels = sum(histogram[128:])  # anything more than half-covered counts as ink
    total_pixels = mask.width * mask.height
    return round(ink_pixels / total_pixels, 4) if total_pixels else 0.0


def _roundness(mask: Image.Image) -> float:
    """Ratio of a round glyph's ink area to its bounding-box area. A
    perfect circle inscribed in a square covers about 0.785 of it; a
    perfect square covers 1.0. Lower values here mean rounder shapes."""
    return _black_percentage(mask)


def _stroke_contrast(mask: Image.Image) -> float | None:
    """Renders 'O' and compares the side-stroke thickness (measured along
    a horizontal scanline through vertical center) to the top/bottom
    stroke thickness (measured along a vertical scanline through
    horizontal center). High-contrast faces (Didone) have thin tops/
    bottoms and thick sides; low-contrast faces (Grotesque) are close to
    uniform. Returns thick/thin as a ratio ≥ 1, or None if unmeasurable."""
    width, height = mask.width, mask.height
    if width < 4 or height < 4:
        return None

    def run_lengths(pixels: list[int]) -> list[int]:
        runs, current = [], 0
        for value in pixels:
            if value >= 128:
                current += 1
            elif current:
                runs.append(current)
                current = 0
        if current:
            runs.append(current)
        return runs

    mid_row = list(mask.crop((0, height // 2, width, height // 2 + 1)).get_flattened_data())
    mid_col = list(mask.crop((width // 2, 0, width // 2 + 1, height)).get_flattened_data())

    side_runs = run_lengths(mid_row)
    top_bottom_runs = run_lengths(mid_col)
    if not side_runs or not top_bottom_runs:
        return None

    side_thickness = sum(side_runs) / len(side_runs)
    top_bottom_thickness = sum(top_bottom_runs) / len(top_bottom_runs)
    thick, thin = max(side_thickness, top_bottom_thickness), min(side_thickness, top_bottom_thickness)
    return round(thick / thin, 2) if thin > 0 else None


def _counter_size(mask: Image.Image) -> float | None:
    """Flood-fills from the image's outer edge to find background
    reachable from outside; whatever background pixels are NOT reachable
    that way are enclosed counters (the hole in 'o', 'e', 'a', ...).
    Returns counter area as a fraction of the glyph's bounding box."""
    width, height = mask.width, mask.height
    if width < 4 or height < 4:
        return None

    pixels = mask.load()
    visited = [[False] * width for _ in range(height)]
    stack = []

    for x in range(width):
        for y in (0, height - 1):
            if pixels[x, y] < 128:
                stack.append((x, y))
    for y in range(height):
        for x in (0, width - 1):
            if pixels[x, y] < 128:
                stack.append((x, y))

    while stack:
        x, y = stack.pop()
        if x < 0 or x >= width or y < 0 or y >= height or visited[y][x]:
            continue
        if pixels[x, y] >= 128:
            continue
        visited[y][x] = True
        stack.extend([(x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)])

    enclosed = sum(
        1
        for y in range(height)
        for x in range(width)
        if pixels[x, y] < 128 and not visited[y][x]
    )
    return round(enclosed / (width * height), 4)


def compute_measurements(
    font_path: Path, *, collection_index: int | None = None, cache_dir: Path
) -> dict[str, Any]:
    """Runs every implemented Layer 3 measurement for one font. Returns a
    flat dict suitable for json.dumps() straight into
    fonts.computed_measurements.

    Known limitation, found via testing against a real Greek-only font
    (GFS Baskerville - GFS is the Greek Font Society): the raster
    measurements below probe Latin letterforms ('O', and a lowercase
    sample) to stay simple. A font with no Latin coverage at all
    correctly returns None for those fields rather than crashing or
    guessing - but it means non-Latin fonts get a thinner Layer 3 profile
    today. The natural fix is choosing a script-appropriate round
    letterform (Cyrillic О, Greek Ο are visually equivalent probes;
    Arabic/CJK would need a genuinely different approach given how
    contextual/cursive those scripts are) - not implemented yet, flagged
    here rather than silently shipped as if Latin were universal.
    """
    try:
        ttfont = TTFont(str(font_path), fontNumber=collection_index or 0, lazy=True)
    except Exception as exc:
        raise MeasurementError(f"Could not open {font_path.name}: {exc}") from exc

    try:
        result: dict[str, Any] = {}
        result.update(_measure_vertical_metrics(ttfont))
        result["averageAdvanceWidth"] = _measure_average_advance_width(ttfont)
        result["unitsPerEm"] = getattr(ttfont.get("head"), "unitsPerEm", None)
        result["isSerif"] = _detect_serif_via_panose(ttfont)
        is_monospace = _is_monospace(ttfont)
    finally:
        ttfont.close()

    try:
        loadable = get_loadable_path(font_path, collection_index, cache_dir)
        # See preview.py's generate_preview_png for why this can't just be
        # collection_index - get_loadable_path may have handed back a
        # freshly extracted *single-font* file instead of font_path itself
        # (any .woff2, or a .ttc member), which only has one font at index
        # 0 regardless of which member collection_index named originally.
        # Confirmed to fail outright for every collection_index >= 1 before
        # this fix, not only collection_index == 0.
        index = 0 if loadable != font_path else (collection_index or 0)
        face = ImageFont.truetype(str(loadable), RENDER_SIZE, index=index)
    except Exception as exc:
        raise MeasurementError(f"Could not render {font_path.name} for analysis: {exc}") from exc

    # Raster measurements run outside the try above on purpose, but the
    # rasterization itself needs the same per-font-error boundary: FreeType
    # raises OSError for a font whose glyph programs misbehave (real-world
    # example: "execution context too long", found against a font in a
    # user's 83k-font library). If that escaped as a raw OSError, a single
    # pathological font would kill the whole measurement job; as
    # MeasurementError the job skips the font and keeps going.
    try:
        sample_mask = _render_glyph_mask(face, "mnorsuvwxz")  # x-height-representative lowercase sample
        o_mask = _render_glyph_mask(face, "O")
    except Exception as exc:
        raise MeasurementError(f"Could not analyze {font_path.name}: {exc}") from exc

    result["blackPercentage"] = _black_percentage(sample_mask) if sample_mask else None
    result["whiteSpaceRatio"] = (
        round(1 - result["blackPercentage"], 4) if result["blackPercentage"] is not None else None
    )
    result["roundness"] = _roundness(o_mask) if o_mask else None
    result["strokeContrast"] = _stroke_contrast(o_mask) if o_mask else None
    result["counterSize"] = _counter_size(o_mask) if o_mask else None

    if result["isSerif"] is None and not is_monospace:
        try:
            i_mask = _render_glyph_mask(face, "I")
        except Exception:
            i_mask = None
        if i_mask:
            result["isSerif"] = _detect_serif_via_raster(i_mask)

    return result
