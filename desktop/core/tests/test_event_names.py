"""Every event name the core can emit must survive the Tauri bridge.

Tauri only accepts letters, digits and ``- / : _`` in an event name, so the Rust bridge (``tauri_event_name`` in
frontend/src-tauri/src/bridge.rs) and the front end (``frontend/src/core/eventName.ts``) turn ``.`` into ``:``.
That mapping is only lossless and collision-free for names shaped ``word.word`` with plain word characters -
this test keeps new events in that shape, and fails loudly if the scan stops finding any (so it can't pass vacuously).
"""
import re
from pathlib import Path

CORE = Path(__file__).resolve().parent.parent
NAME_SHAPE = re.compile(r"[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)+")
EMIT_CALL = re.compile(r'events\.emit\(\s*(?:self\.db|ctx\.db|db)\s*,\s*"([^"]+)"')
RAW_EVENT = re.compile(r'"event":\s*"([^"]+)"')


def _emitted_names() -> set[str]:
    names: set[str] = set()
    for path in CORE.rglob("*.py"):
        if "tests" in path.parts:
            continue
        text = path.read_text(encoding="utf-8")
        names |= set(EMIT_CALL.findall(text)) | set(RAW_EVENT.findall(text))
    return names


def test_the_scan_finds_the_known_events():
    names = _emitted_names()
    assert {"core.ready", "job.completed", "application.started"} <= names


def test_every_event_name_is_dotted_words_the_bridge_can_translate():
    bad = sorted(n for n in _emitted_names() if not NAME_SHAPE.fullmatch(n))
    assert bad == [], f"event names the Tauri bridge cannot translate cleanly: {bad}"
    # `core:` is the bridge's own prefix (core:log, core:disconnected); a dotted `core.x` would collide after translation
    assert not [n for n in _emitted_names() if n.replace(".", ":") in {"core:log", "core:disconnected", "core:fatal"}]
