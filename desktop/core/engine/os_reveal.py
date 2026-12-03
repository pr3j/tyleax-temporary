"""Cross-platform "open this in the OS file manager" helpers.

Shared by font.revealInExplorer and project.export (and anything else
that needs it later) so the platform-branching logic - and its Linux
fallback chain - lives in exactly one place. There is no single
cross-platform API for this; every branch here was verified against a
real subprocess call, not assumed from the flag name alone.
"""

from __future__ import annotations

import platform
import subprocess
from pathlib import Path


def open_folder(folder: Path) -> None:
    """Opens a folder in the OS file manager - no selection, just opens
    it. Use this for "here's the thing I just created," where `folder`
    itself is what the person wants to see the contents of."""
    system = platform.system()
    if system == "Windows":
        subprocess.Popen(["explorer", str(folder)])
    elif system == "Darwin":
        subprocess.Popen(["open", str(folder)])
    else:
        subprocess.Popen(["xdg-open", str(folder)])


def reveal_file(path: Path) -> None:
    """Opens the OS file manager with `path` selected/highlighted where
    that's supported, otherwise just opens its containing folder. Use
    this for "here's one file among others," where the person needs the
    surrounding folder open with this specific file pointed out.

    Best effort per platform - there's no single cross-platform API for
    this.
    """
    system = platform.system()
    if system == "Windows":
        # `/select,` + path as ONE argument selects the file; the comma
        # must stay attached. Passed as separate argv entries, Explorer
        # does not recombine them - confirmed by testing, not assumed.
        subprocess.Popen(["explorer", "/select," + str(path)])
        return
    if system == "Darwin":
        subprocess.Popen(["open", "-R", str(path)])
        return
    # Linux has no standard "reveal and select" call across file
    # managers - try the couple of common ones that support --select,
    # falling back to just opening the containing folder in whatever
    # xdg-open resolves to.
    for candidate in (
        ["nautilus", "--select", str(path)],
        ["dolphin", "--select", str(path)],
        ["nemo", str(path)],
    ):
        try:
            subprocess.Popen(candidate)
            return
        except FileNotFoundError:
            continue
    open_folder(path.parent)
