"""Font activation: making a font available to every other application.

"Activate" means different things on each OS, so each gets its own
backend behind one small API (install_font / uninstall_font):

  Windows - a copy of the font is placed in the app's data directory,
            registered under HKCU's per-user Fonts key, loaded into the
            running session with AddFontResourceW, and WM_FONTCHANGE is
            broadcast so open applications refresh their font lists.
  macOS   - a copy is placed in ~/Library/Fonts/Tyleax/. macOS watches
            that folder and registers whatever appears there; there is
            no separate registration step to perform.
  Linux   - a copy is placed in $XDG_DATA_HOME/fonts/Tyleax/ (default
            ~/.local/share/fonts/Tyleax/) and `fc-cache` is run on it so
            fontconfig - and through it GTK/Qt/Electron apps - sees the
            font immediately. Any other POSIX system is treated the same
            way, since fontconfig is what they use too.

Every install works on a *copy*, never on the library file itself, so
organizing or moving the original can't break an active font, and
deactivating can delete the copy without any risk to the original.

Web fonts (.woff/.woff2) can't be installed by any of the three
operating systems - they're a compression wrapper meant for browsers -
so they're unwrapped to a plain TrueType/OpenType file first. (Before
this, a .woff2 was copied byte-for-byte under a ".ttf" name and
registered anyway: a file no OS could load, reported as activated.)
"""

from __future__ import annotations

import glob
import logging
import os
import platform
import shutil
import subprocess
from pathlib import Path

logger = logging.getLogger("tyleax")

REG_SUBKEY = r"Software\Microsoft\Windows NT\CurrentVersion\Fonts"
FOLDER_NAME = "Tyleax"  # subfolder inside the OS font directory - keeps our files separable
INSTALLABLE_FORMATS = ("ttf", "otf", "ttc")
WEB_FORMATS = ("woff", "woff2")
FC_CACHE_TIMEOUT_SECONDS = 60


class ActivationError(Exception):
    """The font couldn't be made available. The message is meant for the
    person using the app, not for a log file."""


# -- platform ------------------------------------------------------------------------


def _system() -> str:
    return platform.system()


def current_platform() -> str:
    """"windows", "macos", or "linux" (which also covers other POSIX
    systems - they all rely on fontconfig)."""
    system = _system()
    if system == "Windows":
        return "windows"
    if system == "Darwin":
        return "macos"
    return "linux"


def activated_dir(data_dir: Path) -> Path:
    """Where Windows activations live (inside the app's own data directory)."""
    return data_dir / "activated"


def user_font_dir() -> Path:
    """The per-user font folder macOS/Linux read installed fonts from."""
    if current_platform() == "macos":
        return Path.home() / "Library" / "Fonts" / FOLDER_NAME
    # XDG says a relative XDG_DATA_HOME is invalid and must be ignored.
    configured = os.environ.get("XDG_DATA_HOME", "")
    if configured and os.path.isabs(configured):
        base = Path(configured)
    else:
        base = Path.home() / ".local" / "share"
    return base / "fonts" / FOLDER_NAME


def install_dir(data_dir: Path) -> Path:
    """The directory this platform's activated copies are written to."""
    if current_platform() == "windows":
        return activated_dir(data_dir)
    return user_font_dir()


# -- the file itself -----------------------------------------------------------------


def _installed_files(directory: Path, font_id: str) -> list[Path]:
    """Every file we've written for this font, whatever extension it ended
    up with (a .woff2 source installs as .ttf or .otf depending on its
    outlines, so the extension can't be recomputed from the DB row)."""
    if not directory.is_dir():
        return []
    return sorted(Path(p) for p in glob.glob(str(directory / f"{glob.escape(font_id)}.*")))


def is_installed(font_id: str, data_dir: Path) -> bool:
    return any(not f.name.endswith(".part") for f in _installed_files(install_dir(data_dir), font_id))


def _publish(tmp: Path, dst: Path) -> Path:
    # Written under a name no font scanner recognizes, then renamed into
    # place, so a half-written font is never picked up by the OS.
    os.replace(tmp, dst)
    return dst


