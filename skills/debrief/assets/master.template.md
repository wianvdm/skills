<!--
Template: debrief-{Id}.md, the master page. The first file a person opens; questions.md is the second.
Tokens: {Id} ticket id · {Title} ticket title · {Verdict} Red|Amber|Green
{WHEN cond:} … keep the block only when cond holds, drop the marker line.
Rules: references/brief.md. Understanding comes first; everything technical sits below it.
No file paths, symbol names, R/A/PC ids or percentages above "## Index"; D and Q ids are allowed.
Phase 5 writes Goal status, never "Pending grounding." there. It writes "Pending grounding." for a confirmed or sourced goal's How sure, the gaps, unknowns and guessing; phase 8 replaces those.
Delete this comment when filling.
-->
# Debrief {Id}: {Title}

## Understanding

- **Asked:** {One sentence: the request only, in plain words.}
- **End goal:** {so that <who> can <outcome>; today <problem>. Label inference and name who confirms it.}
- **In scope:** {2 to 4 short items.}
- **Out of scope:** {What a reader might assume but is not asked.}
- **Done looks like:**
  - **D1.** {Observable end-state condition, third-party checkable, with its boundary.}
  - **D2.** {Observable end-state condition.}
  - **D3.** {Observable end-state condition. Add D4 and D5 when needed; Chore and Spike may use fewer.}
- **Goal status:** {confirmed by user, YYYY-MM-DD | confirmed by author, YYYY-MM-DD | sourced: plain-language source citation | unconfirmed, see Q<n>}
- **How sure:** {solid | solid except Q{n} | shaky: read Q{n} first}

## Current state

- **Readiness:** {Verdict}. {Single worst reason, one sentence, in plain words.}
- **Clears when:** {What would move the verdict up, naming the person, Q id or check.}
- **Next step:** {The one concrete next action.}
- **Report:** {complete | partial: phases 1 to {n} of 8}. Run {date}, ticket rev {rev}, repo {short sha}.
{WHEN a related source corrected an earlier claim:}
- **Corrected:** {One line: what was wrong and what replaced it.}

## What changes

{For the people using it. For the numbers: can any figure, row count or date change? For everything downstream.}

## What to build or fix

- **D{n}.** {Gap as conditions still false or unproven, from serving requirements; no implementation steps. Name prior art where it exists.}

## What happens first

{The preset's first-step convention that applies, else the declared ordering.}

## Where the unknowns are

{charted / partly charted / uncharted per area, in prose. No estimates.}

## What you would be guessing

- {Worst assumption in plain words, and who or what settles it.}

## Who to ask

- **{Name or role}:** {Q ids}.

## Index

| File | Holds |
|---|---|
| [questions.md](questions.md) | {n} open questions: {Q ids} |
| [board.md](board.md) | {n} requirements: {counts by status} |
| [assumptions.md](assumptions.md) | {n} assumptions: {counts by status} |
| [criteria.md](criteria.md) | {n} proposed criteria |
| [context.md](context.md) | Item facts, sources, docs, watch-outs, consumers, depth |
| [history.md](history.md) | Run log and change history |
