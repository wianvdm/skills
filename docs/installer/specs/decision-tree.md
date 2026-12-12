# Installer decision tree (revised, v1)

> Provenance: sections 4 to 6 of the Fable review of the draft decision tree (2026-12-09): answers to the draft's open questions, v1 scope, and the revised tree the installer implements.

## 4. Open questions

1. **Baseline: hashes in the record or a pristine copy?** Hashes only. The decision table needs equality alone, and a second tree is more state to keep consistent.
2. **Snapshot scope?** The whole skill folder minus protected and `keep` paths. Changed files alone cannot be restored into a working skill once the unchanged files have moved on.
3. **Adoption: every differing file a conflict?** No. Decide per skill: files equal to upstream adopt silently, and if any differ, take one pinned snapshot and then install upstream; `[ni]` leaves the skill unmanaged. Without a baseline, stale and edited look identical, and here all 11 skills would raise conflicts the user cannot judge.
4. **`.upstream` beside the file?** No. Write it to `<target>/.skills-installer/pending/<skill>/<path>`. The skill folder then holds nothing the loader, the orchestrate server hash or a glob can pick up, and removal needs no stray-file rules. This reads the agreed "alongside" as "kept next to the install", not "in the same directory".
5. **Step types enough?** Use two, `check` and `external`, and give every `external` step a `probe` and an `undo`. Nothing in the repo needs `local` once the scaffold is cut.

## 5. v1 and later

**v1**

- Root `package.json` with a `bin`, zero dependencies, and `.gitattributes`.
- Global Claude Code target, honouring `CLAUDE_CONFIG_DIR`.
- Commands `status`, `install`, `remove`, `restore`; plan then `--apply`; `--json`.
- Record with normalised hashes, lock, journal, rollback-only recovery.
- Per-file apply with retries, case-folded paths, path validation.
- The revised file table; conflicts per skill with keep-mine (hold), override and save-mine.
- Adoption per skill with a pinned snapshot.
- Protected globs per skill, plus the `keep` list.
- Setup: `requires`, `check` steps, `external` steps with probe and printed commands, orchestrate `busy` probe, post-apply notices.
- Installer tests on `node:test` against temp directories, including a case-insensitive and a CRLF fixture.
- One manual check: Claude Code lists no skill from `<target>/.skills-installer/`.

**Later**

- Applying and undoing external steps through `claude mcp`.
- Per-file conflict resolution with a diff view.
- The `/skills-setup` skill wrapper.
- Project scope and other targets.
- `replaces` for renamed skills.
- A released-hash manifest so adoption can tell stale from edited.
- Snapshot pruning.
- Install excludes for tests and evals.
- Multi-profile fan-out.
- Non-skill payloads such as `claude/CLAUDE.md`.
- Three-way merge: probably never.

## 6. Revised decision tree

Notation as in the draft: `?` is a decision, `->` an outcome, `[ni]` the non-interactive default.

State layout: the record is `<target>/.skills-install.json`. Everything else sits under `<target>/.skills-installer/`: `lock`, `journal`, `staging/`, `preimage/`, `snapshots/<skill>/<timestamp>[-pinned]/`, `pending/<skill>/`.

### 6.0 Entry

- Invoked as `npx github:wianvdm/skills[#ref] <command>` or `node installer/install.mjs <command>` from a clone.
- `install` and `configure` use the checkout the installer runs from unless `--source` is given. `check` and `update` use GitHub `main` unless `--source` or `--remote` is given; an npx `#<ref>` does not change that default. `status` always uses the installer's checkout.
- `? mode` -> TTY and no `--apply`: interactive. Otherwise non-interactive: every decision comes from a flag or its `[ni]` default, and a decision with no safe default stops with exit 2 and names the flag.
- `? command` -> `status | install | remove | restore`. None: interactive menu; `[ni]` `status`.
- One command per run, except in the TUI: a command chosen from the menu that ends read-only (Status, Check) or fails with a recoverable error (a usage or state error the installer reports, not a crash) offers `enter back to menu · q quit`. Enter returns to the menu, `q` ends the run. Exit code is the last command's (the error's after a recoverable error). `q` at the menu exits with it; `q` at a menu that ran nothing exits 130. A command named on the command line, `--json`, non-interactive runs and the numbered fallback run one command and exit with its code.
- Every write command builds a plan first. Interactive confirms it. Non-interactive executes only with `--apply`; without it, print the plan and exit 0, or exit 1 when there is work.

### 6.1 Preflight

1. Node below minimum -> stop.
2. Target: `--target`, else `${CLAUDE_CONFIG_DIR:-~/.claude}/skills`.
   - Config directory missing -> stop.
   - `skills/` missing -> `? create` `[ni]` create.
   - Not writable -> stop.
   - Target is a link or junction -> resolve it; staging stays on that volume.
