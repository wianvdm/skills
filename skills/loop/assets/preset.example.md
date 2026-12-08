# Delivery

Copy this file to `presets/<name>.md` beside `SKILL.md`; name it `default.md` to select it when no preset is named. Replace `<unit paths>` at invocation time. Skill steps marked optional follow the missing-skill fallback in `SKILL.md`.

Use for a clear implementation goal or agreed plan that should be completed in coherent, verified, locally committed units.

## Cycle

1. Implement the next coherent unit within its explicit paths, including directly relevant checks.
2. Optional: run `/standards` on the unit's changed paths.
3. Optional: run `/voice` on the unit's changed paths.
4. Run the remaining relevant verification on the completed unit.
5. Optional: run `/commit --auto <unit paths>` for the approved unit scope when that skill supports delegated approval. Accept its proposed split when every commit remains within the same unit.

## Completion

Every goal or plan item is implemented and passes its relevant verification. A commit alone is insufficient.

## Requested authority

- Apply `/standards` and `/voice` changes within the current unit.
- Accept and create local commits proposed by `/commit --auto` within the current unit, including proposed splits.
- Record exact commit messages and resulting hashes in run history.

## Reserved decisions

- Pushing, amending, or publishing.
- Staging unrelated or unnamed files.
- Behavior changes discovered during a quality pass.
- Scope expansion, ambiguous desired behavior, or missing acceptance criteria.
- Editing unrelated or unnamed files.
- Commit-skill hard stops, hook failures, and sensitive or generated files it rejects.

## Termination

Goal-bound: no fixed round cap. Continue while each round produces a completed, verified unit. Retry a failed step once with its failure evidence; block a second failure. Suspend after repeated rounds without a completed unit or other meaningful progress.

## Overrides

List further permitted overrides as `<base-section>: <override>`. The five sections above override their same-named base sections; Reserved decisions narrow only where Requested authority asks for it. Name every overridden base section or rule; override no other base rule.
