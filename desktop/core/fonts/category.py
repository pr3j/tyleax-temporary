"""
Tyleax Core - Font Category Classification

Assigns a font FAMILY to one of seven organizer categories (the folder
names are in CATEGORY_FOLDER_NAMES):

    sans         - Sans Serif
    serif        - Serif (slab serifs included)
    monospaced   - Monospace
    script       - formal / calligraphic scripts (brush, blackletter, Nastaliq…)
    handwritten  - Handwriting (casual: chalk, marker, pencil…)
    display      - decorative, poster, pixel, stencil…
    symbols      - icon, emoji and dingbat fonts (no script dominates)

Detection order, most reliable first. A later step only runs when the
earlier ones can't decide:

  1. symbol fonts   - primary script "other", PANOSE symbol, or a name like
                      "Font Awesome" / "Wingdings" / "Emoji";
  2. name keywords  - foundries put "Mono", "Script", "Display" in the name;
                      camelCase is split first ("IPAGothic" -> "IPA Gothic");
  3. font tables    - post.isFixedPitch, PANOSE, OS/2 sFamilyClass (its
                      CLASS is the HIGH byte; the low byte is the subclass);
  4. glyph shape    - for Latin/Cyrillic/Greek fonts the tables don't
                      classify (Roboto, Open Sans, Poppins… ship PANOSE
                      zeroed out): render "H" and compare the ink width of
                      its stems with the width at its feet. A sans stays at
                      1.00x; a serif's feet flare to 2.6-3.1x (measured on
                      real fonts, zero misses);
  5. fallback       - "sans" (most modern non-Latin text faces are), and
                      never "serif": the old catch-all of "serif" put
                      Roboto, Poppins, Carlito, FreeSans and Helvetica
                      clones in the Serif folder.

All of this is heuristic and the organizer only ever *proposes* a folder
that the person reviews before anything moves.
"""

from __future__ import annotations

import re
from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

CATEGORIES = ["sans", "serif", "monospaced", "script", "handwritten", "display", "symbols"]

CATEGORY_FOLDER_NAMES = {
    "sans": "Sans Serif",
    "serif": "Serif",
    "monospaced": "Monospace",
    "script": "Script",
    "handwritten": "Handwriting",
    "display": "Display",
    "symbols": "Symbols",
}

# Bump when the rules change: stored per-family results from an older rule
# set are recomputed instead of trusted.
CATEGORY_RULES_VERSION = 2

_SYMBOL_KEYWORDS = re.compile(
    r"\b(icons?|symbols?|emoji|dingbats?|wingdings?|webdings?|awesome|pictograms?|glyphicons?)\b",
    re.IGNORECASE,
)
_SANS_KEYWORDS = re.compile(
    r"\b(sans|sansserif|sans serif|grotesk|grotesque|gothic|neo sans|universal|futura|helvetica|arial|"
    r"hei|kaku|maru gothic)\b",
    re.IGNORECASE,
)
_SERIF_KEYWORDS = re.compile(
    r"\b(serif|slab|roman|oldstyle|transitional|modern|clarendon|georgia|times|garamond|bodoni|"
    r"caslon|baskerville|didot|palatino|rockwell|bookman|century|stone serif|"
    r"mincho|ming|song|batang|myeongjo|naskh)\b",
    re.IGNORECASE,
)
_MONO_KEYWORDS = re.compile(
    r"\b(mono|monospace|console|code|typewriter|terminal|courier|nerd font|gofont|fira code|jetbrains)\b",
    re.IGNORECASE,
)
_SCRIPT_KEYWORDS = re.compile(
    r"\b(script|scriptina|cursive|calligraphy|calligra|brush|blackletter|fraktur|gothicscript|"
    r"boldscript|signature|flourish|swash|letterpress|engraver|roundhand|"
    r"nastaliq|nastaleeq|ruqaa|diwani|thuluth)\w*",
    re.IGNORECASE,
)
_HANDWRITTEN_KEYWORDS = re.compile(
    r"\b(hand|handwritten|handwriting|casual|rough|pencil|marker|felt|chalk|sketch|comic|"
    r"graffiti|doodle|note|journal|hand drawn|handdrawn)\b",
    re.IGNORECASE,
)
_DISPLAY_KEYWORDS = re.compile(
    r"\b(display|poster|headline|titling|fat|stencil|pixel|outline|bubble|grunge|decorative|"
    r"ornament|ornaments|ornamental|halloween|festival|circus|western|movie|cinema|retro|"
    r"vintage|comic|toon|bounce|jazz|party|fun|kids|wild)\b",
    re.IGNORECASE,
)

