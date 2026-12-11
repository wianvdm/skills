# Installer TUI + sandbox: spec (user-approved 2026-12-10)

> Provenance: user-approved spec for the TUI and `sandbox` command (2026-12-10); implemented in installer v1.1.

User, verbatim: "you definitely need to work on the console ui, it needs to act as a "tui" if possible, make it feel like a menu the user can go through, and be specific with the steps and the questions and the options, make it so the user cannot select answers outside the question, add colour where applicable, ect." Then: "yes i agree with this approach, as well as with the sandbox command".

Evidence: the user's second live pass, a PowerShell transcript and a Claude Code transcript (not in the repo). Line numbers below refer to the PowerShell transcript.

## Bugs to fix in the same pass
- B1 paste still answers the first free-text prompt (transcript lines 42-49): resolved by design, no free-text answers in TTY mode.
- B2 the command menu accepts anything and falls back to the default (line 302): resolved by design; non-TTY prompt mode must reject out-of-range answers and re-ask (never silently default).
- B3 printed MCP command lacks a space before `--harness` (line 182): fix command rendering + test that the printed command round-trips through PowerShell/cmd quoting.

## TUI (TTY only; zero dependencies: readline.emitKeypressEvents, raw mode, ANSI)
- Wizard with steps, header shows `step n of m · <step name>`, target and source commit:
  1. Command (status / install / remove / restore / sandbox)
  2. Skills (checkbox list: name, source version, state, what will happen, protected/kept file hints)
  3. Per-skill decisions only where needed (adopt: snapshot-then-update / leave unmanaged; conflict: override / save-mine / keep-mine; version gates; busy; linked), each option with a one-line consequence
  4. Plan review: grouped per skill with counts (replace, create, delete, keep, snapshot, pending); detail view on a key
  5. Confirm: explicit `y`; Enter alone never confirms
  6. Apply progress + result summary
  7. Setup steps (check results, external steps with exact copy-ready commands; recheck/skip/decline)
- Navigation: up/down move, space toggles, `a` all/none in lists, enter continues, esc back one step (no writes before confirm), q / ctrl-c quit (exit 130, nothing half-written).
- Only listed options are selectable; no typed answers. Input arriving before a screen finishes rendering is discarded.
- Colour by meaning: green applied/clean, yellow held/pending/conflict, red errors/stops, cyan headings/selection, dim protected/user-owned. Honour NO_COLOR and FORCE_COLOR; plain fallback when ANSI is unsupported or the terminal is too narrow/dumb.
- Screen redraw: in-place (cursor control), restores terminal state (raw mode off, cursor shown) on every exit path incl. errors and signals.
- Status as a readable table with coloured states.

## Non-TTY / non-interactive (unchanged contract)
- Flags, `--apply`, `--json`, exit codes 0/1/2/3/130 unchanged. Never shows the TUI.
- Prompt fallback (piped stdin but interactive intent): numbered options only; invalid answer -> error + re-ask (max 3), never default silently.

## `sandbox` command
- `install.mjs sandbox [--from <path>] [--seed real|empty]`: create a temp CLAUDE_CONFIG_DIR (`<tmp>/skills-sandbox-<id>/`), seed skills read-only-copied from the real target (default) or empty, set up an isolated ORCHESTRATE_STATE_DIR, then open the TUI (or run the given subcommand) against it.
- `sandbox --list`, `sandbox --clean <id|all>`, and print the env lines to reuse it in another shell (e.g. to launch `claude` against it).
- Never writes the real target; asserts the resolved target is inside the sandbox root before any write.
- `--upstream <path>` optional: use a different source checkout (for testing updates), replacing the manual clone steps.

## Tests
- Unit tests for the TUI state machine (pure reducer: keys -> state) and renderer (snapshot of rendered frames without colour).
- PTY acceptance (node-pty in a temp dir outside the repo, as before) driving real keystrokes: arrows, space, a, esc back, enter, y/n, ctrl-c at every step, pasted text and stray Enter during render (must be ignored), NO_COLOR, narrow terminal.
- Rewrite the user checklist against the TUI + sandbox command: no pasted PowerShell setup blocks.
