# Assumptions

The requirement board covers what the sources **said**. The assumption ledger covers what they left open and the extraction quietly filled in. On a normal ticket the omissions outnumber the statements, and an implementation that goes wrong usually went wrong on an omission nobody wrote down.

An assumption is not a requirement with low confidence. A requirement's confidence says how sure you are that the repository satisfies it. An assumption says the source never settled the point and you picked a reading.

## Where assumptions come from

Each of these produces one:

| Trigger | Example |
|---|---|
| A requirement is untestable until a detail is chosen | "three sheets" does not say which columns each holds |
| A sentinel or empty value has no stated meaning | an "optional department filter" left blank: all departments, or none |
| A boundary is unstated | whether the from/to range is inclusive of the end date |
| A term carries a local meaning that differs from its plain-English one | check the preset's Glossary before assuming the plain reading |
| A source names an object that exists under a different name | the description says one thing, the tree says another, and you picked one |
| The order of two obligations is implied but not stated | |
| A convention supplies what the source omits | the source says nothing about permissions, so the screen gets the standard view/modify/delete set |

Following the house pattern **is** an assumption, and the easiest row to skip: it is usually right, still gets a row, and cites the pattern document as its basis.

## The shape of an assumption

Rows go in `assumptions.md`, columns fixed by `assets/assumptions.template.md`.

| Field | Holds |
|---|---|
| `id` | `A<n>`, stable across runs, never reused |
| `text` | The reading you picked, as a statement that could be wrong |
| `basis` | Why you picked it: a source citation, a pattern doc, a code trace, or "nothing, it was a coin flip" |
| `spans` | The requirement ids that depend on it |
| `status` | `holds`, `challenged`, `inconclusive`, `unresolved` |
| `if wrong` | What gets built differently under the opposite reading |
| `test run` | The check run against the reading, as a pointer into `evidence/` or a `file:line`; `none` if nothing ran |
| `result` | What the check returned, in one line |
| `settled_by` | The cheapest thing that would end the uncertainty: a person to ask, a query to run, a file to read |

`settled_by` makes the ledger actionable. An assumption with no `settled_by` is a complaint.

**`test run` keeps `holds` honest.** A row cannot reach `holds` with `test run: none`, except one settled by the user (basis `user, <date>`). Checks too big for one grep or query follow a recipe in [recipes/](recipes/README.md).

When an investigation leaves more than one answer standing, rank them in the template's "Ranked answers" block with a confidence each. A single survivor needs no ranking.

Keep the ledger at or under `assumptions_max`; above it, merge or drop the ones whose opposite reading changes nothing. A ledger nobody reads settles nothing.

## Statuses

| Status | Meaning |
|---|---|
| `holds` | Challenged and survived. Evidence supports the reading, and the alternative readings were considered and fail. |
| `challenged` | A stated concrete reason to doubt it exists; non-fatal, still reported. |
| `inconclusive` | Both readings are live and nothing here distinguishes them. |
| `unresolved` | Nobody here can settle it. It needs the author, the business, or an environment you cannot reach. |

## The challenge pass

The former proposes; the conductor challenges. A former that grades its own assumptions grades them all `holds`, which is why the two are separate steps with separate owners. A former `holds` with `test run: none` fails `scripts/parse-return.mjs`: run a check or downgrade the status.

For every proposed assumption, ask:

1. **What would the opposite reading cost?** If both readings produce the same code, it is not an assumption; drop it. If they diverge, say where.
2. **Is there evidence here that settles it?** Existing code, a sibling screen, an existing finding in the docs layer. Most assumptions about local conventions are settleable in one grep, and a settled assumption becomes `holds` with a `file:line`.
3. **Does the glossary contradict the plain reading?** The preset's Glossary lists terms whose local meaning contradicts their plain-English one. A term-based assumption that skipped it is `inconclusive` at best.
4. **Who has standing to settle it?** The author, the assignee, or the business. An assumption settleable only by someone outside this session is `unresolved`, not `holds`, however confident you feel.
5. **Does it span a flagged requirement?** An assumption touching a requirement whose preset risk flag is red-on-unresolved carries consequences the project treats as non-negotiable. It cannot be waved through on plausibility.

Record the challenge outcome, not just the status: the report shows why `holds` holds.

An assumption still `unresolved`, `inconclusive` or `challenged` after the challenge is a candidate question. It goes down the self-answer ladder in [references/questions.md](questions.md) before anything is asked.

## Effect on readiness

The readiness verdict ([references/verdict.md](verdict.md)) reads directly off this ledger:

- One `unresolved` assumption spanning a requirement with a red-on-unresolved flag is Red on its own.
- Any `unresolved` assumption on a requirement with no red-on-unresolved flag, and any `challenged` or `inconclusive` one, caps the report at Amber.
- Green needs every assumption at `holds`, each with the evidence that survived the challenge.

Assumptions are not averaged. Ten that hold do not offset one that does not.

## What the ledger never does

It never asks the user mid-run except at the phase 5 goal gate ([references/brief.md](brief.md)) or when a hard stop fires. The ledger collects the remaining guesses so the user settles them in one pass in `questions.md` and the chat reply, ordered behind any goal question by how far each moves the verdict ([references/questions.md](questions.md)).
