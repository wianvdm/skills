# The brief (master page)

The brief explains the task to a person. Its goal is confirmed or recorded unconfirmed before grounding; the chat reply compresses it.

## Phase 5 goal gate

Before drafting the goal, read the parent ticket's description when the tracker provides it. When `state.md` has `parent_report`, inherit a confirmed goal and its provenance from that report instead of re-deriving or re-asking it.

Draft Understanding first. **End goal** is one sentence naming the outcome the ticket exists to bring about and for whom. It survives a change of solution, is not directly checkable, and may be the parent's end goal, larger than this ticket. **Done looks like** is the ticket-scoped set of observable, third-party-checkable end-state conditions `D1..Dn` at which this ticket stops: this ticket's evidence that the end goal is reached. Draft 1 to 5 coarse conditions, numbered consecutively, with 3 to 5 the norm; Chore and Spike tickets may use fewer. They stay on the proposed side of the sourced/proposed line until the whole goal is confirmed or sourced. Keep the existing `goal` status, gate and state names for this pair.

- **Sourced, no ask:** an author-filled acceptance criteria field plus a stated end goal has standing. Record `sourced: <plain-language source citation>` and ask no gate question.
- **Ask:** with `goal_gate: ask` and a question tool, ask one question showing the end goal and numbered done conditions. `ok` confirms the pair as written. `D2: <correction>` replaces that condition and confirms the corrected set. `goal: <correction>` replaces the end goal, redrafts the Ds and re-shows the corrected pair once for confirmation; cap this at one extra turn. Record who confirmed (`user` or `author`) and the date.
- **Record:** with `goal_gate: record`, or no question tool, record the goal unconfirmed. Reserve the next Q id, write `unconfirmed, see Q<n>`, and put that goal question first under Open in phase 7, regardless of verdict-move ordering. It is answered through the existing answer intake.
- **Nobody knows:** if the confirmer says they do not know, keep the goal unconfirmed, reserve its Q id and address the goal question to the author.

Write `goal_status`, `goal_text`, `goal_confirmed_by`, `goal_confirmed_at` and `goal_question` in `state.md`. Store the end goal and D lines verbatim, with no goal hash. A sourced goal stores its citation as `goal_confirmed_by` and the source date when known. An unconfirmed goal has no confirmer or confirmation date. Phase 5 is done when the goal is confirmed, sourced, or recorded unconfirmed; an unconfirmed goal caps the verdict at Amber.

Two unrelated end goals need a split question: keep the goal unconfirmed and make the first goal question ask which end goal this report covers. Never merge both into one done list.

## Audience

Set by `audience`. Default is `developer`.

| Audience | Reader | Register |
|---|---|---|
| `developer` (default) | A developer on this codebase who has never touched this module | General technical vocabulary is fine ("stored procedure", "grid", "export"). Module vocabulary is not: no object names, no file paths, no symbol names. |
| `stakeholder` | Someone who does not write code | No technical vocabulary at all. Describe what a person sees and does, and what they get. Costs and risks in business terms: which users, which reports, what goes wrong. |

Either way, the test is the same: **hand the master page to the reader and they can describe the task correctly to a third person.** If they would have to ask "but what is the thing being changed", the brief failed.

## Sections, in order

`assets/master.template.md` fixes the headings and their order. The Understanding block comes first, above Current state; everything technical sits below it.

**1. Understanding.** Seven fields in this order, in plain words:

- **Asked:** the request only, in one sentence: "Export the operator performance numbers to Excel for a selected date range." Keep the end goal and today's problem out of this field.
- **End goal:** one sentence in the form `so that <who> can <outcome>; today <problem>`, for example "so that the analytics team can review operator performance over a date range; today they can read only one day at a time on screen." Usually inference: the description says what to build, not the end goal. **Label it as inference and name who confirms it.** Never state inferred intent as fact.
- **In scope:** 2 to 4 short items.
- **Out of scope:** what a reader might assume but is not asked.
- **Done looks like:** no inline text; 1 to 5 indented D conditions follow.
- **Goal status:** exactly `confirmed by user, <YYYY-MM-DD>`, `confirmed by author, <YYYY-MM-DD>`, `sourced: <plain-language source citation>`, or `unconfirmed, see Q<n>`. Phase 5 writes it; never `Pending grounding.`.
- **How sure:** `solid`, `solid except Q<n>`, or `shaky: read Q<n> first`. An unconfirmed goal is always `shaky`. Otherwise phase 8 reads open questions; phase 5 writes `Pending grounding.` for a confirmed or sourced goal.

