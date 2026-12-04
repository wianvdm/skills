# Proposed acceptance criteria

Most tickets have no acceptance criteria filled in. Drafting them is the one generative thing this skill does; it forces ambiguities into the open: you cannot write "then the export contains X" without deciding what X is.

A proposal that reads like a requirement becomes one. Skip drafting when `criteria` is `off`.

## The sourced/proposed line

This is the canonical rule. `SKILL.md`, [references/requirements.md](requirements.md) and [references/state.md](state.md) point here; the subagent prompts carry their own copy.

| | Sourced | Proposed |
|---|---|---|
| Id prefix | `R<n>` | `PC<n>` |
| Cites | A source: `description ¶3`, `comment 4 (author, 2026-09-16)`, `spec §Part B item 2` | Nothing. Nobody wrote it yet. |
| Lives in | The requirement board | Its own file, `criteria.md` |
| Status | Grounded against the tree | `proposed`, `accepted`, or `rejected`, set only by the user |
| On re-run | Re-grounded | Never grounded. A proposal is not a fact about the codebase. |

Never merge the tables, never share an id space, never write a sentence that sources a proposal. `D<n>` is a third id space for coarse done conditions: proposed until the goal is confirmed or sourced, never grounded as an R and never converted into a PC. Confirmation changes the D set's status, not its id space. Inferred intent is labelled with a confidence and who can confirm it. If a proposal later appears in the ticket because the user pasted it, it stops being a `PC` row and enters the board as an `R` row citing the field it now lives in, with a history row recording where it came from.

Mixing them means the next run grounds against Claude's invention, and three runs in there is a spec nobody approved reading like one the business signed off.

## When to draft

- The ticket has no acceptance criteria, or the field is empty. Draft from the done conditions, for every served D.
- The ticket has criteria that do not cover every done condition. Draft only for the uncovered served Ds, and say which existing criterion covers the rest.
- The ticket has complete criteria. Draft nothing. Say so, and check the complete criteria against the Ds and board, using the end goal as the sufficiency test: a criterion with no matching D or requirement is a D or requirement the extraction missed.

Every PC covers at least one D. PCs drafted from a D list the Rs serving that D; PCs derive only from Ds, and the end goal never gets a PC. Do not draft a D-derived PC for an unserved D: its missing coverage is a candidate question, and inventing an R or PC would hide it. A bound PC does not fill that serving-R gap.

A sourced `constraint` or `verification` R gets its own PC attached to the D whose end state it bounds, like the Convention criteria below. Write `Covers: D<n> (bounds: R<c>)` below the fence. If such an R bounds no D, it signals a missing guard-type D, such as "existing figures unchanged", or becomes a candidate question. Never give it a free-floating PC or silently drop it. `sequencing` and `non-goal` rows never get PCs.

## Shape

Pasteable into the ticket's acceptance criteria field without editing: use the ticket's vocabulary, no Claude framing, no references to this report, and **no paths that do not survive a clean clone** (nothing under `.artifacts/`, the preset's docs layer, or any other ignored path). The report can cite them freely; a criterion destined for the ticket inlines the fact instead.

Given/When/Then where the behaviour has a trigger, a plain statement where it does not. The fenced block holds only pasteable text: the `PC` label and the criterion. What it covers and where it came from go on one line per criterion below the fence, because requirement ids, rule names and paths mean nothing in the ticket:

```
PC3  Given a date range spanning two shifts, when the user exports,
     then the detail sheet contains one row per activity segment in the range,
     and no segment appears twice.
PC7  The summary sheet exports durations as numbers, not formatted time strings.
```

- **PC3** Covers: D1 (served by R4, R6). Source of truth: none, proposed.
- **PC7** Covers: D2 (served by R9). Source of truth: none, proposed.

Rules for a criterion:

- **Testable by someone who did not write it.** If verifying it requires asking the author what they meant, it is not a criterion yet.
- **One obligation each**, matching the requirement granularity in [references/requirements.md](requirements.md).
- **States the observable outcome, not the implementation.** "The export contains one row per segment", never "the procedure joins the segment table".
- **Names the boundary.** Ranges say whether the end date is included. Empty filters say what empty means. These are exactly the points the assumption ledger is already tracking, and a criterion that dodges them is the ambiguity surviving into the spec.
- **Covers a listed D and its serving or bounding Rs.** Use `Covers: D<n> (served by R<a>, R<b>)` for a D-derived criterion and `Covers: D<n> (bounds: R<c>)` for a constraint or verification criterion below the fence. A criterion covering nothing in the D set and board is either an extraction miss or an invention; say which.

## Convention criteria

Draft the preset's Convention criteria even when nothing in the ticket hints at them; the project treats them as non-negotiable. Attach each to the D whose end state it constrains and list that D's serving Rs. Mark them `PC` with origin convention, not inference: name the rule on the criterion's line below the fence in `criteria.md` (`Origin: convention (<rule>)`) so the user can judge whether it applies. Inside the fence, state what the rule demands in the ticket's words; never a rule name or a path. With no preset convention criteria, draft none.

## What to tell the user

In the chat reply, one line: how many criteria were drafted, that they are proposals, and that pasting them into the ticket is their call. Never post them to the ticket, and never describe them as "the acceptance criteria" without the word proposed in the same sentence.
