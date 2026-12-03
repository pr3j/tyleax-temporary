"""
Tyleax Core - Organizer

The full-scale organizer. Every rule is a dry-run plan first, an apply
second: `plan_full()` never touches a file, it only reports what *would*
happen; `apply_plan()` is the only function in this module that writes
to disk, and it only ever does so through transactions.py, one file at a
time, skipping (not failing) anything whose destination already exists.

Two plan shapes exist:

  - `plan_by_family()` - the original, single-rule plan
    (``<root>/<Family>/<file>``), kept for backward compatibility;
  - `plan_full()` - the full-scale structure:

        <root>/<Language>/<Category>/<Weight>/<Format>/<file>

    with optional duplicate relocation (exact hashes, and - if the user
    opts in - metadata matches), license-file renaming and moving next
    to its fonts, format conversion (ttf/otf/woff/woff2) so every family
    ends up with every format it can produce, and empty-folder cleanup.

Category detection lives in core/fonts/category.py; language comes from
the scanner's unicode_coverage (Persian/Arabic/Cyrillic/Greek/Hebrew/
Devanagari/Thai/CJK/Latin); weights snap to the nearest hundred
(100..1000).

Safety invariants:
  * nothing moves unless the user applied a plan they reviewed;
  * no destination is ever overwritten - collisions are skipped;
  * every operation is transaction-logged and Time Machine undoable;
  * duplicates are *moved aside* (to a folder the user chose), never
    deleted - reviewing them afterwards is always possible.
"""

from __future__ import annotations

import csv
import hashlib
import json
import os
import re
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from core.database.db import Database
from core.fonts import category as category_module
from core.fonts import conversion as conversion_module
from core.fonts import curation as curation_module
from core.fonts import metadata as metadata_module
from core.fonts import scanner as scanner_module
from core.fonts.transactions import TransactionError, TransactionManager

LANGUAGE_NAMES = {
    "latin": "Latin",
    "arabic": "Arabic",
    "persian": "Persian",
    "cyrillic": "Cyrillic",
    "greek": "Greek",
    "hebrew": "Hebrew",
    "devanagari": "Devanagari",
    "thai": "Thai",
    "cjk": "CJK",
}

# Which script label wins when a font covers several - first match wins.
LANGUAGE_PRIORITY = [
    "persian", "arabic", "hebrew", "devanagari", "thai",
    "cyrillic", "greek", "cjk", "latin",
]

# A file only counts as a font license when its WHOLE name is license-shaped:
# it starts with a license keyword and everything after that is a known
# filler word or a version number. ("OFL.txt", "LICENSE", "OFL-1.1.txt",
# "SIL Open Font License v1.1.pdf", "Apache-2.0".) Matching on a bare name
# prefix - as this used to - hijacked unrelated files: "Apache Pro -
# notes.txt" or "Mitchell client specimen.pdf" were treated as licenses,
# moved, renamed to "<font> license.txt" and copied beside other fonts.
# When in doubt a file is left alone: a missed license costs nothing, a
# misfiled personal document does.
LICENSE_KEYWORDS = {
    "license", "licence", "licensing", "ofl", "copying", "copyleft", "unlicense",
    "gpl", "lgpl", "apache", "mit", "bsd", "sil",
}
LICENSE_FILLER_WORDS = {
    "license", "licence", "licensing", "ofl", "copying", "copyleft", "unlicense",
    "gpl", "lgpl", "apache", "mit", "bsd", "sil", "open", "font", "fonts", "software",
    "agreement", "terms", "version", "v", "txt", "text", "and", "of", "the", "for",
}
LICENSE_FILE_EXTENSIONS = {"", ".txt", ".md", ".markdown", ".rst", ".html", ".htm", ".pdf", ".rtf"}
_VERSION_TOKEN = re.compile(r"^v?\d+(?:\.\d+)*$")

WEIGHT_STEPS = list(range(100, 1001, 100))

# Every extension the organizer itself treats as a font (mirrors the
# formats _format_folder() recognizes) - used to keep real font files
# whose names happen to start with a license-ish word (e.g. the Google
# Font family "Mitr" starts with "mit") from being misread as a license
# file to rename/relocate.
FONT_FILE_EXTENSIONS = {".ttf", ".otf", ".woff", ".woff2", ".ttc"}


def analyze_library(db: Database, library_id: str) -> dict[str, Any]:
    """Part 8's "Library Analysis" report - read-only."""
    family_count = db.query_one(
        "SELECT COUNT(*) AS n FROM families WHERE library_id = ?", (library_id,)
    )["n"]
    file_count = db.query_one(
        "SELECT COUNT(*) AS n FROM fonts WHERE library_id = ?", (library_id,)
    )["n"]
    variable_count = db.query_one(
        "SELECT COUNT(*) AS n FROM fonts WHERE library_id = ? AND is_variable = 1", (library_id,)
    )["n"]

    largest_families = db.query(
        """SELECT f.name, COUNT(fo.id) as n FROM families f
           JOIN fonts fo ON fo.family_id = f.id
           WHERE f.library_id = ?
           GROUP BY f.id ORDER BY n DESC LIMIT 5""",
        (library_id,),
    )

    missing_metadata = db.query_one(
        """SELECT COUNT(*) AS n FROM fonts
           WHERE library_id = ? AND (designer IS NULL OR foundry IS NULL OR license IS NULL)""",
        (library_id,),
    )["n"]

    return {
        "libraryId": library_id,
        "totalFamilies": family_count,
        "totalFiles": file_count,
        "variableFonts": variable_count,
        "staticFonts": file_count - variable_count,
        "fontsWithIncompleteMetadata": missing_metadata,
        "largestFamilies": [{"name": r["name"], "fileCount": r["n"]} for r in largest_families],
        "averageFamilySize": round(file_count / family_count, 1) if family_count else 0,
    }


_ILLEGAL_PATH_CHARS = re.compile(r'[<>:"/\\|?*\x00-\x1f]')
_RESERVED_NAMES = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


def _safe_segment(name: str, max_length: int = 80) -> str:
    """Turns a family/style name into one path segment that is legal on
    Windows, macOS and Linux (Part 8's "Naming Rules: Illegal Characters")
    while staying readable: only the characters those systems forbid are
    replaced, so "Mr. Dafoe", "Source Sans 3" and Persian names survive
    (this used to turn every "." "&" "'" "(" into "_"). No trailing dots or
    spaces (Windows), no reserved device names (CON, NUL, COM1…), and a
    length cap so deep structures stay under Windows' path limit."""
    text = unicodedata.normalize("NFC", name or "")
    text = _ILLEGAL_PATH_CHARS.sub("-", text)
    text = " ".join(text.split()).strip(" .-")
    if len(text) > max_length:
        text = text[:max_length].rstrip(" .-")
    if not text:
        return "Unnamed"
    if text.split(".")[0].lower() in _RESERVED_NAMES:
        text = f"{text}_"
    return text


def plan_by_family(db: Database, library_id: str) -> dict[str, Any]:
    """Dry run only - proposes `<library root>/<Family Name>/<file>` for
    every font, but never writes anything. The frontend shows this,
    the user reviews it, and only an explicit apply_plan() call acts on
    it."""
    library = db.query_one("SELECT * FROM libraries WHERE id = ?", (library_id,))
    if library is None:
        raise ValueError(f"Library not found: {library_id}")

    root = Path(library["root_path"])
    fonts = db.query(
        """SELECT fo.id, fo.file_path, fo.file_name, f.name as family_name
           FROM fonts fo JOIN families f ON fo.family_id = f.id
           WHERE fo.library_id = ?""",
        (library_id,),
    )

    moves = []
    for font in fonts:
        current = Path(font["file_path"])
        proposed = root / _safe_segment(font["family_name"]) / font["file_name"]
        if current != proposed:
            moves.append(
                {
                    "fontId": font["id"],
                    "from": str(current),
                    "to": str(proposed),
                    "alreadyOrganized": False,
                }
            )

    return {"libraryId": library_id, "totalFonts": len(fonts), "proposedMoves": moves}


