"""
Font activation across Windows, macOS and Linux.

Until this existed, activation was Windows-only (an unconditional
`import winreg`) and its only tests lived behind a fixture that required a
literal C:/Windows/Fonts - so on any other machine the feature neither
worked nor was ever exercised.

Linux and macOS are tested for real (actual files, and for Linux actual
fontconfig where available). Windows can't be run here, so its backend is
exercised against faithful in-memory fakes of `winreg` and
`ctypes.windll`; that covers the logic - what gets registered, what gets
rolled back, which entries uninstall may touch - if not the OS itself.
"""

from __future__ import annotations

import ctypes
import logging
import os
import shutil
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

from core.database.db import Database
from core.engine import runtime_dirs
from core.engine.errors import CoreError
from core.engine.methods import fonts as font_methods
from core.engine.methods import library as library_methods
from core.fonts import activation, scanner

LIBERATION = Path("/usr/share/fonts/truetype/liberation")
SANS = LIBERATION / "LiberationSans-Regular.ttf"
CFF_OTF = Path("/usr/share/fonts/truetype/baskerville/GFSBaskerville.otf")


def _need(path: Path):
    if not path.exists():
        pytest.skip(f"{path} not available in this environment")


@pytest.fixture
def sans() -> Path:
    _need(SANS)
    return SANS


# -- environments ------------------------------------------------------------------------


@pytest.fixture
def linux(monkeypatch, tmp_path):
    monkeypatch.setattr(activation, "_system", lambda: "Linux")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    # On Windows Path.home() reads USERPROFILE, not HOME - without this the
    # faked-linux install would write into the real user profile.
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
    monkeypatch.setenv("HOMEDRIVE", "")
    monkeypatch.setenv("HOMEPATH", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))
    refreshed: list[Path] = []
    monkeypatch.setattr(activation, "_refresh_fontconfig", lambda d: refreshed.append(d))
    return SimpleNamespace(
        font_dir=tmp_path / "xdg" / "fonts" / activation.FOLDER_NAME, refreshed=refreshed, home=tmp_path / "home"
    )


@pytest.fixture
def macos(monkeypatch, tmp_path):
    monkeypatch.setattr(activation, "_system", lambda: "Darwin")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    # Same as the linux fixture: Path.home() on Windows honours USERPROFILE.
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))
    monkeypatch.setenv("HOMEDRIVE", "")
    monkeypatch.setenv("HOMEPATH", str(tmp_path / "home"))
    refreshed: list[Path] = []
    monkeypatch.setattr(activation, "_refresh_fontconfig", lambda d: refreshed.append(d))
    return SimpleNamespace(
        font_dir=tmp_path / "home" / "Library" / "Fonts" / activation.FOLDER_NAME, refreshed=refreshed
    )


class _Key:
    def __init__(self, values: dict):
        self.values = values

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


class _FakeWinreg:
    """In-memory stand-in for the parts of winreg activation.py uses."""

    HKEY_CURRENT_USER = "HKCU"
    KEY_SET_VALUE = 0x2
    KEY_QUERY_VALUE = 0x1
    KEY_READ = 0x20019
    REG_SZ = 1

    def __init__(self, fonts_key_exists: bool = True):
        self.keys: dict[str, dict[str, str]] = {activation.REG_SUBKEY: {}} if fonts_key_exists else {}

    def CreateKeyEx(self, hive, path, reserved, access):
        return _Key(self.keys.setdefault(path, {}))

    def OpenKey(self, hive, path, reserved, access):
        if path not in self.keys:
            raise FileNotFoundError(path)
        return _Key(self.keys[path])

    def SetValueEx(self, key, name, reserved, typ, data):
        key.values[name] = data

    def DeleteValue(self, key, name):
        if name not in key.values:
            raise FileNotFoundError(name)
        del key.values[name]

    def EnumValue(self, key, index):
        items = list(key.values.items())
        if index >= len(items):
            raise OSError("no more data")
        name, data = items[index]
        return name, data, self.REG_SZ

    @property
    def fonts(self) -> dict[str, str]:
        return self.keys.get(activation.REG_SUBKEY, {})


class _WinFn:
    def __init__(self, result: int = 1):
        self.result = result
        self.calls: list[tuple] = []
        self.restype = None
        self.argtypes = None

    def __call__(self, *args):
        self.calls.append(args)
        return self.result


