# Requirement extraction and triage

Extraction turns the prose sources (description, repro steps, discussion, attachments, secondary sources) into a numbered board where each row is one thing that must be true when the task is done.

Requirements are `R<n>` and every one cites a source. The sourced/proposed line is canonical in [references/acceptance-criteria.md](acceptance-criteria.md): a `PC<n>` proposal never enters this board.

## The shape of a requirement

One testable obligation, one source, one grounding verdict.

```
R7 | The Data Extract popup's date range is independent of the day shown on screen | description ¶3 | not-built
```

Splitting rules:

- **One obligation per row.** "Export an xlsx with three sheets" is three rows if the sheets have distinct content, one row if the only obligation is "three sheets exist".
- **Keep the source's words** for the obligation. Paraphrasing is where requirements quietly change.
- **Cite the source precisely**: `description ¶3`, `comment 4 (author, 2026-09-16)`, `spec §Part B item 2`, `ReproSteps step 3`. The citation makes the board auditable against the ticket.
- **Ordering constraints are requirements.** "Part B must be done first" is a row, and the one that shapes the work.
- **An acceptance criterion in the ticket is a source like any other.** Where the author filled in the tracker's acceptance criteria field, each criterion extracts as a requirement citing that field. Where they did not, nothing is extracted; proposals, marked as such, fill the gap later.
- **Context is not a requirement.** "The analytics team wants to build their own reporting" explains the intended outcome; nothing is testable. Record it in the master page's Understanding block (End goal), not on the board.

## Requirement types

| Type | Meaning |
|---|---|
| `functional` | Behaviour a user can observe |
| `data` | A schema, procedure, column, or output shape |
| `constraint` | A bound on how it is done (no new filter-bar controls, raw values not formatted strings) |
| `sequencing` | An ordering obligation between other requirements |
| `verification` | An obligation about proof (baseline seven days, prove equality before switching) |
| `non-goal` | Explicitly excluded; recorded so it is not accidentally built |

When a preset risk flag's workspace rule demands proof, a description that omits it still gets the `verification` row, sourced to that rule rather than the ticket.

## Done-condition coverage

Map from each D to the requirements that serve it in `board.md` Done condition coverage: `D1` served by `R2`, `R5`. D ids never appear in the R board columns or any other board table row. An unserved D becomes a candidate question, never a new R.

Each D's current state is the roll-up of its serving Rs' statuses and Gap cells. Use no additional agent and no independent status evidence. `built` requires every serving R to be `built` with no remaining gap; otherwise state the unmet conditions and their serving statuses. An unserved D is `unserved`, with its gap and candidate Q id.

Check that every `functional` and `data` R serves at least one D. `constraint`, `sequencing`, `verification` and `non-goal` rows are exempt. An uncovered functional or data row means the goal or extraction is incomplete: reconcile them from the sources or raise a candidate question rather than silently dropping either side.

Each `constraint` or `verification` row, though exempt from serving a D, must name the D it bounds in Done condition coverage or raise a candidate question. If it bounds no D, it signals a missing guard-type D, such as "existing figures unchanged"; never silently drop it. `sequencing` and `non-goal` rows need no D mapping.

## Statuses

Assigned by the evaluator, against the working tree:

| Status | Meaning |
|---|---|
| `built` | Exists and satisfies the requirement. Needs executed evidence for `high`. |
| `partial` | Exists and falls short. The gap is named. |
| `not-built` | Nothing in the tree satisfies it. An absence claim: needs two sources or it caps at `medium`. |
| `contradicted` | The code disagrees with the source's premise. The highest-value row on the board. It survives only a refuter (`SKILL.md` phase 6), and becomes a Red reason and a question for the author in `questions.md`. |
| `unverifiable` | Cannot be checked here (needs production data, a third-party system, a person). |
| `not-applicable` | A `non-goal`, or made moot by another requirement. |

## Challenge rules

For every extracted requirement, ask:

1. **Testable:** could someone tell whether it is done? If not, it is context or it needs the author.
2. **Sourced:** does a named source say it, or did the extraction invent it? Inventions get dropped, and the inference becomes a candidate question ([references/questions.md](questions.md)).
3. **Duplicated:** do two sources say the same thing? Merge, cite both, and note if they say it differently.
4. **Contradicted:** does another source say the opposite? Do not pick a winner silently. Raise it in Conflicts with both citations and the precedence you applied.
5. **Premise sound:** does it rest on a claim about the code? Ground the claim before accepting the requirement.
6. **Already done:** is it satisfied by the current tree? A task half-built is the normal case, not the exception.

## Source precedence

Later and more specific wins, but the conflict is always reported:

```
discussion comment  >  attached spec  >  description  >  title
```

Acceptance criteria, where the author filled the field in, sit with the description. A secondary source's description sits with the description and its comments with the discussion; a disagreement between tracker and secondary source is a Conflicts row. A comment from someone other than the author or the assignee is a suggestion until someone with standing agrees; record it as `low` confidence and flag it.

## Risk flags

Independent of status, flag a requirement that trips one of the preset's Risk flags. Each flag names the workspace rule it pulls in and whether an unresolved assumption on it is Red ([references/verdict.md](verdict.md)). With no preset flags, the column reads `none`.

Flags are evidence for the reader, not permission or refusal. The report names them; the user decides.