# ---------------------------------------------------------------------------
# Full-scale organization
# ---------------------------------------------------------------------------

def _font_rows(db: Database, library_id: str, family_id: str | None = None) -> list[Any]:
    """Every font of a library - or, with `family_id`, just that family's."""
    sql = """SELECT fo.id, fo.file_path, fo.file_name, fo.format, fo.weight, fo.width, fo.style_name,
                    fo.file_hash, fo.is_variable, fo.unicode_coverage, fo.activated_at,
                    fo.primary_script, fo.collection_index,
                    f.name as family_name, f.id as family_id
             FROM fonts fo JOIN families f ON fo.family_id = f.id
             WHERE fo.library_id = ?"""
    params: tuple = (library_id,)
    if family_id is not None:
        sql += " AND f.id = ?"
        params = (library_id, family_id)
    return db.query(sql, params)


def _primary_language(row) -> str:
    """The Language folder: the script the font is *for*. This used to be
    "first script in a fixed priority list that has even one probe glyph",
    which filed nearly every Latin font under Greek / Hebrew / Cyrillic /
    Persian (Arabic and Persian were checked before Latin). The stored
    `primary_script` is counted from the font's character coverage instead -
    see metadata.dominant_script_from_codepoints."""
    script = row["primary_script"]
    if script in LANGUAGE_NAMES:
        return LANGUAGE_NAMES[script]
    if script == metadata_module.OTHER_SCRIPT:
        return "Latin"  # symbol/emoji fonts: no script dominates - same default as before
    # Not computed and the file couldn't be read (missing/corrupt): fall back
    # to the old coverage-flag guess rather than failing the whole plan.
    coverage = json.loads(row["unicode_coverage"]) if row["unicode_coverage"] else {}
    for script in LANGUAGE_PRIORITY:
        if coverage.get(script):
            return LANGUAGE_NAMES[script]
    return "Latin"


def _fill_primary_scripts(db: Database, library_id: str, rows: list[Any]) -> list[Any]:
    """Fonts scanned before `primary_script` existed have NULL there. Compute
    it from the file (only the cmap is read) and store it, so an existing
    library gets correct Language folders without a rescan. Unreadable files
    stay NULL and use the coverage-flag fallback above."""
    filled = False
    for row in rows:
        if row["primary_script"] is not None:
            continue
        script = metadata_module.font_primary_script(Path(row["file_path"]), row["collection_index"])
        if script is None:
            continue
        db.execute("UPDATE fonts SET primary_script = ? WHERE id = ?", (script, row["id"]))
        filled = True
    return _font_rows(db, library_id) if filled else rows


WEIGHT_NAMES = {
    100: "Thin", 200: "ExtraLight", 300: "Light", 400: "Regular", 500: "Medium",
    600: "SemiBold", 700: "Bold", 800: "ExtraBold", 900: "Black", 1000: "ExtraBlack",
}
FORMAT_FOLDER_NAMES = {"ttf": "TTF", "otf": "OTF", "woff": "WOFF", "woff2": "WOFF2", "ttc": "TTC"}

# "auto": a category gets A-Z letter folders only once it holds more families
# than comfortably fit in one folder listing.
ALPHABET_AUTO_THRESHOLD = 40

# Where things the Organizer would otherwise discard go. NOTHING is ever deleted.
REVIEW_DUPLICATES = "Duplicates"
REVIEW_SIMILAR = "Similar files"
REVIEW_CONFLICTS = "Name conflicts"
REVIEW_UNREADABLE = "Unreadable"
REVIEW_SYSTEM = "System files"
REVIEW_OTHER = "Other files"
REVIEW_MANIFEST = "REVIEW_MANIFEST.csv"
REVIEW_README = "README.txt"

# The operating systems' own droppings. Never part of a font, safe to set
# aside (nothing is ever deleted).
SYSTEM_JUNK_NAMES = {".ds_store", "thumbs.db", "desktop.ini"}

# Files that ARE fonts in a format Tyleax cannot open at all (fontTools has
# no Embedded OpenType support): they can neither be indexed nor converted,
# so - when the unreadable option is on - they are set aside like corrupt
# files instead of being left behind to look indexable.
UNSUPPORTED_FONT_EXTENSIONS = {".eot"}


class ReviewFolderError(ValueError):
    """The review folder can't be used (inside the library, or around it)."""


def _weight_folder(weight: int | None) -> str:
    """"400 Regular", "700 Bold"… - the number keeps the folders in weight
    order in any file browser; the name makes them readable."""
    w = weight or 400
    snapped = int(max(100, min(1000, round(w / 100.0) * 100)))
    return f"{snapped} {WEIGHT_NAMES[snapped]}"


def _format_folder(fmt: str) -> str:
    key = fmt.lower() if fmt else "ttf"
    return FORMAT_FOLDER_NAMES.get(key, "TTF")


def _index_letter(family_name: str) -> str:
    """The A-Z index folder for a family: its first letter, accents removed
    ("Élan" -> "E"), "0-9" for digits, "#" for anything else."""
    for ch in unicodedata.normalize("NFKD", (family_name or "").strip()):
        if ch.isascii() and ch.isalpha():
            return ch.upper()
        if ch.isdigit():
            return "0-9"
        if ch.isalnum():
            return "#"
    return "#"


