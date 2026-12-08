# Trigger evals

Run when `description` in `SKILL.md` changes.

| Input | Expected |
|---|---|
| `/pr-desc` | Trigger; use the current branch. |
| `write the PR description for this branch` | Trigger; draft the branch description. |
| `redo the description on PR 412` | Trigger; redraft an existing provider PR. |
| `publish this approved body to the existing GitHub PR` | Trigger; publish after confirmation and safety checks. |
| `/pr-desc team https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/9` | Trigger; named preset and Azure DevOps PR. |
| `/commit` | No trigger; route to commit. |
| `write a commit message` | No trigger; not a PR description. |
| `open a PR for this branch` | No trigger; creation is out of scope. |
| `review PR 412` | No trigger; code review only. |
| `/debrief 4512` | No trigger; route to debrief. |
| `/voice terse the PR body` | No trigger; voice edits prose without collecting or publishing. |
| `merge PR 412` | No trigger; merging is out of scope. |
