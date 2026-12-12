# Installer TUI + sandbox: spec (user-approved 2026-12-10)

> Provenance: user-approved spec for the TUI and `sandbox` command (2026-12-10); implemented in installer v1.1.

User, verbatim: "you definitely need to work on the console ui, it needs to act as a "tui" if possible, make it feel like a menu the user can go through, and be specific with the steps and the questions and the options, make it so the user cannot select answers outside the question, add colour where applicable, ect." Then: "yes i agree with this approach, as well as with the sandbox command".

Evidence: the user's second live pass, a PowerShell transcript and a Claude Code transcript (not in the repo). Line numbers below refer to the PowerShell transcript.

## Bugs to fix in the same pass
- B1 paste still answers the first free-text prompt (transcript lines 42-49): resolved by design, no free-text answers in TTY mode.
- B2 the command menu accepts anything and falls back to the default (line 302): resolved by design; non-TTY prompt mode must reject out-of-range answers and re-ask (never silently default).
- B3 printed MCP command lacks a space before `--harness` (line 182): fix command rendering + test that the printed command round-trips through PowerShell/cmd quoting.

## TUI (TTY only; zero dependencies: readline.emitKeypressEvents, raw mode, ANSI)
- Wizard header shows the target and the 7-character source commit (`*` when dirty), shortens a long target path in the middle, and names the command on every screen. The footer is pinned to the last row with any error above it; at 60 columns verbs drop first and `esc` and `q` stay. Flow headers use `<Command> · step k of n · <Name>` with per-flow counts:
  - Install and Remove: Skills 1 of 4, Decide 2 of 4 when needed, Plan 3 of 4, Confirm 4 of 4.
  - Update: Versions 1 of 3, Decide without a step number, Plan 2 of 3, Confirm 3 of 3.
  - Restore: Skills 1 of 4, Snapshot 2 of 4, Decide without a step number, Plan 3 of 4, Confirm 4 of 4.
  - Check: Versions 1 of 1. Configure: Skill 1 of 2, Done 2 of 2.
  - Applying, Done and Setup use activity headers without a wizard step number. Setup adds its own `Setup · k of n · skill/step` position. Non-apply confirms use `<Command> · Confirm`.
- Command menu: status / check / update / install / remove / restore / configure / sandbox, each with a description. A state line reads `12 available · 1 installed · 2 on disk, not tracked`, from a local scan with no network call. Commands with nothing to act on (Update, Remove and Configure with nothing installed; Restore with no saved copies) are disabled with a reason; Check stays enabled for the installer version check. An unreadable install record shows `Install record unreadable: <reason>` instead of counts. Up and down skip disabled rows. Focus starts on Status.
- Menu loop (TUI only): after a menu-chosen Status, Check and recoverable errors (a usage or state error the installer reports, not a crash; shown on `<Command> · Cannot continue`), the footer is `enter back to menu · q quit`. Enter returns to the menu with earlier summary lines cleared; `q` ends the run with the last command's exit code and, after an error, prints `Error: <reason>` above `Exit: n`. `q` at a menu that ran nothing exits 130. Write-command Done screens (including an Update with nothing to update), Confirm cancel, explicit subcommands, `--json`, non-interactive runs and the numbered fallback do not loop (decision-tree.md 6.0).
- Help: `?` opens a full-screen notice with the keys and a short glossary.
- Skills: checkbox table under a header (Skill, Version, On this machine, If selected) using the glossary's state words, with `n of m selected` on the prompt line. Selectable rows keep normal weight and a checked box is green; an empty submit says `! Select at least one skill.` Protected/kept file hints sit below. Remove makes only actionable skills selectable and disables skills not installed by this tool with a reason.
- Blocked plan: show the reason on a `<Command> · Cannot continue` notice instead of a dead-end plan review. Install, Remove and Restore use `enter back to skills · q quit`; Update uses `enter close · q quit`, the same footer as an explicit `check` or `update`. Enter returns only to the picker for Install, Remove and Restore. `q` exits 2 and retains the reason in the main-screen summary.
- Decisions: one screen per needed adoption, conflict, version-gate, busy or linked decision. Each shows `Decision k of n · skill`, a consequence under every option and `(default)` on the default. Adoption and conflict screens also show the differing or conflicting files and human labels:
  - Adoption: `Save my copy, then install vX` / `Leave it as it is`.
  - Conflict: `Use the new version (my changes are overwritten)` / `Save my copy, then update` / `Keep my files (skip this update)`.
  - Repeated adoption and conflict decisions add `Same answer for the remaining N skills` after the default. Space toggles the row; the chosen answer is still recorded separately for every skill. Long differing-file lists page with PgUp/PgDn while every option, consequence and explanation stays visible when the terminal has room for them; otherwise the options window around the focused row.
