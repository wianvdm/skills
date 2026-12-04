# Natural experiment

**Answers:** if the task creates a state (deactivated, ungrouped, closed), what does that state already look like for records that are in it today?

## Method

1. **Find records already in the end state.** Examples: items already inactive in the vendor system, rows already NULL in the column the task makes optional, jobs already closed.
2. **Trace them through the consumers.** Use [readers-by-join.md](readers-by-join.md): do they appear in the report, the tile, the dropdown? With what quantities?
3. **Check what they still hold.** Stock, open documents, child rows. A record that holds something and has vanished from a consumer is the risk, already live in the data.
4. **Date it.** When did each enter the end state, and has anything moved since? Dead records and recently changed records tell different stories.

## Output

`evidence/experiment-<topic>.md`: the records, what each still holds, where each is visible or missing. The assumption row gets the sharpest single case, e.g. "an already-inactive code holds 2,237 units, invisible on the on-hand report".

## Why first

Cheaper and harder to dispute than a simulation: it shows what the same state already does instead of guessing what the change might do. Run it before building hypothetical data.

## Pitfall

A view that hides the end state hides it from the check too. Read the base tables, not the view the consumers use.
