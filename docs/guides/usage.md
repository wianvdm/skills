# Usage

Run commands through npx:

```powershell
npx --yes github:wianvdm/skills <command>
```

From a clone, replace that prefix with `node installer/install.mjs`. Add `--target <dir>` when you do not use `${CLAUDE_CONFIG_DIR:-~/.claude}/skills`.

## Status and updates

**Status** is local and never contacts the remote. It shows installed and source versions, edits, skipped updates, setup steps and saved copies:

```powershell
npx --yes github:wianvdm/skills status
```

**Check** compares installed skills with GitHub `main`, or with `--source <path>` or `--remote <url>`:

```powershell
npx --yes github:wianvdm/skills check
```

Check exits 0 when no skill upgrade is available, including downgrade-only and installer-only changes; 1 when a skill upgrade is available; and 3 when the remote is unreachable. It writes only the remote cache.

**Update** selects every managed skill by default. Review the plan, then apply the same command with `--apply`:

```powershell
npx --yes github:wianvdm/skills update
npx --yes github:wianvdm/skills update --apply
```

Use `--skill commit,voice` on either command to limit the selection. The plan names each decision and its flag. Conflicts default to `keep-mine` and differing existing skills to `leave` (exit 1). A downgrade, major increase or other decision without a safe default exits 2. Add the chosen flag, rerun the plan, then apply the resolved plan.

| Decision | Flag and result |
|---|---|
| Use upstream over edited files | `--on-conflict override`: replaces edits after saving an unpinned copy. |
| Save edits, then update | `--on-conflict save-mine`: saves a pinned copy, then updates. |
| Keep edits and skip | `--on-conflict keep-mine`: writes nothing to the skill and keeps upstream in `pending/`. |
| Allow an older source version | `--allow-downgrade`. |
| Allow a major-version increase | `--allow-major`. |
| Continue while a skill is busy | `--even-if-busy`; otherwise the skill is skipped with exit 1. |
| Take over an existing, differing skill | `--adopt snapshot` saves a pinned copy first; `--adopt leave` leaves it unmanaged (install only). |
| Replace a linked skill with a copy | `--convert-links` (install only). |

The installer never updates itself. `check` and `update` print `Installer <local> -> <remote> available` and the npx or `git pull` upgrade path when the remote installer version differs.

## Install, remove and restore

Install named skills or all skills:

```powershell
npx --yes github:wianvdm/skills install --skill debrief,pr-desc --apply
npx --yes github:wianvdm/skills install --all --apply
```

Remove saves a pinned copy before deleting managed files. Presets, protected files, extra files and external state remain:

```powershell
npx --yes github:wianvdm/skills remove --skill voice --apply
```

If external setup is registered, follow the printed `Undo:` command yourself or choose `--leave-setup` to leave it registered.

Find saved-copy ids in `status`, then restore one. Non-interactive restore requires `--snapshot`:

```powershell
npx --yes github:wianvdm/skills restore --skill voice --snapshot <id> --apply
```

If current files conflict, choose `--on-conflict override` to restore and save them in an unpinned copy, `save-mine` to restore and save them in a pinned copy, or `keep-mine` to skip with exit 1 and no writes. Add `--allow-cross-version` when restoring across skill versions.

Delete old saved copies with `restore --prune --older-than <days> [--include-pinned] --apply`; see the [installer reference](../../installer/README.md#commands) for details.

## Configure

Copy a skill's preset example to `presets/default.md`, or name another preset:

```powershell
npx --yes github:wianvdm/skills configure voice
npx --yes github:wianvdm/skills configure voice --preset concise
```

Configure writes the scaffold directly; do not add `--apply`. The skill must be installed by this tool. An existing preset exits 2 unchanged. See the [preset guide](presets.md).

## Sandbox

A sandbox runs installer commands against an isolated temporary profile. By default it copies the current target; `--seed empty` starts empty:

```powershell
npx --yes github:wianvdm/skills sandbox
npx --yes github:wianvdm/skills sandbox --seed empty install --skill voice --apply
npx --yes github:wianvdm/skills sandbox --list
npx --yes github:wianvdm/skills sandbox --clean <id>
```

Each sandbox is a `skills-sandbox-<id>` folder in the system temp directory: `TMPDIR`, else `TMP`, else `TEMP`, else the OS temp dir (`%TEMP%` on Windows). Its location is independent of `CLAUDE_CONFIG_DIR` and `--target`. `--list` and `--clean` act on every sandbox the installer created there.

**Warning:** `sandbox --clean all` deletes every sandbox in that temp directory, including sandboxes created by other runs:

```powershell
npx --yes github:wianvdm/skills sandbox --clean all
```

## Exit codes

| Code | Meaning |
|---:|---|
| 0 | Done, no work, or no updates available. |
| 1 | Work pending, updates available, a skipped update, busy skip or setup step to finish. |
| 2 | A decision, flag or required input is missing. |
| 3 | Preflight, source, remote, fingerprint, disk or apply error; affected skills are rolled back. |
| 130 | Stopped; the current skill is rolled back and the lock released. |

Never retry an interrupted write blindly. Rerun the same command without `--apply`: its preflight rolls back the journal. Then review the new plan.

## TUI basics

Run the installer without a command in a supported terminal to open the menu. Up/down moves, Space toggles a skill, `a` selects all or none, Enter continues, `d` toggles plan detail, Esc goes back, `?` opens help, and `y` or `n` confirms or cancels apply. `q` or Ctrl-C exits; Esc, `q` or Ctrl-C also stops a running Check or Update. See the [installer reference](../../installer/README.md#interactive-ui) for every key and the numbered fallback.

## The same commands through Claude Code

Use `/wian-skills-setup` with these argument forms:

```text
/wian-skills-setup [preset <name>] [--status|--check|--update [skill...]|--install <skill...>|--remove <skill...>|--restore <skill>|--configure <skill> [instructions]|--sandbox [action]]
```

`/wian-skills-setup --update commit voice` plans those updates. The skill runs the installer with `--json`, explains decisions, and asks approval before apply or deletion. Plain-text requests work too; it confirms the command mapping before running. Configure starts an interview that drafts the preset with you.
