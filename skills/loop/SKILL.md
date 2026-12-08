---
name: loop
description: Use on '/loop', or when the user asks to repeat a workflow until a goal is complete, run a named implementation or review cycle, or resume a suspended workflow. Coordinates skills and delegated decisions without weakening their hard stops.
argument-hint: "[preset] [instructions] | --resume [scope] | --status [scope] | --stop [scope]"
metadata:
  version: "v1.0.0"
---

# Loop

Own the goal, cycle, authority, and completion. Feed step outputs back into the loop. Never bypass available skills or hard stops. Questions, scope changes, unresolved trade-offs, and unauthorized proposals suspend the cycle.

## Resolve the invocation

```text
/loop [preset] [instructions]
/loop --resume [scope]
/loop --status [scope]
/loop --stop [scope]
```

Never combine `--resume`, `--status`, or `--stop` with a new run definition.

## Preset resolution

1. A first token matching `presets/<token>.md` case-insensitively names that preset; remaining text is instructions.
2. Otherwise all non-command text is instructions, including a misspelled preset name. Use `default.md` in `presets/` when present.
3. With neither, use the base.

`default` names the user's file, never the base. Presets are user-local; none ships with the skill. `assets/preset.example.md` shows their shape. Presets are self-contained; none includes another.

Every base rule applies unless explicitly overridden. Overridable: Cycle, Completion, Requested authority, Reserved decisions, Termination. Confirmation shows requested authority without granting it. Narrow reservations only by requesting matching authority. Never override loop/invoked-skill hard stops, one confirmation, `--auto` preconditions, the ignore check, or script retry/no-progress limits.

An inline cycle overrides Cycle only. The resolved preset's or base's authority, reservations, and termination still apply and appear in the confirmation. Instructions may set goal, scope, completion criteria and a round bound. Instructions may narrow authority; expansion needs explicit approval.

## Resolve the run

Establish:

- **Goal:** observable outcome or agreed plan.
- **Completion criteria:** evidence distinguishing completion from another round.
- **Cycle:** ordered steps with verification.
- **Scope:** unit paths and artifacts.
- **Authority:** delegated actions.
- **Termination:** goal-bound or explicit round bound.

Bounded runs need an explicit limit; reaching it is `limit-reached`, not completion.

Use independently verifiable units. Pass explicit paths or diffs to quality and commit steps; never expose unrelated changes to whole-worktree defaults.

Present goal, cycle, completion criteria, scope, requested authority, reservations, and termination. Print this immediately before confirmation; base uses `<name>` = `base`:

```text
loop: preset <name> (named|default|base), scope <scope>, termination <goal-bound|n rounds>
```

Wait for one confirmation before execution or delegated approvals. Skip it only when the user just approved that exact resolved run.

## Base run

### Cycle

1. Implement the next coherent unit as [UNIT]/[FEATURE] within explicit paths.
2. Review its diff against current instructions and repository conventions as [REVIEW], independent of the writer; correct only unit issues. Without an orchestrator, review in a fresh context when the host offers subagents, otherwise inline.
3. Run relevant verification as [RUNNER] and record evidence.

### Completion

Every goal or plan item is implemented and passes relevant verification. Changes stay uncommitted unless the user separately authorizes a commit workflow.

### Requested authority

- Make and review changes within the approved goal and current unit.
- Fix implementation and verification failures within the unit without changing agreed behavior.
- Record changed paths and verification evidence in run history.

### Reserved decisions

- Invoking another skill or adding one to the cycle.
- Commits, pushes, amending, and publication.
- Scope expansion, ambiguous behavior, or missing acceptance criteria.
- Editing unrelated or unnamed files.

### Termination

Goal-bound: no cap; continue while rounds produce completed, verified units. Retry a failed step once with failure evidence; block a second failure. Suspend after repeated rounds without meaningful progress.

## State

