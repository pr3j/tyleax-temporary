# Polish pass - Font Organizer & Basket

Four real bugs found and fixed. Nothing removed or redesigned - same UI,
same options, same workflow. Diffs below.

## 1. Organizer crash on "include near-duplicates" (`core/fonts/organizer.py`)

`_font_rows()` selected columns for `_metadata_duplicate_groups()` but left
out `width`, which that function reads (`row["width"]`). Since rows come
back as `sqlite3.Row`, reading a column that wasn't selected raises
`IndexError`. This fired every time "Also relocate same-style-but-
different-file duplicates" was checked during Preview - a very natural
thing to enable after months of collecting fonts from different sources.

**Fix:** added `fo.width` to the SELECT.

## 2. "Delete empty folders afterwards" never did anything (`core/fonts/organizer.py`)

The empty-folder prediction checked the *current* filesystem state to
decide if a folder would end up empty - but at plan time nothing has
moved yet, so the folder about to lose its only file still shows that
file sitting there. `has_content` was true almost every time, so
`emptyDirs` came back empty almost every run, and old folders just piled
up after every reorganize.

**Fix:** rewrote it to simulate the state *after* the move - subtracting
files that are departing (structure moves, duplicate relocations, license
files being moved rather than copied), processed deepest-folder-first so
a folder that goes empty also counts as "gone" for its parent's check.
Verified with a synthetic library: folders that lose all their contents
are now correctly flagged and removed.

## 3. Real font files misread as license files (`core/fonts/organizer.py`)

The license-file detector excluded `.ttf` from candidates but not
`.otf`/`.woff`/`.woff2`/`.ttc`, and its keyword list includes short
prefixes like "mit", "gpl", "ofl", "apache". A real font whose name
starts with one of those (e.g. the Google Font family "Mitr") in a
non-ttf format could get misidentified as a license file and renamed/
moved on top of its own normal organize move - two conflicting operations
on the same file.

**Fix:** excludes every font extension the organizer itself recognizes,
not just `.ttf`. Also made candidate selection deterministic (was
filesystem-iteration-order-dependent before, so which file "won" as the
license could vary between machines/runs).

## 4. Basket: fonts dropped into the wrong basket (`frontend/src/core/BasketContext.tsx`)

`addFonts()` - called every time you drag fonts onto the basket panel -
ignored which basket was active and always inserted into `baskets[0]`,
the very first basket ever created. The moment you have more than one
basket (the whole point of the feature) and switch to a different one,
dragging fonts in silently adds them to the invisible first basket
instead of the one on screen. Looks exactly like "nothing happens."

**Fix:** targets the active basket now (falling back to auto-creating one
if none exists yet), matching how `removeFont`/`clearBasket` already
behaved.

## 5. Missing permission for the window-size command (`frontend/src-tauri/`)

`lib.rs` registers four commands with Tauri's `invoke_handler`: `core_call`,
`set_window_prefs`, `apply_start_minimized`, and `apply_window_size`. Only
the first three had a permission defined and granted in
`capabilities/default.json` - `apply_window_size` (the command behind the
"default window size" picker in Settings) had neither. Same failure mode
as the `core_call` gap a prior session already found and fixed: Tauri's
permission system silently denies any command the active capability
doesn't explicitly allow, so picking anything other than "Remember my
last size" in Settings would have failed at runtime.

**Fix:** added `allow-apply-window-size` to `permissions/window-prefs.toml`
and granted it in `capabilities/default.json`, mirroring the existing
`allow-apply-start-minimized` entry exactly.

## 6. Core-engine disconnect could hang a request forever (`frontend/src-tauri/src/bridge.rs`)

Every RPC call to the Python core registers a `oneshot` sender in a
`pending` map and awaits the matching response. If the core process died
or its pipe closed while a request was still in flight, the reader loop
noticed (emitted `core:disconnected`) but never touched `pending` - so
that request's sender just sat there and its frontend `await` would hang
indefinitely instead of failing with an error the UI could show.

**Fix:** when the reader loop exits for any reason, every still-pending
request is now rejected with a `core_disconnected` error (same
`{code, message, reason, suggestion, retryable}` shape `bridge.rs` already
uses elsewhere, so `frontend/src/core/client.ts` handles it with zero
changes on that side).

