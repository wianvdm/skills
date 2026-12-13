# Skills installer and /wian-skills-setup: handoff

Start here to resume this work in a new session or on another device. Read this file, then [tui-council.md](tui-council.md). Specs live in [specs/](specs/).

## Main objective

A first-party way to install, update and configure the skills in this repo (wianvdm/skills) for Claude Code. It must be safe for users who already have skills and their own presets. Two entry points:

- **Manual:** `npx --yes github:wianvdm/skills` (TUI), or `node installer/install.mjs <command>` from a clone. Requires Node >= 22 and git.
- **Agent-assisted:** first install through a one-line prompt pasted into any agent. After that, the `/wian-skills-setup` skill drives the installer with `--json` and asks the user only for real decisions.

The user's words, verbatim:

- "we'd need to give the user a lot of control on the skills they'd want to install, and safeguard against it overriding any presets or changes the user may have made to the skill themselves on their device. it should be able to check for updates as well, and maybe even help step through setups and installations per skill"
- "first time installation for the user has 2 options, a simple 1 line prompt to paste to an agent, or the powershell script to run the installer. this only installs the skills."
- "if the skills already exist, then there should be a `/wian-skills-setup` skill ... the agent does the actual installations and setup, and raises back to the user for the specific decisions or instructions. so the installer should have all of these capabilities baked in as well, with proper shortcuts."
- "make it feel like a menu the user can go through, and be specific with the steps and the questions and the options, make it so the user cannot select answers outside the question, add colour where applicable"
- "keep the installer and setup scripts separate from the actual skills"
- "update to the latest version of the specific skills. no need to copy the entire main, just update the specific skills where the version has changed."
- "go with update" (same command names in the installer and the skill)

## What done looks like

