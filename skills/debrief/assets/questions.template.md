<!--
Template: questions.md, the questions that move the verdict. Rules: references/questions.md.
One block per open question. An unconfirmed goal's Q block is first; order the rest by verdict move.
Q ids are stable, never reused. Inside a block: no file paths, symbol names, R/A/PC ids or ignored paths.
D ids are allowed. Exactly one option carries "← recommended:".
Answered, settled and retired questions move to the table. Delete this comment when filling.
-->
# Questions: {Id}

{One line: how many open, and the verdict move answering all of them gives.}

## Open

{WHEN unconfirmed goal:}
### Q{n} · Goal: {The plain question asking whether this is the right end goal and done set}

**Moves:** {Amber → Green | none while Red reasons remain}
**Who:** {you | author}

**End goal:** {End goal, verbatim from Understanding.}
**Done looks like:**
  - **D1.** {Done condition, verbatim from Understanding.}
  - **D2.** {Done condition, verbatim from Understanding.}

**Checked:** {Sources checked for an end goal and done conditions with standing, and what they showed.}

- **A.** Confirm the end goal and done conditions as written: reply "ok" ← recommended: {one-line reason from the evidence}
- **B.** Correct a done condition: reply "D<n>: <correction>"
- **C.** Correct the end goal: reply "goal: <correction>"
- **Other:** ___

{WHEN any other open question:}
### Q{n} · {The question in plain words}

**Moves:** {Red → Amber | Amber → Green | Red → Green}
**Who:** {you | role or person}

{WHEN the choice changes something visible or countable:}
```
{Picture: before and after rows, a small flow, or a mock output line. Real local rows preferred.}
```

**Checked:** {What was already investigated and what it showed, in plain words.}

- **A.** {Option} ← recommended: {one-line reason from the evidence}
- **B.** {Option}
- **Other:** ___

## Answered, settled and retired

| Q | Status | Answer | Date |
|---|---|---|---|
| Q{n} | {answered \| settled-here \| retired} | {the answer, or what settled or retired it} | {date} |
