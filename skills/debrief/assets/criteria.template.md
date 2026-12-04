<!--
Template: criteria.md, proposed acceptance criteria. Rules: references/acceptance-criteria.md.
The fenced block is pasted into the ticket as-is: PC labels and criterion text only; no ignored paths
(.artifacts/, the docs layer), no R or A ids, no Covers or Origin lines, the ticket's own vocabulary. Never cite a source inside it; nobody wrote these yet.
PCs derive only from Ds; the end goal, sequencing rows and non-goal rows never get one. For a sourced
constraint or verification R, attach its PC to the D it bounds and replace the Covers line with
`Covers: D<n> (bounds: R<c>)`. If it bounds no D, treat that as a missing guard-type D or raise a question.
{WHEN the ticket has complete criteria:} replace everything below the heading with one line
saying so, and list any criterion with no matching requirement.
{WHEN criteria is off:} replace everything below the heading with "Drafting off."
Delete this comment when filling.
-->
# Proposed criteria: {Id}

Proposed by Claude. None came from the ticket. Paste into the ticket's acceptance criteria field if you accept them.

```
PC{n}  {Given … when … then …, or a plain statement where there is no trigger.}
```

- **PC{n}** Covers: D{n} (served by R{n}, R{n}).{WHEN convention:} Origin: convention ({which rule}).

{WHEN a criterion encodes an assumption's reading:}
PC{n} to PC{m} encode the readings in A{n}. A different answer means redrafting them.