1. A user with nothing installed installs chosen skills from either entry point and ends with working skills in Claude Code. Verified when Claude Code's Skills panel lists them and nothing from `.skills-installer/` appears as a skill.
2. A user with existing, manually copied skills is never surprised. Per skill they choose take over (their copy saved first) or leave alone. Presets, `pools.md`, `references/models.md` and keep-listed files are never written.
3. `check` reports skills whose version changed on main. `update` fetches only those skills. Local edits trigger a per-skill choice: override with automatic backup, save my copy then update, or keep mine with upstream parked in `pending/`. Never silent loss.
4. `remove`, `restore` and snapshots work. Every apply is journaled and recoverable after a hard kill.
5. `/wian-skills-setup` covers status, check, update, install, remove, restore, configure (interview from each skill's `assets/preset.example.md`), sandbox, and plain-text intent. It never reimplements installer logic.
6. The TUI is intuitive for a first-time user (council MUST items done), works in Windows PowerShell 5.1, respects `NO_COLOR`, and has a numbered fallback for narrow or dumb terminals. Non-interactive flags, `--json` and exit codes stay stable for agents and CI.
7. Repo hygiene is enforced in CI: every skill has an installer manifest and every manifest a skill, no skill names in installer core, no comments in installer scripts, and skill content changes require a `metadata.version` bump.
8. Docs: root README plus install, usage and preset guides (separate order, not started).
9. Merged to main, and `check` verified live against GitHub (only possible after merge).

## Status at handoff (2026-12-11)

Done and verified; everything was uncommitted until this PR.

- **Installer v1.1** (`package.json` 1.1.0): commands `status`, `check`, `update`, `install`, `remove`, `restore`, `configure`, `sandbox`. Shortcuts `-y`/`--apply`, `--all`, `--skill`, `--on-conflict`, `--json`, `--source`, `--remote`, `-h`/`--help`.
- **Safety engine:** plan then apply, 17-row per-file decision table, adoption, held/pending, snapshots, journal and rollback, locks, CRLF/BOM-normalised hashing, case-insensitive paths, protected and keep paths, busy probes, disk-space gate.
- **Manifests** in `installer/skills/<name>.json` (12, schema 2), never installed into skill folders. Declarative orchestrate MCP probe and command template with an env allowlist (sensitive names rejected).
- **Remote:** partial-clone cache of main, per-skill version compare, only changed skills fetched. `installer/version-check.mjs` enforces the CI bump rule.
- **TUI:** alternate screen, per-flow wizard steps, arrow/space/esc navigation, only listed options, explicit `y` confirm, colour by meaning, `NO_COLOR`/`FORCE_COLOR`, numbered fallback (also `--no-tui` / `SKILLS_NO_TUI=1` or `true`). Plan review is summary-first, Back keeps answers, the picker is a table, the menu is state-aware and `?` opens help. After menu-chosen Status, Check and recoverable errors the TUI offers `enter back to menu · q quit`. Paste and stray input are rejected. Council MUST 1, 3, 4 and 7 plus item 20 are implemented in G1 `924cc14` and G2 `6c8ccff`; G3 covers MUST 2, 5, 6 and 8 and is pending on `feat/installer`.
- **`sandbox`** command for safe trials.
- **New skill** `skills/wian-skills-setup` v1.0.0.
- **Tests:** installer 453 (451 pass, 2 skip), repo-check ok, skill suites green, PTY acceptance 27/27, smoke-test gallery 19/19. The user's real skills folder was never modified.
- **Reviews:** several Opus, Kimi and Fable rounds. All findings fixed except the deferred items below.

## Open and next, in order

1. Finish G3 for TUI council MUST 2, 5, 6 and 8, then the Could items ([tui-council.md](tui-council.md)). MUST 1, 3, 4 and 7 plus item 20 landed in G1 `924cc14` and G2 `6c8ccff`; item 20 keeps one recorded decision per skill. SHOULD items 9-18 are implemented; item 17 (vocabulary) applies the glossary to the TUI, numbered fallback and CLI output while `--json` keeps internal names. The menu loop is decided: the TUI returns to the menu after menu-chosen Status, Check and recoverable errors with the last command's exit code; everything else keeps one command per run.
2. Re-capture the smoke-test gallery and have the user review it.
3. Merge this PR; verify `check` and `update` live against GitHub main.
4. README plus install, usage and preset guides.
5. Orchestrate leftovers: done. Retired settings are unknown keys, `createSession` requires a snapshot, state lives at `~/.orchestrate-state` with history at `~/.orchestrate-state/history`.
6. Remote feedback (council item 6): done. Remote git is async and batched with abort, and the TUI Check/Update phase line spins (ASCII frames, Esc, q or Ctrl-C exits 130; static under `NO_COLOR`).

Known limits: a paste arriving more than 40 ms after a prompt could answer it in the numbered fallback. The Claude Code headless order path, Node 22 and POSIX were not run locally.

CI status: push run 48728952145 and pull request run 48728987024 each failed all four matrix jobs. Ubuntu failed the installer tests `update plans and applies replace, delete and create rows`, `executes file-directory type swaps in both directions` and `row 17 file-directory swap deletes the old side before creating`; Windows failed 22 overseer board tests. The fixes land in the commit following those runs.

## How to resume on another device

1. Clone the repo and check out this PR's branch (`feat/installer`).
2. Read this file, then [tui-council.md](tui-council.md).
3. Confirm green: `node --test "installer/**/*.test.mjs"` and `node installer/repo-check.mjs`.
4. Try it safely: `node installer/install.mjs sandbox --allow-dirty-source`.
5. Start with the owner decisions in "Open and next", item 1.

## Working agreements

From the user's global instructions and this project:

- Never commit, push or merge without the user's explicit OK.
- Never edit installed or global skills; work in the repo.
- The repo is a fresh start: no legacy or migration code.
- Skills follow the preset pattern: the base works zero-config; presets are optional, resolved named > detected > `default.md` > base, with layering; `metadata.version` in frontmatter; no presets shipped.
- Installer: zero dependencies, no comments in scripts, `/standards` rules.
- Times are reported in SAST (UTC+2).

## Spec index

- [specs/decision-tree.md](specs/decision-tree.md): revised decision tree, v1 scope and answers to the draft's open questions.
- [specs/v1-resolutions.md](specs/v1-resolutions.md): resolutions U1 to U25 for every case the tree left open.
- [specs/tui-spec.md](specs/tui-spec.md): TUI and `sandbox` command.
- [specs/setup-skill-spec.md](specs/setup-skill-spec.md): installer v1.1, remote updates and `/wian-skills-setup`.
- [tui-council.md](tui-council.md): UI/UX council review with ranked items, mockups, glossary and both member reports.
