# Agent install

Instructions for an AI agent doing a user's first install of these skills. Follow them in order; do not improvise.

`<installer>` below means `npx --yes github:wianvdm/skills`. To test an unmerged branch, tag or commit, use `npx --yes github:wianvdm/skills#<ref>` everywhere instead.

## 1. Scope and guardrails

1. Host: Claude Code only. `<config>` is `$CLAUDE_CONFIG_DIR` when set, otherwise `~/.claude`. The target is `<config>/skills`. `<claude-json>` is `<config>/.claude.json` when `CLAUDE_CONFIG_DIR` is set, otherwise `~/.claude.json`.
2. Write nothing yourself except the backup and hash files (steps 4 and 9), a temp download or clone used to obtain this file, the approved `commands`/`undo` commands of step 8, and the rollback in step 11. The installer does every other write.
3. Never edit `.claude.json` or `settings.json` by hand. The installer reads them for checks; only `claude mcp` commands the user approves change them.
4. Ask every decision through your question tool, one per question, with options and consequences. Never assume an answer or treat "go ahead" as an answer to an unshown question.
5. Ask for explicit approval before every command with `--apply`, and separately before each printed `commands` or `undo` command.
6. No question tool: show the plan and the open questions, then stop without applying.
7. Stop and report on exit 3, invalid JSON, a timeout, or an exit code not listed here. Quote the installer's message. Never retry an `--apply` blindly; re-run the same command without `--apply` to recover.

## 2. Prerequisites

1. Check `node --version` is 22 or newer, `npx --version`, `git --version` and `claude --version` work, and GitHub is reachable. In PowerShell, use `npx.cmd` in `<installer>` if script execution blocks `npx.ps1`. If `<config>` does not exist, Claude Code has not run on this profile: stop. Report anything else missing and stop.
2. Allow 300 seconds for each `npx` launch; the first one downloads the installer.
3. Plan first: run every write command without `--apply`, show the plan, then re-run the identical command plus `--apply` only after approval. A plan writes no skill files, but it creates `<config>/skills` and its `.skills-installer/` folder when missing and takes the installer lock.
4. Ask the user to close other Claude Code sessions that use `orchestrate`. The current session can be the live one. If the plan still reports `busy`, ask again to close the session and re-plan. Offer `--even-if-busy` only with its consequence: the live orchestrate run stalls until `/mcp` reconnect.
5. Parse stdout only. stderr carries npm notices and installer diagnostics; show it on failure.

## 3. Inspect

Run `<installer> status --json` (exit 0; it never contacts the remote). Explain each `skills[].state` in plain words, with `version.source`. Take one-line purposes from the README table.

- `absent`: not installed. Available.
- `unmanaged`: on disk, not tracked. The user's own copy; the plan may ask for a decision (step 6).
- `linked`: on disk as a link. The plan will ask about `--convert-links`; the link's target is never modified.
- `clean`, `edited`, `held`: already installed by this tool. With `--all` they plan as `up to date` when the source version matches. A newer source plans an update (`replace` ops, or an `--on-conflict` question for `edited`); a `held` skill stays held. To leave them out, select the others with `--skill`.
- `invalid`, `incomplete`, `missing`, `retired`: report the state and its `errors`, then ask whether to continue with the other skills.

If every skill is already installed, skip to step 10, or to step 8 when any `skills[].pendingSetup` is non-empty.

## 4. Back up

Ask before running. Use `tar`, not `Copy-Item`: `skills/synced/.staging` can hold paths over 260 characters (MAX_PATH), which `Copy-Item` skips silently. In Windows PowerShell call Windows' own `tar.exe` by path: Git's `tar` can come first on `PATH` and reads `C:` as a remote host. In Git Bash pass the archive as `/c/Users/...` or add `--force-local`. Skip the `tar` and hash lines when `<config>/skills` does not exist; then skip step 9.2. Always copy `<claude-json>` when it exists.

Windows PowerShell:

```powershell
$cfg = if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { "$HOME\.claude" }
$claudeJson = if ($env:CLAUDE_CONFIG_DIR) { "$cfg\.claude.json" } else { "$HOME\.claude.json" }
$stamp = Get-Date -Format yyyyMMdd-HHmmss
$tar = "$env:SystemRoot\System32\tar.exe"
& $tar -cf "$HOME\claude-skills-$stamp.tar" -C "$cfg" skills; if ($LASTEXITCODE) { throw "tar failed" }
& $tar -tf "$HOME\claude-skills-$stamp.tar" | Measure-Object -Line; if ($LASTEXITCODE) { throw "archive unreadable" }
if (Test-Path $claudeJson) { Copy-Item $claudeJson "$HOME\claude.json-$stamp.bak" -ErrorAction Stop }
```