3. Lock (write commands): create exclusively.
   - Held by a live pid, or by another host -> stop.
   - Dead pid on this host -> take over and run step 4.
4. Journal present -> roll back (6.9), then continue.
5. Record:
   - Absent -> first-time target.
   - Readable, supported schema and hash id -> load.
   - Newer schema -> stop.
   - Corrupt -> `? set aside and adopt` `[ni]` stop.
6. Source validation: `skills/*/SKILL.md` present, frontmatter parses, paths portable, no case collisions, no symlinks. Any failure -> stop.

### 6.2 Scan

Per skill, one state:

| State | Meaning |
|---|---|
| absent | In source, not on disk |
| clean | In the record, no local changes |
| edited | In the record, local changes |
| held | In the record, kept back by an earlier keep-mine |
| unmanaged | On disk, not in the record |
| missing | In the record, folder gone |
| linked | Skill folder is a symlink or junction |
| retired | In the record, no longer in source |

Folders in neither the record nor the source are invisible to the installer.

### 6.3 Selection

1. `? which skills` multi-select; `--skill a,b` or `--all`. Names match case-insensitively. `[ni]` `install` with no selection means every skill in the record; a first-time target must name skills or pass `--all`.
2. Unknown name -> stop, list available.
3. Companions (loop and overseer suggest orchestrate) -> print one line, no prompt.
4. missing -> named explicitly: reinstall. Otherwise drop from the record and report.
5. linked -> `? convert to a managed copy | skip` `[ni]` skip.
6. retired -> report; removal only through `remove`.

### 6.4 Plan: install (per selected skill)

1. Version gates:
   - Source version lower than installed -> `? allow downgrade` `[ni]` skip the skill, exit 2 (`--allow-downgrade`).
   - Major bump -> show it; `? continue` `[ni]` skip the skill, exit 2 (`--allow-major`).
   - Same version, different content -> continue, labelled "unversioned change".
2. `busy` probe (orchestrate: live heartbeats) -> `? update anyway | skip` `[ni]` skip, exit 1 (`--even-if-busy`).
3. State absent -> create every non-protected source file.
4. State unmanaged (adoption, no baseline):
   - Classify each non-protected file: equal to upstream, differs, missing on disk, or extra (not in upstream).
   - Nothing differs -> adopt silently in every mode: create the missing files, record hashes, leave extras.
   - Something differs -> `? snapshot then update | leave unmanaged` `[ni]` leave, exit 1 (`--adopt snapshot`).
   - Snapshot then update: pinned whole-skill snapshot minus protected paths, then write every upstream file.
   - Extras stay and are listed; `--clean-extras` moves them into the snapshot.
5. State clean, edited or held: per file, disk (D), baseline (B), upstream (U):

   | # | D vs B | U vs B | Action |
   |---|---|---|---|
   | 1 | same | same | nothing, no write |
   | 2 | same | changed | replace |
   | 3 | same | removed | delete |
   | 4 | changed | same | keep D |
   | 5 | changed | changed, U equals D | nothing; baseline becomes U |
   | 6 | changed | changed, U differs | conflict |
   | 7 | changed | removed | conflict |
   | 8 | deleted by user | same | stay deleted, report |
   | 9 | deleted by user | changed | conflict |
   | 10 | deleted by user | removed | drop from baseline |
   | 11 | not in B, on disk | not in U | never touched |
   | 12 | not in B, on disk | added, U equals D | adopt into baseline |
   | 13 | not in B, on disk | added, U differs | conflict |
   | 14 | not in B, not on disk | added | create |
   | 15 | protected path | any | never read into the plan, written or created |
   | 16 | case-only rename upstream | any | rename in place, then apply the row for its content |
   | 17 | file and directory swap at one path | any | remove the old side by rows 3 or 7, then add |

6. Any conflict row -> one decision for the skill:
   - **Override:** snapshot the skill, apply every row, conflicts take upstream.
   - **Save my copy, then update:** the same, with the snapshot pinned and listed in `status`.
   - **Keep mine:** hold. Write nothing into the skill. Copy upstream for the conflicted files to `pending/<skill>/`. Record the held upstream hash, so later runs stay quiet until upstream changes again.
   - `[ni]` keep mine, exit 1; `--on-conflict override|save-mine` opts in.
7. State held with upstream unchanged since the hold -> nothing; `status` shows it. `install --skill x --on-conflict ...` resolves it.
8. No file actions -> "up to date"; setup still runs (6.6).
9. Fingerprint the plan: record hash plus the hash of every file it will touch.

### 6.5 Apply (per skill, in plan order)