def _copy_into(source: Path, directory: Path, font_id: str, ext: str) -> Path:
    dst = directory / f"{font_id}.{ext}"
    tmp = directory / f"{font_id}.{ext}.part"
    shutil.copy2(str(source), str(tmp))
    return _publish(tmp, dst)


def _unwrap_web_font(source: Path, directory: Path, font_id: str) -> Path:
    from fontTools.ttLib import TTFont

    try:
        font = TTFont(str(source))
    except Exception as exc:
        raise ActivationError(f"Could not read {source.name}: {exc}") from exc
    try:
        ext = "otf" if ("CFF " in font or "CFF2" in font) else "ttf"
        dst = directory / f"{font_id}.{ext}"
        tmp = directory / f"{font_id}.{ext}.part"
        font.flavor = None  # plain sfnt - the outlines themselves are untouched
        font.save(str(tmp))
    except Exception as exc:
        raise ActivationError(f"Could not unpack {source.name} for installation: {exc}") from exc
    finally:
        font.close()
    return _publish(tmp, dst)


def _materialize(source: Path, fmt: str, directory: Path, font_id: str) -> Path:
    if not source.is_file():
        raise ActivationError(f"The font file no longer exists: {source}")
    directory.mkdir(parents=True, exist_ok=True)
    fmt = (fmt or source.suffix.lstrip(".")).lower()
    if fmt in WEB_FORMATS:
        return _unwrap_web_font(source, directory, font_id)
    return _copy_into(source, directory, font_id, fmt if fmt in INSTALLABLE_FORMATS else "ttf")


def _remove_files(files: list[Path]) -> None:
    for f in files:
        try:
            f.unlink()
        except FileNotFoundError:
            pass
        except OSError as exc:
            logger.warning("Could not delete activated copy %s: %s", f, exc)


# -- public API ----------------------------------------------------------------------


def install_font(
    source: Path,
    font_id: str,
    font_name: str,
    format: str,
    data_dir: Path,
) -> Path:
    """Makes the font available system-wide for the current user and
    returns where its installed copy lives. Raises ActivationError (or
    OSError) on failure - and on failure leaves nothing half-installed."""
    plat = current_platform()
    dst = _materialize(source, format, install_dir(data_dir), font_id)
    try:
        if plat == "windows":
            _register_windows(dst, font_name)
        elif plat == "linux":
            _refresh_fontconfig(dst.parent)
        # macOS: nothing further - it registers files appearing in ~/Library/Fonts itself.
    except Exception:
        _remove_files(_installed_files(dst.parent, font_id))
        raise
    return dst


def uninstall_font(font_id: str, font_name: str, format: str, data_dir: Path) -> None:
    """Best-effort removal of everything install_font created. Never
    raises - deactivation is authoritative on the database row, and a
    leftover that can't be removed (file locked by another process,
    registry key deleted by hand, access denied) must not make the font
    look still-active."""
    try:
        plat = current_platform()
        directory = install_dir(data_dir)
        files = _installed_files(directory, font_id)
        if plat == "windows":
            _unregister_windows(files, font_id, font_name, data_dir)
        _remove_files(files)
        if plat == "linux" and files:
            _refresh_fontconfig(directory)
    except Exception as exc:  # pragma: no cover - defensive; never break deactivation
        logger.warning("Uninstall for font %s failed: %s", font_id, exc)


# -- Linux ---------------------------------------------------------------------------


