# Installer

Dependency-free Node 22+ entry point for installing and maintaining the skills in this repository. Git is required for remote checks and updates.

Guides: [Install](../docs/guides/install.md) · [Usage](../docs/guides/usage.md) · [Presets](../docs/guides/presets.md).

## First install

Paste this prompt into Claude Code:

```text
Install my Claude Code skills: download https://raw.githubusercontent.com/wianvdm/skills/main/AGENT-INSTALL.md to a new temp file with curl or Invoke-WebRequest, read that file in full and follow it step by step, asking me every decision through your question tool and before every --apply.
```

Or run the TUI from PowerShell:

```powershell
npx --yes github:wianvdm/skills
```

Choose **Install**, select the wanted skills and `wian-skills-setup`, review the plan, then confirm. The installer prints external setup commands but never runs them.

For a clone, use `node installer/install.mjs` in place of `npx --yes github:wianvdm/skills`. Pin npx with `npx --yes github:wianvdm/skills#<ref>` to pin the installer and the source used by `install` and `configure`. The npx package has no `.git`, so its plans print `Source commit: unknown`.

## Layout and target

- `install.mjs`: bin entry; sets the exit code returned by `main()`.
- `lib/cli.mjs`: arguments, preflight, selection, locks, recovery, commands and setup orchestration.
- `lib/plan.mjs`, `apply.mjs`, `recovery.mjs`: declarative plans, transactional writes and journal recovery.
- `lib/remote.mjs`: remote version checks and materialisation of changed skills.
- `lib/record.mjs`, `journal.mjs`, `snapshot.mjs`: persistent state under the selected skills directory.
- `lib/probes.mjs`, `setup-runner.mjs`: read-only checks and declarative external-step probes.
- `skills/<name>.json`: schema-2 skill manifests, kept outside the installed skill trees.

The target is `${CLAUDE_CONFIG_DIR:-~/.claude}/skills`, or the directory passed to `--target`. Its record is `.skills-install.json`; locks, journals, pre-images, pending copies, snapshots and the remote cache live under `.skills-installer/`.

The source commit is recorded only when the source has `.git`.

Overseer's guard hook runs `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/overseer/hooks/guard.mjs`. The `guard-path` setup check compares the target's guard with that path, so any `--target` other than `${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills` warns that the guard is off.

## Commands

```text
skills status [--json]
skills check [--skill a,b] [--json]
skills update [--skill a,b | --all] [--apply] [--json]
skills install (--skill a,b | --all) [--apply] [--json]
skills remove (--skill a,b | --all) [--apply] [--leave-setup]
skills restore --skill a [--snapshot <id>] [--on-conflict keep-mine|override|save-mine] [--allow-cross-version] [--apply]
skills restore --prune --older-than <days> [--include-pinned] [--apply]
skills configure <skill> [--preset <name>] [--json]
skills sandbox [--json] [--from <dir>] [--seed real|empty] [--upstream <dir>] [command ...]
skills sandbox [--json] --list
skills sandbox [--json] --clean <id|all>
```

With no command, a supported TTY opens the command menu: **Status, Check, Update, Install, Remove, Restore, Configure, Sandbox**. The menu opens with a state line (`12 available · 1 installed · 2 on disk, not tracked`) and a description beside each command. Update, Remove and Configure are disabled with a reason when nothing is installed, and Restore when there are no saved copies; Check stays enabled with nothing installed because it also compares installer versions. An unreadable install record replaces the counts with `Install record unreadable: <reason>` and disables Update, Check, Remove and Configure; Status stays enabled and shows the error. Up and down skip disabled rows, and focus starts on Status. The state comes from a local scan, never the network. After a menu-chosen Status, Check or recoverable error the TUI offers `enter back to menu · q quit` (see Interactive UI). On a TTY, the numbered fallback shows status before its menu. A non-TTY run, including piped stdin, always performs `status`.

- `status`: show installed and source versions, edits, skipped updates, setup steps to finish and saved copies. It never contacts the remote.
- `check`: compare installed skills, or `--skill` selections, with the selected source. It writes only the remote cache. A lower source version is marked `[downgrade]`. Downgrades alone and installer-only changes exit 0; 1 means a skill upgrade is available, and 3 means the remote is unreachable.
- `update`: select every skill installed by this tool by default. Fetch and plan only skills whose source version differs; report the others as up to date. In both `check` and `update`, a source skill with a missing or invalid manifest, or another source error, is `unavailable`: skipped with a reason, never blocking others. Downgrades require `--allow-downgrade`.
- `install`: add skills from the installer's checkout, or from `--source`. A skill already installed by this tool still produces a plan and points to `update`. Explicitly selecting an invalid skill exits 2 and names `--skill`.
- `remove`: delete the skill's files, first pinning a saved copy of the whole skill folder minus protected and kept paths (none when there are no files). The copy stores the removed record entry. External state is left untouched.
- `restore`: put back a saved copy. Without `--snapshot`, an interactive run offers the available saved copies; non-interactive restore requires `--snapshot`. Restoring a `remove` copy writes every file back byte-identical and re-adds the record entry, so the skill is managed again; setup steps are not claimed as applied, so rerun setup. Line-ending and BOM differences do not count as changes. If the target already holds the skill (a record entry, or files with different bytes), restore exits 2 and names `--on-conflict`; interactive runs ask "What should happen to your current files?".
- `configure`: copy `skills/<skill>/assets/preset.example.md` to `<target>/<skill>/presets/<name>.md`, using `default.md` without `--preset`. An existing preset exits 2 with `Preset already exists` and is left unchanged; a missing example also exits 2. JSON returns `{ skill, example, preset, created, exists }`.
- `sandbox`: run any installer command against a throwaway target.