1. Re-check the fingerprint -> drift: stop, re-plan.
2. Stage every new file under `staging/` and verify hashes. Failure -> nothing changed, stop.
3. Write the journal: each operation with path, pre-image hash and planned hash.
4. Copy pre-images of every file to be replaced or deleted. Take the persistent snapshot if the decision calls for one. Failure -> stop before any target write.
5. Apply per file: rename-over from staging, delete, in-place rename. Retry EPERM, EBUSY and EACCES with backoff.
6. Any failure -> restore this skill from its pre-images, report, continue with the next skill, final exit 3.
7. Verify: every applied file matches its planned hash and `SKILL.md` frontmatter parses. Failure -> step 6.
8. Write the record atomically: baseline is the applied set; kept user files keep their old entry.
9. Delete pre-images, staging and the journal entry for the skill.
10. After the last skill: JSON retains the restart and reconnect notices in `result.notices`; human output prints the reconnect notice only when an external step changed. Release the lock.

### 6.6 Setup (per selected skill, from `installer/skills/<skill>.json`; no per-skill setup code)

1. `requires` (Node version, `gh`, `az`) -> unmet: report with an install hint; never blocks.
2. `check` steps -> run read-only with a timeout; failure is reported, not fatal.
3. `external` steps -> probe:
   - current -> nothing.
   - foreign -> never touched, reported.
   - unknown -> print how to check by hand.
   - absent or drifted -> print the exact commands for this shell and profile, env shown.
     - Interactive: `? I ran it, check again | Skip for now | Never ask again`.
     - `[ni]` list as pending, exit 1.
4. Declined steps go in the record so `status` stops raising them.
5. Presets -> never created by setup; when the skill ships an example and has no presets, non-interactive output says "Run `skills configure <skill>` to copy it"; interactive runs point to Configure.

### 6.7 Remove (per skill)

1. Skill not in the record -> stop; the installer removes only what it manages.
2. External steps probe as current or drifted -> show the undo command.
   - Interactive: `? I ran it, check again | Leave it registered | Cancel`.
   - `[ni]` stop with exit 2 unless `--leave-setup`.
3. Pinned snapshot of the whole skill folder minus protected and `keep` paths, reason `remove`, no prompt. Its `meta.json` stores the removed record entry. No files, no snapshot.
4. Delete managed files. Protected paths, user files and `keep` entries stay.
5. Folder empty -> delete it. Otherwise leave it and list what remains. With `SKILL.md` gone the skill no longer loads.
6. Drop the skill from the record. State outside the target (`~/.orchestrate-state`) is untouched; print its path.

### 6.8 Restore

1. List snapshots per skill, pinned first -> `? pick` `[ni]` needs `--snapshot <id>`.
2. Current non-protected files differ from the snapshot -> snapshot them first.
3. Snapshot from `remove` and the target already holds the skill (a record entry, or files whose bytes differ; hashes ignore CRLF and BOM) -> exit 2 naming `--on-conflict`. `override` restores and keeps the current copy in an unpinned snapshot; `save-mine` keeps it pinned, then restores; `keep-mine` skips the restore, exit 1, no writes. Interactive: `? What should happen to your current files?`.
4. Restore files byte-identical; never write protected paths. A `remove` snapshot also re-adds the record entry with `held` cleared, so the skill is managed again. Setup steps are not claimed as applied (remove undid them): rerun setup. For other snapshots the baseline is unchanged, so restored files show as user changes on the next scan. An adoption snapshot records the copied folder's own `metadata.version` (`null` when absent), and restoring it removes the record entry and leaves external setup registered so the pre-adoption folder returns unmanaged.

### 6.9 Recovery (journal found in preflight)

1. Per journaled operation:
   - Disk matches the pre-image hash -> nothing.
   - Disk matches the planned hash -> restore the pre-image.
   - Disk matches neither -> snapshot it, then restore the pre-image.
2. Pre-image missing -> mark the skill incomplete in the record and stop. The next `install` repairs it, since every remaining file is a released version or already snapshotted.
3. Remove staging and the journal, then continue the requested command.

### 6.10 Cross-cutting

- **Hashing:** `sha256-lf-v1`. Text is CRLF to LF with the BOM stripped; a NUL in the first 8 KB means binary, hashed raw.
- **Paths:** record keys are `/`-separated and relative to the skill; no absolute paths in the record. Lookups case-fold on win32 and darwin. Protected globs always match case-insensitively.
- **Record shape:** `schema`, `hash`, `installer`, and per skill `version`, `source` (commit and dirty flag when `.git` exists), `files`, `held`, `keep`, `setup` (applied and declined steps, undo recipes).
- **External files:** `~/.claude.json` and `settings.json` are read for probes, never written.
- **Output:** human summary; `--json` emits the plan and the result.
- **Exit codes:** 0 done, up to date, or a check with downgrades alone; 1 work pending (skill upgrades, held skills, pending setup); 2 a decision needs a flag; 3 error, affected skills rolled back.
- **Privacy:** no network access of its own; fetching is npm's or git's.
