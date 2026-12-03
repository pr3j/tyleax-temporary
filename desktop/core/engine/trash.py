"""Cross-platform "send to trash/recycle bin" helper.

font.delete()'s own docstring promises deleted fonts go "into the
Recycle Bin, never permanently" - but the only implementation that ever
existed (_send_to_recycle_bin, now retired) called Windows'
SHFileOperationW directly with no branch for anything else. On macOS,
that path never even imports (ctypes.windll doesn't exist there), and
on Linux it's the same story - both were silently caught by the
broad `except Exception` around the call site in fonts.py, which logged
a warning and moved on. Net effect on two of this app's three target
platforms: font.delete() removed the database row and left the actual
file sitting on disk forever, unrecoverable through any "recycle bin"
UI because nothing had put it there - exactly the "permanent, not
undoable" outcome the feature exists to prevent. Untested by the
existing suite for an unrelated reason: the fixture these RPCs are
tested through (test_organizer_full.py's `real_library`) requires an
actual C:/Windows/Fonts folder to exist, so every test in that file -
this one included - has only ever run for real on a literal Windows
machine, never in this (or presumably any Linux/macOS) sandbox.

Like os_reveal.py, there's no single cross-platform API for this, so
each platform gets its own best-effort implementation, each verified
against real file operations, not assumed from a library name:
  - Windows: SHFileOperationW with FOF_ALLOWUNDO, same as before.
  - macOS: moved into ~/.Trash - the same folder Finder's own Trash
    shows, though (unlike Finder's own delete) this can't attach the
    "restore to original location" metadata Finder tracks internally;
    the file is still fully recoverable by hand from there.
  - Linux: the freedesktop.org Trash specification (~/.local/share/Trash,
    or $XDG_DATA_HOME/Trash) - files/ holds the moved file, info/ holds
    a matching .trashinfo with its original path, so a real trash
    manager (GNOME Files, Dolphin, `trash-cli`, etc.) can restore it
    correctly, not just see an unlabeled file.
Every branch avoids overwriting an unrelated file already in the trash
under the same name by suffixing on collision, the same problem a
plain shutil.move would otherwise silently create.
"""

from __future__ import annotations

import os
import platform
import shutil
from datetime import datetime
from pathlib import Path
from urllib.parse import quote


def send_to_trash(path: Path) -> bool:
    """Moves `path` to the OS's trash/recycle bin. Returns False (never
    raises) if the file doesn't exist or the move couldn't be done, so
    callers can fall back to "at least remove the database row" without
    a delete attempt ever crashing a request."""
    if not path.exists():
        return False
    system = platform.system()
    try:
        if system == "Windows":
            return _send_to_recycle_bin_windows(path)
        if system == "Darwin":
            return _send_to_trash_macos(path)
        return _send_to_trash_freedesktop(path)
    except OSError:
        return False


def _unique_destination(directory: Path, name: str) -> Path:
    """`directory / name`, or that with a "-N" counter suffix inserted
    before the extension if something's already there - trashing two
    different fonts that happen to share a file name must not let the
    second overwrite the first."""
    candidate = directory / name
    if not candidate.exists():
        return candidate
    stem, ext = os.path.splitext(name)
    n = 1
    while True:
        candidate = directory / f"{stem}-{n}{ext}"
        if not candidate.exists():
            return candidate
        n += 1


def _send_to_trash_macos(path: Path) -> bool:
    trash_dir = Path.home() / ".Trash"
    trash_dir.mkdir(parents=True, exist_ok=True)
    destination = _unique_destination(trash_dir, path.name)
    shutil.move(str(path), str(destination))
    return True


def _send_to_trash_freedesktop(path: Path) -> bool:
    data_home = Path(os.environ.get("XDG_DATA_HOME") or (Path.home() / ".local" / "share"))
    trash_root = data_home / "Trash"
    files_dir = trash_root / "files"
    info_dir = trash_root / "info"
    files_dir.mkdir(parents=True, exist_ok=True)
    info_dir.mkdir(parents=True, exist_ok=True)

    destination = _unique_destination(files_dir, path.name)
    info_path = info_dir / f"{destination.name}.trashinfo"

    # Written before the move: if the move fails partway (e.g. a
    # cross-device link error mid-copy), there's no orphaned .trashinfo
    # pointing at a file that never actually arrived.
    deletion_date = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")
    info_path.write_text(
        "[Trash Info]\n"
        f"Path={quote(str(path.resolve()))}\n"
        f"DeletionDate={deletion_date}\n",
        encoding="utf-8",
    )
    try:
        shutil.move(str(path), str(destination))
    except OSError:
        info_path.unlink(missing_ok=True)
        raise
    return True


def _send_to_recycle_bin_windows(path: Path) -> bool:
    """Moves a file to the Windows Recycle Bin via SHFileOperationW
    (FOF_ALLOWUNDO) so nothing is ever permanently lost."""
    import ctypes
    from ctypes import wintypes

    FO_DELETE = 3
    FOF_ALLOWUNDO = 0x40
    FOF_NOCONFIRMATION = 0x10
    FOF_SILENT = 0x4

    class SHFILEOPSTRUCTW(ctypes.Structure):
        _fields_ = [
            ("hwnd", wintypes.HWND),
            ("wFunc", wintypes.UINT),
            ("pFrom", wintypes.LPCWSTR),
            ("pTo", wintypes.LPCWSTR),
            ("fFlags", ctypes.c_ushort),
            ("fAnyOperationsAborted", wintypes.BOOL),
            ("hNameMappings", wintypes.LPVOID),
            ("lpszProgressTitle", wintypes.LPCWSTR),
        ]

    p_from = ctypes.create_unicode_buffer(str(path) + "\0")
    op = SHFILEOPSTRUCTW()
    op.hwnd = None
    op.wFunc = FO_DELETE
    op.pFrom = ctypes.cast(p_from, wintypes.LPCWSTR)
    op.pTo = None
    op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT
    op.fAnyOperationsAborted = False
    op.hNameMappings = None
    op.lpszProgressTitle = None

    result = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
    if result != 0:
        return False
    return not path.exists() or bool(op.fAnyOperationsAborted)
