# Install

## Requirements

- Node.js 22 or newer, with `npx`.
- Git for remote checks and updates.
- Claude Code: these skills support no other host yet.

The installer handles one target per run: `${CLAUDE_CONFIG_DIR:-~/.claude}/skills` by default or the directory passed to `--target <dir>`. With another target, the overseer guard hook stays off.

## Path A: ask an agent

Paste this prompt into Claude Code:

```text
Install my Claude Code skills: download https://raw.githubusercontent.com/wianvdm/skills/main/AGENT-INSTALL.md to a new temp file with curl or Invoke-WebRequest, read that file in full and follow it step by step, asking me every decision through your question tool and before every --apply.
```

The agent follows [AGENT-INSTALL.md](../../AGENT-INSTALL.md):

1. Checks Node, npx, git, Claude Code and network, then runs `status --json` and explains what is installed, on disk but not tracked, and available.
2. Backs up the skills folder with `tar`, copies `.claude.json`, and hashes your presets.
3. Asks which skills to install, shows which existing copies differ, and asks whether to save each copy and install (`--adopt snapshot`) or leave it untouched.
4. Shows the plan, applies it after your approval, and walks you through the orchestrate MCP registration.
5. Verifies that presets are unchanged and hands off to `/wian-skills-setup`.

An agent that cannot download the file can shallow-clone the repo into a temp folder and read the same file, or use Path B.

## Path B: run the installer

Open the TUI from PowerShell:

```powershell
npx --yes github:wianvdm/skills
```

Choose **Install**, select the skills you want plus `wian-skills-setup` to manage them later from Claude Code, review the plan, then press `y`.

Non-interactive installs name skills or select all:

```powershell
npx --yes github:wianvdm/skills install --skill commit,voice,wian-skills-setup --apply
npx --yes github:wianvdm/skills install --all --apply
```

Pin the installer and the source used by `install` and `configure`:

```powershell
npx --yes github:wianvdm/skills#v1.1.0
```

Replace `#v1.1.0` with your tag, branch or commit. A pin does not change the source for `check` and `update`: they still compare against GitHub `main` unless you pass `--source <path>` or `--remote <url>`.

A clone uses `node installer/install.mjs` instead of `npx --yes github:wianvdm/skills`:

```powershell
node installer/install.mjs install --skill commit,wian-skills-setup --apply
```

## Path C: manage skills from Claude Code

After `wian-skills-setup` is installed, invoke it in Claude Code:

```text
/wian-skills-setup --status
```

It drives the same installer for status, check, update, install, remove, restore, configure and sandbox operations. It explains each plan, asks for decisions and waits for approval before writes or deletions. See the [usage guide](usage.md) for its argument forms.

## Finish external setup

Some skills have requirements or external registration steps. The installer reports these and prints copy-ready `Run:` and `Undo:` commands. It only reads `~/.claude.json` and `settings.json` for setup probes; it never runs those commands or edits these files. Run any command yourself in another terminal, then let the installer check the step again.

## What happens to your files

- **Regular file copies:** installation never creates symlinks. Converting an existing linked skill never modifies the link's target.
- **Presets stay yours:** `presets/**` is protected in every skill. Updates, removal and restores do not overwrite or delete presets. Orchestrate also protects `pools.md` and `references/models.md`; voice keeps `assets/support-email.md`.
- **Edited files require a decision:** when both your copy and upstream changed, `override` uses the new version after saving your current files in an unpinned copy; `save-mine` does the same but pins the copy until you delete it; `keep-mine` skips the update and puts the upstream versions of the conflicting files under `.skills-installer/pending/<skill>/`. Your extra files stay untouched, and files you deleted stay deleted unless upstream changed them.
- **Existing skills are not silently replaced:** identical on-disk files are adopted into installer tracking. If they differ, choose `--adopt snapshot` to save a pinned copy before install, or `--adopt leave` to leave the skill unmanaged.
- **Removal saves first:** remove pins a saved copy of the whole managed skill folder, excluding protected and kept paths, before deleting managed files. Protected presets and your extra files remain. External state is untouched.
- **Restore reverses removal:** a saved copy from `remove` restores its files byte-identically and returns the skill to installer management. Your protected presets remain in place throughout. Setup steps are not re-applied; rerun setup afterwards.
- **Sandboxes isolate trials:** `sandbox` copies the target into a temporary profile, or starts empty with `--seed empty`, so you can test commands without writing to the real target. See [sandbox usage](usage.md#sandbox) before cleaning one.

Busy skills skip with exit 1. Active `orchestrate` sessions, for example, skip that skill. Rerun the command when the skill is idle, or pass `--even-if-busy` to continue despite active work.

Next: [day-to-day usage](usage.md), [preset configuration](presets.md), or the [full installer reference](../../installer/README.md).
