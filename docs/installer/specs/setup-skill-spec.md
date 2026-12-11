# Installer v1.1 + /wian-skills-setup: spec (user-approved 2026-12-10)

> Provenance: user-approved spec for installer v1.1 and the `/wian-skills-setup` skill (2026-12-10); implemented in this PR.

User decisions, verbatim:
- "first time installation for the user has 2 options, a simple 1 line prompt to paste to an agent, or the powershell script to run the installer. this only installs the skills."
- "if the skills already exist, then there should be a `/wian-skills-setup` skill ... the agent then uses the installer scripts under the hood ... the agent does the actual installations and setup, and raises back to the user for the specific decisions or instructions. so the installer should have all of these capabilities baked in as well, with proper shortcuts."
- "i don't think a skill should include the setup.mjs within the actual skills directory though."
- "make sure that the skill commands and the installer commands are the same name ... go with update."
- "we're not releasing anything ... update to the latest version of the specific skills. no need to copy the entire main, just update the specific skills where the version has changed."
- "keep the installer and setup scripts separate from the actual skills" -> agreed.
- "go"

## 1. Manifests out of skill folders
- Move every `skills/<name>/setup.json` to `installer/skills/<name>.json` (same schema, bump schema if needed). Delete `skills/orchestrate/setup.mjs`.
- Skill folders contain only the skill. The installer never copies manifests into the target (nothing installer-owned lands in an installed skill).
- Repo check, both directions: every `skills/<name>/` has `installer/skills/<name>.json`; every manifest has a skill folder. Fails CI otherwise.
- Orchestrate MCP setup becomes declarative in its manifest: probe = read a JSON key path in the Claude config (`~/.claude.json` or `$CLAUDE_CONFIG_DIR/.claude.json`, mcpServers.<name>) and compare command/args; print a command template with placeholders (`{node}`, `{skillDir}`) rendered and wrapped by the existing shell-command code. No per-skill JavaScript anywhere.

## 2. No skill names in core
Move into manifests:
- companions (plan.mjs:954 "loop/overseer suggest orchestrate") -> `companions` field already in schema.
- remove-notice about external state (cli.mjs:603) -> manifest `externalState: [{ env, default, note }]`.
- busy-probe roots (`orchestrate-state` + `v2` in probes.mjs, sandbox.mjs, setup-schema.mjs) -> manifest-declared roots `{ env: "ORCHESTRATE_STATE_DIR", default: "~/.orchestrate-state/v2" }`; sandbox creates isolated dirs for every declared root generically.
- repo-check hardcoded orchestrate setup path -> gone (scan installer/**).
Repo check rule: no skill name from `skills/*` may appear in `installer/lib/**` or `installer/install.mjs` (tests and `installer/skills/*.json` exempt).

## 3. Commands (identical names in installer and skill)
| Skill `/wian-skills-setup` | Installer `install.mjs` | Behaviour |
|---|---|---|
| (no args) | (no args) | status then menu of next actions (TUI in TTY: menu first; Status, Check and recoverable errors, meaning a usage or state error the installer reports and not a crash, return to it; exit code is the last command's) |
| --status | status | installed vs available versions, edits, held, pending setup |
| --check | check | fetch remote versions; report skills whose version changed; writes nothing |
| --update [skill...] | update [--skill ...] | update installed (or named) skills whose remote version differs |
| --install <skill...> | install --skill ... | add skills not installed |
| --remove <skill...> | remove --skill ... | remove; whole folder snapshotted first (pinned, minus protected and keep) |
| --restore <skill> | restore --skill ... | pick snapshot and restore |
| --configure <skill> [instructions] | configure <skill> | agent: interview from the skill's assets/preset.example.md + SKILL.md preset section, write presets/<name>.md (or default.md), show it, run the skill's check. Manual: scaffold from example, print path, never overwrite an existing preset |
| --sandbox [action] | sandbox [cmd] | run any action in a throwaway copy |
| plain text | n/a | agent maps intent to a row, confirms mapping before running |
Shared shortcuts: -y/--apply, --all, --skill a,b, --on-conflict keep-mine|override|save-mine, --json. `install` on an already-managed skill still works but points to `update`.

## 4. Remote update source (no releases)
- Source of truth: GitHub `wianvdm/skills` branch `main`.
- `check`/`update`: read remote `metadata.version` of each relevant skill (sparse/shallow git fetch of only `skills/<name>/SKILL.md` + `installer/skills/<name>.json`, or equivalent minimal fetch), compare with installed version; fetch full folders only for skills whose version differs. Never clone all of main.
- Cache under `<target>/.skills-installer/cache/`; offline -> clear message; `--source <path>` uses a local checkout instead.
- The installer code itself: report when the remote installer version differs and tell the user how to get it (npx github:... or git pull); do not self-update in v1.1.
- CI version-bump rule: a PR that changes any file under `skills/<name>/` must bump that skill's `metadata.version` (compare against main).

## 5. /wian-skills-setup skill (repo skill, v1.0.0)
- Follows repo skill pattern (skills/skill/references/presets.md): base zero-config, optional presets, assets/preset.example.md, resolution line, version.
- Never reimplements installer logic: every action runs `node <installer> <command> --json` non-interactively, explains the plan in plain words, asks the user each decision the plan reports (adopt, conflicts, version gates, busy, external setup) through the host's question tool, then re-runs with the matching flags. Never passes --on-conflict override or deletes without the user's explicit answer.
- Locates the installer: a configured repo path (preset), else `npx github:wianvdm/skills` fallback.
- configure: reads the target skill's preset example and preset docs; asks section by section; writes only under that skill's presets/; shows the file before writing; respects protected paths.
- Has its own installer manifest `installer/skills/wian-skills-setup.json`.

## 6. First install
- One-line agent prompt (for the README): tells any agent to run `npx github:wianvdm/skills status --json`, explain, ask the user which skills and each decision, then install with flags; installs /wian-skills-setup alongside.
- PowerShell: `npx github:wianvdm/skills` (TUI). Requires Node >= 22 and git.

## 7. Acceptance
- Unit tests for every new command, manifest relocation, declarative probe, remote version compare (fixture git remote via local bare repo, file:// URL), sparse fetch, version-bump CI rule, no-skill-names rule.
- PTY acceptance (node-pty in the system temp directory outside the repo, harness with per-step/overall timeouts and explicit exit) for: update with one changed skill, check, configure manual scaffold, sandbox.
- Replace the long checklist with a 3-minute smoke test (kept outside the repo).
- Real ~/.claude/skills hash unchanged.
