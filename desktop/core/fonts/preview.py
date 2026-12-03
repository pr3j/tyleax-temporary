"""
Tyleax Core - Preview Generation

Renders a specimen image for a font using Pillow, which can load TTF/OTF
directly via ImageFont.truetype - no separate FreeType binding needed.
Generated once and cached to disk (data/cache/previews/), then returned
as a base64 PNG data URI so the frontend can drop it straight into an
<img src="..."> with no Tauri-side asset-protocol configuration required.

WOFF2 is the one format Pillow can't load directly (it's a compressed
wrapper around TTF/OTF outlines) - those get decompressed to a temp TTF
via fontTools first, matching the same "one module owns fontTools"
principle metadata.py established.
"""

from __future__ import annotations

import base64
import io
from pathlib import Path

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

DEFAULT_TEXT = "Aa Bb Gg"
DEFAULT_SIZE = 64
CANVAS_PADDING = 20


class PreviewError(Exception):
    pass


def get_loadable_path(source: Path, collection_index: int | None, tmp_dir: Path) -> Path:
    """Pillow's ImageFont.truetype can't read .woff2 or select a specific
    font within a .ttc directly - for those, decompress/extract to a
    plain .ttf in the cache dir first and load that instead. Shared with
    core/search/measurements.py, which renders glyphs the same way this
    module does for previews."""
    if source.suffix.lower() == ".woff2":
        target = tmp_dir / f"{source.stem}_{source.stat().st_mtime_ns}.ttf"
        if not target.exists():
            font = TTFont(str(source))
            font.flavor = None
            font.save(str(target))
        return target

    if source.suffix.lower() == ".ttc" and collection_index is not None:
        target = tmp_dir / f"{source.stem}_{collection_index}_{source.stat().st_mtime_ns}.ttf"
        if not target.exists():
            font = TTFont(str(source), fontNumber=collection_index)
            font.save(str(target))
        return target

    return source


def generate_preview_png(
    font_path: Path,
    *,
    collection_index: int | None = None,
    text: str = DEFAULT_TEXT,
    font_size: int = DEFAULT_SIZE,
    cache_dir: Path,
) -> bytes:
    """Returns raw PNG bytes for a text specimen rendered in the given font."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    try:
        loadable = get_loadable_path(font_path, collection_index, cache_dir)
        # get_loadable_path either hands back font_path itself (an
        # ordinary, non-collection font - Pillow needs the real
        # collection_index, or 0 if there isn't one) or a freshly
        # extracted/decompressed *single-font* file it just wrote (any
        # .woff2, or a .ttc member) - which only ever has one font at
        # index 0 internally, regardless of which member collection_index
        # named in the original .ttc. Passing collection_index through
        # unchanged in the extracted case was asking Pillow for "member N"
        # of a file that only has one member: confirmed to fail outright
        # (OSError: invalid argument) for every collection_index >= 1,
        # not only the collection_index == 0 case get_loadable_path
        # itself used to mishandle as a separate, now-fixed bug.
        index = 0 if loadable != font_path else (collection_index or 0)
        face = ImageFont.truetype(str(loadable), font_size, index=index)
    except Exception as exc:
        raise PreviewError(f"Could not render {font_path.name}: {exc}") from exc

    try:
        dummy = Image.new("RGBA", (1, 1))
        bbox = ImageDraw.Draw(dummy).textbbox((0, 0), text, font=face)
        width = (bbox[2] - bbox[0]) + CANVAS_PADDING * 2
        height = (bbox[3] - bbox[1]) + CANVAS_PADDING * 2

        image = Image.new("RGBA", (max(width, 1), max(height, 1)), (0, 0, 0, 0))
        draw = ImageDraw.Draw(image)
        draw.text((CANVAS_PADDING - bbox[0], CANVAS_PADDING - bbox[1]), text, font=face, fill=(232, 230, 227, 255))
    except OSError as exc:
        raise PreviewError(f"Could not render {font_path.name}: {exc}") from exc

    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def generate_preview_data_uri(
    font_path: Path,
    *,
    collection_index: int | None = None,
    text: str = DEFAULT_TEXT,
    font_size: int = DEFAULT_SIZE,
    cache_dir: Path,
) -> str:
    png_bytes = generate_preview_png(
        font_path,
        collection_index=collection_index,
        text=text,
        font_size=font_size,
        cache_dir=cache_dir,
    )
    encoded = base64.b64encode(png_bytes).decode("ascii")
    return f"data:image/png;base64,{encoded}"