Use `scripts/loop_state.mjs`; `references/state.md` documents the run format, commands, and result schemas.

Initialize confirmed runs with `init <run.json|-> [--preset <path>]`; omit `--preset` for base. Resume with `resume [scope] [--preset <path>] [--keep-cycle]`; named-preset runs resume with `--preset <path>`. Refusal on preset-hash or skill-version drift requires `--keep-cycle` after the user chooses the stored cycle; never silently change workflows.

State lives at `.artifacts/loop/<scope>/state.json`. `.artifacts/loop/<scope>/` reverses the repo's `.artifacts/<scope>/<skill>/` layout; known exception pending the overseer port.

Select scope once: ticket, established scope, then branch with slashes replaced by hyphens. Never replace a run.

Before the first write, require the artifact path to pass `git check-ignore`. Otherwise stop and report; never edit an ignore file.

Without Node, maintain equivalent state manually and disclose lost deterministic checks. Outside Git, ask before running unpersisted.

## Authority and `--auto`

`--auto` uses existing user authorization; it grants none. Before adding it:

1. Confirm authority covers action and scope.
2. Confirm the target documents `--auto` support.
3. Pass authorization context to fresh agents.
4. Preserve validations, hard stops, and reservations.

Unsupported flags suspend as `approval-required` before invocation. Authority belongs to actions, not skill names:

- Commits: unit-local only, never pushes.
- Drafts: no publication.
- Council selection: no scope changes or trade-offs.
- Quality passes: no unrelated files.

`--auto` skills still return proposals and results; accept only those within recorded authority.

## Execute

For each round:

1. Select the next unit and scope.
2. Mark the step running; execute or delegate under the active role.
3. Record result and evidence before advancing.
4. Continue after information or authorized proposals.
5. Suspend on questions, hard stops, unsupported approvals, or out-of-scope results.
6. After the final step, assess completion and progress; finish, advance, or suspend.

A step naming an uninstalled skill: quality skills fall back to the base review step and record the substitution; side-effect steps (commit, publish) suspend as `approval-required`.

Progress means a completed plan item, accepted unit, passed verification, or accepted artifact improvement, never merely a response, review, or commit.

## Results and suspension

| State | Meaning |
|---|---|
| `running` | The cycle can continue. |
| `approval-required` | A proposal or decision needs the user. |
| `blocked` | Execution needs information or a resolved failure. |
| `stopped` | The user stopped the resumable run. |
| `completed` | Completion criteria are satisfied. |
| `limit-reached` | The explicit bound is exhausted. |

With user approval at `limit-reached`, `extend <scope> <n>` adds rounds and resumes the run.

Suspension records unit, step, reason, proposal, and side effects. Resume at the first unresolved step. After interruption or approval, inspect the workspace and partial side effects; record manually applied proposals instead of repeating them.

`--status` reports goal, round, step, state, latest event, and decision. `--stop` preserves state and prevents retries. `--resume` requires resolution of the pending question or approval.

## Active orchestration role

Follow role restrictions. As orchestrator, remain workflow controller:

- Delegate edits, verification, quality passes, reviews, and commits.
- Use control-plane state tooling only when permitted; otherwise use role facilities.
- Preserve write ownership and independent review.
- Bundle steps when useful, recording every logical result.
- Commit after writers finish and changed files are known.
- Advance on completion events; never poll, sleep-loop, or create competing supervisors.

Loop step results hold summary, changed paths, evidence, and commits, and point to the orchestrate ledger path for packet, alias, and attempt detail. No particular orchestration skill is required.

## Stop and report

End the turn only on `completed`, `approval-required`, `blocked`, `stopped`, or `limit-reached`. A step waiting on host-delivered events, such as delegated threads or background tasks, instead ends it with the step `running`; this is not suspension. Routine proposals and progress reports return to the cycle.

Report state, units, verification, commits or artifacts, pending decision, and remaining work; identify any resume scope.
