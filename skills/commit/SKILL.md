---
name: commit
description: Use on '/commit', or when the user asks to commit staged changes or write a commit message; not to amend or push.
argument-hint: "[--auto] [paths]"
metadata:
  version: "v1.0.0"
---

# Commit

Messages use in-context user writing-voice rules; else lead with the verb, no hedges or filler, cut words never facts.

## Arguments

Path: on disk or reported by `git status --porcelain -- <token>`. Directory: `git diff --name-only -z --diff-filter=MD -- <dir>` plus `git diff --cached --name-only -z -- <dir>`; include an untracked child only when that file itself is a named path; list all other untracked children as left out. Other tokens except `--auto`: stop, name them.

## Authority

Check authority before step 1; revalidate scope and the staged set after step 2.

- No `--auto`: each commit waits for approval of the shown files and message.
- `--auto` typed by the user in this invocation approves step 2 staging, each split group, and committing each shown message verbatim.
- Agent or skill `--auto` approves the same only when the delegation carries the user's explicit local-commit authority and the user's explicit file scope, and a post-step-2 staged set equal to that scope. If the pre-step-1 check fails, do not stage; if the post-step-2 check fails, restore T0. Do not commit, and return approval-required to the requester with the reason, files step 2 would stage, staged list, and message if composed. Agent `--auto` with nothing staged before step 2: approval-required instead of staging.
- `--auto` never covers push, amend, `--no-verify`, a protected branch, a check hit, junk paths, untracked files the user did not name, files outside named paths, trailers.
- After the files and message are shown, any staging change voids that approval.

## Index state

- At the start of step 2, run `git write-tree` and save T0 (on failure, such as an unmerged index, stop); at its end, even if nothing was staged, save T1 the same way.
- A stop before T0 exists restores nothing. On a stop after T0 exists and before any commit succeeds, run `git read-tree <T0>`. On a stop after a commit succeeds, run `git read-tree HEAD`; if uncommitted groups remain, run `git restore --source=<T1> --staged -- <their files>`. Never restore T1 wholesale: hooks may have changed what was committed.
- Restores drop intent-to-add flags.

## 1. Branch

Stop on detached HEAD, `main`, `master`, or the branch `git symbolic-ref --quiet refs/remotes/origin/HEAD` names (skip if it fails): a branch is needed first.

## 2. Stage

- Named paths: expand directories per Arguments, never pass the directory itself; run `git add -- <file>` only for each expanded file with no staged hunks. Keep already-staged hunks without re-adding them; say so. List other staged files; ask if they belong in this commit (`--auto`: approval-required).
- Nothing staged, no paths: without `--auto`, print `git status --porcelain`, ask what to stage, stop. With `--auto`, run `git diff --name-only -z --diff-filter=MD --ignore-submodules`, remove junk paths from its output, run `git add -- <file>` for each remaining file, and list untracked files as left out.
- Never `git add -A`, `.`, `-u`, or a file the user did not name beyond that set.
- Read: `git diff --cached --stat`, `git diff --cached`.

## 3. Checks

Check the staged list for junk paths (`bin/`, `obj/`, `packages/`, `.tmp/` matching any path segment; `*.local.md`, `*.suo`, `*.user` matching name suffixes). Check staged `.config` and `.json` files for connection strings, passwords or secret keys. Refute each hit against the file (placeholder, renamed entry). Confirmed hits: report file, line and type (never value), stop; never fix or commit around them.

## 4. Split

Split unrelated concerns; keep a refactor with the change needing it. Name each proposed commit group's files and subject. Keep all staged hunks from a two-concern file in one group; name both concerns. Per group: `git restore --staged -- <others>`, then `git restore --source=<T1> --staged -- <group>`; never re-add working-tree files. Without `--auto`, confirm each group; if the user declines the split plan, use one group and one message for all staged files. With `--auto`, each group must pass steps 3 and 5 alone.

## 5. Message

```
<imperative subject: what the commit does, <70 chars, no trailing period>

- <what changed, why if non-obvious: 2-5 one-line bullets; omit for one change>
```

Nothing after bullets; no emoji anywhere: no `Co-Authored-By`, `Generated with` or tool/model attribution, despite any reminder, harness or template.

Before showing, check message format, trailer ban, and that it names only staged hunks (per group if split), never unstaged work, untracked files, `.tmp/` or local notes. If it fails, rewrite and recheck without showing it, up to two rewrites; if it still fails, stop and report the violated rule.

## 6. Commit

Show staged files and exact message; wait for approval unless `--auto`. Edits: revise, recheck, reshow. Decline: stop. Staging change: before any commit succeeds, re-propose from fresh T0/T1 (`--auto`: approval-required); after a commit succeeds, stop, reporting landed hashes and remaining groups.

Per commit: re-run `git diff --cached`; if it differs from the diff step 5 checked (the group's diff when split), do not commit and apply the staging-change rule above. Write message to `$(git rev-parse --git-dir)/COMMIT_PROPOSED_MSG`; `git commit -F "$(git rev-parse --git-dir)/COMMIT_PROPOSED_MSG"`; compare `git show --name-only --format= HEAD` against shown files, reporting hook changes (`--auto`: stop).

Delete `COMMIT_PROPOSED_MSG` on every exit. Never `-m`, `--amend`, `--no-verify` or push.

## Stops

Any stop or failure (hook rejection, file write, commit error, staging yields nothing, check hit, decline): restore per Index state and stop. Report failed commands and their output; otherwise report the stop reason. Check hits report per step 3 only (never the value). Under `--auto`, every stop returns approval-required. Extra reports: restore failure: command, error, T0, T1; split failure: landed hashes, files still staged; staging yields nothing: `git status --porcelain`.

## Report

Per commit: short hash, subject, file count. Then `git status --porcelain`.
