<!--
Template: the phase 8 chat reply. Rules: references/report.md Chat delivery, references/questions.md.
Technical detail stays in the files. Pick one variant; drop the other two and this comment.
-->
{WHEN full run:}
**Understanding**
- Asked: {one sentence: the request only}
- End goal: {so that <who> can <outcome>; today <problem>. Label inference and name who confirms it.}
- Scope: {in} · not: {out}
- Done looks like:
  - D{n}. {observable end-state condition}
- Goal status: {confirmed by user, YYYY-MM-DD | confirmed by author, YYYY-MM-DD | sourced: citation | unconfirmed, see Q<n>}
- How sure: {solid | solid except Q{n} | shaky: read Q{n} first}

**Verdict:** {Red | Amber | Green}. {Single worst reason.} Clears when {what clears it}.

**Questions** ({n} of {total}; all in questions.md)

### Q{n} · {question}
**Moves:** {Amber → Green} · **Who:** {you | role}
{WHEN the choice changes something visible or countable:}
```
{Picture: before and after rows, a small flow, or a mock output line. Real local rows preferred.}
```
**Checked:** {what was investigated, what it showed}
- **A.** {option} ← recommended: {reason}
- **B.** {option}
- **Other:** ___

{WHEN contradictions:}**Contradictions:** {each in one line: what the ticket claims, what the code does.}

**Criteria:** {n} proposed criteria in criteria.md. They are proposals; pasting them into the ticket is your call.

Master page: {path}

{WHEN nothing changed:}
Nothing moved since {date}: same rev, repo head, docs refs and secondary keys; the confirmed or sourced goal has no re-confirmation trigger.
{Verdict}, {n} not-built.

{WHEN answers received:}
**Verdict:** {old} → {new}. {Reason, or "Q{n} still blocks."}
Settled: {Q{n} A: one line each}.
Still open: {Q ids with Moves, or "none"}.
Master page: {path}
