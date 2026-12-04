# Questions

Questions are what stands between the verdict and Green. Each one is asked only after the skill tried to answer it itself, and each arrives with the evidence found and a recommended answer, so the reader can settle it in one reply.

## Candidates

Every one of these is a candidate question in phase 7:

- an assumption at `unresolved`, `inconclusive` or `challenged`
- a `contradicted` row the author has not seen
- a Conflicts row between sources
- a `needs_input` return from an agent
- an `unverifiable` requirement
- an unserved D; never invent an R to cover it
- an inference the extraction could not source ([references/requirements.md](requirements.md) challenge rule 2)

An unconfirmed goal already has its reserved Q id from phase 5. Keep that block first; do not assign a new id or run it through the ladder again.

## Self-answer ladder

Run it on every candidate before drafting a question, without being asked. Stop at the first rung that settles it:

1. **Code:** grep and read the tree, sibling screens included.
2. **Docs layer:** the preset's documents, cited at their stated evidence level.
3. **Local database:** through the preset's Data lane, when it has one and `data_lane` is on. Reads only, never production. An unreachable database is a recorded limit; go to the next rung.
4. **Git history:** the commits and messages that shaped the behaviour ([references/bug-origin.md](bug-origin.md) recipe).
5. **One recipe** from [references/recipes/README.md](recipes/README.md), at most one per question.

Settled by evidence: the assumption becomes `holds` with its Test run, the row records what settled it, and nothing is asked. Only candidates that need a person survive: intent, a business rule, priority, production-only data, or a contradiction the author must resolve. Each survivor's Checked line and recommended option come from the evidence the ladder found.

The former may propose answers; the conductor runs the ladder.

## Shape

`questions.md` follows `assets/questions.template.md`. Per question:

- **Heading:** `### Q<n> · <the question in plain words>`.
- **Moves:** the verdict move it unblocks, e.g. `Amber → Green`.
- **Who:** `you`, or the role or person with standing.
- **Picture,** when the choice changes something visible or countable: before and after rows, a small flow, or a mock output line, indented or fenced. Prefer real rows from the local database to invented ones.
- **Checked:** what was already investigated and what it showed, in plain words.
- **Options:** 2 to 4, lettered A, B, C, D, then `Other: ___`. Exactly one carries `← recommended: <one-line reason from the evidence>`.

A question block holds no file paths, symbol names, `R`, `A` or `PC` ids, and no ignored paths, so it pastes into a ticket comment unchanged. D ids are allowed. Evidence pointers live in the `assumptions.md` Test run column and the board.

The goal question is the first `### Q` block under `## Open` whenever `Goal status` names it. Its heading is `### Q<n> · Goal: <plain question>`. Show the end goal and D conditions, then give:

- **A.** Confirm the end goal and done conditions as written: reply "ok" ← recommended: <reason>
- **B.** Correct a done condition: reply "D<n>: <correction>"
- **C.** Correct the end goal: reply "goal: <correction>"
- **Other:** ___

It may add a D option and keeps the same Who and Checked fields as every other question. Its Moves is `Amber → Green`, or `none while Red reasons remain`.

Q ids are stable across runs and never reused. A withdrawn question keeps its id in state.

## Order and limits

An unconfirmed goal's question is always first, regardless of verdict move. Order every other question by how far it moves the verdict: anything clearing Red first, then Amber. The chat reply carries at most 5 in the same order; `questions.md` carries all of them. The master page's "Who to ask" lists who is asked which Q ids, nothing more.

## Answer intake

The user answers in chat or on a re-run, in the form `Q1 A, Q3 C: monthly only`. Either way it runs the delta branch:

1. Map each answer to its source through `state.md` Questions Tracked.
2. Settle the source:
   - goal: A or `ok` confirms the pair as written; `D<n>: <correction>` replaces that condition and confirms the corrected set. `goal: <correction>` replaces the end goal, redrafts the Ds and re-shows the corrected pair once for confirmation, capped at one extra turn; confirmation follows `ok` or a D correction on the re-shown pair. On confirmation, set `goal_status: confirmed`; set `goal_confirmed_by` to `user`, or `author` when the question's Who is the author and the reply relays the author's answer; set `goal_confirmed_at` to the answer date, store the resulting end goal and D lines verbatim, and clear `goal_question`. A reply saying the goal is unknown leaves it unconfirmed and addressed to the author
   - unserved D: record the answer against its coverage gap. Add an existing serving R only when the answer and its source justify that mapping; never create an R from the D itself
   - assumption: `holds`, basis `user, <date>`, answer in the Result cell
   - contradiction or conflict: settled, the answer recorded in `board.md`
   - `needs_input`: re-run that evaluator with the answer in its payload
   - `unverifiable` requirement: answer recorded in its `board.md` Gap cell; the status follows the answer only when the answer is evidence (a count, a document, a decision by someone with standing), not an opinion
   - unsourced inference: recorded in the master page's Understanding End goal line, or in `context.md` when it is about the code
3. An `Other` answer is recorded verbatim. If it settles the source, settle it; if it opens a new reading, the source goes down the ladder again and any new question takes a new id.
4. Mark the question `answered`, recompute the verdict, and report the move (`Amber → Green`) or the Q ids that still block. A goal left unconfirmed keeps its Q open instead of being marked answered.

A later source that contradicts an answer or a confirmed goal is a Conflicts row and a hard stop, never a silent change ([references/state-delta.md](state-delta.md)).
