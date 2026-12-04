<!--
Template: context.md, everything an implementer needs that is not the board or the ledger.
Every heading stays. An empty section is one line ("None."), never a missing heading.
Past ~1,000 tokens, move the longest section into context-<section>.md and link it here.
Delete this comment when filling.
-->
# Context: {Id}

## Item facts

| Field | Value |
|---|---|
| Type / state | {type} / {state}, rev {rev}, changed {date} by {name} |
| Assignee | {name} |
| Area / iteration | {area} / {iteration} |
| Relations | {parent, children, linked PRs \| none} |
| Secondary sources | {source: key, title, status, last updated \| none} |
{WHEN Bug:}| Origin | {introducing commit and what changed, per references/bug-origin.md} |

## Sources

| Source | Identity | Read |
|---|---|---|
| {ticket description} | {description@rev} | {yes \| no \| manual} |

## What the docs already know

| Doc | Contributed | Ref |
|---|---|---|
| {docs-layer path} | {what it settled, at its stated evidence level} | {ref} |

## Watch out for

- **{Gotcha}.** {Behaviour that is easy to break, with its citation and evidence level.}

## Downstream consumers

{What reads the data or screens this touches. For work carrying a red-on-unresolved flag, say plainly when this is empty and how sure that emptiness is.}

## Depth of understanding

| Area | Read | Why |
|---|---|---|
| {area} | {charted \| partly charted \| uncharted} | {one line} |

## Sequencing

{Ordering obligations from the sources and the preset's first-step conventions, and where they imply starting.}

## Risk flags

- **{flag}** (R{n}, …): {the workspace rule the preset says it pulls in}.

## Data sources

{Preset and hash, tracker, CLI and api versions, secondary-source keys, attachment readers and unread files, repo commit, docs consulted, lanes run or skipped, data instance, Git ignore result, steps done by hand without Node, anything reused from state.}
