"""
Static contract tests between the frontend and the Python core.

The frontend and backend talk through string-keyed JSON-RPC, so nothing
in either language's type system links them: a method name, a parameter
key, or an action type that drifts on one side fails *silently* at
runtime - an RPC that "does nothing", a field that's always undefined,
a form field the backend never reads. Real examples this session:

  - project.export read content["image"] while every image item stores
    content["path"], so its image-copy step silently copied nothing,
    for every export, ever;
  - the Workflow Builder offered the ai.sendPrompt action but rendered
    "No configuration needed." for it, while the backend raised
    '"ai.sendPrompt" needs a providerId' on every run.

These tests parse the frontend source (no Node needed) and compare it
against the backend's own registries. They are deliberately conservative
- module-scoped, lenient about shared helpers - so a failure here is
a real mismatch, not noise. The parsers are themselves tested against
planted typos below, so a "no mismatches" result can be trusted.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(ROOT))

FRONTEND_SRC = ROOT / "frontend" / "src"
METHODS_DIR = ROOT / "core" / "engine" / "methods"

pytestmark = pytest.mark.skipif(
    not FRONTEND_SRC.is_dir(), reason="frontend/src not present in this checkout"
)

# RPC modules that pass raw params straight through to another layer - the
# keys they "read" live in those layers, so they're counted too.
DELEGATES = {
    "search.py": ["core/search/query.py", "core/search/measurements.py", "core/search/classification.py"],
    "jobs.py": ["core/jobs/handlers.py"],
    "automation.py": ["core/automation/actions.py", "core/automation/engine.py"],
    "organizer.py": ["core/fonts/organizer.py"],
}


# -- backend side ------------------------------------------------------------------


def _keys_read(source: str) -> set[str]:
    return set(re.findall(r'\.get\(\s*"(\w+)"', source)) | set(re.findall(r'\[\s*"(\w+)"\s*\]', source))


def _backend_methods() -> tuple[dict[str, Path], dict[Path, set[str]]]:
    method_module: dict[str, Path] = {}
    module_keys: dict[Path, set[str]] = {}
    for path in METHODS_DIR.glob("*.py"):
        source = path.read_text(encoding="utf-8")
        match = re.search(r"METHODS\s*=\s*\{(.*?)\n\}", source, re.S)
        if not match:
            continue
        for name in re.findall(r'"([\w.]+)"\s*:', match.group(1)):
            method_module[name] = path
        module_keys[path] = _keys_read(source)
    for filename, extras in DELEGATES.items():
        path = METHODS_DIR / filename
        for extra in extras:
            module_keys[path] |= _keys_read((ROOT / extra).read_text(encoding="utf-8"))
    return method_module, module_keys


# -- frontend side -----------------------------------------------------------------


def _match_bracket(text: str, start: int) -> int:
    """Index of the bracket closing the one at `start`, skipping strings."""
    depth, quote, i = 0, None, start
    while i < len(text):
        c = text[i]
        if quote:
            if c == "\\":
                i += 1
            elif c == quote:
                quote = None
        elif c in "\"'`":
            quote = c
        elif c in "{[(":
            depth += 1
        elif c in "}])":
            depth -= 1
            if depth == 0:
                return i
        i += 1
    return -1


def _top_level_keys(body: str) -> list[str]:
    parts, depth, quote, current = [], 0, None, ""
    for c in body:
        if quote:
            current += c
            if c == quote:
                quote = None
            continue
        if c in "\"'`":
            quote = c
            current += c
            continue
        if c in "{[(":
            depth += 1
        if c in "}])":
            depth -= 1
        if c == "," and depth == 0:
            parts.append(current)
            current = ""
        else:
            current += c
    parts.append(current)
    keys = []
    for part in parts:
        text = part.strip()
        if not text or text.startswith("...") or text.startswith("["):
            continue
        match = re.match(r'^"?(\w+)"?\s*(?::|$)', text) or re.match(r"^(\w+)$", text)
        if match:
            keys.append(match.group(1))
    return keys


def calls_with_inline_params(source: str) -> list[tuple[str, list[str], int]]:
    """[(method, param_keys, line)] for every callCore("x", { ... }) in source."""
    found = []
    for match in re.finditer(r"callCore", source):
        paren = source.find("(", match.end())
        head = re.match(r'\(\s*"([\w.]+)"\s*,\s*\{', source[paren : paren + 120]) if paren >= 0 else None
        if not head:
            continue
        brace = paren + head.end() - 1
        end = _match_bracket(source, brace)
        if end < 0:
            continue
        line = source.count("\n", 0, match.start()) + 1
        found.append((head.group(1), _top_level_keys(source[brace + 1 : end]), line))
    return found


def _frontend_files():
    return sorted(p for p in FRONTEND_SRC.rglob("*") if p.suffix in (".ts", ".tsx"))


# -- parser self-tests: a "no mismatches" result is only worth anything if the
# -- parser can actually see a mismatch ---------------------------------------------


def test_parser_sees_planted_param_typos_including_generics_and_nesting():
    snippet = (
        'await callCore("moodboard.getImage", { pth: x });\n'
        'await callCore<{ a: number }>("collection.addFont", { collectionId: x, fontID: x, nested: { ok: 1 } });\n'
        'await callCore("a.b", { ...spread, shorthand, "quoted": 1, [computed]: 2 });\n'
    )
    calls = calls_with_inline_params(snippet)
    assert calls[0][:2] == ("moodboard.getImage", ["pth"])
    assert calls[1][:2] == ("collection.addFont", ["collectionId", "fontID", "nested"])
    assert calls[2][:2] == ("a.b", ["shorthand", "quoted"])


def test_planted_typo_is_reported_against_the_real_backend():
    method_module, module_keys = _backend_methods()
    (method, keys, _line), = calls_with_inline_params('callCore("moodboard.getImage", { pth: x })')
    assert keys and keys[0] not in module_keys[method_module[method]]


# -- the real contracts --------------------------------------------------------------


def test_every_rpc_method_the_frontend_calls_exists_in_the_backend():
    method_module, _ = _backend_methods()
    missing = {}
    for path in _frontend_files():
        for match in re.finditer(r'callCore[^(]*\(\s*"([\w.]+)"', path.read_text(encoding="utf-8")):
            if match.group(1) not in method_module:
                missing.setdefault(match.group(1), set()).add(path.name)
    assert not missing, f"frontend calls RPC methods the backend doesn't register: {missing}"


def test_every_param_key_the_frontend_sends_is_read_by_the_backend_module():
    method_module, module_keys = _backend_methods()
    mismatches = []
    for path in _frontend_files():
        for method, keys, line in calls_with_inline_params(path.read_text(encoding="utf-8")):
            module = method_module.get(method)
            if module is None:
                continue
            for key in keys:
                if key not in module_keys[module]:
                    mismatches.append(f"{path.name}:{line} {method} sends {key!r}, never read in {module.name}")
    assert not mismatches, "frontend/backend parameter mismatch:\n" + "\n".join(mismatches)


def test_frontend_only_starts_job_types_the_backend_registers():
    from core.jobs.handlers import JOB_HANDLERS

    known = set(JOB_HANDLERS) | {"ai.sendMessage"}
    used = set()
    for path in _frontend_files():
        text = path.read_text(encoding="utf-8")
        used |= set(re.findall(r'(?:startJob|\.start)\(\s*"([\w.]+)"', text))
        used |= set(re.findall(r'jobType["\']?\s*[:=]\s*"([\w.]+)"', text))
    assert used <= known, f"frontend starts unregistered job types: {sorted(used - known)}"


def test_every_automation_action_the_backend_offers_is_usable_from_the_workflow_builder():
    """The builder's add-action dropdown is populated from the backend's own
    ACTIONS registry (automation.getActionTypes), so anything registered there
    is offered to the user. Each one therefore needs (a) a readable label and
    (b) config fields - otherwise the builder shows the raw type string and
    "No configuration needed." for an action that actually requires config,
    which is exactly what shipped for ai.sendPrompt."""
    from core.automation.actions import ACTIONS

    builder = (FRONTEND_SRC / "components" / "automation" / "WorkflowBuilder.tsx").read_text(encoding="utf-8")
    types_ts = (FRONTEND_SRC / "core" / "automationTypes.ts").read_text(encoding="utf-8")

    config_block = builder[builder.index("const ACTION_CONFIG_FIELDS") : builder.index("interface ActionConfigProps")]
    with_fields = set(re.findall(r'"([\w.]+)":\s*\[', config_block)) | {"delay"}
    label_block = types_ts[types_ts.index("ACTION_LABELS") :]
    with_labels = set(re.findall(r'"([\w.]+)":', label_block)) | {"delay"}

    # plugin.run is configured by ActionConfigEditor's dedicated branch, not the table.
    special_cased = {"plugin.run"}

    assert not (set(ACTIONS) - with_labels), f"actions with no UI label: {sorted(set(ACTIONS) - with_labels)}"
    unconfigurable = set(ACTIONS) - with_fields - special_cased
    assert not unconfigurable, f"actions the builder can't configure: {sorted(unconfigurable)}"
