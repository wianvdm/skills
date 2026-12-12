# Installer v1: resolutions for every unhandled case

> Provenance: user-approved resolutions for every case the revised decision tree left open (2026-12-09).

User decision (2026-12-09): "i agree, resolve all unhandled cases in v1."
Base spec: `decision-tree.md` section 6 (revised tree), section 5 (v1 scope), section 4 (answers to the 5 open questions).

| # | Case | v1 resolution |
|---|---|---|
| U1 | npx serves a cached `github:...#ref` | Record the source commit when `.git` exists; `status` and every plan print it, or `unknown` for an npx package without `.git`. Docs recommend a clone or `npx --yes github:wianvdm/skills#<ref>`. When the checkout is a git repo, refuse a dirty source unless `--allow-dirty-source`. |
| U2 | Lock held by another host | `--break-lock` (interactive confirm; non-interactive requires the flag) after printing the holder host, pid and age. |
| U3 | Corrupt record, non-interactive | `--set-aside-record`: move it to `.skills-installer/record-corrupt-<ts>.json`, then treat the target as first-time (every on-disk skill becomes unmanaged and goes through adoption). |
| U4 | One invalid skill in source blocks all | Validation is per skill. Invalid skills are listed and excluded; selecting one explicitly is exit 2. Repo-wide problems (no `skills/`) still stop. |
| U5 | Free disk space | Before staging: required = staged bytes + pre-images + snapshots, times 1.2. Below that: stop, exit 3, nothing written. |
| U6 | Converting a linked skill folder | Never touch the link target. Convert = remove the link only (not its target), then install as `absent`. The link target path is printed. Non-interactive: skip unless `--convert-links`. |
| U7 | Retired skill that is held or edited | `status` flags it. `remove` of a retired skill always takes a pinned snapshot of the whole skill folder minus protected and keep paths first (same as remove 6.7.3). |
| U8 | Rename or split upstream | `setup.json` gains optional `replaces: [old-name]`. On install of the new name: if the old name is managed, migrate its record entry, treat the old folder's files as the new skill's baseline where paths match, run the normal plan; the old folder is removed through the remove flow (pinned whole-folder snapshot, as remove 6.7.3, protected paths moved into the new skill's folder only if the new skill declares the same protected glob; otherwise left and reported). |
| U9 | Busy probe only for orchestrate | `setup.json` gains optional `busy` probes; v1 ships them for orchestrate (live heartbeats), loop (state.json with status `running` under `.artifacts/*/loop/` in the current repo if any) and overseer (board rows not terminal in the current repo if any). Probes run for install, remove and restore. |
| U10 | Downgrade with user edits | Fixed order: version gates (downgrade, major) first, then busy probe, then file plan and conflict decision. A refused gate means no conflict prompt. |
| U11 | Path becomes protected after being tracked | Drop it from the baseline, never touch the file, report "now user-owned". |
| U12 | Keep list changes between versions | Same as U11 for newly kept paths. A path leaving the keep list is not adopted: if on disk it is treated as row 12/13 (not in B). |
| U13 | `pending/` copies when upstream moves again | Replace the skill's `pending/` folder entirely with the newest held upstream; the previous `pending/` goes into an unpinned snapshot. |
| U14 | Setup for a held skill | Setup runs only for applied versions. A held skill runs only `check` steps for its current on-disk version; external steps wait until the hold resolves. |
| U15 | Rollback itself fails | Retry with backoff; still failing -> leave the journal in place, mark the skill `incomplete` in the record, stop with exit 3 and print the exact files and their pre-image paths. Next run's recovery retries. |
| U16 | Ctrl-C / SIGINT between or during skills | Signal handler: finish the current file op, roll back the current skill from pre-images, keep earlier skills applied, release the lock, exit 130. A hard kill falls back to journal recovery. |
| U17 | `setup.mjs` throws or hangs | Run in a child process with a timeout (default 60 s, per-step override in setup.json). Crash or timeout -> step `failed`, reported, never fatal to install. |
| U18 | Endless "I ran it, re-check" | Max 3 re-checks per step per run, then the step is `pending`. |
| U19 | Remove while busy | Busy probes (U9) run before remove; `--even-if-busy` required. |
| U20 | Remove of a held skill | Delete its `pending/` folder; snapshot it first (unpinned). |
| U21 | Restore a skill no longer in the record | Allowed: restored files land as an unmanaged folder; `status` shows it; a later install adopts it. Protected paths never written. |
| U22 | Restore an older layout over a newer one | Snapshots store the skill version and file list. Restoring across versions requires confirmation (`--allow-cross-version` non-interactive); files in the current layout that the snapshot lacks are snapshotted then removed only if managed and unchanged; user files stay. An adoption snapshot records the copied folder's own `metadata.version` (`null` when absent), and restoring it over a versioned record requires the cross-version flag, removes that record entry, and leaves external setup registered. |
| U23 | Snapshot retention | `restore --prune --older-than <days>` deletes unpinned snapshots only; pinned need `--include-pinned` plus confirmation. Never automatic. `status` shows snapshot disk use. |
| U24 | Corrupt or truncated journal | Stop, exit 3, do not touch files. Move the journal to `.skills-installer/journal-corrupt-<ts>`, mark every skill it names `incomplete`, print the paths; `install --repair` reruns adoption for incomplete skills (snapshot then upstream). |
| U25 | Multi-profile (`CLAUDE_CONFIG_DIR`) | v1 handles one target per run; the record is per target. Documented, not otherwise handled (deferred per Fable). |

Additional decisions carried from the review:
- Conflict scope: per skill. Keep-mine holds the whole skill; upstream copies live in `<target>/.skills-installer/pending/<skill>/<path>`.
- "Save my copy": pinned whole-skill snapshot minus protected paths.
- Adoption: per skill; equal -> silent; any difference -> snapshot-then-update or leave unmanaged ([ni] leave).
- Setup step types: `check` and `external`; external steps print commands, the installer never writes `~/.claude.json` or `settings.json`.
- Protected globs + keep list per skill in `setup.json` (orchestrate: `presets/**`, `pools.md`, `references/models.md`; voice: `assets/support-email.md` keep; others: `presets/**`).