Every write command presents a plan first. Without `--apply`, exit 0 means no work and exit 1 means work is pending. Non-interactive runs require `--apply` to write; interactive runs require an explicit `y`. In the TUI, Enter on an apply confirmation shows `! Press y to apply or n to cancel.` A decision without a safe default exits 2 and names its flag.

## Shared shortcuts and source selection

- `-y`: same as `--apply`.
- `--all`: select every skill valid for the command.
- `--skill a,b`: select skills; repeat the option or separate names with commas.
- `--on-conflict keep-mine|override|save-mine`: for `update` and `install`, skip this update, use the new version, or save a copy that is kept until you delete it before replacing your files. For `restore`, skip the restore (exit 1, no writes), restore and keep your current files in an unpinned saved copy, or restore and keep them in a pinned one.
- `--json`: emit machine-readable output.
- `--source <path>`: use a local checkout instead of the remote for `check` and `update`, or instead of the installer's checkout for `install` and `configure`.
- `--remote <url>`: use this remote instead of `https://github.com/wianvdm/skills.git`; the branch is `main`. An npx `#<ref>` does not change this default for `check` and `update`; use `--source` or `--remote` to select another revision.

When the remote installer version differs, `check` and `update` print `Installer <local> -> <remote> available` and the npx or `git pull` upgrade path. JSON includes `installer: { local, remote, changed }`. In check JSON, `skills[].status` is `downgrade` for a lower source version and `unavailable` for a skipped source skill. The installer never updates itself.

Install also accepts `--adopt snapshot|leave`, `--clean-extras`, `--allow-downgrade`, `--allow-major`, `--even-if-busy`, `--convert-links` and `--repair`. Write commands accept `--break-lock`, `--set-aside-record`, `--allow-dirty-source` and `--plan-id <hex>` where applicable. Remove accepts `--leave-setup`; restore accepts the snapshot and pruning flags shown above. `-h` and `--help` print help from any argument position without resolving a target or creating a sandbox. `--version` needs no target. `--no-tui` (or `SKILLS_NO_TUI=1` or `SKILLS_NO_TUI=true`) forces the numbered prompter.

## Interactive UI

A supported TTY opens the wizard on the terminal's alternate screen: Command, Skills, Decisions when needed, Plan review, Confirm, Apply progress and results, then Setup. Headers name the command and use per-flow step counts; Update and Restore decisions omit the step number. Each step replaces the whole screen. Skills appear as a table (Skill, Version, On this machine, If selected) with an `n of m selected` count. Decisions show the affected files, human labels, consequences and defaults. Esc on a decision returns to the previous one with its answer kept; Back from Plan review reopens the last decision, and Back from Restore review returns to the snapshot picker with the pick kept. Plan review opens with a totals sentence, then a Skill, Action, Version and Files table. The Files cell lists only non-zero counts as `+new ~replaced -deleted` and adds `copy saved` when a copy is kept; a legend line explains the marks. `d` opens the detail, which splits kept files into unchanged, yours and extra. The header shows the 7-character source commit with `*` when the checkout is dirty, and shortens a long target path in the middle. The footer sits on the last row with any error above it; when it does not fit, verbs drop first and `esc` and `q` stay. `?` opens a help screen with the keys and a short glossary. Repeated adoption and conflict decisions offer `Same answer for the remaining N skills` while recording one decision per skill. Apply confirmation names the target and requires `y` or `n`. Setup shows probe results and copy-ready `Run:` / `Undo:` commands, wrapped without truncation; it never executes them. Leaving the wizard restores the main screen before printing diagnostics, the final result and one final `Exit: n` line. Done does not wait for a key. Explicit `check` and `update` subcommands close with Enter (`enter close · q quit`).

Menu loop, TUI only: after a menu-chosen Status, Check or a recoverable error (a usage or state error the installer reports, not a crash), the footer reads `enter back to menu · q quit`. Enter returns to the menu; `q` ends the run. The exit code is the last command's, or the error's after a recoverable error. `q` at a menu that ran nothing exits 130. Done screens of write commands (including an Update with nothing to update), Confirm cancel, explicit subcommands, `--json`, non-interactive runs and the numbered fallback run one command and exit. `--json` keeps the plain prompter and never enters the alternate screen, including on a supported TTY.

