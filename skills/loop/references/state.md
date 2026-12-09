# Loop state

Use one file-backed run per scope. The runner has no package dependencies and requires Node and Git. Run its commands from inside the target Git worktree.

State scopes are append-only. Do not overwrite an existing run, including a completed one. Use a more specific new scope for another run.

## Initialize

Resolve the scope and check the artifact path before writing the run configuration:

```bash
git check-ignore -q .artifacts/<scope>/loop/probe
```

Create `.artifacts/<scope>/loop/run.json`:

```json
{
  "scope": "ticket-123",
  "goal": "Implement ticket #123 according to the agreed plan",
  "completion_criteria": [
    "Every plan item is implemented",
    "Relevant verification passes for every unit"
  ],
  "cycle": [
    "Implement the next coherent unit",
    "Run /standards on the unit paths",
    "Run /voice on the unit paths",
    "Run relevant verification",
    "Run /commit --auto within the authorized unit scope"
  ],
  "delegated_authority": [
    "Apply quality-pass changes within the current unit",
    "Create local commits proposed for the current unit; never push"
  ],
  "instructions": "",
  "max_rounds": null
}
```

`max_rounds: null` creates a goal-bound run. A positive integer creates a round-bounded run. Completion criteria and cycle steps must be non-empty arrays. The runner enforces round bounds; time and per-attempt bounds belong to step execution and its active supervision.

Initialize a named-preset run, or omit `--preset` for the base cycle:

```bash
node <skill-dir>/scripts/loop_state.mjs init .artifacts/<scope>/loop/run.json --preset <preset-path>
```

The runner records the preset name, absolute path, SHA-256 and the skill's `metadata.version` in `state.json`. It repeats the Git-ignore check before writing, uses atomic replacement and assumes one state writer at a time. Every JSON file argument accepts `-` for stdin.

## Execute a step

```bash
node <skill-dir>/scripts/loop_state.mjs start <scope>
```

Record a successful result in a JSON object with a `summary`:

```json
{
  "summary": "Implemented the inventory validator",
  "changed_paths": ["Library/Inventory/Validator.cs"],
  "evidence": ["Focused validator tests passed"]
}
```

The final step of each cycle must also include `progress`, indicating whether the whole round moved observably toward the goal:

```json
{
  "summary": "Committed the verified inventory unit",
  "progress": true,
  "commits": ["a1b2c3d"]
}
```

Record a running step, or use `record` to start and complete a pending step in one call:

```bash
node <skill-dir>/scripts/loop_state.mjs complete-step <scope> <result.json|->
node <skill-dir>/scripts/loop_state.mjs record <scope> <result.json|->
```

Both apply the same validation and history events. Intermediate completion advances to the next step. Final completion enters `cycle_complete` so the agent can assess the goal before starting another round.

## Finish or advance

Finish only after the final step has entered `cycle_complete` and the completion criteria are satisfied:

```bash
node <skill-dir>/scripts/loop_state.mjs finish <scope> <completion-result.json|->
```

Otherwise advance:

```bash
node <skill-dir>/scripts/loop_state.mjs advance <scope>
```

`advance` starts the next round, reaches `limit-reached` at an explicit round bound, or blocks after two consecutive rounds without meaningful progress. Do not call it when the goal is complete. With user approval, add rounds to a `limit-reached` run; it returns to `cycle_complete` for `advance`:

```bash
node <skill-dir>/scripts/loop_state.mjs extend <scope> <additional-rounds>
```

## Failure and retry

Record a failed running step:

```bash
node <skill-dir>/scripts/loop_state.mjs fail-step <scope> <failure-result.json|->
```

The first failure returns the same step to `pending`. Start it again only with the failure evidence and a credible correction. The second failure changes the run to `blocked`.

Resuming at the retry limit resets `step_failures` and `step_attempt` to zero, including after `stop`, and records `previous_failures` in `run_resumed`.

## Suspend and resume

Create a suspension object:

```json
{
  "status": "approval-required",
  "reason": "The commit proposal includes a file outside the authorized unit",
  "proposal": {
    "message": "Proposed commit message",
    "files": ["src/example.cs", "src/unrelated.cs"]
  },
  "side_effects": "No commit was created"
}
```

Use `approval-required` for a user decision and `blocked` for missing information or unresolved failure.

```bash
node <skill-dir>/scripts/loop_state.mjs suspend <scope> <suspension.json|->
node <skill-dir>/scripts/loop_state.mjs resume [scope] [--preset <preset-path>] [--keep-cycle]
node <skill-dir>/scripts/loop_state.mjs stop [scope]
node <skill-dir>/scripts/loop_state.mjs status [scope]
```

Without a scope, `resume` and `stop` require exactly one eligible active run. `status` without a scope lists all runs.
Scope-less `status` lists unreadable scopes as `{scope, error}`; scope-less `resume` and `stop` skip them.

Suspension and stopping preserve the unresolved step. After resuming, inspect possible side effects before starting that step again. If the user completed it manually, start the step only to record its actual result with `complete-step`; do not repeat the work.

## Preset changes

A named-preset run requires `resume --preset`; the runner refuses preset hash or skill-version drift and prints the stored and current values. After a user decision, `--keep-cycle` retains the stored cycle and records the drift in `run_resumed`. Otherwise stop and create a new run under a new scope. Never replace the cycle in place. A stored preset without `skill_version` is corrupt or unsupported and cannot be resumed.
