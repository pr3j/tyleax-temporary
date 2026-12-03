"""
Font category classification (core/fonts/category.py).

The old classifier put whole families in the wrong folder:
  * it read OS/2 sFamilyClass's LOW byte (the subclass) instead of the class,
    so a Helvetica-style sans (class 8, subclass 5) came out as "serif";
  * it counted PANOSE "flared" and "rounded" sans styles (14, 15) as serif,
    which sent Carlito to the Serif folder;
  * "serif" was the catch-all for anything it couldn't decide, so Roboto,
    Poppins, Open Sans and FreeSans - whose tables say nothing - all landed
    in Serif; Noto Color Emoji was filed as Monospace.

Each test below isolates ONE rule by editing the tables of a real Liberation
font, so the expected category cannot come from a lucky family name.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from fontTools.ttLib import TTFont

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.fonts import category as cat

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
needs_fonts = pytest.mark.skipif(
    not (LIBERATION / "LiberationSans-Regular.ttf").exists(), reason="Liberation fonts not available"
)


def _font(tmp_path, source: str, *, family_class=None, serif_style=None, family_type=None, fixed_pitch=None) -> Path:
    """A copy of a Liberation font whose classification tables are overwritten."""
    font = TTFont(str(LIBERATION / source))
    os2 = font["OS/2"]
    os2.sFamilyClass = 0 if family_class is None else family_class
    os2.panose.bFamilyType = 0 if family_type is None else family_type
    os2.panose.bSerifStyle = 0 if serif_style is None else serif_style
    font["post"].isFixedPitch = 1 if fixed_pitch else 0
    out = tmp_path / f"{abs(hash((source, family_class, serif_style, family_type, fixed_pitch)))}.ttf"
    font.save(str(out))
    return out


def classify(path: Path, name: str = "Zork", style: str = "Regular", script: str = "latin") -> str:
    return cat.classify_family(name, style, path, script)


# -- Font tables --------------------------------------------------------------------------------


@needs_fonts
@pytest.mark.parametrize("family_class,expected", [
    (0x0805, "sans"),     # class 8 (sans), subclass 5 - the old code read "5" and said serif
    (0x080C, "sans"),
    (0x0102, "serif"),    # oldstyle serif
    (0x0502, "serif"),    # slab serif
    (0x0A01, "script"),
    (0x0901, "display"),  # ornamentals
    (0x0C00, "symbols"),
])
def test_the_class_is_the_high_byte_of_sFamilyClass(tmp_path, family_class, expected):
    # Serif's shapes would say "serif" if the tables did not decide first.
    path = _font(tmp_path, "LiberationSerif-Regular.ttf", family_class=family_class)
    assert classify(path) == expected


@needs_fonts
@pytest.mark.parametrize("style,expected", [
    (2, "serif"), (6, "serif"), (10, "serif"),
    (11, "sans"), (13, "sans"),
    (14, "sans"),   # flared  - used to count as serif
    (15, "sans"),   # rounded - Carlito; used to count as serif
])
def test_panose_serif_styles_2_to_10_are_serif_and_11_to_15_are_sans(tmp_path, style, expected):
    path = _font(tmp_path, "LiberationSerif-Regular.ttf", serif_style=style)
    assert classify(path) == expected


@needs_fonts
def test_panose_family_types_for_hand_decorative_and_symbol_fonts(tmp_path):
    assert classify(_font(tmp_path, "LiberationSerif-Regular.ttf", family_type=3)) == "handwritten"
    assert classify(_font(tmp_path, "LiberationSerif-Regular.ttf", family_type=4)) == "display"
    assert classify(_font(tmp_path, "LiberationSerif-Regular.ttf", family_type=5)) == "symbols"


@needs_fonts
def test_a_fixed_pitch_font_is_monospace(tmp_path):
    assert classify(_font(tmp_path, "LiberationMono-Regular.ttf", fixed_pitch=True)) == "monospaced"


# -- Glyph shape: for fonts whose tables say nothing (Roboto, Open Sans, Poppins…) ------------------


@needs_fonts
def test_with_no_table_data_the_shape_of_the_letter_decides(tmp_path):
    blank_sans = _font(tmp_path, "LiberationSans-Regular.ttf")
    blank_serif = _font(tmp_path, "LiberationSerif-Regular.ttf")
    assert classify(blank_sans) == "sans"
    assert classify(blank_serif) == "serif"  # the old catch-all said serif for BOTH


@needs_fonts
def test_the_serif_probe_separates_the_two_clearly():
    sans = cat._probe_serif(LIBERATION / "LiberationSans-Regular.ttf")
    serif = cat._probe_serif(LIBERATION / "LiberationSerif-Regular.ttf")
    assert sans is False and serif is True


def _installed(family: str) -> str | None:
    try:
        out = subprocess.run(["fc-list", f":family={family}", "file"], capture_output=True, text=True).stdout.splitlines()
    except (FileNotFoundError, OSError):
        # No fontconfig on this OS (Windows): treat the font as not installed so the test skips.
        return None
    return out[0].split(":")[0] if out else None


@pytest.mark.skipif(_installed("GFS Porson") is None, reason="GFS Porson not installed")
def test_a_greek_only_serif_is_probed_with_its_own_capital_eta():
    path = Path(_installed("GFS Porson"))  # has no Latin "H" at all
    assert cat._probe_character(path, None) == "\u0397"
    assert cat._probe_serif(path) is True


@needs_fonts
def test_a_font_with_no_h_in_any_script_gets_no_verdict_instead_of_a_blank_box(tmp_path):
    font = TTFont(str(LIBERATION / "LiberationSans-Regular.ttf"))
    for table in font["cmap"].tables:
        for char in ("H", "\u0397", "\u041d"):
            table.cmap.pop(ord(char), None)
    stripped = tmp_path / "noh.ttf"
    font.save(str(stripped))
    assert cat._probe_serif(stripped) is None


@needs_fonts
def test_non_latin_text_faces_fall_back_to_sans_not_serif(tmp_path):
    path = _font(tmp_path, "LiberationSerif-Regular.ttf")  # shapes would say serif, but the script is Persian
    assert classify(path, script="persian") == "sans"
    assert classify(path, script="hebrew") == "sans"


@needs_fonts
def test_a_missing_or_unreadable_file_falls_back_to_sans():
    assert classify(Path("/definitely/not/here.ttf")) == "sans"


# -- Names and scripts ----------------------------------------------------------------------------------


@pytest.mark.parametrize("family,style,expected", [
    ("DejaVu Sans Mono", "Book", "monospaced"),
    ("Source Code Pro", "Regular", "monospaced"),
    ("Pacifico Script", "Regular", "script"),
    ("Shabnam Nastaliq", "Regular", "script"),
    ("Patrick Hand", "Regular", "handwritten"),
    ("Bebas Display", "Regular", "display"),
    ("IPAGothic", "Regular", "sans"),            # camelCase is split: "IPA Gothic"
    ("Noto Sans CJK JP", "Regular", "sans"),
    ("Noto Serif CJK JP", "Regular", "serif"),
    ("AR PL UMing", "Regular", "serif"),
    ("Font Awesome 6 Free", "Solid", "symbols"),
    ("Wingdings", "Regular", "symbols"),
    ("Noto Color Emoji", "Regular", "symbols"),
])
def test_names_decide_when_they_say_something(family, style, expected, tmp_path):
    # An unreadable path: only the NAME can decide.
    assert cat.classify_family(family, style, tmp_path / "missing.ttf", "latin") == expected


@needs_fonts
def test_a_symbol_font_is_never_monospace_even_though_its_glyphs_are_all_one_width(tmp_path):
    emoji_like = _font(tmp_path, "LiberationMono-Regular.ttf", fixed_pitch=True)
    assert cat.classify_family("Zork", "Regular", emoji_like, "other") == "symbols"


# -- Representative member --------------------------------------------------------------------------------


def test_a_family_is_judged_by_its_regular_not_its_black_italic():
    members = [
        {"style_name": "Black Italic", "weight": 900, "file_name": "a.ttf"},
        {"style_name": "Bold", "weight": 700, "file_name": "b.ttf"},
        {"style_name": "Regular", "weight": 400, "file_name": "c.ttf"},
        {"style_name": "Italic", "weight": 400, "file_name": "d.ttf"},
    ]
    assert cat.representative(members)["file_name"] == "c.ttf"
    assert cat.representative(members[:2])["file_name"] == "b.ttf"  # nearest to 400 among upright
    assert cat.representative([members[0]])["file_name"] == "a.ttf"