def _normalize_structure(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Defaults describe the layout meant to be browsed by hand, without
    Tyleax:  Language / Category / [A-Z] / Family / files.  Weight and
    Format folders are opt-in extras (they sit INSIDE the family folder)."""
    raw = raw or {}
    alphabet = raw.get("alphabet", "auto")
    if alphabet is True:
        alphabet = "always"
    elif alphabet is False:
        alphabet = "never"
    if alphabet not in ("auto", "always", "never"):
        alphabet = "auto"
    return {
        "language": bool(raw.get("language", True)),
        "category": bool(raw.get("category", True)),
        "alphabet": alphabet,
        "family": bool(raw.get("family", True)),
        "weight": bool(raw.get("weight", False)),
        "format": bool(raw.get("format", False)),
    }


def _is_license_file(path: Path) -> bool:
    if path.suffix.lower() not in LICENSE_FILE_EXTENSIONS:
        return False
    tokens = [t for t in re.split(r"[\s_\-]+", path.stem.lower()) if t]
    if not tokens or tokens[0] not in LICENSE_KEYWORDS:
        return False
    return all(t in LICENSE_FILLER_WORDS or _VERSION_TOKEN.match(t) for t in tokens[1:])


def _license_candidates(folder: Path) -> list[Path]:
    if not folder.is_dir():
        return []
    found: list[Path] = []
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                try:
                    if not entry.is_file():
                        continue
                except OSError:
                    continue
                path = Path(entry.path)
                if _is_license_file(path) and path.suffix.lower() not in FONT_FILE_EXTENSIONS:
                    found.append(path)
    except OSError:
        return []
    return sorted(found)


def _compute_hash(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def _exact_duplicate_groups(db: Database, rows: list[Any]) -> list[list[Any]]:
    """Groups fonts with identical file bytes (by DB hash, computing on
    demand when a row predates hashing)."""
    by_hash: dict[str, list[Any]] = {}
    for row in rows:
        key = row["file_hash"] or _compute_hash(Path(row["file_path"]))
        by_hash.setdefault(key, []).append(row)
    return [group for group in by_hash.values() if len(group) > 1]


def _metadata_duplicate_groups(db: Database, rows: list[Any]) -> list[list[Any]]:
    """Groups fonts with matching family + style + weight + width but
    different bytes - same logical font from two sources."""
    by_key: dict[str, list[Any]] = {}
    for row in rows:
        # Same style in another FORMAT (the .woff2 next to its .ttf) is not a
        # duplicate - it is the same font, converted.
        key = (
            row["family_id"], row["style_name"], row["weight"], row["width"], row["format"]
        )
        by_key.setdefault(key, []).append(row)
    groups = []
    for group in by_key.values():
        if len(group) < 2:
            continue
        hashes = {g["file_hash"] or _compute_hash(Path(g["file_path"])) for g in group}
        if len(hashes) > 1:
            groups.append(group)
    return groups


def _fill_family_categories(
    db: Database, library_id: str, rows: list[Any], report_progress=None
) -> dict[str, str]:
    """Category per family (family id -> token), judged from the family's
    regular member and CACHED in `families.category`, so re-previewing a big
    library doesn't re-analyse every family (the glyph-shape check renders a
    letter). A cached value from an older rule set is recomputed."""
    stored = {
        r["id"]: (r["category"], r["category_version"])
        for r in db.query("SELECT id, category, category_version FROM families WHERE library_id = ?", (library_id,))
    }
    members: dict[str, list[Any]] = defaultdict(list)
    for row in rows:
        members[row["family_id"]].append(row)

    result: dict[str, str] = {}
    total = len(members)
    for index, (family_id, group) in enumerate(members.items(), start=1):
        cached, version = stored.get(family_id, (None, None))
        if cached in category_module.CATEGORIES and version == category_module.CATEGORY_RULES_VERSION:
            result[family_id] = cached
        else:
            rep = category_module.representative(group)
            token = category_module.classify_family(
                rep["family_name"], rep["style_name"], rep["file_path"],
                rep["primary_script"], rep["collection_index"],
            )
            db.execute(
                "UPDATE families SET category = ?, category_version = ? WHERE id = ?",
                (token, category_module.CATEGORY_RULES_VERSION, family_id),
            )
            result[family_id] = token
        if report_progress and index % 25 == 0:
            report_progress(index, total, f"Classifying families ({index} of {total})")
    return result


def prepare_library(db: Database, library_id: str, report_progress=None) -> dict[str, Any]:
    """Does the slow, cacheable analysis a plan needs - each font's script
    and each family's category - so the plan itself is quick. Run as a job
    with progress; `plan_full` calls the same functions, so skipping this
    only makes the first preview slower."""
    rows = _font_rows(db, library_id)
    rows = _fill_primary_scripts(db, library_id, rows)
    categories = _fill_family_categories(db, library_id, rows, report_progress)
    if report_progress:
        report_progress(len(categories), len(categories), "Ready")
    return {"fonts": len(rows), "families": len(categories)}


def _is_readable_font(path: Path) -> bool:
    """True when fontTools can open the file as a font."""
    try:
        if path.stat().st_size == 0:
            return False
        from fontTools.ttLib import TTFont

        font = TTFont(str(path), lazy=True, fontNumber=0)
        try:
            return "name" in font and len(font.keys()) > 0
        finally:
            font.close()
    except Exception:  # noqa: BLE001 - anything that can't be opened is "unreadable"
        return False


def _scan_root_leftovers(root: Path, known_paths: set[str], open_fonts: bool = True) -> dict[str, Any]:
    """One walk of the library root; everything the catalog does not account
    for, sorted into the buckets the plan needs:

      unreadable   - font files fontTools cannot open at all (corrupt,
                     truncated, zero bytes). Only checked when `open_fonts`
                     is true - opening thousands of files is the slow part.
      not_indexed  - font files that open fine but are not in the catalog;
                     the COUNT only - they are simply not scanned yet, and
                     moving them would be wrong.
      unsupported  - real font files in a format Tyleax cannot open (.eot)
      system_files - the operating system's own files (.DS_Store, Thumbs.db)
      loose_files  - every other non-font file: documentation, Glyphs
                     sources, Type 1 mates (.pfb/.pfm/.afm), specimen images,
                     archives. The plan decides per folder whether these
                     travel with a family, move to the review folder, or
                     stay where they are.
    """
    unreadable: list[Path] = []
    not_indexed = 0
    unsupported: list[Path] = []
    system_files: list[Path] = []
    loose_files: list[Path] = []
    for dirpath, _dirs, files in os.walk(root):
        for name in sorted(files):
            path = Path(dirpath) / name
            if name.lower() in SYSTEM_JUNK_NAMES:
                system_files.append(path)
                continue
            suffix = path.suffix.lower()
            if suffix in UNSUPPORTED_FONT_EXTENSIONS:
                unsupported.append(path)
                continue
            if suffix not in scanner_module.FONT_EXTENSIONS:
                loose_files.append(path)
                continue
            if str(path) in known_paths or not open_fonts:
                continue
            if _is_readable_font(path):
                not_indexed += 1
            else:
                unreadable.append(path)
    return {
        "unreadable": unreadable,
        "not_indexed": not_indexed,
        "unsupported": unsupported,
        "system_files": system_files,
        "loose_files": loose_files,
    }


def _inside(path: Path, folder: Path) -> bool:
    try:
        path.resolve().relative_to(folder.resolve())
        return True
    except (ValueError, OSError):
        return False


def _unique_path(taken: set[str], path: Path) -> Path:
    """`path`, or `name (2).ext`, `name (3).ext`… when that is already
    planned - two files with the same name sent to the same review folder
    must not collide."""
    candidate, counter = path, 2
    while str(candidate).lower() in taken or candidate.exists():
        candidate = path.with_name(f"{path.stem} ({counter}){path.suffix}")
        counter += 1
    taken.add(str(candidate).lower())
    return candidate


def plan_full(db: Database, library_id: str, options: dict[str, Any]) -> dict[str, Any]:
    """Full dry-run plan - nothing is touched. Options (all optional):

    {
      "structure":    {"language": true, "category": true,
                       "alphabet": "auto"|"always"|"never",   # A-Z folders
                       "family": true, "weight": false, "format": false},
      "reviewFolder": "D:/Fonts review",   # where everything that would be
                                           # discarded goes - NOTHING is deleted
      "duplicates":   {"enabled": true, "includeMetadata": false},
      "unreadable":   true,                # corrupt/zero-byte font files
      "licenses":     true,
      "conversion":   {"enabled": false, "formats": ["woff2","woff","otf"]},
      "cleanupEmptyDirs": true             # only folders that are truly empty
    }

    Layout:  <root>/<Language>/<Category>/[<A-Z>/]<Family>/[<Weight>/][<Format>/]<file>
    Language and category are decided once per FAMILY, so a family's files
    always stay together. The old `duplicates.moveTo` still works as the
    review folder.

    Manual curation (core/fonts/curation.py): a family the person decided
    about is ALWAYS placed where they put it -
        <root>/<Category folder>/[<Tier folder>/]<Family>/<file>
    (or <root>/<REVIEW_LATER>/<Family>/ when marked "not sure"), whatever the
    mode. `"mode"` says what happens to the families still undecided:
        "automatic" (default) - the engine organizes them as above;
        "manual"              - they are left exactly where they are.

    `"onlyFamilies": [family ids]` limits the plan to those families (everything else is simply not considered), which
    is how a single decision is moved straight away without planning the whole library.
    """
    library = db.query_one("SELECT * FROM libraries WHERE id = ?", (library_id,))
    if library is None:
        raise ValueError(f"Library not found: {library_id}")

    root = Path(library["root_path"])
    structure = _normalize_structure(options.get("structure"))
    duplicate_opts = options.get("duplicates") or {}
    duplicates_enabled = bool(duplicate_opts.get("enabled", True))
    include_metadata = bool(duplicate_opts.get("includeMetadata", False))
    do_unreadable = bool(options.get("unreadable", True))
    do_licenses = bool(options.get("licenses", True))
    conversion_opts = options.get("conversion") or {}
    do_conversion = bool(conversion_opts.get("enabled", False))
    conversion_formats = [
        f for f in (conversion_opts.get("formats") or ["woff2", "woff", "otf"])
        if f in conversion_module.SUPPORTED_FORMATS
    ]
    do_cleanup = bool(options.get("cleanupEmptyDirs", True))
    # Sidecars, OS junk and files left behind by emptied folders. On for the
    # reviewed full plan; "move as you go" (move_families) turns it off - a
    # single family's decision must stay a small, fast, scoped operation.
    do_leftovers = bool(options.get("leftovers", True))

    review_raw = options.get("reviewFolder") or duplicate_opts.get("moveTo") or ""
    review_dir: Path | None = Path(str(review_raw)).expanduser() if str(review_raw).strip() else None
    if review_dir is not None and (_inside(review_dir, root) or _inside(root, review_dir)):
        raise ReviewFolderError(
            "The review folder must be outside the library folder (and not contain it), "
            "so the files you move there are not scanned as part of the library again."
        )

    # Only fonts that live inside the library are organized. A font already
    # sent to the review folder keeps its database row (pointing there) but is
    # not part of the library any more - counting it again would re-plan it
    # on every run.
    only_families = options.get("onlyFamilies")
    if only_families is None:
        source_rows = _font_rows(db, library_id)
    else:  # read only those families' rows - a single decision must not cost a whole-library read
        source_rows = [r for fid in dict.fromkeys(str(f) for f in only_families) for r in _font_rows(db, library_id, fid)]
    all_rows = _fill_primary_scripts(db, library_id, source_rows)
    rows = [r for r in all_rows if _inside(Path(r["file_path"]), root)]

    # Manual decisions always win; `mode` only governs the undecided rest.
    mode = "manual" if options.get("mode") == "manual" else "automatic"
    decisions = curation_module.load_decisions(db, library_id)
    taxonomy = curation_module.load_taxonomy(db)
    category_by_key = {c["key"]: c for c in taxonomy["categories"]}
    tier_by_key = {t["key"]: t for t in taxonomy["tiers"]}

    def curated_parts(family_id: str) -> list[str] | None:
        """The folders the person chose for this family, or None if they
        haven't decided (or the category was since removed from the taxonomy)."""
        decision = decisions.get(family_id)
        if not decision:
            return None
        if decision["status"] == "uncertain":
            return [taxonomy["uncertainFolder"]]
        category = category_by_key.get(decision["categoryKey"])
        if category is None:
            return None
        parts = [category["folder"]]
        tier = tier_by_key.get(decision["tierKey"]) if decision["tierKey"] else None
        if tier is not None:
            parts.append(tier["folder"])
        return parts

    family_ids = {r["family_id"] for r in rows}
    curated_ids = {fid for fid in family_ids if curated_parts(fid) is not None}
    engine_ids = set() if mode == "manual" else family_ids - curated_ids
    # Only the families the ENGINE will place need a script/category verdict.
    categories = _fill_family_categories(db, library_id, [r for r in rows if r["family_id"] in engine_ids])

    # One file can back several rows (.ttc collections): plan it ONCE.
    units: dict[str, list[Any]] = {}
    for row in sorted(rows, key=lambda r: ((r["family_name"] or "").lower(), r["id"])):
        units.setdefault(str(row["file_path"]), []).append(row)

    # --- placement: language + category per FAMILY ----------------------------
    family_members: dict[str, list[Any]] = defaultdict(list)
    for row in rows:
        family_members[row["family_id"]].append(row)
    family_language = {
        fid: _primary_language(category_module.representative(m))
        for fid, m in family_members.items() if fid in engine_ids
    }
    group_families: dict[tuple[str, str], set[str]] = defaultdict(set)
    for fid in engine_ids:
        group_families[(family_language[fid], categories[fid])].add(fid)

    def target_folder(row: Any, with_extras: bool = True) -> Path:
        fid = row["family_id"]
        parts: list[str] = []
        by_hand = curated_parts(fid)
        if by_hand is not None:
            # Placed by the person: <Category>/[<Tier>/]<Family>, always with a family folder.
            parts = [*by_hand, _safe_segment(row["family_name"])]
        else:
            language, token = family_language[fid], categories[fid]
            if structure["language"]:
                parts.append(language)
            if structure["category"]:
                parts.append(category_module.CATEGORY_FOLDER_NAMES[token])
            if structure["family"]:
                count = len(group_families[(language, token)])
                if structure["alphabet"] == "always" or (
                    structure["alphabet"] == "auto" and count > ALPHABET_AUTO_THRESHOLD
                ):
                    parts.append(_index_letter(row["family_name"]))
                parts.append(_safe_segment(row["family_name"]))
        if with_extras and structure["weight"]:
            parts.append(_weight_folder(row["weight"]))
        if with_extras and structure["format"]:
            parts.append(_format_folder(row["format"]))
        return root.joinpath(*parts) if parts else root

    structure_any = structure["language"] or structure["category"] or structure["family"] \
        or structure["weight"] or structure["format"]
    wanted: dict[str, Path] = {}  # unit key -> where it belongs
    for key, members in units.items():
        fid = members[0]["family_id"]
        if fid in curated_ids:
            wanted[key] = target_folder(members[0]) / members[0]["file_name"]  # the person's decision
        elif fid in engine_ids and structure_any:
            wanted[key] = target_folder(members[0]) / members[0]["file_name"]
        else:
            wanted[key] = Path(key)  # manual mode: undecided families stay exactly where they are

    warnings: list[dict[str, str]] = []
    review_taken: set[str] = set()

    def review_target(*parts: str) -> Path:
        assert review_dir is not None
        return _unique_path(review_taken, review_dir.joinpath(*parts))

    def font_ids(members: list[Any]) -> list[str]:
        return [m["id"] for m in members]

    # --- duplicates: pulled aside to the review folder, never deleted ---------
    duplicate_moves: list[dict[str, Any]] = []
    moved_aside: set[str] = set()
    keeper_key: dict[str, str] = {}  # duplicate unit key -> keeper unit key
    if duplicates_enabled:
        if review_dir is None:
            warnings.append({"code": "reviewFolderNeeded",
                             "message": "Choose a review folder to let duplicates be moved aside (nothing is ever deleted)."})
        else:
            def unit_group(group: list[Any]) -> list[str]:
                seen: list[str] = []
                for r in group:
                    k = str(r["file_path"])
                    if k not in seen:
                        seen.append(k)
                return seen

            def pick_keeper(keys: list[str]) -> str:
                # Keep the copy that is already where it belongs; otherwise the
                # shallowest, then alphabetically first path - deterministic.
                return min(keys, key=lambda k: (0 if Path(k) == wanted[k] else 1, len(Path(k).parts), k))

            group_index = {"identical_file": 0, "same_style_different_file": 0}
            groups = [("identical_file", REVIEW_DUPLICATES, "duplicate", g) for g in _exact_duplicate_groups(db, rows)]
            if include_metadata:
                groups += [("same_style_different_file", REVIEW_SIMILAR, "similar", g) for g in _metadata_duplicate_groups(db, rows)]
            for kind, folder_name, prefix, group in groups:
                keys = [k for k in unit_group(group) if k not in moved_aside]
                if len(keys) < 2:
                    continue
                group_index[kind] += 1
                keeper = pick_keeper(keys)
                for key in keys:
                    if key == keeper:
                        continue
                    members = units[key]
                    target = review_target(folder_name, f"{prefix}-{group_index[kind]:03d}", members[0]["file_name"])
                    duplicate_moves.append({
                        "fontId": members[0]["id"], "fontIds": font_ids(members),
                        "from": key, "to": str(target), "kind": kind,
                        "hash": (members[0]["file_hash"] or _compute_hash(Path(key)))[:12],
                        "keeper": keeper,
                    })
                    moved_aside.add(key)
                    keeper_key[key] = keeper

    # --- structure moves, with every name collision resolved ------------------
    proposed_moves: list[dict[str, Any]] = []
    conflict_moves: list[dict[str, Any]] = []
    unplaced: list[dict[str, str]] = []
    claimed: dict[str, str] = {}  # lowercase target path -> unit key that owns it
    ordered = sorted(
        (k for k in units if k not in moved_aside),
        key=lambda k: (0 if Path(k) == wanted[k] else 1, k),  # files already in place keep their claim
    )
    for key in ordered:
        members = units[key]
        current, target = Path(key), wanted[key]
        if current == target:
            claimed[str(target).lower()] = key
            continue
        slot = str(target).lower()
        occupied_by_foreign = target.exists() and not _same_file(target, current)
        if slot in claimed or occupied_by_foreign:
            if review_dir is not None:
                review_path = review_target(REVIEW_CONFLICTS, _safe_segment(members[0]["family_name"]), members[0]["file_name"])
                conflict_moves.append({
                    "fontId": members[0]["id"], "fontIds": font_ids(members), "from": key, "to": str(review_path),
                    "kind": "name_conflict", "wouldBe": str(target),
                })
            else:
                unplaced.append({"from": key, "to": str(target),
                                 "reason": "another file already has this name in the destination folder"})
            continue
        claimed[slot] = key
        proposed_moves.append({
            "fontId": members[0]["id"], "fontIds": font_ids(members),
            "from": key, "to": str(target), "alreadyOrganized": False,
        })
    if unplaced:
        warnings.append({"code": "reviewFolderNeeded",
                         "message": f"{len(unplaced)} file(s) would collide with another file of the same name. "
                                    "Choose a review folder and they will be moved there to check later."})

    # Now that everything's final place is known, say where each duplicate's keeper ends up.
    final_of = {k: str(wanted[k]) for k in units if k not in moved_aside}
    for move in duplicate_moves:
        move["keeper"] = final_of.get(move["keeper"], move["keeper"])

    # --- unreadable / unsupported font files -----------------------------------
    # One walk also collects the leftovers (OS junk, loose files) that the
    # sections after the licenses use; `open_fonts` skips the slow fontTools
    # check for a plan that has unreadable handling switched off.
    unreadable_moves: list[dict[str, Any]] = []
    not_indexed = 0
    leftovers: dict[str, Any] = {
        "unreadable": [], "not_indexed": 0, "unsupported": [], "system_files": [], "loose_files": [],
    }
    if root.is_dir() and (do_unreadable or do_leftovers):
        known = {str(r["file_path"]) for r in all_rows}
        leftovers = _scan_root_leftovers(root, known, open_fonts=do_unreadable)
        not_indexed = leftovers["not_indexed"]
    # .eot files are fonts in a format fontTools cannot open at all - they can
    # never be indexed, so they are set aside with the unreadables (no point
    # keeping them beside converted files as if they might work one day).
    broken_paths = (leftovers["unreadable"] + leftovers["unsupported"]) if do_unreadable else []
    if broken_paths and review_dir is None:
        warnings.append({"code": "reviewFolderNeeded",
                         "message": f"{len(broken_paths)} font file(s) can't be opened or are in a format "
                                    "Tyleax cannot read. Choose a review folder to move them there."})
    elif review_dir is not None:
        for path in broken_paths:
            try:
                relative_dir = path.parent.relative_to(root)
            except ValueError:
                relative_dir = Path()
            unreadable_moves.append({
                "fontId": None, "fontIds": [], "from": str(path),
                "to": str(review_target(REVIEW_UNREADABLE, *relative_dir.parts, path.name)),
                "kind": "unreadable",
            })

    # --- licenses ---------------------------------------------------------------
    # A license file travels with fonts only when it is unambiguous whose it
    # is: every font beside it belongs to ONE family. (A license in a folder of
    # many unrelated fonts used to be copied next to every one of them -
    # dozens of copies, and wrong for most.) With a Family folder it moves
    # there ONCE under its own name ("OFL.txt"); without one it is renamed
    # "<font> license.txt" beside the font. A license in a mixed folder stays
    # where it is and is listed, never guessed at.
    license_moves: list[dict[str, Any]] = []
    licenses_left_in_place: list[str] = []
    if do_licenses:
        dir_families: dict[Path, set[str]] = defaultdict(set)
        for key, members in units.items():
            for m in members:
                dir_families[Path(key).parent].add(m["family_id"])
        license_targets: set[str] = set()
        license_handled: set[str] = set()
        # One license scan per FOLDER, not per file. A real library moves a
        # hundred files out of a folder holding a thousand - re-listing it for
        # every one of them turned a one-minute plan into an hour-long grind
        # (and the first big-library preview appeared to hang forever).
        license_candidates_cache: dict[Path, list[Path]] = {}
        for move in proposed_moves:
            source_dir = Path(move["from"]).parent
            candidates = license_candidates_cache.get(source_dir)
            if candidates is None:
                candidates = _license_candidates(source_dir)
                license_candidates_cache[source_dir] = candidates
            if not candidates or str(candidates[0]) in license_handled:
                continue
            license_file = candidates[0]
            if len(dir_families[source_dir]) > 1:
                licenses_left_in_place.append(str(license_file))
                license_handled.add(str(license_file))
                continue
            row = units[move["from"]][0]
            if structure["family"] or row["family_id"] in curated_ids:
                target_path = target_folder(row, with_extras=False) / license_file.name
            else:
                target_path = Path(move["to"]).parent / f"{Path(move['to']).stem} license{license_file.suffix}".strip()
            if target_path.exists() or str(target_path).lower() in license_targets:
                continue
            license_targets.add(str(target_path).lower())
            license_handled.add(str(license_file))
            license_moves.append({
                "fontId": move["fontId"], "licensePath": str(license_file),
                "from": str(license_file), "to": str(target_path), "copy": False,
            })

    # --- leftovers: files that follow their family, or leave with their folder -
    # Real download folders hold more than fonts: documentation, Glyphs
    # sources, Type 1 mates (.pfb/.pfm/.afm), specimen images, OS droppings.
    # The plan used to ignore all of them, so a folder whose fonts moved away
    # stayed behind as a husk full of junk - that is what made a 180 000-font
    # library still look like a mess after "organizing". Three rules now:
    #   (a) sidecars  - every font beside the file belongs to ONE family and
    #       that family is being placed: the file travels WITH the family
    #       (nothing is left in the old download folder);
    #   (b) OS junk   - set aside to the review folder's "System files";
    #   (c) leftovers - the folder keeps no font at all after the plan: the
    #       file moves to the review folder's "Other files" so the folder can
    #       be tidied away instead of lingering at the root forever.
    sidecar_moves: list[dict[str, Any]] = []
    system_file_moves: list[dict[str, Any]] = []
    other_file_moves: list[dict[str, Any]] = []
    if do_leftovers and root.is_dir():
        dir_families_all: dict[Path, set[str]] = defaultdict(set)
        dir_anchor: dict[Path, Any] = {}
        moving_dirs: set[Path] = set()
        for key, members in units.items():
            source_dir = Path(key).parent
            dir_families_all[source_dir].add(members[0]["family_id"])
            dir_anchor.setdefault(source_dir, members[0])
            if wanted.get(key) != Path(key):
                moving_dirs.add(source_dir)

        # (a) sidecars
        carried: set[str] = set()
        sidecar_taken: set[str] = set()
        license_froms = {lm["from"] for lm in license_moves}
        for source_dir in sorted(dir_families_all):
            families_here = dir_families_all[source_dir]
            if source_dir == root or len(families_here) != 1 or source_dir not in moving_dirs:
                continue
            row = dir_anchor[source_dir]
            family_target = target_folder(row, with_extras=False)
            if family_target == source_dir or _inside(family_target, source_dir):
                continue  # the family already lives here - its files are in place
            try:
                files_here = sorted(p for p in source_dir.iterdir() if p.is_file())
            except OSError:
                continue
            for path in files_here:
                name = str(path)
                suffix = path.suffix.lower()
                if name in carried or name in license_froms or path.name.lower() in SYSTEM_JUNK_NAMES:
                    continue
                if suffix in FONT_FILE_EXTENSIONS or suffix in scanner_module.FONT_EXTENSIONS \
                        or suffix in UNSUPPORTED_FONT_EXTENSIONS:
                    continue
                target = _unique_path(sidecar_taken, family_target / path.name)
                sidecar_moves.append({
                    "fontId": None, "fontIds": [], "from": name, "to": str(target), "kind": "sidecar",
                })
                carried.add(name)

        # (b) the operating system's own files - always go to review
        if leftovers["system_files"]:
            if review_dir is None:
                warnings.append({"code": "reviewFolderNeeded",
                                 "message": f"{len(leftovers['system_files'])} operating-system file(s) "
                                            "(.DS_Store, Thumbs.db) litter the library. Choose a review folder "
                                            "to move them aside."})
            else:
                for path in leftovers["system_files"]:
                    try:
                        relative_dir = path.parent.relative_to(root)
                    except ValueError:
                        relative_dir = Path()
                    system_file_moves.append({
                        "fontId": None, "fontIds": [], "from": str(path),
                        "to": str(review_target(REVIEW_SYSTEM, *relative_dir.parts, path.name)),
                        "kind": "system_file",
                    })

        # (c) files whose folder empties of fonts entirely
        leaving = {m["from"] for m in proposed_moves + duplicate_moves + conflict_moves + unreadable_moves}
        keep_dirs: set[Path] = set()
        root_keeps_font = False
        for key in units:
            if key in leaving:
                continue
            path = Path(key)
            if not path.exists():  # a stale catalog row must not keep a folder alive
                continue
            if path.parent == root:
                root_keeps_font = True
                continue
            parent = path.parent
            while parent != root and _inside(parent, root) and parent not in keep_dirs:
                keep_dirs.add(parent)
                parent = parent.parent
        held_back = set(licenses_left_in_place) | {str(p) for p in leftovers["system_files"]} \
            | {lm["from"] for lm in license_moves if not lm.get("copy")}
        eligible: list[tuple[Path, tuple[str, ...]]] = []
        for path in leftovers["loose_files"]:
            name = str(path)
            if name in carried or name in held_back:
                continue
            directory = path.parent
            if directory == root:
                if root_keeps_font:
                    continue  # loose fonts stay in the root - their files stay beside them
                eligible.append((path, ()))
                continue
            if directory in keep_dirs:
                continue  # a font still lives in this folder - leave its files alone
            try:
                relative_dir = directory.relative_to(root)
            except ValueError:
                continue
            eligible.append((path, (_safe_segment(" - ".join(relative_dir.parts)),)))
        if eligible and review_dir is None:
            warnings.append({"code": "reviewFolderNeeded",
                             "message": f"{len(eligible)} file(s) sit in folders whose fonts are moving away. "
                                        "Choose a review folder and they move there instead of being orphaned."})
        elif review_dir is not None:
            for path, parts in eligible:
                other_file_moves.append({
                    "fontId": None, "fontIds": [], "from": str(path),
                    "to": str(review_target(REVIEW_OTHER, *parts, path.name)),
                    "kind": "other_file",
                })

    # --- conversions ----------------------------------------------------------
    conversions: list[dict[str, Any]] = []
    if do_conversion and conversion_formats:
        for key, members in units.items():
            if key in moved_aside or key not in final_of:
                continue
            row = members[0]
            final = Path(final_of[key])
            if key in {m["from"] for m in conflict_moves} or any(u["from"] == key for u in unplaced):
                final = Path(key)
            base = final.stem
            final_format = (row["format"] or "ttf").lower()
            for target_format in conversion_formats:
                if target_format == final_format:
                    continue
                # A Format folder in the structure means the converted file
                # belongs in its OWN format folder, not beside its source.
                if structure["format"] and final.parent.name.lower() == final_format:
                    output = final.parent.parent / _format_folder(target_format) / f"{base}.{target_format}"
                else:
                    output = final.parent / f"{base}.{target_format}"
                if output.exists():
                    continue
                conversions.append({
                    "fontId": row["id"], "source": key, "sourceFormat": row["format"],
                    "targetFormat": target_format, "output": str(output), "outputExists": False,
                })

    # --- empty folders that would result ----------------------------------------
    # A dry run: nothing has moved, so a folder about to lose its files still
    # looks full. Simulate the post-move state bottom-up. Only folders with
    # NOTHING in them are ever removed - this is housekeeping, not deletion
    # of anything of yours.
    empty_dirs: list[str] = []
    if do_cleanup and root.is_dir():
        departing: set[Path] = {Path(m["from"]) for m in proposed_moves}
        departing |= {Path(m["from"]) for m in duplicate_moves + conflict_moves + unreadable_moves}
        departing |= {Path(m["from"]) for m in sidecar_moves + system_file_moves + other_file_moves}
        departing |= {Path(lm["from"]) for lm in license_moves if not lm.get("copy")}
        will_be_removed: set[Path] = set()
        for directory in sorted((p for p in root.rglob("*") if p.is_dir()), key=lambda p: len(p.parts), reverse=True):
            if directory == root:
                continue
            try:
                children = list(directory.iterdir())
            except OSError:
                continue
            if not [c for c in children if c not in departing and c not in will_be_removed]:
                will_be_removed.add(directory)
                empty_dirs.append(str(directory))

    # --- layout: every family folder the library will have, for the preview ------
    # Files moving to the review folder (duplicates, name conflicts) are not
    # part of that future tree, so they are skipped; unplaced files genuinely
    # stay where they are and are shown at their current folder.
    conflict_froms = {m["from"] for m in conflict_moves}
    layout_counts: dict[str, int] = defaultdict(int)
    for key, members in units.items():
        if key in moved_aside or key in conflict_froms:
            continue
        place = Path(key)
        if key in final_of and not any(u["from"] == key for u in unplaced):
            place = Path(final_of[key])
        try:
            folder = place.parent.relative_to(root)
        except ValueError:
            continue
        layout_counts[folder.as_posix() if folder.parts else "."] += len(members)

    def group_uses_letters(language: str, token: str) -> bool:
        count = len(group_families.get((language, token), ()))
        return structure["alphabet"] == "always" or (structure["alphabet"] == "auto" and count > ALPHABET_AUTO_THRESHOLD)

    return {
        "libraryId": library_id,
        "mode": "full",
        "root": str(root),
        "totalFonts": len(rows),
        "proposedMoves": proposed_moves,
        "duplicateMoves": duplicate_moves,
        "duplicateTarget": str(review_dir) if review_dir else None,
        "conflictMoves": conflict_moves,
        "unreadableMoves": unreadable_moves,
        "unplaced": unplaced,
        "notIndexed": not_indexed,
        "reviewFolder": str(review_dir) if review_dir else None,
        "licenseMoves": license_moves,
        "licensesLeftInPlace": licenses_left_in_place,
        "sidecarMoves": sidecar_moves,
        "systemFileMoves": system_file_moves,
        "otherFileMoves": other_file_moves,
        "conversions": conversions,
        "emptyDirs": empty_dirs,
        "warnings": warnings,
        "layout": [{"path": p, "fonts": n} for p, n in sorted(layout_counts.items())],
        "curatedFamilies": sorted(curated_ids),  # the families (of those planned) that have a usable decision
        "organizeMode": mode,  # NOT "mode": that key already marks the plan type ("full") and apply_plan reads it
        "curation": {
            "byHand": len(curated_ids),
            "decided": sum(1 for f in curated_ids if decisions[f]["status"] == "decided"),
            "uncertain": sum(1 for f in curated_ids if decisions[f]["status"] == "uncertain"),
            "undecided": len(family_ids) - len(curated_ids),
            "leftInPlace": len(family_ids) - len(curated_ids) if mode == "manual" else 0,
        },
        "summary": {
            "families": len(family_members),
            "alphabetFolders": sorted(
                f"{lang} / {category_module.CATEGORY_FOLDER_NAMES[tok]}"
                for (lang, tok) in group_families if structure["family"] and group_uses_letters(lang, tok)
            ),
        },
        "options": {
            "structure": structure,
            "mode": mode,
            "reviewFolder": str(review_dir) if review_dir else "",
            "duplicates": {"enabled": duplicates_enabled, "includeMetadata": include_metadata},
            "unreadable": do_unreadable,
            "licenses": do_licenses,
            "conversion": {"enabled": do_conversion, "formats": conversion_formats},
            "cleanupEmptyDirs": do_cleanup,
        },
    }