def _refresh_fontconfig(directory: Path) -> None:
    """Asks fontconfig to rescan the directory. Best-effort: fontconfig
    also notices changes on its own the next time an application starts,
    so a missing or failing fc-cache only delays visibility - it never
    means the font wasn't installed."""
    exe = shutil.which("fc-cache")
    if not exe:
        logger.info("fc-cache not found; fonts will appear when applications next start")
        return
    try:
        subprocess.run(
            [exe, "-f", str(directory)],
            capture_output=True,
            timeout=FC_CACHE_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("fc-cache failed for %s: %s", directory, exc)


# -- Windows -------------------------------------------------------------------------


def _reg_key_name(font_name: str, ext: str) -> str:
    return f"{font_name} (OpenType)" if ext.lstrip(".").lower() == "otf" else f"{font_name} (TrueType)"


def _register_windows(dst: Path, font_name: str) -> None:
    import ctypes
    import winreg
    from ctypes import wintypes

    key_name = _reg_key_name(font_name, dst.suffix)

    # CreateKeyEx, not OpenKey: the per-user Fonts key doesn't exist on a
    # profile that has never had a per-user font installed, and OpenKey
    # would fail activation outright there.
    with winreg.CreateKeyEx(winreg.HKEY_CURRENT_USER, REG_SUBKEY, 0, winreg.KEY_SET_VALUE) as key:
        winreg.SetValueEx(key, key_name, 0, winreg.REG_SZ, str(dst))

    add = ctypes.windll.gdi32.AddFontResourceW
    add.restype = wintypes.INT  # the number of fonts added, not a BOOL
    add.argtypes = [wintypes.LPCWSTR]
    if add(str(dst)) == 0:
        # Windows rejected the file. This return value used to be ignored,
        # so a font that failed to load was recorded as activated anyway.
        _delete_registry_value(key_name)
        raise ActivationError(
            f"Windows could not load {dst.name} - the file may be damaged or not a usable font."
        )
    _notify_font_change()


def _delete_registry_value(value_name: str) -> None:
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG_SUBKEY, 0, winreg.KEY_SET_VALUE) as key:
            winreg.DeleteValue(key, value_name)
    except OSError:
        pass


def _our_registry_values(data_dir: Path, font_id: str) -> list[tuple[str, str]]:
    """Returns [(value_name, value_data)] for every registry entry under
    HKCU's Fonts key whose data points at one of our own activated copies.

    Two fonts sharing the same base file name (same family downloaded
    twice, or two different libraries with identically-named files) both
    write the same registry value name - the second activation silently
    overwrites the first. Matching by *data path* instead of by value
    name means deactivating either font removes exactly the entry that
    actually belongs to it, never the other one."""
    import winreg

    found: list[tuple[str, str]] = []
    activated = str(activated_dir(data_dir)).lower()
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, REG_SUBKEY, 0, winreg.KEY_READ) as key:
            index = 0
            while True:
                try:
                    name, data, _ = winreg.EnumValue(key, index)
                except OSError:
                    break
                index += 1
                if isinstance(data, str) and data.lower().startswith(activated) and font_id in data:
                    found.append((name, data))
    except OSError:
        pass
    return found


def _unregister_windows(files: list[Path], font_id: str, font_name: str, data_dir: Path) -> None:
    import ctypes
    import winreg
    from ctypes import wintypes

    # Anything pointing at one of our copies for this font, whatever its
    # value name - see _our_registry_values for why name isn't enough.
    for value_name, value_data in _our_registry_values(data_dir, font_id):
        try:
            with winreg.OpenKey(
                winreg.HKEY_CURRENT_USER, REG_SUBKEY, 0, winreg.KEY_SET_VALUE | winreg.KEY_QUERY_VALUE
            ) as key:
                winreg.DeleteValue(key, value_name)
        except OSError as exc:
            logger.warning("Could not delete registry value %r (%s): %s", value_name, value_data, exc)

    remove = ctypes.windll.gdi32.RemoveFontResourceW
    remove.restype = wintypes.BOOL
    remove.argtypes = [wintypes.LPCWSTR]
    for f in files:
        try:
            remove(str(f))
        except Exception as exc:
            logger.warning("RemoveFontResourceW failed for %s: %s", f, exc)

    _notify_font_change()


def _notify_font_change() -> None:
    import ctypes

    HWND_BROADCAST = 0xFFFF
    WM_FONTCHANGE = 0x001D
    ctypes.windll.user32.PostMessageW(HWND_BROADCAST, WM_FONTCHANGE, 0, 0)
