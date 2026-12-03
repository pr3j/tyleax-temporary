"""
Tyleax Core - Prompt Library: variable substitution & built-in prompts (Stage 9)

Part 10: "Prompts support variables so they can adapt to different
projects." A saved prompt's text can contain `{{variableName}}`
placeholders; sending it fills each one in from a supplied dict.
Deliberately different syntax from Stage 8's `$var.NAME` (automation's
own run-scoped variables) - a saved AI prompt and a workflow variable
are different concepts a user might reasonably use in the same
sentence, and sharing one syntax between them would blur that.

Part 10 also describes a separate "AI Tools" list (Summarize notes,
Explain OpenType features, ...) alongside the Prompt Library. Both are
the same underlying thing - a reusable template with variables - so
the "tools" ship as `is_builtin` prompts rather than a second
mechanism; see architecture.md's Stage 9 section for the reasoning.
"""

from __future__ import annotations

import json
import re
from typing import Any

from core.database.db import Database

_VARIABLE_PATTERN = re.compile(r"\{\{(\w+)\}\}")


def extract_variables(prompt_text: str) -> list[str]:
    """Every distinct {{name}} found, in first-seen order - tells the
    Prompt Library UI which fields to collect for a given prompt."""
    seen: list[str] = []
    for match in _VARIABLE_PATTERN.finditer(prompt_text):
        name = match.group(1)
        if name not in seen:
            seen.append(name)
    return seen


def render_prompt(prompt_text: str, variables: dict[str, Any]) -> str:
    """Fills in every {{name}} with a supplied value; a placeholder
    with no value is left exactly as written rather than silently
    blanked - a missing variable should look like a missing variable."""

    def _replace(match: "re.Match[str]") -> str:
        name = match.group(1)
        return str(variables[name]) if name in variables else match.group(0)

    return _VARIABLE_PATTERN.sub(_replace, prompt_text)


# Part 10 names these across two sections (Prompt Library's own
# examples, and the separate "AI Tools" list) - combined here since
# both are just saved prompts with variables.
BUILTIN_PROMPTS: list[dict[str, str]] = [
    {
        "name": "Font Pairing Critique",
        "category": "Typography",
        "prompt_text": (
            "Critique the font pairing attached as context for {{projectName}}. Consider contrast, "
            "voice, legibility at the intended sizes, and whether the pairing reinforces or fights the "
            "brand's tone. Suggest one alternative pairing if you see a clear improvement."
        ),
    },
    {
        "name": "Branding Review",
        "category": "Branding",
        "prompt_text": (
            "Review the attached brand system for {{projectName}} as a whole - typography, color, and "
            "voice together. Point out anywhere the pieces feel inconsistent with each other, and "
            "anywhere the system is genuinely strong."
        ),
    },
    {
        "name": "Readability Analysis",
        "category": "Typography",
        "prompt_text": (
            "Assess the readability of the attached font(s) for {{useCase}} (e.g. body text at "
            "small sizes, a headline, a dense data table). Note any specific letterforms or spacing "
            "concerns for the languages this will be set in."
        ),
    },
    {
        "name": "Naming Ideas",
        "category": "Branding",
        "prompt_text": (
            "Suggest 10 name directions for {{projectName}}, a {{projectDescription}}. Group them by "
            "tone (e.g. playful, authoritative, minimal) and briefly say why each fits."
        ),
    },
    {
        "name": "Copy Refinement",
        "category": "Copywriting",
        "prompt_text": (
            "Refine the following copy for tone and clarity, keeping the same meaning and length "
            "roughly the same:\n\n{{copyText}}"
        ),
    },
    {
        "name": "Accessibility Review",
        "category": "Accessibility",
        "prompt_text": (
            "Review the attached brand system or comparison for accessibility concerns - color "
            "contrast, minimum type size for body text, and any letterforms that could be ambiguous "
            "at small sizes or for readers with low vision."
        ),
    },
    {
        "name": "Summarize Notes",
        "category": "Tools",
        "prompt_text": "Summarize the attached journal entries and notes into a few key takeaways.",
    },
    {
        "name": "Generate Documentation",
        "category": "Tools",
        "prompt_text": (
            "Turn the attached project, brand system, and typography notes into a short usage "
            "guide someone new to {{projectName}} could follow."
        ),
    },
    {
        "name": "Brainstorm Directions",
        "category": "Tools",
        "prompt_text": "Given the attached context, suggest 5 different creative directions for {{projectName}}, each in one sentence.",
    },
    {
        "name": "Explain OpenType Features",
        "category": "Tools",
        "prompt_text": (
            "Explain what OpenType features the attached font likely supports based on its metadata, "
            "and what each one is useful for in practice."
        ),
    },
    {
        "name": "Compare Licensing Text",
        "category": "Tools",
        "prompt_text": (
            "Compare the licenses on the attached fonts in plain language - what each does and "
            "doesn't permit (web embedding, app bundling, modification, resale) - without giving "
            "legal advice."
        ),
    },
    {
        "name": "Draft Presentation Copy",
        "category": "Tools",
        "prompt_text": "Draft short slide copy introducing {{projectName}} to a client, based on the attached brand system and moodboard.",
    },
    {
        "name": "Translate Design Notes",
        "category": "Tools",
        "prompt_text": "Translate the attached notes into {{targetLanguage}}, keeping typography and design terminology accurate rather than literal.",
    },
]


def seed_builtin_prompts(db: Database) -> int:
    """Idempotent - safe to call on every startup, same pattern as
    plugins.discover(). Only inserts prompts that don't already exist
    by name; never touches one a user has edited or deleted (deleting
    a built-in prompt is a real, respected choice, not something this
    re-seeds back)."""
    inserted = 0
    existing_names = {
        row["name"] for row in db.query("SELECT name FROM ai_prompts WHERE is_builtin = 1")
    }
    deleted_names: set[str] = set()
    deleted_row = db.query_one("SELECT value FROM settings WHERE key = 'ai.deletedBuiltinPrompts'")
    if deleted_row and deleted_row["value"]:
        try:
            deleted_names = set(json.loads(deleted_row["value"]))
        except (json.JSONDecodeError, TypeError):
            deleted_names = set()

    for prompt in BUILTIN_PROMPTS:
        if prompt["name"] in existing_names or prompt["name"] in deleted_names:
            continue
        variables = extract_variables(prompt["prompt_text"])
        db.execute(
            "INSERT INTO ai_prompts (id, name, category, prompt_text, variables, is_builtin) "
            "VALUES (?, ?, ?, ?, ?, 1)",
            (Database.new_id(), prompt["name"], prompt["category"], prompt["prompt_text"], json.dumps(variables)),
        )
        inserted += 1
    return inserted
