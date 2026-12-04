# State

Default to stateless skills. Generated artifacts do not imply operational state. Add state only when a later invocation must resume workflow decisions or protect previous side effects.

## Applicability

Stateful skills may need suspension, approvals, ordered transitions, retries, delegation, or long-running work. Require a simpler alternative before introducing state for a one-shot transformation or chat response.

## Contract

Store operational state at `state.json` within the artifacts scope defined in `references/artifacts.md`. Define:

- **Identity:** Schema version, scope, goal, and current run.
- **Workflow:** Resolved cycle, preset hash, current step, and terminal states.
- **Authority:** Approved actions and their boundaries.
- **Progress:** Completed evidence, attempts, and no-progress handling.
- **Pending decision:** Question, proposal, approval, or blocker.
- **Side effects:** Applied edits, commits, publications, and partial results.
- **Time:** Creation, update, and relevant deadlines.

Use explicit states such as `running`, `approval-required`, `blocked`, `stopped`, `completed`, and `limit-reached` only when the workflow needs them. Define valid transitions and reject invalid ones.

## Side effects

Record a result before advancing. After interruption, inspect the workspace before repeating a step. A completed manual action needs its actual result recorded, not a repeated side effect.

Commit, publication, and external actions require special resume evidence. Never infer success from a missing error or an expected result.

## Storage and supervision

Use atomic writes and one state writer. Resolve concurrent ownership before allowing parallel writers. Keep secrets and private credentials out of state.

Stop on corrupt state or an unsupported schema version. Preserve the original state without overwriting, reinitializing, or migrating it; surface the recovery decision. Retain completed state unless the skill defines an explicit archive policy.

Advance from observable events rather than sleep loops or polling prohibited by the host. A skill cannot promise autonomous wakeups without host support.

## Review

Inspect schema validation, transition tests, retry limits, scope discovery, terminal behavior, and preset changes. Mark resume behavior unknown until its recovery path has been inspected or executed.
