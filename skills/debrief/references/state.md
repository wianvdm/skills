# State

Two files make the skill stateful:

- **`state.md`:** current tables. Template: `assets/state.template.md`.
- **`history.md`:** append-only history. Runs append to it and never read it. Template: `assets/history.template.md`.

How a run compares fresh data against `state.md` is in [references/state-delta.md](state-delta.md).

## When each key is written

- **Phase 1** writes nothing to `state.md`. It fetches into `raw/` and reads only `docs_refs_seen`, re-reading the current ref of each listed document into `raw/docs-refs.json` (an empty map on a new run).
- **Phase 2** creates the new-run stub after branch selection: identity keys, `preset`, `preset_hash`, `tracker`, `audience`, progress keys, empty `*_seen` keys, and goal keys defaulting to `goal_status: unconfirmed` with empty text and provenance. Other branches update progress keys only.
- **Phase 5** writes the goal text, status, confirmer or source, confirmation date and any reserved goal Q id. Store the `End goal:` line and D lines verbatim; there is no goal hash.
- **Phases 2 to 7** set `last_phase_complete` and `report_status: partial` as each completes, plus the tables their phase owns.
- **Phase 8** writes every `*_seen` delta key from `raw/`, `readiness`, and `report_status: complete`. `docs_refs_seen` is `raw/docs-refs.json` merged with the refs in `context.md` "What the docs already know", which covers documents first consulted this run.

A run that dies keeps the previous `*_seen` keys, so the next run's delta is still computed against what was last fully reported.

## Frontmatter keys

| Key | Meaning |
|---|---|
| `rev_seen`, `changed_date_seen` | The ticket's delta keys |
| `secondary_seen` | Map of secondary source to its delta key, e.g. a mirrored ticket's last-updated stamp |
| `comment_ids_seen`, `attachment_ids_seen` | Detect new or replaced sources |
| `repo_head_seen` | The commit grounding ran against; moves independently of the ticket |
| `docs_refs_seen` | The ref each consulted docs-layer document was verified at. A moved ref makes every requirement that cited it stale |
| `preset`, `preset_hash`, `tracker` | The profile the report was written under. Base-only runs hash `references/default-profile.md`; preset runs hash the base bytes followed by the selected preset bytes, using the first 12 hex of sha256. A changed hash on delta or resume asks keep-or-fresh (`SKILL.md` Branches) |
| `last_phase_complete`, `report_status` | Drive the resume branch. `partial` from the first write until phase 8, so `partial` on arrival means a run died. Resume at `last_phase_complete + 1` |
| `parent_report` | A child's link to its parent's master page when one exists on disk. Phase 5 inherits a confirmed goal and its provenance from it. Never generate the parent to fill it |
| `goal_status` | `confirmed`, `sourced` or `unconfirmed`. An unconfirmed goal caps readiness at Amber |
| `goal_text` | `End goal:` line plus D lines, verbatim. Compared through cited source amendments, never a hash |
| `goal_confirmed_by`, `goal_confirmed_at` | `user` or `author` and YYYY-MM-DD for confirmation; plain-language source citation and source date when known for sourced; empty when unconfirmed |
| `goal_question` | The reserved open goal Q id, or empty once confirmed or sourced |
| `state_schema` | Currently `1`. Bump it when the layout changes |

## Tables in `state.md`

Sources Seen, Requirements Tracked, Proposed Criteria, Assumptions Tracked, Questions Tracked, Conflicts, Established Facts, Depth of Understanding. Columns are fixed by the template. The rules:

- **Ids are stable and never reused.** `R`, `PC`, `A` and `D` are four separate id spaces and never merge (the sourced/proposed line, [references/acceptance-criteria.md](acceptance-criteria.md)). A withdrawn requirement keeps its id. D text and provenance live in the goal keys; D-to-R coverage lives in `board.md`, never in board table rows.
- **`Grounded at`** is the repo commit the evidence ran against. A carried status keeps its original value; only fresh evidence updates it.
- **A `PC` row's Covers cell** names its D and serving Rs as `D<n> (served by R<a>, R<b>)`.
- **A `PC` row is never grounded** and never carries a confidence. Its status (`proposed`, `accepted`, `rejected`) is set only by the user. When the user pastes one into the ticket, it retires with disposition `promoted to R<n>`.
- **`Challenged at`** on an assumption is the run date of the last challenge pass, not a commit: assumptions are about the sources, and a moving tree does not settle them.
- **Settled by the user:** an assumption the user answers becomes `holds`, basis `user, <date>`. That basis needs no further evidence and is never re-challenged.
- **Questions Tracked:** one row per Q id. `Source ids` names `goal`, an unserved `D`, or the `A`, `R` or Conflicts rows the question settles. `Status` is `open`, `answered` (by the user), `settled-here` (the ladder found evidence later) or `retired` (its source died). Q ids are never reused. Rules: [references/questions.md](questions.md).
- **Established Facts** records what grounding proved, so later evaluators do not re-derive it.

## Sections in `history.md`

Runs, Requirement history, Assumption history, Corrections. One row per status, wording, or source change, with date and reason.

The most valuable row: an assumption going `unresolved` to `holds` because the user answered. It stops the next run asking again.

A changed ticket title is a Corrections row (old title, new title, rev), and the title is treated as an amended source. Record goal wording, status and provenance changes in Corrections too, including confirmation and re-confirmation triggers.

## Hard stop

If the fresh fetch contradicts the state in a way neither this file nor references/state-delta.md covers, stop and ask. Examples: the id resolves to nothing, the item moved project, or its type changed. That is a hard stop, not a merge decision.

A `state_schema` other than `1` (including a missing value) or corrupt frontmatter: stop, leave the files untouched, and say what was found.
