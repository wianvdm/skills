# Delta computation

Applied in phase 2 on every run with a `state.md`, before grounding. Compares the phase 1 fetch in `raw/` against `state.md` ([references/state.md](state.md)). Every key is available by then: `raw/delta-keys.json` (rev, changed date, comment ids and count, attachment ids and sizes, secondary keys), any `raw/secondary-<source>.json`, `raw/docs-refs.json`, and `git rev-parse --short HEAD`.

## Item identity

| Fresh fetch against `state.md` | Classification |
|---|---|
| Id resolves to nothing | Hard stop |
| Project or type differs | Hard stop |
| Title differs | **Retitled**: history Corrections row; the title is an amended source |
| `preset_hash` differs from the current preset file | Ask: keep the original reading, or start fresh |

On the manual branch with an existing `state.md`, skip the project and type rows: the paste keeps the state's project, type and tracker (`references/trackers/manual.md`).

## Goal

Compare goal text and provenance directly; there is no goal hash. Re-confirm only on these triggers:

| Previous state | This run | Classification |
|---|---|---|
| `confirmed` or `sourced`; cited source text and serving Rs unchanged | Still valid | **Carried**: keep goal text, status, confirmer or citation, and date; do not ask again |
| `confirmed` or `sourced` | The source text for the end goal was amended | **Re-confirm the pair**: run the phase 5 goal gate against the amended text |
| `confirmed` or `sourced` | Any serving R is **Amended**, **Withdrawn** or **Contested** | **Re-confirm only the affected Ds**: run the phase 5 goal gate for those Ds with the end goal shown as carried context |
| `confirmed` | A later source contradicts the goal | **Conflicts row and hard stop**, never a silent edit or downgrade |
| `unconfirmed`; `goal_question` empty | Migrated or never gated | **Gate required**: run the phase 5 goal gate and rewrite Understanding, including numbered D conditions and a reserved first-open goal Q |
| `unconfirmed`; `goal_question` set | Still unconfirmed | **Carried open**: keep the reserved goal Q id and its first-open position |

A moved repo head or a change to a non-serving R does not re-open the goal. Schema 3's missing goal keys migrate to unconfirmed before this pass ([references/state.md](state.md)).

## Requirements

| Previous state | Fresh fetch | Classification |
|---|---|---|
| Not seen | Present | **New**: extract and ground |
| Present | Source text unchanged, repo head unchanged | **Unchanged**: carry status, mark carried |
| Present | Source text unchanged, repo head moved, named objects in the diff | **Stale**: re-ground |
| Present | Source text unchanged, repo head moved, named objects untouched | **Unchanged**: carry status, note head moved |
| Present | Source text changed (description rev, comment edit) | **Amended**: re-extract and re-ground, keep the id |
| Present | A secondary source's delta key moved | **Amended**: re-extract and re-ground every requirement sourced from it |
| Present | Attachment id changed under a known name | **New revision**: diff old against new, re-ground everything sourced from it |
| Present | A cited docs-layer ref moved | **Stale**: re-ground every requirement that cited the doc |
| Present | Gone from all sources | **Withdrawn**: keep in history, status `not-applicable` |
| `not-built` | Now satisfied by the tree | **Progressed**: new history row, name what landed |
| Any | A comment contradicts it | **Contested**: re-extract, raise in Conflicts, flag in the summary |

## Assumptions

They don't move with the tree, so they get their own pass:

| Previous state | This run | Classification |
|---|---|---|
| Not seen | Formed | **New**: challenge it |
| `holds`, spanned requirements unchanged | Still applies | **Carried**: keep the status and `Challenged at` |
| Any status | The requirement it spans was amended or withdrawn | **Re-open**: re-challenge; a dead span retires it |
| `unresolved` or `inconclusive` | A new comment or attachment addresses it | **Settled by source**: new history row citing the source |
| `unresolved` | The user answered in conversation | **Settled by user**: `holds`, basis `user, <date>` |
| Any | The assumption no longer spans any live requirement | **Retired**: keep in history |

An assumption settled by the user is never silently downgraded by a later run. If a later source contradicts the user's answer, that is a Conflicts row and a hard stop, not a status change.

## Questions

Answers arrive in chat or on a re-run as `Q1 A, Q3 C: monthly only` ([references/questions.md](questions.md) Answer intake):

| Previous state | This run | Classification |
|---|---|---|
| Not seen | A candidate survived the self-answer ladder | **New**: draft it under the next Q id |
| `open` | The user answered | **Answered**: settle its sources, recompute the verdict, report the move |
| `open` | New evidence settles it (a new rung result, a new comment or attachment) | **Settled here**: record the evidence, retire the block |
| `open` | Every source it names is retired or resolved | **Retired**: keep the row |
| `answered` | Sources unchanged | **Carried**: never re-asked |
| `answered` | A later source contradicts the answer | **Conflicts row and hard stop**, never a silent change |

## Proposed criteria

They follow the sources, not the tree:

| Previous state | This run | Classification |
|---|---|---|
| Not seen | The ticket still has no acceptance criteria and the D is served | **New**: draft it from the D |
| `proposed` | The covered D and serving requirements are unchanged | **Carried**: do not redraft, do not reword |
| `proposed` | The goal needs re-confirmation, or a serving requirement was amended, withdrawn or contested | **Redraft**, or retire it when its D or serving requirement is gone |
| `proposed` | The text now appears in the ticket's acceptance criteria field | **Promoted**: retire the `PC` row, extract it as an `R` row citing the field |
| `accepted` or `rejected` | Any | **Settled**: never redrafted, never reworded, never silently revived |

A criterion the user rejected is not drafted again.

## Nothing moved

If `rev_seen`, `repo_head_seen`, `docs_refs_seen` (against `raw/docs-refs.json`) and every `secondary_seen` key all match, every assumption is carried, and `goal_status` is `confirmed` or `sourced` with no re-confirmation trigger, no grounding is needed. Say so in two lines, append a Runs row to `history.md`, and write nothing else. An unconfirmed or re-confirmation-needed goal never takes this shortcut.