def _same_file(a: Path, b: Path) -> bool:
    try:
        return a.samefile(b)
    except OSError:
        return False


# ---------------------------------------------------------------------------
# Apply - the only disk-writing part, and only ever through transactions.py
# ---------------------------------------------------------------------------

_REVIEW_REASONS = {
    "identical_file": "Duplicate - a byte-for-byte identical copy of another font",
    "same_style_different_file": "Similar - same family, style and weight as another font, but a different file",
    "name_conflict": "Name conflict - another file already had this name in the font's destination folder",
    "unreadable": "Unreadable - the file could not be opened as a font (unsupported format, corrupt or empty)",
    "system_file": "System file - the operating system's own file (.DS_Store, Thumbs.db)",
    "other_file": "Leftover - its folder emptied of fonts, so it moved here to keep the library tidy",
}

_REVIEW_README = """This folder holds files that Tyleax's Font Organizer moved out of your font
library. NOTHING here has been deleted - every file is exactly as it was, just
somewhere else - so you can look through it and decide for yourself.

  Duplicates/       identical copies of a font that is still in your library
  Similar files/    the same style from another source (different bytes)
  Name conflicts/   fonts whose file name was already taken in their destination
  Unreadable/       font files that could not be opened (unsupported format,
                    corrupt or empty), kept in the same folder structure they
                    came from
  System files/     the operating system's own files (.DS_Store, Thumbs.db)
  Other files/      files that were left in folders whose fonts all moved
                    away (documentation, specimen sheets, download archives)

REVIEW_MANIFEST.csv lists every file moved here: when, why, where it came from,
where it is now and (for duplicates) which copy was kept. Open it in Excel or
any spreadsheet. To put a file back, move it to its original location.

Documentation, Glyphs sources and other files that sat beside a single family
move WITH that family - they are not listed here.

You can also undo a whole organize run from Time Machine in Tyleax.
"""