Each done condition is observable, checkable by a third party, describes the end state rather than the change, and names the boundary. Ranges, empty results and exclusions are boundaries when the ticket has them.

Apply the two-way link test: every D advances the end goal; otherwise it is scope creep or a second end goal, handled by the split question above. If all Ds hold, this ticket's share of the end goal is reached; otherwise a D is missing or the remainder must be stated out of scope. The end goal names no D content, and no D restates the end goal.

Apply the ticket-type rubric:

- **Bug:** derive expected versus actual from the repro steps and draft the conditions after the origin trace. State the observable behavior that must hold again and the repro boundary that proves it.
- **Spike:** use a decision answered or an artifact produced, with its required content and audience. A Spike does not become `unverifiable` merely because no code change proves it.
- **Chore:** one condition can restate the requested end state; when asked equals done, use a one-line confirmation.

**Teach-back check.** Before writing the rest, restate the ticket from the block alone and compare the restatement with the sources. If it contradicts them or leaves out something they require, redo the block.

**Current state.** The verdict block ([references/verdict.md](verdict.md)), between Understanding and section 2.

**2. What changes.** Split by who notices:
- People using it: what appears, what they can now do, what looks different.
- The numbers: whether any existing figure, row count, or date can change. If yes, say so plainly here, not only in the child files. This sentence decides how the work is done.
- Everything downstream: which reports, exports, schedules, or screens consume what this touches, from the docs layer's consumer documents when the preset has them, else from grounding. **A task that moves a number nobody consumes is a different task from one that moves a number three reports depend on**, and the brief is where that difference belongs.

**3. What to build or fix.** One bullet per D, stating the remaining gap as conditions that are false today or unproven, from its serving requirements' statuses and Gap cells. Never turn this into implementation steps. An unserved D names its unsettled condition and Q id. Phase 5 writes `Pending grounding.`; phase 8 fills it from `board.md`. On a Bug, also say in words when the behaviour changed and what changed it, from the origin trace.

**4. What happens first.** The concrete next action, not the whole plan. Apply the preset's First-step conventions in their order, keyed to the requirements' risk flags. With none, or none matching, start with the ordering constraint the sources declare.

**5. Where the unknowns are.** The per-area `charted` / `partly charted` / `uncharted` read from [references/grounding.md](grounding.md), in prose. No estimates, no difficulty adjectives. Name the area and what is not yet understood about it. Phase 5 writes `Pending grounding.`; phase 8 fills it from `context.md`.

**6. What you would be guessing.** The two or three worst rows of the assumption ledger, in plain language, each with the person or check that settles it. The full ledger stays in `assumptions.md`. Phase 5 writes `Pending grounding.`; phase 8 fills it from `assumptions.md`.

**7. Who to ask.** Who is asked which Q ids, one line per person or role, from `questions.md`. The author and assignee come from the ticket; whoever last touched the area comes from git history. A question with no name attached does not get answered. Phase 5 names who is known; phase 8 rewrites the section.

## Rules

- **No file paths, symbol names, line numbers, confidence percentages, `R`/`A`/`PC` ids, or command lines.** Each has a home in a child file. D and Q ids are allowed.
- **Translate local vocabulary.** The preset's Glossary holds terms whose local meaning contradicts their plain-English one. A brief that uses one naively is worse than no brief: it is confidently wrong in a way the reader cannot detect. Check every business term the sources use; where a term is unavoidable, define it in the sentence that first uses it.
- **Label inference every time.** "Probably", "reads like", "worth confirming with <name>". The brief may infer freely; it may not present inference as source.
- **Keep it under a page.** A brief nobody finishes reading is a board with extra steps.
- **Prose where prose reads better.** Section 2 is prose; Understanding is short fields; bullets for 3, 6 and 7.
- **Every claim on the master page is cited in a child file:** `board.md`, `assumptions.md`, `context.md` or `questions.md`. The brief is the readable face of the grounding, not a separate opinion.

## Prior art

Where the task resembles something the codebase already does, say so in section 3 and name the nearest existing screen or feature in plain language ("this works the way the existing stock export already works"). Prior art answers "what would make sense here" with a precedent rather than a preference: the fastest orientation a reader gets.

Find it through the docs layer's named reference implementations when the preset has them, else through the code; never guess from similar-sounding names. When nothing resembles it, say so: a task with no precedent in the codebase is worth knowing up front.
