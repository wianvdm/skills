# Testing

Choose the smallest evidence set that answers the changed behavior. Execution evals are optional; deterministic failures and unsafe claims require checks appropriate to their risk.

## Trigger evals

Required whenever the description changes; use also when changing invocation routing. Test at least 3 realistic should-trigger and 2 near-miss should-not-trigger prompts; every prompt must route correctly. Include the skill's actual consumers, artifacts, paths, and vocabulary. Without subagents, inspect the description against each prompt and report the result as inspected, not executed.

Measure triggering separately from execution quality. A well-written workflow cannot compensate for a description that never loads.

## Execution evals

Use for objectively verifiable inputs, outputs, file transformations, state transitions, or artifact contracts. Define observable assertions about the result rather than assertions about the implementation's wording.

For subjective design or writing, use human review against explicit criteria. Do not convert preference into a numeric score.

## Script tests

Test non-trivial deterministic logic, validation, state transitions, path handling, and failure cases. Keep tests beside scripts or in the skill's established test layout. Run existing tests affected by a change.

## Evidence

Report separately, and never claim that an unexecuted check passed:

- Executed checks and their results.
- Inspected artifacts and review criteria.
- Unexecuted checks and unknown behavior.
- Failures, flakes, and coverage gaps.

Evaluation outputs follow the target skill's evaluation workspace convention rather than its generated-artifact root.
