<!--
Template: assumptions.md, the assumption ledger. Rules: references/assumptions.md.
Order worst first: unresolved on red-flagged rows, then unresolved, inconclusive, challenged, holds.
A row may not reach `holds` with `test run: none`, except basis `user, <date>`.
Delete this comment when filling.
-->
# Assumptions: {Id}

{One line: counts by status.}

| Asm | Text | Basis | Spans | Status | If wrong | Test run | Result | Settled by |
|---|---|---|---|---|---|---|---|---|
| A{n} | {The reading picked, stated so it could be wrong} | {source citation \| pattern doc \| code trace \| user, date \| nothing} | R{n}, … | {holds\|challenged\|inconclusive\|unresolved} | {What gets built differently under the opposite reading} | {The check run, as a pointer: grep, query, replay, agent; path into evidence/ \| none} | {What it returned, one line \| n/a} | {Person, query or file that ends it} |

{WHEN more than one answer survived an investigation:}
## Ranked answers

### A{n}
1. **{Answer}.** {confidence}%. {Why, one line.}
2. {Answer}. {confidence}%. {Why.}
