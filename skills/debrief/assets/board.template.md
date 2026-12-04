<!--
Template: board.md, the requirement board. Rules: references/requirements.md, references/confidence.md.
One row per R<n>. Every cell filled: an empty evidence cell is a defect.
No PC rows and no D ids in table rows: proposals live in criteria.md; D coverage uses bullets below.
Past ~20 rows, split by id range into board-2.md and list both in the master index.
Never invent an R to fill an unserved D.
Delete this comment when filling.
-->
# Requirements: {Id}

{One line: counts by status, e.g. "4 requirements: 1 built, 3 not-built."}

| Req | Type | Obligation | Source | Status | Confidence | Flags | Evidence | Gap |
|---|---|---|---|---|---|---|---|---|
| R{n} | {functional\|data\|constraint\|sequencing\|verification\|non-goal} | "{source's words}" | {description ¶n \| comment n (author, date) \| preset rule} | {built\|partial\|not-built\|contradicted\|unverifiable\|not-applicable} | {verb} ({n}%) | {preset risk flags, comma-separated \| none} | {decisive file:line, query result, or doc citation} | {what is missing \| none} |

## Done condition coverage

- **D{n}:** served by R{n}, R{n}. Current state: {roll-up of serving statuses and Gap cells}. Gap: {conditions still false or unproven \| none}.
{WHEN unserved:}
- **D{n}:** served by none. Current state: unserved. Gap: {condition with no serving requirement}; candidate Q{n}.

## Contradictions

{Requirements whose premise the code disproves: the claim, the evidence against it, the refuter's result, what it means, and the Q id it raises. Or: "None."}

## Conflicts between sources

{Both citations and the precedence applied. Or: "None."}
