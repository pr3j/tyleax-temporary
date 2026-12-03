"""
Pangram Notes - an example Tyleax plugin (Stage 8 reference implementation)

Demonstrates the full Plugin SDK loop end to end: a manifest declaring
one permission, a register() function receiving a PluginContext scoped
to exactly that permission, and one action a Workflow Builder can pick
the same way it picks any built-in action - as "pangram-notes.setPangramNote"
through the automation `plugin.run` action, or directly via the
`plugin.runAction` RPC method for manual testing.

This is intentionally small. It exists to prove the loop works, not to
be a feature. See documentation/architecture.md's Stage 8 section for
what a real plugin ecosystem would still need (process isolation,
signing, versioned updates, a marketplace) that this deliberately
doesn't attempt.
"""

import random

PANGRAMS = [
    "The quick brown fox jumps over the lazy dog.",
    "Pack my box with five dozen liquor jugs.",
    "How vexingly quick daft zebras jump!",
    "Waltz, bad nymph, for quick jigs vex.",
    "Sphinx of black quartz, judge my vow.",
    "The five boxing wizards jump quickly.",
]


def register(context):
    """Called once when the plugin is loaded (on startup, and again
    whenever Plugin Manager changes its enabled/granted state).
    `context` exposes only what this plugin's manifest requested and
    the user actually granted: since the manifest asks for
    `database.write` (and `automation.actions`, which is what makes
    this function's return value visible to the Workflow Builder at
    all), `context.db` is a real Database and `context.can_write` is
    True here - without the database.write grant, `context.db` would
    be None and this action would have nothing to write with."""

    def set_pangram_note(params):
        font_id = params.get("fontId")
        if not font_id:
            raise ValueError('"setPangramNote" needs a fontId.')
        if context.db is None or not context.can_write:
            raise PermissionError('"pangram-notes" needs database.write to do this.')

        pangram = random.choice(PANGRAMS)
        context.db.execute("UPDATE fonts SET user_notes = ? WHERE id = ?", (pangram, font_id))
        context.logger.info("Set a pangram note on font %s", font_id)
        return {"fontId": font_id, "note": pangram}

    return {"setPangramNote": set_pangram_note}