# OS/2 sFamilyClass - the HIGH byte is the class ID (the low byte is the
# subclass). The classes of the OpenType spec: 1 oldstyle serifs,
# 2 transitional, 3 modern, 4 clarendon, 5 slab, 7 freeform serifs,
# 8 sans serif, 9 ornamentals, 10 scripts, 12 symbolic. (The old code read
# the LOW byte, so e.g. Helvetica clones - class 8, subclass 5 - came out
# as "serif".)
_FAMILY_CLASS_SERIF = {1, 2, 3, 4, 5, 7}
_FAMILY_CLASS_SANS = {8}
_FAMILY_CLASS_DISPLAY = {9}
_FAMILY_CLASS_SCRIPT = {10}
_FAMILY_CLASS_SYMBOLS = {12}

# PANOSE bSerifStyle (Latin text): 2-10 are serif styles (cove, square,
# thin, oval, exaggerated, triangle…); 11-15 are sans (normal, obtuse,
# perpendicular, FLARED, ROUNDED). 14 and 15 used to be counted as serif,
# which sent Carlito (rounded) to the Serif folder.
_PANOSE_SERIF_STYLES = set(range(2, 11))
_PANOSE_SANS_STYLES = set(range(11, 16))

# Scripts whose letterforms the "H" probe says nothing about.
_NON_LATIN_SCRIPTS = {"persian", "arabic", "hebrew", "devanagari", "thai", "cjk"}

_SERIF_FLARE_THRESHOLD = 1.35  # sans: 1.00x, serif: 2.6-3.1x on every real font tested
_PROBE_SIZE = 260


def _name_text(family: str, style: str) -> str:
    """Family + style with camelCase split into words, so "IPAGothic" and
    "TeXGyreHeros" can be matched by whole-word keywords."""
    text = f"{family} {style}"
    text = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", text)
    text = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", " ", text)
    return text


def _classify_from_name(family: str, style: str) -> str | None:
    """Keyword pass over family + style names. Returns a category or None
    if no keyword matched - keyword matches win over table classification
    because names are the most deliberate signal."""
    text = _name_text(family, style)
    if _SYMBOL_KEYWORDS.search(text):
        return "symbols"
    if _MONO_KEYWORDS.search(text):
        return "monospaced"
    if _HANDWRITTEN_KEYWORDS.search(text):
        return "handwritten"
    if _SCRIPT_KEYWORDS.search(text):
        return "script"
    if _DISPLAY_KEYWORDS.search(text):
        return "display"
    if _SANS_KEYWORDS.search(text):
        return "sans"
    if _SERIF_KEYWORDS.search(text):
        return "serif"
    return None


def _classify_from_tables(file_path: Path, collection_index: int | None = None) -> str | None:
    """Uses PANOSE, OS/2 sFamilyClass and post.isFixedPitch. Returns None
    when the font can't be read or its tables don't say."""
    try:
        font = TTFont(str(file_path), lazy=True, fontNumber=collection_index or 0)
    except Exception:  # noqa: BLE001 - unreadable: let the later steps decide
        return None

    try:
        is_mono = False
        try:
            post = font.get("post")
            is_mono = bool(post and post.isFixedPitch)
        except Exception:  # noqa: BLE001
            pass

        family_class = 0
        panose_family_type = 0
        panose_serif_style = 0
        try:
            os2 = font.get("OS/2")
            if os2 is not None:
                family_class = (os2.sFamilyClass >> 8) & 0xFF
                try:
                    panose_family_type = os2.panose.bFamilyType
                    panose_serif_style = os2.panose.bSerifStyle
                except Exception:  # noqa: BLE001
                    pass
        except Exception:  # noqa: BLE001
            pass

        if panose_family_type == 5 or family_class in _FAMILY_CLASS_SYMBOLS:
            return "symbols"
        if is_mono:
            return "monospaced"
        if panose_family_type == 3:
            return "handwritten"
        if panose_family_type == 4:
            return "display"
        if family_class in _FAMILY_CLASS_SCRIPT:
            return "script"
        if family_class in _FAMILY_CLASS_DISPLAY:
            return "display"
        if family_class in _FAMILY_CLASS_SANS:
            return "sans"
        if family_class in _FAMILY_CLASS_SERIF:
            return "serif"
        if panose_serif_style in _PANOSE_SERIF_STYLES:
            return "serif"
        if panose_serif_style in _PANOSE_SANS_STYLES:
            return "sans"
        return None
    finally:
        try:
            font.close()
        except Exception:  # noqa: BLE001
            pass