def _write_review_manifest(review_dir: Path, entries: list[dict[str, str]]) -> None:
    """Appends to REVIEW_MANIFEST.csv (and writes the README once), so the
    review folder explains itself even when Tyleax isn't installed."""
    if not entries:
        return
    review_dir.mkdir(parents=True, exist_ok=True)
    readme = review_dir / REVIEW_README
    if not readme.exists():
        readme.write_text(_REVIEW_README, encoding="utf-8")
    manifest = review_dir / REVIEW_MANIFEST
    is_new = not manifest.exists()
    # utf-8-sig only for a NEW file: Excel needs the BOM to read Persian/Arabic names.
    with open(manifest, "a", newline="", encoding="utf-8-sig" if is_new else "utf-8") as fh:
        writer = csv.writer(fh)
        if is_new:
            writer.writerow(["Moved at (UTC)", "Why", "Original location", "Now at", "Kept copy"])
        for e in entries:
            writer.writerow([e["when"], e["why"], e["from"], e["to"], e.get("kept", "")])


def apply_plan(
    db: Database,
    plan: dict[str, Any],
    txn_manager: TransactionManager,
    report_progress=None,
) -> dict[str, Any]:
    """Executes a plan produced by plan_by_family() or plan_full(). Every
    file operation goes through transactions.py; a destination that
    already exists is skipped and reported, never overwritten, and NOTHING
    is ever deleted - files that don't belong in the library are moved to the
    review folder.

    Sections run in a deliberate order:
      1. duplicates       - pulled aside first so structure moves never collide;
      2. structure moves  - one file at a time, DB paths updated;
      3. name conflicts   - files whose destination name was taken;
      4. unreadable files - corrupt/empty/unsupported font files;
      5. sidecar files    - documentation and sources following their family;
      6. system files     - OS droppings moved aside;
      7. leftover files   - files whose folder emptied of fonts;
      8. license moves    - after their fonts so target folders exist;
      9. conversions      - from the font's *final* location;
     10. empty folders    - bottom-up, only truly empty ones;
     11. the review manifest.
    """
    moves = plan.get("proposedMoves", [])
    duplicate_moves = plan.get("duplicateMoves", [])
    conflict_moves = plan.get("conflictMoves", [])
    unreadable_moves = plan.get("unreadableMoves", [])
    sidecar_moves = plan.get("sidecarMoves", [])
    system_moves = plan.get("systemFileMoves", [])
    other_moves = plan.get("otherFileMoves", [])
    license_moves = plan.get("licenseMoves", [])
    conversions = plan.get("conversions", [])
    empty_dirs = plan.get("emptyDirs", [])
    cleanup_dirs = bool(plan.get("options", {}).get("cleanupEmptyDirs", True)) if plan.get("mode") == "full" else False
    review_folder = Path(plan["reviewFolder"]) if plan.get("reviewFolder") else None

    total = (
        len(moves) + len(duplicate_moves) + len(conflict_moves) + len(unreadable_moves)
        + len(sidecar_moves) + len(system_moves) + len(other_moves)
        + len(license_moves) + len(conversions)
    )
    step = 0
    moved, skipped = [], []
    duplicates_moved: list[dict[str, Any]] = []
    conflicts_moved: list[dict[str, Any]] = []
    unreadable_moved: list[dict[str, Any]] = []
    sidecars_moved: list[dict[str, Any]] = []
    system_files_moved: list[dict[str, Any]] = []
    other_files_moved: list[dict[str, Any]] = []
    licenses_moved: list[dict[str, Any]] = []
    conversions_done: list[dict[str, Any]] = []
    conversions_failed: list[dict[str, Any]] = []
    empty_removed: list[str] = []
    manifest: list[dict[str, str]] = []

    # A job's ProgressReporter exposes should_cancel(); a plain callable (or
    # None) never asks to stop. Cancelling is checked between operations,
    # never mid-file: everything already done stays done (and undoable from
    # Time Machine), nothing is left half-moved.
    should_cancel = getattr(report_progress, "should_cancel", None)
    cancelled = False

    def stop_requested() -> bool:
        nonlocal cancelled
        if not cancelled and should_cancel is not None and should_cancel():
            cancelled = True
        return cancelled

    def report(label: str) -> None:
        nonlocal step
        step += 1
        if report_progress:
            report_progress(step, total, label)

    # Where each font ACTUALLY is after the moves below. Only a move that
    # succeeded is recorded: a skipped move leaves the font where it was,
    # and converting "from the planned destination" would convert whatever
    # unrelated file happens to sit there.
    font_paths: dict[str, str] = {}

    def run_move(move: dict[str, Any], context: str, label: str, done: list, review_kind: str | None) -> None:
        source, target = Path(move["from"]), Path(move["to"])
        try:
            txn = txn_manager.move(source, target, context=f"{context}:{move.get('fontId') or source.name}")
        except TransactionError as exc:
            skipped.append({**move, "reason": str(exc)})
            report(f"Skipped {target.name}")
            return
        for font_id in move.get("fontIds") or ([move["fontId"]] if move.get("fontId") else []):
            db.execute("UPDATE fonts SET file_path = ? WHERE id = ?", (str(target), font_id))
            font_paths[font_id] = str(target)
        done.append({**move, "transactionId": txn.id})  # so a caller can offer to undo exactly this move
        if review_kind:
            manifest.append({
                "when": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
                "why": _REVIEW_REASONS[review_kind],
                "from": str(source), "to": str(target), "kept": move.get("keeper", ""),
            })
        report(f"{label} {target.name}")

    for move in duplicate_moves:
        if stop_requested():
            break
        run_move(move, "organize-duplicate", "Moved duplicate", duplicates_moved, move.get("kind", "identical_file"))
    for move in moves:
        if stop_requested():
            break
        run_move(move, "organize", "Moved", moved, None)
    for move in conflict_moves:
        if stop_requested():
            break
        run_move(move, "organize-conflict", "Set aside (name conflict)", conflicts_moved, "name_conflict")
    for move in unreadable_moves:
        if stop_requested():
            break
        run_move(move, "organize-unreadable", "Set aside (unreadable)", unreadable_moved, "unreadable")
    for move in sidecar_moves:
        if stop_requested():
            break
        run_move(move, "organize-sidecar", "Moved with family", sidecars_moved, None)
    for move in system_moves:
        if stop_requested():
            break
        run_move(move, "organize-system", "Set aside (system file)", system_files_moved, "system_file")
    for move in other_moves:
        if stop_requested():
            break
        run_move(move, "organize-other", "Set aside (leftover)", other_files_moved, "other_file")

    # licenses
    for lm in license_moves:
        if stop_requested():
            break
        source = Path(lm["from"])
        target = Path(lm["to"])
        try:
            if lm.get("copy"):
                txn_manager.copy(source, target, context=f"license-copy:{lm['fontId']}")
            else:
                txn_manager.move(source, target, context=f"license:{lm['fontId']}")
            licenses_moved.append(lm)
            report(f"License → {target.name}")
        except TransactionError as exc:
            skipped.append({**lm, "reason": str(exc)})
            report(f"Skipped license {target.name}")

    # conversions - source is the font's post-move path
    for conv in conversions:
        if stop_requested():
            break
        source = Path(font_paths.get(conv["fontId"], conv["source"]))
        output = Path(conv["output"])
        if not source.exists():
            conversions_failed.append({**conv, "reason": "source missing"})
            report(f"Skip conversion {conv['targetFormat']} (source missing)")
            continue
        if output.exists():
            conversions_failed.append({**conv, "reason": "already exists"})
            report(f"Skip conversion {output.name} (exists)")
            continue
        try:
            conversion_module.convert(source, conv["targetFormat"], output)
            conversions_done.append({**conv, "output": str(output)})
            report(f"Converted → {output.name}")
        except conversion_module.ConversionError as exc:
            conversions_failed.append({**conv, "reason": str(exc)})
            report(f"Conversion failed {output.name}")

    # empty dirs - bottom-up so nested empties are caught; only remove a
    # directory when it genuinely contains nothing.
    if cleanup_dirs and not stop_requested():
        for path_str in empty_dirs:
            directory = Path(path_str)
            if not directory.is_dir():
                continue
            try:
                has_children = any(directory.iterdir())
            except OSError:
                continue
            if has_children:
                continue
            try:
                directory.rmdir()
                empty_removed.append(path_str)
            except OSError:
                pass

    if review_folder is not None:
        try:
            _write_review_manifest(review_folder, manifest)
        except OSError:
            # The files are already safely moved; failing to write the
            # explanatory CSV must not turn a successful run into an error.
            pass

    return {
        "moved": len(moved),
        "movedFiles": moved,  # each move with its `transactionId` (the count above stays for existing callers)
        "skipped": skipped,
        "duplicatesMoved": duplicates_moved,
        "conflictsMoved": conflicts_moved,
        "unreadableMoved": unreadable_moved,
        "sidecarsMoved": sidecars_moved,
        "systemFilesMoved": system_files_moved,
        "otherFilesMoved": other_files_moved,
        "licensesMoved": licenses_moved,
        "conversions": conversions_done,
        "conversionsFailed": conversions_failed,
        "emptyDirsRemoved": empty_removed,
        "reviewFolder": str(review_folder) if review_folder else None,
        "cancelled": cancelled,
        "totalSteps": total,
        "completedSteps": step,
    }


