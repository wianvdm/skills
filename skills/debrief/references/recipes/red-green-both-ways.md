# Red/green, both ways

**Answers:** for each candidate rule, where does it fail? There are two kinds of failure, and a rule is only clean when both columns are green.

## The two reds

| Red | Meaning | Example shape |
|---|---|---|
| **False permission** | The rule allows an input that breaks a consumer | Field optional for a value whose rows reach a report that needs the field |
| **False requirement** | The rule demands something that has no valid answer for that input | Field required for a value with no sensible option to pick |

Testing only one column declares a rule clean even when it fails the other way. The false requirement is often the exact complaint that produced the ticket.

## Method

1. **Enumerate the inputs.** Use every value the input can take, plus empty, NULL, case and whitespace variants, and an unknown value.
2. **Mark the facts per input:**
   - does a row with that value reach each consumer?
   - does a valid answer exist for it (a matching option, group, record)?
3. **Grade each rule per input:**
   - **false permission:** not required, and it reaches a consumer that needs it
   - **false requirement:** required, and no valid answer exists
4. **Weight by real usage.** Use the usage table from [rule-replay.md](rule-replay.md). A red on a value nobody has ever posted is theoretical; report it, but never let it outrank a red on a value in use.

## Output

`evidence/redgreen-<topic>.md`: one row per input with both columns per rule, then a per-rule summary of real reds and theoretical reds.

## Pitfall

Spoofed inputs (case, spaces, crafted posts) test the comparison, not the business rule. Report them separately from business-rule reds.
