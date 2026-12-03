"""
Tyleax Core - Format Conversion

Part 8: "The original files are preserved unless the user explicitly
chooses replacement." Conversion always writes to a new file; it never
touches the source. If the caller wants to replace the original, that's
a separate, explicit step using transactions.py's safe move - this
module's job is strictly "produce a correct new file in the target
format," nothing more.

The Organizer's full-scale organization uses this to make sure every
font family has every format it can produce (woff2 / woff / otf / ttf)
without ever overwriting one that already exists.
"""

from __future__ import annotations

from pathlib import Path

from fontTools.ttLib import TTFont

SUPPORTED_FORMATS = {"ttf", "otf", "woff", "woff2"}


class ConversionError(Exception):
    pass


def convert(source: Path, target_format: str, output_path: Path) -> Path:
    """Converts source to target_format, writing the result to
    output_path. Raises ConversionError for anything fontTools can't do
    (e.g. woff2 -> ttf round trips are fine; format combinations
    fontTools itself doesn't support raise here rather than producing a
    corrupt file)."""
    if target_format not in SUPPORTED_FORMATS:
        raise ConversionError(f"Unsupported target format: {target_format}")
    if output_path.exists():
        raise ConversionError(f"Output already exists, refusing to overwrite: {output_path}")

    try:
        font = TTFont(str(source))
    except Exception as exc:
        raise ConversionError(f"Could not read {source.name}: {exc}") from exc

    try:
        # "ttf" and "otf" are only genuinely different when the outlines
        # themselves are - glyf (quadratic, TrueType) vs CFF (cubic,
        # PostScript) - and converting between those outline kinds isn't
        # something a flavor flag can do; it needs real curve
        # refitting, which fontTools doesn't do in one call. Setting
        # flavor=None and saving glyf outlines under a ".otf" name would
        # produce a file that's byte-for-byte still TrueType (sfntVersion
        # \\x00\\x01\\x00\\x00, a `glyf` table, no `CFF `) wearing the
        # wrong label - confirmed by actually converting and inspecting
        # the result, not assumed. This module's own docstring already
        # says unsupported combinations should raise rather than
        # silently produce something wrong; this combination just wasn't
        # being recognized as one before.
        is_cff = "CFF " in font
        if target_format == "otf" and not is_cff:
            raise ConversionError(
                f"{source.name} has TrueType (glyf) outlines - converting those to "
                "genuine PostScript (CFF) outlines needs real outline refitting that "
                "isn't supported here, not just a container change."
            )
        if target_format == "ttf" and is_cff:
            raise ConversionError(
                f"{source.name} has PostScript (CFF) outlines - converting those to "
                "genuine TrueType (glyf) outlines needs real outline refitting that "
                "isn't supported here, not just a container change."
            )

        if target_format == "woff2":
            font.flavor = "woff2"
        elif target_format == "woff":
            font.flavor = "woff"
        else:
            font.flavor = None  # plain sfnt - ttf or otf, already confirmed to match the source's real outline kind

        output_path.parent.mkdir(parents=True, exist_ok=True)
        font.save(str(output_path))
    except ConversionError:
        raise
    except Exception as exc:
        raise ConversionError(f"Conversion failed: {exc}") from exc
    finally:
        font.close()

    return output_path