def _install_fake_windows(monkeypatch, *, fonts_key_exists=True, add_result=1):
    winreg = _FakeWinreg(fonts_key_exists)
    windll = SimpleNamespace(
        gdi32=SimpleNamespace(AddFontResourceW=_WinFn(add_result), RemoveFontResourceW=_WinFn(1)),
        user32=SimpleNamespace(PostMessageW=_WinFn(1)),
    )
    monkeypatch.setattr(activation, "_system", lambda: "Windows")
    monkeypatch.setitem(sys.modules, "winreg", winreg)
    monkeypatch.setattr(ctypes, "windll", windll, raising=False)
    return SimpleNamespace(winreg=winreg, windll=windll)


@pytest.fixture
def windows(monkeypatch):
    return _install_fake_windows(monkeypatch)


def _install(sans, font_id="font-1", name="Liberation Sans", fmt="ttf", *, data_dir):
    return activation.install_font(source=sans, font_id=font_id, font_name=name, format=fmt, data_dir=data_dir)


# -- Linux ---------------------------------------------------------------------------------


def test_linux_install_copies_into_the_xdg_fonts_dir_and_refreshes_fontconfig(sans, linux, tmp_path):
    dst = _install(sans, data_dir=tmp_path / "data")

    assert dst == linux.font_dir / "font-1.ttf"
    assert dst.read_bytes() == sans.read_bytes()
    assert linux.refreshed == [linux.font_dir]
    assert activation.is_installed("font-1", tmp_path / "data")
    assert not list(linux.font_dir.glob("*.part")), "no temp file may be left where a scanner could see it"


def test_linux_uninstall_removes_the_copy_and_refreshes_again(sans, linux, tmp_path):
    _install(sans, data_dir=tmp_path / "data")
    linux.refreshed.clear()

    activation.uninstall_font("font-1", "Liberation Sans", "ttf", tmp_path / "data")

    assert not (linux.font_dir / "font-1.ttf").exists()
    assert not activation.is_installed("font-1", tmp_path / "data")
    assert linux.refreshed == [linux.font_dir]


def test_linux_uninstall_only_touches_its_own_font(sans, linux, tmp_path):
    _install(sans, font_id="font-a", data_dir=tmp_path / "data")
    _install(sans, font_id="font-b", data_dir=tmp_path / "data")

    activation.uninstall_font("font-a", "x", "ttf", tmp_path / "data")

    assert not (linux.font_dir / "font-a.ttf").exists()
    assert (linux.font_dir / "font-b.ttf").exists()


def test_linux_relative_xdg_data_home_is_ignored_per_the_xdg_spec(sans, linux, monkeypatch, tmp_path):
    monkeypatch.setenv("XDG_DATA_HOME", "relative/path")
    dst = _install(sans, data_dir=tmp_path / "data")
    assert dst.parent == linux.home / ".local" / "share" / "fonts" / activation.FOLDER_NAME


def test_missing_fc_cache_never_fails_an_install(sans, monkeypatch, tmp_path):
    monkeypatch.setattr(activation, "_system", lambda: "Linux")
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg"))
    monkeypatch.setattr(activation.shutil, "which", lambda _name: None)
    dst = _install(sans, data_dir=tmp_path / "data")  # real _refresh_fontconfig, but no fc-cache
    assert dst.exists()


