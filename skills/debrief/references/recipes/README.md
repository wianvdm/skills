# Investigation recipes

Settle an assumption or a requirement's premise with evidence instead of a question. Each recipe is a method, not SQL: objects differ per task; the check's shape does not.

Read only the recipe the current question needs.

| Recipe | Answers | Use when |
|---|---|---|
| [readers-by-join.md](readers-by-join.md) | What happens to every consumer if a row changes state or a value goes NULL? | The task changes a filter, a flag, or nullability on something other code reads |
| [rule-replay.md](rule-replay.md) | Which candidate rule matches how users behaved? | Two or more readings of a rule survive and existing rows show past behaviour |
| [natural-experiment.md](natural-experiment.md) | What does the end state already look like in the data? | Records already exist in the state the task would create |
| [red-green-both-ways.md](red-green-both-ways.md) | Where does each candidate rule fail, in each direction? | Choosing between rules, or declaring one clean |

## Shared rules

- **Read-only.** Data checks run only through the preset's Data lane with `data_lane` on: reads on a local instance, never production. Outputs go to `evidence/`, and the assumption row's `test run` cell points there. Without a data lane, a recipe that needs data is a limit, not a result.
- **Dev data is not production.** A recipe result settles a reading of the code, not a production count. Say "local dev" next to every number.
- **Deployed beats repo** when the preset declares a deployed source of truth: read definitions from the database, not from the repo scripts.
- **A blocked query is a limit, not a result.** If a hook blocks a statement, rewrite it as a plain SELECT or CTE. If that fails, record the block in the row's `result` cell.
