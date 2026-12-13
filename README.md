# Skills

Agent skills for Claude Code. The dependency-free installer requires Node 22+ and installs regular file copies into your Claude skills directory.

## Available skills

| Skill | Purpose | Version |
|---|---|---|
| `commit` | Commit staged changes or write a commit message; never amend or push. | v1.0.0 |
| `council` | Review, compare or iteratively refine an existing artifact independently. | v1.0.0 |
| `debrief` | Explain a ticket, identify remaining work and assess readiness to start. | v1.2.0 |
| `loop` | Repeat implementation or review cycles until a goal is complete. | v1.1.0 |
| `orchestrate` | Delegate and fan work out across agents or models. | v1.3.0 |
| `overseer` | Run several tasks through separate orchestrators and track their outcomes. | v1.0.2 |
| `pr-desc` | Draft, revise or publish a pull request description. | v1.1.0 |
| `prototype` | Build disposable UI, logic, decision or design prototypes before implementation. | v1.0.0 |
| `skill` | Create, review, revise or extend a skill. | v1.2.0 |
| `standards` | Run a coding-standards pass over changes or named files. | v1.0.0 |
| `voice` | Tighten comments, documentation and prose drafted in the current session. | v1.0.0 |
| `wian-skills-setup` | Install, update, check, remove, restore, configure and sandbox these skills. | v1.0.4 |

## Quick start

**1. Ask an agent to install.** Paste this prompt into Claude Code:

```text
Install my Claude Code skills: download https://raw.githubusercontent.com/wianvdm/skills/main/AGENT-INSTALL.md to a new temp file with curl or Invoke-WebRequest, read that file in full and follow it step by step, asking me every decision through your question tool and before every --apply.
```

The agent follows [AGENT-INSTALL.md](AGENT-INSTALL.md): it backs up existing skills, asks what to install and what to do with copies already on disk, shows the plan, and installs only after you approve.

**2. Run the installer yourself.** Open the interactive menu:

```powershell
npx --yes github:wianvdm/skills
```

Choose **Install**, select skills and `wian-skills-setup`, review the plan, then press `y`. To install everything without prompts:

```powershell
npx --yes github:wianvdm/skills install --all --apply
```

Pin a tag, branch or commit with `npx --yes github:wianvdm/skills#<ref>`; see the [install guide](docs/guides/install.md#path-b-run-the-installer).

**3. Manage the skills in Claude Code.** After installing `wian-skills-setup`, run `/wian-skills-setup --status`, or ask it to check, update, install, remove, restore, configure or sandbox skills.

## Documentation

- [Install guide](docs/guides/install.md): requirements, install paths and safety.
- [Usage guide](docs/guides/usage.md): daily commands, decisions, sandboxes and exit codes.
- [Preset guide](docs/guides/presets.md): optional per-skill configuration.
- [Installer reference](installer/README.md): every command, flag and TUI key.

The [`legacy`](https://github.com/wianvdm/skills/tree/legacy) branch keeps the previous collection and its full history.