# The same capital letter H in three scripts, so Greek-only and Cyrillic-only
# fonts can be probed too (GFS Porson, a Greek serif, has no Latin "H").
_PROBE_CHARACTERS = ("H", "\u0397", "\u041d")


def _probe_character(file_path: Path, collection_index: int | None) -> str | None:
    """The first of H / Greek Eta / Cyrillic En that the font actually has."""
    try:
        font = TTFont(str(file_path), lazy=True, fontNumber=collection_index or 0)
        try:
            cmap = font.getBestCmap() or {}
        finally:
            font.close()
    except Exception:  # noqa: BLE001
        return None
    return next((ch for ch in _PROBE_CHARACTERS if ord(ch) in cmap), None)


def _probe_serif(file_path: Path, collection_index: int | None = None) -> bool | None:
    """Looks at the glyph "H": the ink width of its two stems (measured
    above the crossbar) against the widest row in the bottom and top bands,
    where a serif's feet flare out. None when the font has no usable "H"."""
    try:
        glyph_char = _probe_character(file_path, collection_index)
        if glyph_char is None:
            return None  # no H in any of its scripts: rendering would only draw a blank ".notdef" box
        face = ImageFont.truetype(str(file_path), _PROBE_SIZE, index=collection_index or 0)
        canvas = Image.new("L", (_PROBE_SIZE * 2, _PROBE_SIZE * 2), 0)
        ImageDraw.Draw(canvas).text((_PROBE_SIZE // 2, _PROBE_SIZE // 4), glyph_char, font=face, fill=255)
        box = canvas.getbbox()
        if not box:
            return None
        glyph = canvas.crop(box)
        width, height = glyph.size
        if width < 8 or height < 16:
            return None
        pixels = glyph.load()

        def ink(row: int) -> int:
            return sum(1 for x in range(width) if pixels[x, row] >= 128)

        stems = ink(int(height * 0.25))
        if stems <= 0:
            return None
        band = max(2, height // 10)
        feet = max(max(ink(r) for r in range(height - band, height)), max(ink(r) for r in range(band)))
        return feet / stems >= _SERIF_FLARE_THRESHOLD
    except Exception:  # noqa: BLE001 - a font PIL/FreeType can't open has no verdict
        return None


def classify_family(
    family_name: str,
    style_name: str | None,
    file_path: str | Path,
    primary_script: str | None = None,
    collection_index: int | None = None,
) -> str:
    """Returns one of CATEGORIES for a family, judged from one of its fonts
    (see `representative`). `primary_script` is the font's dominant script
    when known (metadata.dominant_script_from_codepoints)."""
    path = Path(file_path)
    if primary_script == "other":
        return "symbols"

    name_result = _classify_from_name(family_name or "", style_name or "")
    if name_result:
        return name_result

    table_result = _classify_from_tables(path, collection_index)
    if table_result:
        return table_result

    if primary_script not in _NON_LATIN_SCRIPTS:
        serif = _probe_serif(path, collection_index)
        if serif is not None:
            return "serif" if serif else "sans"

    return "sans"


def representative(members: list) -> object:
    """The font that stands for its family when classifying: the upright
    Regular (weight closest to 400, not italic), so a family is judged by
    its text face and not by an odd Black Italic."""

    def key(m) -> tuple:
        style = (m["style_name"] or "").lower()
        return (
            "italic" in style or "oblique" in style,
            abs((m["weight"] or 400) - 400),
            m["file_name"] or "",
        )

    return min(members, key=key)
