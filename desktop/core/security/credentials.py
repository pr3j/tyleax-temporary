"""
Tyleax Core - Credential Store (Stage 9)

Part 14 is explicit: API keys and other secrets are "stored securely
using the operating system's secure credential storage whenever
available" and "never written to plain-text configuration files."
This module is the one place in the codebase that touches a secret.

Two backends, tried in this order:

  1. The OS keychain via the `keyring` package (macOS Keychain, Windows
     Credential Manager, Linux Secret Service) - the spec-preferred
     path, and the one a real desktop install should use.
  2. A local encrypted file (Fernet symmetric encryption, key material
     in a separate 0600 file under data/) when no OS keyring backend
     is available.

Stage 10 cross-platform note: that "0600" is a POSIX permission mode.
`os.open(..., 0o600)` below (used to create both the key file and the
fallback store atomically at that mode, never write-then-chmod - see
`_write_private_bytes()`) has real effect on macOS and Linux; on
Windows, the mode bits collapse to a much simpler read-only toggle - it
cannot express "owner-only" the way POSIX modes do, so the call is
harmless but doesn't add the protection its POSIX counterpart does. In
practice this rarely matters: backend #1 (Windows Credential Manager) is
what a normal Windows install uses, so backend #2 activating there at
all is already the unusual case. Worth a real Windows-native ACL fix if
that stops being true - not attempted here, since verifying anything
Windows-specific isn't possible from this environment either.

Backend #2 isn't a hypothetical fallback included for completeness -
it's the ONLY path this development environment can actually exercise.
Confirmed directly, not assumed: a headless Linux sandbox with no
Secret Service daemon running raises `keyring.errors.NoKeyringError`
the moment `keyring` is actually used, rather than silently degrading.
`backend_name()` reports which one is active so this is never silently
ambiguous - Settings > Security (Part 14, not built this stage) would
surface this directly once it exists.

Either way, nothing sensitive is ever written to the sqlite database
or to any plain-text file - that half of Part 14's requirement holds
unconditionally, regardless of which backend ends up active.
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
from typing import Optional

_logger = logging.getLogger("tyleax.security")

SERVICE_NAME = "tyleax-ai-provider"
# Keys saved before the rename live in the OS keychain under this service
# name. Never drop it: get_secret() uses it to move those keys across, so
# the rename doesn't silently lose a user's saved API keys.
LEGACY_SERVICE_NAME = "tyly-ai-provider"


def _write_private_bytes(path: Path, data: bytes) -> None:
    """Writes `data` to `path` as owner-read/write-only from the moment
    the file is created - never write-then-chmod, which leaves a real
    (if brief) window where the file exists at the OS default mode
    (typically 0o644, world-readable) before being locked down. Confirmed
    directly: a plain write_bytes() + os.chmod() sequence measurably
    produces that window; passing the mode to os.open() at creation does
    not. On Windows this carries the same caveat already documented for
    os.chmod on _key_path below - the mode bits collapse to a much
    simpler read-only toggle there, so this doesn't add meaningfully to
    what backend #1 (Windows Credential Manager) already provides.
    """
    fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(data)


class CredentialStore:
    def __init__(self, data_dir: Path):
        self.data_dir = data_dir
        self._fallback_path = data_dir / "credentials.enc"
        self._key_path = data_dir / ".credential_key"
        self._fernet = None
        self._keyring_available = self._probe_keyring()
        if not self._keyring_available:
            self._fernet = self._load_or_create_fernet()

    def _probe_keyring(self) -> bool:
        """A real probe, not a guess: ask the actual backend for a key
        that should not exist. A working backend returns None; a
        backend that can't function at all (no daemon, no supported
        storage) raises before it ever gets the chance to return
        anything, which is exactly what happens in this sandbox."""
        try:
            import keyring

            keyring.get_password(SERVICE_NAME, "__tyleax_probe__")
            return True
        except Exception as exc:  # noqa: BLE001 - any failure here means "use the fallback"
            _logger.info("OS keychain unavailable (%s); using the encrypted-file fallback.", exc.__class__.__name__)
            return False

    def _load_or_create_fernet(self):
        from cryptography.fernet import Fernet

        self._key_path.parent.mkdir(parents=True, exist_ok=True)
        if self._key_path.exists():
            key = self._key_path.read_bytes()
        else:
            key = Fernet.generate_key()
            _write_private_bytes(self._key_path, key)
        return Fernet(key)

    def backend_name(self) -> str:
        return "os-keychain" if self._keyring_available else "encrypted-file"

    def set_secret(self, key_id: str, value: str) -> None:
        if self._keyring_available:
            import keyring

            keyring.set_password(SERVICE_NAME, key_id, value)
            self._forget_legacy_copy(key_id)
            return
        store = self._read_fallback_store()
        store[key_id] = self._fernet.encrypt(value.encode("utf-8")).decode("ascii")
        self._write_fallback_store(store)

    def get_secret(self, key_id: str) -> Optional[str]:
        if self._keyring_available:
            import keyring

            value = keyring.get_password(SERVICE_NAME, key_id)
            if value is None:
                value = self._migrate_legacy_secret(key_id)
            return value
        store = self._read_fallback_store()
        encrypted = store.get(key_id)
        if encrypted is None:
            return None
        return self._fernet.decrypt(encrypted.encode("ascii")).decode("utf-8")

    def delete_secret(self, key_id: str) -> None:
        if self._keyring_available:
            import keyring

            for service in (SERVICE_NAME, LEGACY_SERVICE_NAME):
                # Both, so a deleted key can never come back via the legacy copy.
                try:
                    keyring.delete_password(service, key_id)
                except Exception:  # noqa: BLE001 - already gone is a fine outcome for a delete
                    pass
            return
        store = self._read_fallback_store()
        store.pop(key_id, None)
        self._write_fallback_store(store)

    def _migrate_legacy_secret(self, key_id: str) -> Optional[str]:
        """A key saved under the pre-rename keychain service: copy it to the
        current service, and only after that copy succeeded remove the old
        entry. If anything goes wrong the value is still returned (and the
        old entry kept), so a failed migration never loses a key."""
        import keyring

        try:
            legacy_value = keyring.get_password(LEGACY_SERVICE_NAME, key_id)
        except Exception:  # noqa: BLE001 - an unreadable legacy entry is just "no legacy key"
            return None
        if legacy_value is None:
            return None
        try:
            keyring.set_password(SERVICE_NAME, key_id, legacy_value)
        except Exception:  # noqa: BLE001
            _logger.warning("Could not copy a saved key to the new keychain service; will retry next time", exc_info=True)
            return legacy_value
        self._forget_legacy_copy(key_id)
        return legacy_value

    def _forget_legacy_copy(self, key_id: str) -> None:
        import keyring

        try:
            keyring.delete_password(LEGACY_SERVICE_NAME, key_id)
        except Exception:  # noqa: BLE001 - nothing there to delete is the normal case
            pass

    def _read_fallback_store(self) -> dict[str, str]:
        if not self._fallback_path.exists():
            return {}
        try:
            return json.loads(self._fallback_path.read_text())
        except (json.JSONDecodeError, OSError):
            return {}

    def _write_fallback_store(self, store: dict[str, str]) -> None:
        self._fallback_path.parent.mkdir(parents=True, exist_ok=True)
        _write_private_bytes(self._fallback_path, json.dumps(store).encode("utf-8"))