# ---------------------------------------------------------------------------
# Shrinking the wire format
# ---------------------------------------------------------------------------
# A plan for a real library is tens of thousands of moves and tens of
# megabytes of JSON. Sending that in one RPC reply killed the engine on the
# first big run (OSError 22 writing tens of MB to the stdout pipe), and even
# if it arrived, rendering 180 000 rows would freeze the app. The full plan is
# kept on disk instead (engine/methods/organizer.py writes it under the
# runtime plans dir); the wire carries full COUNTS and preview SAMPLES.

PLAN_PREVIEW_CAPS = {
    "proposedMoves": 200,
    "duplicateMoves": 200,
    "conflictMoves": 200,
    "unreadableMoves": 200,
    "licenseMoves": 100,
    "conversions": 100,
    "emptyDirs": 300,
    "unplaced": 100,
    "sidecarMoves": 100,
    "systemFileMoves": 100,
    "otherFileMoves": 100,
    "layout": 400,
    "licensesLeftInPlace": 50,
}

APPLY_RESULT_CAPS = {
    "skipped": 100,
    "movedFiles": 50,
    "duplicatesMoved": 50,
    "conflictsMoved": 50,
    "unreadableMoved": 50,
    "sidecarsMoved": 50,
    "systemFilesMoved": 50,
    "otherFilesMoved": 50,
    "licensesMoved": 50,
    "conversions": 50,
    "conversionsFailed": 50,
    "emptyDirsRemoved": 300,
}


def _capped(plan: dict[str, Any], caps: dict[str, int]) -> dict[str, Any]:
    out = dict(plan)
    totals: dict[str, int] = {}
    for key, cap in caps.items():
        value = out.get(key)
        if isinstance(value, list):
            totals[key] = len(value)
            out[key] = value[:cap]
    out["totals"] = totals
    return out


def plan_preview(plan: dict[str, Any], plan_id: str) -> dict[str, Any]:
    """The `organizer.planFull` RPC reply: the complete plan with its huge
    lists capped to a preview sample, full counts under "totals", and the
    id under which the full plan sits on disk for `organizer.apply`."""
    preview = _capped(plan, PLAN_PREVIEW_CAPS)
    preview["planId"] = plan_id
    return preview


def compact_apply_result(result: dict[str, Any]) -> dict[str, Any]:
    """apply_plan's report, trimmed for the job system. A real run moves tens
    of thousands of files; the per-file lists only exist to be shown - full
    counts stay in "totals", and the transaction log on disk keeps the full,
    undoable record."""
    return _capped(result, APPLY_RESULT_CAPS)
