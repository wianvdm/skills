# Installer commands

Use the launch prefix, target and approvals resolved in `SKILL.md`. Every command below includes `--json`; write commands start without `--apply`.

## Selection and source

- Pass skill names as `--skill a,b`; repeat the flag or use comma-separated names. Match the user's selection exactly.
- `update` without a selection defaults to every managed skill and fetches only skills whose remote version differs. `install` requires `--skill` or an explicit `--all`.
- In `check` and `update`, a source skill with a missing or invalid manifest, or another source error, is `unavailable`: skipped with its reason without blocking other changes.
- `--source <path>` uses that checkout for `check` and `update`, and replaces the installer's own checkout for `install` and `configure`.
- `--remote <url>` selects the remote for `check` and `update`. The default is `https://github.com/wianvdm/skills.git`, branch `main`. Preserve source and remote flags on every re-plan and apply.
- `--json` never enters the TUI, so `--no-tui` and `SKILLS_NO_TUI=1` (numbered prompter) are not needed here.
- `-y` means `--apply`; this skill uses `--apply` to keep the write explicit. It passes `--on-conflict override` only after the explicit loss-of-local-edits approval in `SKILL.md`.

## Decision flags

Use a flag only when the installer names that decision and the user explicitly chooses its consequence. Add it to the next plan, then review the resulting plan before apply.

| Decision | Permitted answer and flag |
|---|---|
| Conflict: discard my local edits | `--on-conflict override` |
| Conflict: keep my files and skip this update | `--on-conflict keep-mine` |
| Conflict: save my copy (kept until I delete it), then update | `--on-conflict save-mine` |
| Restore conflict: restore, keep my current files as a copy until pruned | `--on-conflict override` |
| Restore conflict: save my current files (kept until I delete them), then restore | `--on-conflict save-mine` |
| Restore conflict: keep my files and skip the restore (exit 1) | `--on-conflict keep-mine` |
| Take over a skill that is on disk, not tracked, and differs (save my copy first) | `--adopt snapshot` |
| Allow a downgrade | `--allow-downgrade` |
| Allow a major-version change | `--allow-major` |
| Continue while a busy probe is active | `--even-if-busy` |
| Convert a linked skill folder without touching its target | `--convert-links` |
| Move files that are not part of the skill into the saved copy | `--clean-extras` |
| Set aside a corrupt record and take over what is on disk | `--set-aside-record` |
| Break a lock after reviewing its holder | `--break-lock` |
| Leave external setup registered during remove | `--leave-setup` |
| Restore across versions | `--allow-cross-version` |
| Select a restore snapshot | `--snapshot <id>` |
| Use a dirty source checkout | `--allow-dirty-source` |

`override` requires its own question naming the loss of local edits and an explicit answer approving that loss, even when the user requested override initially. Do not disguise it as `save-mine`; that flag saves a copy instead and still requires its own answer.

## Exits and failures

| Command or phase | Exit | Action |
|---|---:|---|
| `status` | 0 | Report installed versus source versions, edits, skipped updates, setup steps to finish and saved copies. It never contacts the remote. |
| `check` | 0 | No skill upgrades; report downgrades and any installer-version notice. A downgrade alone has `skills[].status: "downgrade"` and exits 0. |
| `check` | 1 | A skill upgrade is available; report it without applying. |
| `check` | 3 | Remote unreachable; show the error and the installer's `--source <path>` fallback. |
| Plan | 0 | No work; report the result and do not apply. |
| Plan | 1 | Work or pending setup; explain and resolve every reported decision. |
| Plan | 2 | Ask for the decision named in the output, add its flag, and re-plan without apply. |
| Apply | 0 or 1 | Report applied work and anything still pending; 1 is not a crash. |
| Any installer command | 2 | A decision or required input is missing; do not guess it. |
| Any installer command | 3 | Error; preserve the message and rollback details, and stop. |
| Any installer command | 130 | Interrupted; report that the installer exited without claiming completion. |
| Manual `configure` | 0 | Report the created preset path from the JSON. |
| Manual `configure` | 2 | No source example, an existing preset (`Preset already exists`), or another usage stop; report it without creating or changing a file. |
| `sandbox` | command exit | Report the sandbox path and the action's own exit; do not relabel it as an installer plan exit. |

A timeout, invalid JSON, or output inconsistent with these codes stops the run. Never retry a write blindly. Re-plan once after corrected input or drift; if the same failure repeats, return both commands, outputs and attempted correction.

For `sandbox`, `--json` is a sandbox option and is also forwarded to the optional action. Create/action output is one JSON document on stdout containing the action fields plus `sandbox: { id, root, env }`; the id/root banner and environment lines go to stderr. `--json --list` returns `{ sandboxes: [...] }`; `--json --clean <id|all>` returns `{ cleaned: [...] }`. An action that itself writes must still go through the plan, question and apply loop inside the isolated target.