bash (macOS, Linux, Git Bash):

```bash
cfg="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
if [ -n "$CLAUDE_CONFIG_DIR" ]; then claude_json="$cfg/.claude.json"; else claude_json="$HOME/.claude.json"; fi
stamp=$(date +%Y%m%d-%H%M%S)
tar -cf "$HOME/claude-skills-$stamp.tar" -C "$cfg" skills && tar -tf "$HOME/claude-skills-$stamp.tar" | wc -l || echo "BACKUP FAILED"
if [ -f "$claude_json" ]; then cp "$claude_json" "$HOME/claude.json-$stamp.bak" || echo "BACKUP FAILED"; fi
```

Stop on any error, `BACKUP FAILED`, or an entry count of 0. Report the absolute paths of the archive and `.bak`, and whether `<claude-json>` existed. Keep these literal paths for steps 9 and 11.

Record preset hashes. Presets (`presets/**`, orchestrate `pools.md` and `references/models.md`, voice `assets/support-email.md`) are never written by the installer; this proves it. Replace `<skills>` with the absolute `<config>/skills` path. Replace `<out>` with the absolute path of your home folder plus `claude-presets-<stamp>-before.sha256` (the folder that holds the archive). Do not use `~`. The same line works in PowerShell and bash:

```text
node -e "const f=require('fs'),p=require('path'),c=require('crypto');const[s,o]=process.argv.slice(1);const w=d=>f.existsSync(d)?f.readdirSync(d,{recursive:true}).map(x=>p.join(d,x)).filter(x=>f.statSync(x).isFile()):[];const l=f.readdirSync(s).flatMap(k=>w(p.join(s,k,'presets'))).concat(['orchestrate/pools.md','orchestrate/references/models.md','voice/assets/support-email.md'].map(x=>p.join(s,x)).filter(x=>f.existsSync(x))).map(x=>c.createHash('sha256').update(f.readFileSync(x)).digest('hex')+'  '+p.relative(s,x).split(p.sep).join('/')).sort();f.writeFileSync(o,l.join('\n')+'\n');console.log(l.length+' files hashed')" "<skills>" "<out>"
```

## 5. Choose

1. Ask which skills to install. Default: all, including `wian-skills-setup` (it manages the rest later). If the user picks a subset, add `wian-skills-setup` unless they decline it.
2. A copy identical to the source is taken over without a question. To leave any skill untouched, list the others with `--skill`; `--all` cannot exclude one.

## 6. Preview

Run the plan without `--apply` and without `--adopt`:

- everything: `<installer> install --all --json`
- a subset: `<installer> install --skill a,b,wian-skills-setup --json`

Expect exit 1 (work pending); exit 0 means nothing to do. Show per skill: `action`, `version.from` -> `version.to`, `ops` (create, replace, delete), `snapshots`, `conflicts`, `extras` (not part of the skill, left alone), and `userOwned` (yours, never overwritten). Setup steps appear only after apply (step 8). Confirm no preset appears in `conflicts`.

For each `plan.skills[].needs` whose `flag` is `--adopt`, ask "What should happen to your copy?" and quote that skill's `conflicts`:

- **Save my copy, then install** (recommended, `--adopt snapshot`): the installer pins a saved copy of the current folder, then installs the new version. Presets stay. The saved copy is the way back through `restore`.
- **Leave it as it is** (`--adopt leave`): the folder stays untouched and untracked. That skill gets no install and no future updates. You can instead remove it from the `--skill` selection.

One `--adopt` value applies to every selected skill that needs it. Mixed answers: switch to `--skill`, drop the skills to leave, and pass `--adopt snapshot` for the rest. For every other `plan.skills[].needs` (`flag`, `question`, `options`), or an exit 2, ask that question, add the chosen flag and re-plan. Show the revised plan. Confirm `plan.target` equals `<config>/skills` before every apply.

## 7. Apply

Ask: "Apply this plan to `<config>/skills`?" On yes, run the identical command plus `--apply`. Exit codes:

- `0`: files applied. Still read `result.setup` in step 8: a `foreign` or `unknown` step also exits 0.
- `1`: applied, with something left: a setup step to finish (usual on a first install with orchestrate), a skipped skill, or a busy skip. Not a failure; read the result.
- `2`: a decision or flag is required. Ask it and go back to step 6.
- `3`: error; affected skills were rolled back. Stop and report.
- `130`: stopped; the current skill was rolled back. Report it, then re-run the same command without `--apply` to see the state.

