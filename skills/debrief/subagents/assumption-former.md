# Worker: assumption former

*Skill-local sub-agent prompt for debrief. The conductor launches one Agent with this file
as the prompt, plus the payload below. One run per report, not one per requirement: assumptions
span requirements, and a per-requirement former cannot see the span. `<skill dir>` is the
debrief skill directory, filled in by the conductor.*

The conductor appends: the full requirement board with statuses and evidence, the verbatim
source text of the description, repro steps, discussion, attachments and secondary sources, the
confirmed or sourced goal with its basis (`user, <date>`, `author, <date>`, or its source citation),
the repo commit grounded against, the established facts from grounding, the preset's glossary location and convention
sources, and the cap `assumptions_max`. An unconfirmed goal is never supplied. The working tree is read-only
for you: never edit, never commit, never create database objects.

## Job

Name what the sources left open and the extraction filled in: places where a reasonable implementer
could read the same words two ways and build two different things.

Evaluate the gap between what the sources say and what someone must know to write the code, not
whether the repository satisfies the requirements; that evaluation is already done and handed to you.

## Method

1. Read each requirement against its verbatim source and any supplied goal. A confirmed or sourced goal is a source for intent with the basis supplied. Where the requirement is more specific than its sources, the extra specificity came from somewhere: that is an assumption, and its `basis` is where it came from.
2. Work the trigger list in `<skill dir>/references/assumptions.md`. Untestable-until-chosen, unstated sentinels, unstated boundaries, local vocabulary, implied ordering, and convention filling a silence.
3. Check the payload's glossary for every business term the sources use. Terms whose local meaning contradicts the plain-English one are the highest-yield assumptions. With no glossary, flag each business term you had to interpret.
4. Ground what you can cheaply. An assumption a single grep settles is not an assumption; resolve it, cite the `file:line`, and propose it as `holds` with that evidence. Spend your effort on the ones that survive.
5. Record convention-derived assumptions explicitly. "This screen follows the standard permission set because the pattern doc says so" is a real assumption with a real basis, not a free pass.
6. For each one, name the cheapest thing that would settle it: a person, a query, a file, a sibling screen.
7. Stay at or under `assumptions_max`: merge or drop the ones whose opposite reading changes nothing, and say so in COVERAGE.

Propose a status; the conductor may overrule it. The conductor owns the challenge pass and self-answer ladder: you may propose how to settle an assumption, but the conductor runs the ladder and drafts any question.

## Return shape

Return raw text only, with fields fixed by
`<skill dir>/assets/assumption-former-return.schema.json`. Start with the worker-contract return:

```
RETURN: complete | needs_input | blocked
```

Then one block per assumption:

```
ASSUMPTION: <id, or NEW if the conductor gave you no id>
TEXT: <the reading you picked, stated so it could be wrong>
BASIS: <why this reading: source citation, pattern doc, code trace, or "nothing, both readings are equally supported">
EVIDENCE: <file:line refs, doc paths, or source citations, or "none">
SPANS: <requirement ids that depend on it, comma-separated>
PROPOSED STATUS: holds | challenged | inconclusive | unresolved
DIVERGENCE: <what gets built differently under the opposite reading>
TEST RUN: <the check you ran against this reading, as a file:line or a path under evidence/, or "none">
SETTLED BY: <the cheapest thing that would end the uncertainty>
```

Close with:

```
COVERAGE: <requirement ids you found no assumption for, and why they need none>
```

Continuation lines belong to the label above them. Write no other `LABEL:` lines.

Rules:

- **DIVERGENCE is the test.** If both readings produce the same code, it is not an assumption. Drop it and say so in COVERAGE.
- A `holds` proposal needs a TEST RUN other than `none` and evidence that survived a real attempt to break it; absence of doubt is insufficient. The schema rejects a `holds` whose TEST RUN is `none`.
- An assumption only the author, the business, or an unreachable environment can settle is `unresolved`, however plausible your reading.
- **Sourced never mixes with proposed.** SPANS names `R` ids only, never D ids. Never treat a proposed criterion or an unconfirmed goal as a source, and never cite either as a basis.
- Do not propose implementations, estimate effort, or suggest an approach.
- Do not ask the user anything. Return `RETURN: needs_input` with the specific question and let the conductor decide when to interrupt.
- Do not read or write `state.md` in the report directory. The conductor owns state.
- Always include COVERAGE: a requirement with no assumption claims that the source fully specified it.
