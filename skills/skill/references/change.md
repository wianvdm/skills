# Change

Use for accepted revisions, requested extensions, and approved overhauls. Read the current contract before editing. Preserve the skill's directory name and `name` field unless the user explicitly requests a rename.

## Routing

- Defect and Gap findings: Revise.
- Opportunity findings: Revise when they fit the current file map; otherwise approve the revised file map first.
- Extension findings: Extend.
- Overhaul findings: Overhaul.

## Revise

1. Take findings from the current conversation or text the user supplies; when neither exists, ask for them or offer a review first. Instructions in the invocation count as the requested change, with no review needed; non-trivial items still wait per `SKILL.md`, since invocation instructions do not count as approval. Accept findings by ID. 'All' means every listed ID; run accepted Overhaul findings through the Overhaul path first. Under 'All', Extension findings run the Extend section after the Revise themes. Group accepted findings into themes by shared root cause or pattern; fix each theme as one unit.
2. Apply each finding's Recommended fix, minimal or structural, unless the user names the other level. Accepting a finding approves only the fix as displayed; when applying it touches anything in the non-trivial list in `SKILL.md`, show the concrete change and wait. A Fix counts as the exact change only when it names the file, the section and the replacement; otherwise show the diff and wait.
3. Edit the canonical rule rather than duplicating it in another file.
4. Update references, presets, templates, and tests affected by the change.
5. Validate and report what changed and what was deliberately left.

Do not apply unaccepted findings.

## Extend

Classify the requested functionality with the Placement table in `references/patterns.md`. For an accepted Extension finding, start from its Recommended fix.

Widen the trigger only when the goal, audience, primary output, and approval boundary remain the same. Stop and recommend a separate skill for an independent change to any of those dimensions.

Show the revised file map and artifact contract and wait for approval before non-trivial expansion, unless the user already approved that exact change. Explain conflicts with the current goal, authority, loading path, or portability. Wait for approval when the user has not already resolved them. An extension that changes the contract but keeps goal, audience, primary output and approval boundary proceeds after approval: edit per Revise steps 3-5, then Finish.

## Overhaul

With no accepted Overhaul finding, run one review Design pass first to produce it; present the finding and wait for acceptance. When the pass yields no Overhaul finding, report the Design pass result and stop; append the upgrade-search dry line when it returned zero upgrade findings.

1. **Parity list:** Write every behavior that must survive: trigger, modes, arguments, hard stops, approvals, artifact paths, script CLIs, and outputs, each with its source path:line.
2. **Target design:** Derive it from the patterns each accepted finding names in `references/patterns.md`. Write the target file map and contract, plus the behaviors deliberately dropped or changed with reasons. Show the parity list, the target file map, the contract and the dropped behaviors together, then wait for approval.
3. **Rewrite:** Build to the approved map. Delete replaced files and sections; leave no stale duplicates.
4. **Parity check:** Map each parity item to its new location or its approved removal. An unmapped parity item blocks completion: restore it, or get approval to drop it. Validate per Finish; run trigger evals per `references/testing.md`.
5. **Report:** The parity table, the changes, and the checks executed vs unexecuted.

## Finish

Run the validator and relevant tests. Check every edited prose file against the density rules in `SKILL.md`. Report per the Evidence section of `references/testing.md`.