`result.setup.<skill>.requires[]` entries with `ok: false` (for example `az` for debrief and pr-desc) are warnings; pass them on.

## 8. Setup steps

The apply JSON lists external steps under `result.setup.<skill>.external[]`, each with `id`, `description`, `status`, `state`, `detail`, `commands[]`, `undo[]` and `env`. `commands[]` and `undo[]` contain `{ shell, text }` entries. `status` drives the exit code. Use the entry for the user's shell from those returned (only the current platform's unless `CLAUDE_CONFIG_DIR` is set). The installer never runs them. Orchestrate's step registers its MCP server in Claude Code user scope. Show `env` with the command: those variables are written into the registration.

By `state`:

- `current`: done.
- `absent`: show `commands`, ask, then run it.
- `drifted`: an old registration differs. Show `undo`, ask, run it; then show `commands`, ask again, run it.
- `foreign`: registered from outside this target, and there are no `commands`. Show `detail` and `undo`, ask whether to replace that registration; if yes, run `undo` and recheck, which then offers `commands`.
- `unknown`: stop and report `detail`; the user checks by hand. Exception: `status: declined` means the user chose never to be asked; report it and continue.

When `CLAUDE_CONFIG_DIR` is set, run each printed command in its own shell call: the PowerShell form clears the variable when it ends. Confirm `plan.target` equals `<config>/skills` on every recheck before `--apply`.

Recheck: run `<installer> install --skill orchestrate --json` (expect `up to date`, no file changes), ask "Record the setup check?", then run it again plus `--apply`. Expect `plan.skills[0].reason` `up to date`, `result.results[0].status` `skipped`, `result.setup.orchestrate.external[0].state` `current`, exit 0; otherwise handle the new `state` as above. This is the one case where a plan with exit 0 is applied: the apply records the setup probe and writes no skill files. If the user chose to leave a `foreign` or `unknown` registration, skip the recheck and say so in your report; step 9.1 will still list that step.

## 9. Verify

1. `<installer> status --json`: every selected skill has a state of `clean` (one left with `--adopt leave` stays `unmanaged`), and `skills[].pendingSetup` is empty, or lists only a step the user chose to leave in step 8.
2. If step 4 recorded hashes, rerun the hash line with `<out>` ending `-after.sha256`, then compare the two literal files: `Compare-Object (Get-Content <before>) (Get-Content <after>)`, or `diff <before> <after>`. Any difference is a failure; report it.
3. Tell the user to restart Claude Code so it loads the skills and the MCP server.

## 10. Hand-off

The user now runs `/wian-skills-setup` in Claude Code: `--status`, `--check`, `--update`, `--configure <skill>` for presets, `--restore <skill>`, `--remove <skill>`. Delete the temp clone or downloaded instruction file if you made one. Do not run further installer commands in this session unless asked.

## 11. Rollback

Ask before each command.

- One skill: `<installer> status --json`, find the newest entry by `created_at` with `reason: "adopt"` under that skill's `snapshots[]`, then `<installer> restore --skill <name> --snapshot <id> --allow-cross-version --json`. Always pass `--skill` with `--snapshot`. Show the plan, ask, then add `--apply`. The old folder comes back byte-identical and untracked; presets are untouched. The plan's `notices` name any setup that stays registered. Offer `undo` kept from step 8 only when step 8 ran a `commands` entry in this session. If the step was `current` on first apply, leave the registration alone: it points at the restored folder.
- Everything: use only the archive from step 4.
  1. `tar -tf <archive>` must succeed and list the step 4 count. In Git Bash pass the archive as `/c/Users/...` or add `--force-local`.
  2. Rename `<config>/skills` to `<config>/skills.rollback-<stamp>`; rename works on long paths.
  3. Run `tar -xf <archive> -C <config>` (Windows PowerShell: the System32 `tar.exe`).
  4. Run `<installer> status --json`; require exit 0 and the `record.status` and `skills[].state` values step 3 showed.
  5. Leave the renamed folder for the user to delete.

  No archive because `<config>/skills` did not exist in step 4: after asking, rename the new folder to `<config>/skills.rollback-<stamp>` and leave it for the user to delete. Do not extract.

  Do not restore `<claude-json>` yourself. If step 8 ran a `commands` entry, offer that step's `undo` separately. If step 8 ran an `undo` on a `drifted` or `foreign` registration, show the old `mcpServers.orchestrate` block from the `.bak` and give the user the `claude mcp add` line to re-create it. Copying the `.bak` back is a last resort the user does by hand with every Claude Code session closed.