- Check / Update: the Versions screen lists installed and new versions in aligned columns. Update uses `Update · step 1 of 3 · Versions`. Before remote work, write and await `Checking <remote-or-source> for new versions...` (a local `--source` names its path). Update plan rows and its result show `from -> to`. An explicit `check` or `update` that ends read-only shows `enter close · q quit`. Chosen from the menu, Status and Check show `enter back to menu · q quit` instead (Menu loop); an Update with nothing to update keeps `enter close · q quit` and ends the run.
- Check / Update phase: a dim `esc stop · q quit` line sits below the phase line. On a colour TTY the phase line carries an ASCII spinner prefix (`| / - \`) redrawn every 100 ms, with each write awaited and only the first frame clearing the screen. Under `NO_COLOR` it is drawn once, static. Esc, q and Ctrl-C abort the git work and exit 130 with nothing written; other keys are ignored. The numbered fallback and non-interactive runs print the static line; `--json` prints none.
- Plan review: a totals sentence first, then a Skill, Action, Version, Files table. Files lists only non-zero counts as `+new ~replaced -deleted`, plus `copy saved` when applicable, with a legend line; the longest row fits 80 columns. `d` opens the detail, which splits kept files into unchanged, yours and extra and adds conflicts and versions. A scroll hint shows only on overflow.
- Confirm: `Apply this plan to <target>?`, or `Remove n skills from <target>?` for Remove, with per-skill counts and target recap. Rows are `y Apply now`, `n Cancel, change nothing` and `esc Back to the plan`. Enter shows `! Press y to apply or n to cancel.`; there is no standing Enter-alone hint.
- Apply: write and await `Checking files...` before validation and staging, then show progress and a result summary.
- Result: tone result rows green/yellow/red while keeping their text labels. Leaving prints one coloured `Exit: n` on the main screen, with the skip reason when applicable. `q` before apply prints `Quit. Nothing was changed.`; Ctrl-C during apply prints `Stopped. Nothing is left half-written.`; cancelling prints `Cancelled. Nothing was changed.` The `Next` list is numbered. The MCP reconnect notice stays outside `Next` and appears in human output only when an external step changed; JSON retains it in `result.notices`. Point preset hints at Configure. Done does not wait for a key and shows no key footer.
- Setup: check results and external steps with exact copy-ready commands. Say `Run this in another terminal.` Wrap `Run:` and `Undo:` commands without cutting them. PgUp/PgDn scroll the command payload; up/down move through `I ran it, check again` / `Skip for now` / `Never ask again`, with the skip and decline consequences visible.
- Navigation: up/down move, space toggles, `a` all/none in lists, enter continues, esc back one step with earlier answers kept (no writes before confirm; Back from Restore review returns to the snapshot picker), q / ctrl-c quit (exit 130, nothing half-written), except `q` on Cannot continue exits 2.
- Only listed options are selectable; no typed answers. Input arriving before a screen finishes rendering is discarded.
- Colour by meaning: green applied/installed, yellow update skipped/new version waiting/conflict, red errors/stops, cyan headings/selection, dim yours (never overwritten) and not part of the skill. Honour NO_COLOR and FORCE_COLOR; FORCE_COLOR does not imply alt-screen support. Inline errors start with `! ` so they read without colour. Plain fallback when ANSI is unsupported or the terminal is too narrow/dumb.
- Screen redraw: in-place (cursor control), restores terminal state (raw mode off, cursor shown) on every exit path incl. errors and signals.
- Status as a readable table with coloured states.

## Non-TTY / non-interactive (unchanged contract)
- Flags, `--apply`, `--json`, exit codes 0/1/2/3/130 unchanged. Never shows the TUI. Human phase lines go to stderr so stdout stays parseable; JSON emits no phase line.
- Prompt fallback (piped stdin but interactive intent, or `--no-tui` / `SKILLS_NO_TUI=1` or `true`): each prompt states its allowed answers up front, e.g. `Skills (numbers separated by commas, or a for all):`; numbered options only; invalid answer -> error + re-ask (max 3), never default silently. Confirm accepts the displayed `1` / `2` as well as `y` / `n`; its error lists the same accepted inputs.

## `sandbox` command
- `install.mjs sandbox [--from <path>] [--seed real|empty]`: create a temp CLAUDE_CONFIG_DIR (`<tmp>/skills-sandbox-<id>/`), seed skills read-only-copied from the real target (default) or empty, set up an isolated ORCHESTRATE_STATE_DIR, then open the TUI (or run the given subcommand) against it.
- `sandbox --list`, `sandbox --clean <id|all>`, and print the env lines to reuse it in another shell (e.g. to launch `claude` against it).
- Never writes the real target; asserts the resolved target is inside the sandbox root before any write.
- `--upstream <path>` optional: use a different source checkout (for testing updates), replacing the manual clone steps.

## Tests
- Unit tests for the TUI state machine (pure reducer: keys -> state) and renderer (snapshot of rendered frames without colour).
- PTY acceptance (node-pty in a temp dir outside the repo, as before) driving real keystrokes: arrows, space, a, esc back, enter, y/n, ctrl-c at every step, pasted text and stray Enter during render (must be ignored), NO_COLOR, narrow terminal.
- Rewrite the user checklist against the TUI + sandbox command: no pasted PowerShell setup blocks.