def test_linux_fontconfig_really_sees_an_activated_font(sans, monkeypatch, tmp_path):
    """The whole point of activation, checked against the real thing: after
    install_font, fontconfig itself must list the font - and stop listing
    it after uninstall_font."""
    if not (shutil.which("fc-cache") and shutil.which("fc-list")):
        pytest.skip("fontconfig not installed")
    monkeypatch.setattr(activation, "_system", lambda: "Linux")
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("XDG_DATA_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path / "cache"))

    def listed() -> bool:
        out = subprocess.run(["fc-list"], capture_output=True, text=True, timeout=60, env=dict(os.environ)).stdout
        return str(tmp_path / "xdg" / "fonts" / activation.FOLDER_NAME / "font-real.ttf") in out

    assert not listed()
    _install(sans, font_id="font-real", data_dir=tmp_path / "data")
    assert listed(), "fontconfig should list the font right after activation"
    activation.uninstall_font("font-real", "Liberation Sans", "ttf", tmp_path / "data")
    assert not listed(), "fontconfig should stop listing the font after deactivation"


# -- macOS ---------------------------------------------------------------------------------


def test_macos_install_goes_into_library_fonts_and_needs_no_registration(sans, macos, tmp_path):
    dst = _install(sans, data_dir=tmp_path / "data")

    assert dst == macos.font_dir / "font-1.ttf"
    assert dst.read_bytes() == sans.read_bytes()
    assert macos.refreshed == [], "macOS registers files in ~/Library/Fonts itself; fc-cache is a Linux concern"


def test_macos_uninstall_removes_the_copy(sans, macos, tmp_path):
    _install(sans, data_dir=tmp_path / "data")
    activation.uninstall_font("font-1", "x", "ttf", tmp_path / "data")
    assert not (macos.font_dir / "font-1.ttf").exists()
    assert macos.refreshed == []


# -- web fonts, errors, rollback ---------------------------------------------------------------


def test_woff2_is_unwrapped_to_a_loadable_ttf_before_installing(sans, linux, tmp_path):
    """No OS can install a .woff2. It used to be copied byte-for-byte under
    a ".ttf" name and registered anyway - reported as activated, unusable."""
    from fontTools.ttLib import TTFont

    web = tmp_path / "web.woff2"
    font = TTFont(str(sans))
    font.flavor = "woff2"
    font.save(str(web))
    assert web.read_bytes()[:4] == b"wOF2"

    dst = _install(web, fmt="woff2", data_dir=tmp_path / "data")

    assert dst.suffix == ".ttf"
    assert dst.read_bytes()[:4] != b"wOF2", "must be a plain sfnt, not still wrapped"
    reloaded = TTFont(str(dst))
    assert "glyf" in reloaded and reloaded.flavor is None


def test_a_woff_with_cff_outlines_installs_as_otf(linux, tmp_path):
    from fontTools.ttLib import TTFont

    _need(CFF_OTF)
    web = tmp_path / "cff.woff"
    font = TTFont(str(CFF_OTF))
    font.flavor = "woff"
    font.save(str(web))

    dst = _install(web, fmt="woff", data_dir=tmp_path / "data")

    assert dst.suffix == ".otf"
    assert "CFF " in TTFont(str(dst))


def test_a_missing_source_file_is_a_clear_error_and_leaves_nothing_behind(linux, tmp_path):
    with pytest.raises(activation.ActivationError, match="no longer exists"):
        _install(tmp_path / "gone.ttf", data_dir=tmp_path / "data")
    assert not list(linux.font_dir.glob("*")) if linux.font_dir.exists() else True


def test_a_failure_after_copying_rolls_the_copy_back(sans, linux, monkeypatch, tmp_path):
    def boom(_directory):
        raise RuntimeError("fontconfig exploded")

    monkeypatch.setattr(activation, "_refresh_fontconfig", boom)
    with pytest.raises(RuntimeError):
        _install(sans, data_dir=tmp_path / "data")
    assert not list(linux.font_dir.glob("*")), "a failed activation must not leave a half-installed font"


# -- Windows (against fakes of winreg / ctypes.windll) ----------------------------------------------


def test_windows_install_registers_loads_and_broadcasts(sans, windows, tmp_path):
    data = tmp_path / "data"
    dst = _install(sans, data_dir=data)

    assert dst == data / "activated" / "font-1.ttf"
    assert windows.winreg.fonts == {"Liberation Sans (TrueType)": str(dst)}
    assert windows.windll.gdi32.AddFontResourceW.calls == [(str(dst),)]
    assert windows.windll.user32.PostMessageW.calls, "open applications must be told the font list changed"


def test_windows_creates_the_per_user_fonts_key_if_it_does_not_exist(sans, monkeypatch, tmp_path):
    """The HKCU Fonts key is absent on a profile that's never had a per-user
    font; OpenKey (what this used) fails activation outright there."""
    env = _install_fake_windows(monkeypatch, fonts_key_exists=False)
    dst = _install(sans, data_dir=tmp_path / "data")
    assert env.winreg.fonts == {"Liberation Sans (TrueType)": str(dst)}


def test_windows_rejected_font_is_an_error_and_fully_rolled_back(sans, monkeypatch, tmp_path):
    """AddFontResourceW returns how many fonts it loaded; 0 is failure. The
    return value used to be ignored, so a font Windows refused was recorded
    as activated anyway."""
    env = _install_fake_windows(monkeypatch, add_result=0)
    with pytest.raises(activation.ActivationError, match="could not load"):
        _install(sans, data_dir=tmp_path / "data")

    assert env.winreg.fonts == {}, "the registry entry must be removed again"
    assert not activation.is_installed("font-1", tmp_path / "data"), "and so must the copied file"


def test_windows_uninstall_removes_registry_entry_resource_and_file(sans, windows, tmp_path):
    data = tmp_path / "data"
    dst = _install(sans, data_dir=data)
    windows.windll.user32.PostMessageW.calls.clear()

    activation.uninstall_font("font-1", "Liberation Sans", "ttf", data)

    assert windows.winreg.fonts == {}
    assert windows.windll.gdi32.RemoveFontResourceW.calls == [(str(dst),)]
    assert not dst.exists()
    assert windows.windll.user32.PostMessageW.calls


def test_windows_uninstall_never_removes_another_fonts_same_named_entry(sans, windows, tmp_path):
    """Two fonts with the same base name write the same registry value name,
    so the second silently overwrites the first. Deactivating the first must
    not delete the entry that now belongs to the second."""
    data = tmp_path / "data"
    _install(sans, font_id="font-a", name="Arial", data_dir=data)
    dst_b = _install(sans, font_id="font-b", name="Arial", data_dir=data)
    assert windows.winreg.fonts == {"Arial (TrueType)": str(dst_b)}  # b overwrote a

    activation.uninstall_font("font-a", "Arial", "ttf", data)

    assert windows.winreg.fonts == {"Arial (TrueType)": str(dst_b)}, "font-b's entry must survive"
    assert dst_b.exists()


def test_windows_uninstall_finds_a_copy_whose_extension_differs_from_the_source(sans, windows, tmp_path):
    """A .woff2 installs as .ttf/.otf, so uninstall can't recompute the file
    name from the stored format - it has to find it by font id."""
    from fontTools.ttLib import TTFont

    web = tmp_path / "w.woff2"
    font = TTFont(str(sans))
    font.flavor = "woff2"
    font.save(str(web))
    data = tmp_path / "data"
    dst = _install(web, fmt="woff2", data_dir=data)
    assert dst.suffix == ".ttf"

    activation.uninstall_font("font-1", "Liberation Sans", "woff2", data)

    assert not dst.exists()
    assert windows.winreg.fonts == {}


# -- through the RPC layer ---------------------------------------------------------------------


@pytest.fixture
def db(tmp_path):
    database = Database(tmp_path / "test.db")
    yield database
    database.close()


@pytest.fixture
def library(db: Database, tmp_path):
    _need(SANS)
    root = tmp_path / "lib"
    root.mkdir()
    shutil.copy2(SANS, root / "LiberationSans-Regular.ttf")
    created = library_methods.create(db, {"name": "T", "rootPath": str(root)})["library"]
    scanner.scan_library(db, created["id"], logging.getLogger("test"))
    return db.query_one("SELECT * FROM fonts WHERE library_id = ?", (created["id"],))


def test_rpc_activate_installs_and_deactivate_removes(db, library, linux):
    font_id = library["id"]
    result = font_methods.activate(db, {"id": font_id})["font"]

    installed = linux.font_dir / f"{font_id}.ttf"
    assert installed.exists()
    assert result["activatedAt"] and result["activationCount"] == 1

    after = font_methods.deactivate(db, {"id": font_id})["font"]
    assert not installed.exists()
    assert after["activatedAt"] is None


def test_rpc_delete_of_an_activated_font_uninstalls_it_first(db, library, linux):
    font_id = library["id"]
    font_methods.activate(db, {"id": font_id})
    installed = linux.font_dir / f"{font_id}.ttf"
    assert installed.exists()

    font_methods.delete(db, {"id": font_id})

    assert not installed.exists(), "deleting an active font must not leave it installed system-wide"


def test_rpc_activate_with_a_missing_file_fails_cleanly_without_marking_it_active(db, library, linux):
    Path(library["file_path"]).unlink()

    with pytest.raises(CoreError) as excinfo:
        font_methods.activate(db, {"id": library["id"]})

    assert "no longer exists" in str(excinfo.value.reason)
    assert "Administrator" not in str(excinfo.value.suggestion), "that advice is Windows-only (and wrong there too)"
    row = db.query_one("SELECT activated_at FROM fonts WHERE id = ?", (library["id"],))
    assert row["activated_at"] is None