Also cleaned up a duplicated doc comment left over from an earlier edit
on the `CoreBridge` struct - cosmetic, no behavior change.

---

**On verification:** items 1-4 above were verified directly (Python tests
+ a synthetic-library script; `tsc --noEmit` and `vite build` for the
frontend). Items 5 and 6 are Rust/Tauri changes I could *not* compile-
check - this sandbox only has apt's Rust 1.75 available, and Tauri 2's
current dependency tree needs edition2024 support (~1.85+), which isn't
reachable here without network access to rust-lang.org's own distribution
servers. Both changes are small, mechanical, and pattern-matched against
code elsewhere in the same files that already went through a real build
(the `allow-apply-start-minimized` permission for #5; the existing
`bridge_error`-shaped rejections in `call()` for #6) - but please run a
real `cargo check` / `tauri dev` before shipping, the same caveat the
prior session's own Stage 10 Rust work already carries.

## 7. "Reveal in file manager" only worked on Windows (`core/engine/methods/fonts.py`)

`font.revealInExplorer` - the button behind Font Manager's "show this
font's file" action - was hardcoded to `subprocess.Popen(["explorer", ...])`.
`explorer` is a Windows-only binary; on macOS or Linux this fails outright
every single time (`FileNotFoundError`, since that binary doesn't exist).

**Fix:** branches on `platform.system()` - `open -R` on macOS,
`nautilus --select` / `dolphin --select` / `nemo` (whichever is present)
on Linux, falling back to just opening the containing folder if none of
those exist. If literally no opener is found, it now raises a clear,
catchable `CoreError` instead of letting a raw exception escape. Verified
end-to-end against a real temp library on all three simulated platforms,
plus the fallback path when a font's file has gone missing since indexing.

## 8. "Enable duplicate relocation" didn't actually gate anything (`core/fonts/organizer.py`)

Same family of bug as the Basket fix from last round: the checkbox
doesn't control what it looks like it controls. The backend decided
whether to run duplicate detection/relocation purely from whether
`moveTo` held a folder path - it never checked `duplicates.enabled` at
all. The UI only *shows* the moveTo field while enabled is true, but
doesn't clear it when you uncheck the box - so: enable duplicates, type
a folder, then uncheck the master toggle, and Preview/Apply would still
detect and relocate duplicates as if it were still on, because the path
was still sitting in state.

**Fix:** the backend now checks `enabled` before even looking at
`moveTo`. Verified both ways with a synthetic library: disabled+path-set
now correctly produces zero duplicate moves; enabled+path-set still
works exactly as before.

## 9. Search engine test suite was testing an API that no longer exists (`core/tests/test_search_engine.py`)

Not a live bug - worth being precise about that. `query.run_search()`
and the `search.run` RPC both return `{"results": [...], "total": N}`,
and Font Manager's actual chart search already correctly expects exactly
that shape (confirmed in `FontManager.tsx`). But 6 of 23 tests in this
file were written against an older contract where `run_search` returned
a plain list and the RPC used a `count` key - so they were failing not
because the search engine is broken, but because e.g. `len(results) == 1`
was silently computing `len({"results": [...], "total": 1})` (which is
`2`, the number of dict keys) instead of the intended list length. One
test even threw a `TypeError` from iterating over the dict's own keys.

**Fix:** updated the 6 assertions to unwrap `["results"]`/`["total"]`
correctly. All 23 tests now pass - and importantly, unwrapping them
confirmed the actual search logic underneath (weight-range filtering,
italic flag, tag AND-matching, script coverage, match explanations) was
already correct the whole time. Two other orphaned files surfaced during
this investigation, `Search.tsx` and `SearchPlayground.tsx` - both are
deliberately dead code per `workspaces/index.tsx`'s own comment (Font
Manager's chart search superseded them), not bugs, so left untouched.

## 10. `isSerif` - the highest-weighted similarity dimension - was going missing for a lot of real fonts (`core/search/measurements.py`)

This is the one about your measuring-system question specifically. The
serif/sans detection relied entirely on the font's own PANOSE table,
which is exactly the FontBase-style limitation you were describing:
curated sets like Google Fonts tend to fill PANOSE in properly, but a
huge amount of real-world font files just leave it at all-zeros. In
testing, 2 of the 6 real fonts I checked (Poppins, Crimson Pro - neither
exotic) had PANOSE completely unset, and DejaVu's fonts use an OS/2
version too old to even carry cap-height/x-height fields at all. Since
`isSerif` carries the single largest weight in the similarity score
(0.25), losing it silently on that many fonts was a real, measurable
accuracy ceiling - even though the scoring already handles a missing
dimension gracefully (excludes and re-normalizes rather than penalizing).

**Fix:** added a raster fallback for when PANOSE declines to answer -
renders "I" and compares the ink width in a thin band at the very top/
bottom (where a serif foot flares out) against the width at the vertical
middle (the plain stem). Serif feet measured 1.7-3x the stem width
across every real serif font tested; sans faces stayed within a few
percent top to bottom.

One real methodological trap found and designed around during testing:
monospace fonts routinely give "I" small serif-like ticks purely to
disambiguate it from "l" and "1" at fixed width, regardless of whether
the typeface itself has serifs - every monospace font tested triggered a
false positive on this probe alone. The fallback explicitly skips
monospace fonts (via the `post` table's `isFixedPitch` flag) rather than
guess wrong, consistent with the existing philosophy elsewhere in this
module of returning `None` over a confident wrong answer.

Verified against 9 real fonts spanning old/new OS/2 versions, PANOSE-set
and PANOSE-unset, and monospace vs proportional: 8/9 correct after the
fix, versus 6/9 before (with 4 of those 9 previously returning no answer
at all). The one remaining miss - Liberation Mono - turns out to be the
font's *own* metadata lying: its PANOSE table explicitly declares
`bSerifStyle = 7` (serif) despite being visually sans-serif (confirmed
by rendering it), which was already wrong before this change and is
untouched by it - PANOSE answers confidently there, so the fallback
never even runs. Overriding a font's own declared metadata even when
present would be a much larger, riskier change than what was asked for
here, so I left that alone rather than build something to paper over one
mislabeled font at the risk of second-guessing correctly-labeled ones.

## 11. A crash could make a font vanish with zero trace anywhere in the UI (`core/fonts/transactions.py`, `frontend/src/components/recovery/TimeMachinePanel.tsx`)

The Time Machine transaction system has four possible outcomes for a
logged operation: `COMMITTED`, `ROLLED_BACK`, `FAILED`, and `PENDING`.
`FAILED` is specifically the crash-recovery case where, after restarting,
*neither* the file's original nor its intended new location has it -
the worst outcome the safety system tracks, and exactly the kind of
thing "undo is available whenever technically possible" exists to guard
against. But `list_history()` - the data Time Machine's UI reads - only
ever returned `COMMITTED` entries, so a `FAILED` transaction was filtered
out identically to a harmless `ROLLED_BACK` one (which genuinely didn't
change anything, fine to hide). A font could go missing during a crash
and nothing in the app would ever say so, anywhere - not a log a person
would think to check, just a font that's quietly gone.

A related, smaller inconsistency in the same file: archived transaction
files get a `FAILED_` filename prefix so a person scanning the archive
folder can spot trouble at a glance - but the check only looked for
`ROLLED_BACK`, never the literal `FAILED` status, so the actually
alarming case was the one with no visual flag at all.

**Fix:** `list_history()` now includes `FAILED` alongside `COMMITTED`
(verified with a synthetic crash-recovery scenario); the archive-filename
check now flags both statuses. On the frontend, `TimeMachinePanel.tsx`
renders a `FAILED` entry with a distinct warning style and an explanation
("crashed mid-operation and couldn't find this file... may need to be
re-imported"), and no longer shows an "Undo" button for it - undoing
requires an actual file to move back, which by definition doesn't exist
here. `tsc --noEmit` and `vite build` both clean.

While auditing this area I also found a comment in `core/database/db.py`
claiming the app uses "WAL-mode" SQLite - it doesn't; it's running in
SQLite's default rollback-journal mode, and always has been. I want to
flag this rather than bury it: turning WAL mode *on* to match the
comment would have been the wrong fix. `core/recovery/__init__.py`'s
backup and staged-restore logic relies on plain `shutil.copy2()` of the
database file, which is only safe because rollback-journal mode
guarantees the `.db` file is always complete and self-contained at rest.
WAL mode can leave a companion `-wal` file holding un-checkpointed data
alongside it - copying just the main file in that mode could silently
produce an incomplete backup, in precisely the crash scenario this
subsystem exists to protect against. I corrected the comment instead of
the behavior, and left a note explaining why, so a future pass doesn't
"fix" this into a real bug.

## 12. Automation's "Organize by Family" action never actually did anything (`core/automation/actions.py`)

A 100%-reproducible one. The action calls `plan_by_family()`, which
returns its list of moves under the key `proposedMoves` - but the action
checked `plan.get("moves")`, a key that never exists in that dict. Since
that's always falsy, the action always took the "nothing to reorganize"
early return and returned success without ever calling `apply()` -
regardless of how much real reorganizing there was to do. Any scheduled
or triggered workflow using this action was a complete no-op, silently,
every single run.

**Fix:** corrected the key name. Verified two ways: a script that
confirmed the bug end-to-end before the fix and the real move after it,
and a new permanent regression test (`test_organize_by_family_action_actually_moves_files`
in `test_automation.py`) that runs the action through a real workflow and
checks the font's file actually moved on disk - not just that the run
reported success. Confirmed the new test fails against the old code and
passes against the fix. This action had zero prior test coverage, which
is exactly how a bug this blatant went unnoticed.

## 13. A second and third copy of the Windows-only "reveal in file manager" bug (`core/engine/methods/projects.py`, new `core/engine/os_reveal.py`)

While running the full test suite (not just the files I'd been targeting)
to sanity-check everything above, two more tests failed with
`FileNotFoundError: 'explorer'` - the exact same class of bug as fix #7
from an earlier round, but a completely separate occurrence I hadn't
touched: `project.export` (Comparison Studio / Moodboards / Brand
Systems' shared "export a project snapshot" feature) reveals the
exported folder the same hardcoded, Windows-only way. It also had a
second, independent bug on top of that: `/select,` and the path were
passed as two separate subprocess arguments instead of one concatenated
argument, which - per what fix #7 already established through testing -
Explorer does not recombine, so this likely didn't even work correctly
on Windows either. And semantically, "select this file in its parent
folder" was the wrong call in the first place: `folder` here is the
export destination itself, so the correct behavior is just opening it,
the same way `reveal_in_explorer`'s own "font went missing, open the
library root instead" fallback already does.

Since this made three separate copies of the same cross-platform
branching logic (two now, plus the risk of a fourth showing up
somewhere else later), I pulled it into one shared module,
`core/engine/os_reveal.py` - `open_folder()` and `reveal_file()`, used
by both `font.revealInExplorer` and `project.export` now. Re-verified
`reveal_in_explorer`'s existing behavior is unchanged after the move
(same mocked-platform tests, same end-to-end DB test as fix #7),
confirmed the two previously-failing project-export tests now pass, and
ran the entire test suite clean: 290 passed, 13 skipped (skips are all
pre-existing - real fonts at fixed OS paths, or a Windows-only code
path). The one other failure the full run surfaced, a missing `brotli`
module for WOFF2 conversion, is confirmed to be a gap in this sandbox
alone, not the app - `brotli==1.2.0` is correctly listed in
`core/requirements.txt`; installing it made that test pass immediately.

## 14. Font Repair silently failed on the exact case it exists for (`core/fonts/repair.py`, `core/engine/methods/repair.py`, `core/fonts/scanner.py`)

Two stacked bugs, found while auditing the repair tool since it writes
to actual font files.

First: `diagnose()` checks for three name-table problems, the worst
being "Missing name table entirely." But the fix logic only ran
`if name_table is not None:` - so for that exact worst case, the whole
repair silently did nothing. `repair_to_new_file()` still reported
success and returned a "repaired" file that, when re-diagnosed, had the
identical issue it started with. There was no test covering this path -
the one existing repair test used an already-healthy font, so it never
exercised any of the actual fix logic.

Second, compounding it: `repair.apply()` never checked whether the
repair actually resolved anything before proceeding - with
`replaceOriginal: true`, it would happily swap the "repaired" (but still
broken) file into the original's place. The module's own docstring
claims "nothing is touched until the new file already exists and has
been verified" - the verification step was described but never actually
implemented.

**Fix:** `repair_to_new_file()` now creates a fresh name table via
fontTools when one doesn't exist at all, instead of skipping repair
entirely. `repair_to_new_file()` also now re-diagnoses its own output
afterward and raises a clear `RepairError` if any of the name-table
issues it specifically claims to fix are still present - a real
verification step, matching what the docstring already promised. Added
a permanent regression test (`test_repair_fixes_a_completely_missing_name_table`)
confirming a fully nameless font comes out healthy; verified it fails
against the pre-fix behavior.

Third, smaller but worth fixing while in this code: after a successful
`replaceOriginal`, the database's cached copy of that font's metadata
(family, style, weight - everything Font Manager and search actually
read) was never refreshed. The file was correctly fixed and swapped in,
but the app would keep showing the pre-repair family name until a full
separate library re-scan happened, which defeats a good chunk of the
point of repairing a "no family name" font in the first place. Added
`scanner.rescan_one()` - reuses the scanner's own existing upsert logic
for a single font rather than re-deriving it - and wired it into
`repair.apply()` right after the swap. Verified with a test that
deliberately stales the DB's cached family/style/weight before repair
and confirms they're correctly refreshed after.

Full suite: 291 passed, 13 skipped (all pre-existing skips).

## 15. The credential store's secret files had a brief window at looser permissions than intended (`core/security/credentials.py`)

Both the encrypted-file fallback's key material and its store file were
written with the normal `write_bytes()`/`write_text()` call, then
`chmod`'d to `0o600` (owner-only) *afterward*. Confirmed directly rather
than assumed: that sequence measurably creates the file at the OS
default mode first - `0o644`, world-readable - for the brief window
between the write completing and the chmod call landing. For the
fallback store itself the practical exposure is limited (its contents
are Fernet-encrypted, so a read during that window gets ciphertext), but
for the key file specifically, that IS the actual secret - the one
thing whose compromise would let someone decrypt every stored API key.

**Fix:** both writes now go through one helper, `_write_private_bytes()`,
that creates the file via `os.open()` with the `0o600` mode passed at
creation time - never a separate chmod afterward, so there's no window
where the file exists more permissively. Verified the fix is real, not
just a docstring claim: added a regression test that patches `os.chmod`
to fail loudly if it's ever called after `CredentialStore` is
constructed, confirmed it fails against the original write-then-chmod
code and passes against the fix, and confirmed both the key file and the
store file land at exactly `0o600`. Also fixed the module's own
docstring, which described the *old* `os.chmod`-based approach - it was
accurate when written but had drifted out of sync with the code.

Full suite: 292 passed, 13 skipped.

## 16. One broken schedule could permanently block every other scheduled automation (`core/automation/scheduler.py`)

`tick()` - the loop that runs every due, enabled schedule - had no error
isolation between rows at all. An exception anywhere in processing one
schedule (a corrupted `config` JSON, but just as easily a workflow
action failing for any of its own reasons) propagated straight out of
`tick()` and skipped every *other* due schedule in that same pass, no
matter how unrelated. Worse, because the failure happened before that
row's own `next_run_at` could advance, the broken schedule stayed
permanently "due" - so the exact same failure, and the exact same block
on everything sorted after it, reproduced on every tick, forever, until
someone happened to notice and fix that one schedule.

**Fix:** wrapped each row's processing in its own try/except - a failure
is now logged and isolated to that one schedule, and every other due
schedule keeps running on its normal cadence regardless. Added a
permanent regression test with a deliberately corrupted schedule inserted
*before* a healthy one (the exact ordering that used to matter), and
confirmed the healthy one still runs. Verified the test fails against
the original code and passes against the fix.

Full suite: 293 passed, 13 skipped.
