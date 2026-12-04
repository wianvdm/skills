# Rule replay

**Answers:** among candidate readings of a rule, which one matches how users behaved?

## Method

1. **Write the candidates first,** each as a predicate over one input, e.g. "group required iff category ∈ {…}". Include the current rule as a baseline and the literal reading of the ticket's words.
2. **Pick the input the rule will actually see.** Use the value posted at the moment the rule fires, not a value that drifted later. If stored data drifted (corrected by hand elsewhere), replay against both and report both.
3. **Replay over every existing row.** For each candidate, count:
   - **missing:** the rule would require it, and the row doesn't have it
   - **extra:** the row has it, and the rule wouldn't require it
   - **agreement:** the share of rows where the rule and actual behaviour match
4. **Count real usage of the input.** List which input values ever occurred, with first and last dates. Candidates that differ only on values nobody has used are equivalent in practice. Say so rather than ranking them on theory.
5. **Hand the survivors to [red-green-both-ways.md](red-green-both-ways.md)** before ranking.

## Output

`evidence/replay-<topic>.md`: candidates, counts, the real-usage table. The assumption row gets the deciding fact as its result, e.g. "only 6 of 20 categories ever posted; family rule and exclusion rule agree on all 6".

## Pitfall

High agreement can come from historical bulk fixes, not user choice. Check who wrote the column (seed scripts, bulk-edit actions, `ModifiedBy`) before reading agreement as intent.