Keys:

- Up/down: move through the listed options.
- Space: toggle a skill; `a`: select all or none.
- Enter: continue; `d`: toggle plan detail.
- `y` / `n`: apply or cancel; Esc: back to the plan.
- PgUp/PgDn: scroll setup commands and decision file lists; up/down still move through the options.
- Esc: go back one step, earlier answers kept.
- `?`: help.
- Esc / q / Ctrl-C while Check or Update shows `Checking ... for new versions...`: stop the remote work and exit 130, nothing written.
- `q` / Ctrl-C: exit 130, release the lock and restore the terminal. On Cannot continue, `q` instead exits 2 and retains the blocked reason; Enter returns to the picker only for Install, Remove and Restore. Ctrl-C during apply prints `Stopped. Nothing is left half-written.`; `q` elsewhere before apply prints `Quit. Nothing was changed.`

`NO_COLOR` disables SGR colour and the spinner on the Check and Update phase line, which then stays static; `FORCE_COLOR=1` forces colour and `FORCE_COLOR=0` disables it. `FORCE_COLOR` never selects the alternate screen. Inline errors start with `! `, so they read without colour. Human output uses one vocabulary: `on disk, not tracked`, `not installed`, `take over`, `saved copy`, `update skipped (your changes kept)`, `yours, never overwritten`, `not part of the skill, left alone`, `new version waiting` and `setup step to finish`; `·` joins the parts of a line and `... n more` is the only overflow marker. `--json` keeps the internal names (`unmanaged`, `absent`, `adopt`, `snapshot`, `held`, `pending`) and flag values. On a TTY, the numbered fallback is used when raw mode is unavailable, `TERM=dumb`, the terminal is smaller than 60 columns by 12 rows, `--no-tui` is passed, or `SKILLS_NO_TUI` is `1` or `true`. Each numbered prompt states its allowed answers up front: options by number, skills by comma-separated numbers or `a`, and confirmations by `1`, `2`, `y`, `yes`, `n`, or `no`. Invalid answers are re-asked; the third invalid answer exits 2.

## Sandboxes

`skills sandbox` copies the current skills target into an isolated temporary profile and opens the installer against it. Use `--seed empty` for an empty target or `--from <dir>` to seed from another skills directory. The copy source is only read. `--upstream <dir>` runs `<dir>/installer/install.mjs` inside the sandbox. A subcommand such as `skills sandbox --seed empty install --all --apply` runs non-interactively in the new sandbox.

Each sandbox has its own `CLAUDE_CONFIG_DIR`, manifest-declared external state directories and temporary directory. The create command prints its id, root and reusable environment lines for PowerShell and POSIX shells. `skills sandbox --list` lists sandboxes and `skills sandbox --clean <id|all>` removes them. With `--json`, list returns `{ sandboxes: [...] }`, clean returns `{ cleaned: [...] }`, and create sends the banner to stderr while stdout contains the action JSON plus `sandbox: { id, root, env }`. The Sandbox menu item is hidden inside a sandbox, and the TUI header shows the sandbox id. Installer writes are guarded to stay inside its root.

## Output and exit codes

Non-interactive human write output prints the plan, then the result when applied, and ends with exactly one `Exit: n` line equal to the process exit code. Errors print that line too; `--json` never prints it. Non-interactive phase lines go to stderr. Numbered interactive setup and TTY result summaries print only the current platform's PowerShell or POSIX command below `run:` or `undo:` labels, wrapped with shell continuations. TUI setup uses `Run:` and `Undo:` labels and never truncates wrapped commands. Non-TTY result output keeps each command on one inline-labelled line. With `--json`, write commands emit one object containing `plan` and `result`; when `CLAUDE_CONFIG_DIR` is set, result commands retain every shell variant. Status emits one status document. Diagnostics go to stderr.

- `0`: done, no work, or no updates available.
- `1`: work pending, updates available, a skipped update, busy skip or setup step to finish.
- `2`: a decision or flag is required, including configure without an example or with an existing preset.
- `3`: preflight, source, remote, fingerprint, disk or apply error; affected skills are rolled back.
- `130`: stopped; the current skill is rolled back and the lock is released.

## Tests

```sh
node --test "installer/**/*.test.mjs"
node installer/repo-check.mjs
```

Tests must use temp directories and explicit `CLAUDE_CONFIG_DIR`, home and external-state environment variables. Never use the real `~/.claude`, `~/.claude.json` or external state in a test. Remote tests use a local bare repository through a `file://` URL and never touch the network.

## Limits

One target is handled per run. Reserved target entries are dot-names and `synced`. Protected and keep paths remain user-owned. External setup and state outside the target are not modified. Snapshot pruning is never automatic; deleting pinned snapshots requires `--include-pinned` and apply confirmation. There is no installer self-update or multi-profile reconciliation.
