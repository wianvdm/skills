---
name: debrief
description: "Use on '/debrief', or before starting or resuming a ticket: a pasted ticket URL or id, or asking what task <n> needs, what is left on it, to explain or brief a ticket, or whether they are ready to start."
argument-hint: "[preset] [fresh] [developer|stakeholder] <ticket URL | id>"
metadata:
  version: "v1.1.0"
---

# Debrief

Establish the end goal and what done looks like, confirm the pair, then work backwards: what must be true, what is true today, what must change. Every claim is backed by evidence and ends in a readiness verdict. Reader: the developer about to build. Output: a master page (understanding, verdict, brief, index), a questions file whose answers move the verdict, and small child files holding the evidence (`references/report.md`). `<skill dir>` is the directory holding this file.

## Resolve

Arguments are leading words, consumed in this order, case-insensitive:

1. **Preset:** when `presets/` exists, a word matching a filename in `presets/` (without `.md`, case-insensitive) selects it; a named preset wins. Otherwise detect: read `git remote get-url origin`; each preset's Detect section lists substrings; the first preset, in filename order, with a substring occurring in the remote wins. With no named or detected preset, use `default.md` in `presets/` when it exists, source `default`. Otherwise read `references/default-profile.md` as `base`, source `base`.
2. **`fresh`:** forces the new branch.
3. **`developer` or `stakeholder`:** overrides the audience setting.
4. **Ticket:** a URL, a numeric id, or an issue key (`ABC-123`). None: ask.

A first word that is none of these: stop, list the preset names, and say the base runs when none match. Natural-language invocations carry no arguments: take the URL or id from the message and resolve by detection, then the default preset file, then the base.

Read `references/default-profile.md` in full as the base. It must carry these twelve `##` headings in this order, each present: Detect, Tracker, Secondary sources, Docs layer, Object map, Lanes, Risk flags, First-step conventions, Convention criteria, Glossary, Settings, Gotchas. When a preset is selected, read it in full and layer it over the base: each section present replaces that base section; each omitted section falls back to the base. Preset headings must be known and in the same order, but may be omitted. The merged result must carry all twelve and name a tracker that has a `references/trackers/<name>.md`. A base or merged result that fails this: stop, read `references/presets.md`, and say what is malformed. Read `references/presets.md` otherwise only when authoring or editing a preset or tracker.

Record `preset`, `tracker` and `preset_hash`. A base-only run hashes `references/default-profile.md`: `sha256sum references/default-profile.md | cut -c1-12`; PowerShell `(Get-FileHash -Algorithm SHA256 references/default-profile.md).Hash.Substring(0,12).ToLower()`. A preset run hashes the concatenation of the base bytes then the preset bytes: `cat references/default-profile.md presets/<name>.md | sha256sum | cut -c1-12`; use the PowerShell equivalent in `references/presets.md`. Presets are self-contained among themselves, never stack, and request no authority; layering on the base is not stacking.

### Settings

Defaults below; the merged Settings override them; arguments override the merged Settings.

| Setting | Default | Effect |
|---|---|---|
| `audience` | `developer` | Brief register (`references/brief.md`). Child files are unaffected |
| `criteria` | `on` | Draft proposed criteria where the ticket has none. `off` writes "Drafting off." in `criteria.md` |
| `goal_gate` | `ask` | `ask` confirms the phase 5 goal interactively; `record`, or no question tool, records it unconfirmed and queues its question |
| `manual_fallback` | `on` | An unreachable tracker routes to the manual branch instead of blocking. `off` makes every tracker failure a hard stop |
| `bug_origin` | `on` | Trace a Bug's symptom to its introducing commit (`references/bug-origin.md`) |
| `assumptions_max` | `12` | Soft cap passed to the former: above it, merge or drop assumptions whose opposite reading changes nothing |
| `relations_depth` | `1` | Levels of parent, child and related links to follow. `0` disables |
| `attachment_max_bytes` | `10000000` | Skip and flag larger attachments rather than downloading |
| `data_lane` | `off` | Run the preset's Data lane (`references/grounding-lanes.md` lane 5) |

Print one line before phase 1: `debrief: preset <name> (<named|detected|default|base>), tracker <name>, audience <word>`; a base-only run prints name `base`, source `base`.

## The sourced/proposed line

What the ticket said and what Claude proposed never share a table, an id space, or a sentence: `R<n>` cites a source, `PC<n>` cites nothing and is never grounded. `D<n>` is a separate done-condition id space, proposed until its goal is confirmed or sourced; it never becomes an `R` or `PC`. Canonical rule: `references/acceptance-criteria.md`.

## Branches

| Branch | Trigger | Outcome |
|---|---|---|
| new | No `state.md`, or `fresh` | Phases 1 to 8. `fresh` rewrites every file except `history.md`, which gains a Runs row |
| delta | `state.md` with `report_status: complete`, or the user answers questions (`Q1 A, Q3 C`) | Re-ground what moved, settle answered questions; rewrite only changed files |
| resume | `report_status: partial` | Read `last_phase_complete` first, re-run phases 1 and 2 without rewriting finished files, continue at the value read plus 1 (schema 3 migration exception: `references/state.md`) |
| migrate | `state_schema` below 4 | Migrate (`references/state.md`), then delta or resume; an unconfirmed goal with no reserved Q runs the phase 5 goal gate and rewrites Understanding |
| manual | Tracker unreachable and `manual_fallback` on, or tracker `manual` | Phase 1 per `references/trackers/manual.md`, then 2 to 8; sources `manual`, confidence capped at `medium`; an existing `state.md` keeps its project and tracker |
| blocked | A hard stop manual cannot fix | Stop and report, never a partial passed off as complete |

On delta or resume, a `preset_hash` different from `state.md`: ask whether to keep the original reading (carry existing rows, record the new hash and a history Corrections row) or start fresh.

## Phases

Load only the references named for the phase. Every report file is filled from its template in `assets/`.

| # | Phase | Load | Writes | Done when |
|---|---|---|---|---|
| 1 | Resolve and fetch | `references/trackers/<tracker>.md`, preset Tracker, Secondary sources and Docs layer (ref rule) | `raw/` only | Fields, discussion, relations, attachment ids and sizes, secondary-source keys, docs-layer refs on disk |
| 2 | Check state | `references/state.md`, `references/state-delta.md` | new: `state.md` stub; else progress keys | Branch chosen, delta plan exists |
| 3 | Collect | `references/attachments.md`, preset Secondary sources, `references/bug-origin.md` (Bugs, `bug_origin` on) | `attachments/`, `context.md` Sources | Every source read, or a degraded source accepted |
| 4 | Orient | `references/grounding.md` | `context.md` docs, watch-outs | Module, gotchas, consumers, glossary terms in hand |
| 5 | Brief and goal gate | `references/brief.md` | master page, goal state keys, `partial` | Understanding passes the teach-back check; goal confirmed or recorded unconfirmed; a reader could describe the task |
| 6 | Ground | `references/requirements.md`, `references/confidence.md`, `references/grounding-lanes.md` | `board.md` | Every requirement has status, evidence, confidence; every D has a serving-R roll-up; every `contradicted` row survived a refuter |
| 7 | Assume | `references/acceptance-criteria.md`, `references/assumptions.md`, `references/questions.md`, `references/recipes/README.md` | `criteria.md`, `assumptions.md`, `questions.md` | Every assumption has status, basis, test run, settled by; every candidate question, including an unserved D, is settled here with evidence or has passed the self-answer ladder |
| 8 | Deliver | `references/verdict.md`, `references/report.md`, `assets/chat.template.md` | master page, `state.md` delta keys, `history.md` | `check-report` passes, `complete`, chat reply sent |

- **State writes:** phase 1 writes only `raw/` and reads only `docs_refs_seen` from an existing `state.md`. Phase 2 creates the new-run stub after branch selection. Each phase from 2 on sets `last_phase_complete` and `report_status: partial`, never lowering `last_phase_complete`: a resume's re-run of phase 2 leaves it as read. The `*_seen` delta keys are written only in phase 8; phase 4 records doc refs in `context.md`, and phase 8 merges them with `raw/docs-refs.json` into `docs_refs_seen`.
- **Phase 5 goal gate:** draft Understanding first, including numbered done conditions, after reading the parent sources and any inherited goal required by `references/brief.md`. `goal_gate: ask` asks one question showing the end goal and D conditions unless a standing source or inherited confirmation already settles them. Replies are `ok`, `D<n>: <correction>` or `goal: <correction>`; a goal correction redrafts the Ds and re-shows the pair once, capped at one extra turn. `goal_gate: record`, or no question tool, records `unconfirmed` and reserves the first open goal question. Record goal text, status, confirmer or source, and date in `state.md`. The full gate and reply rules are in `references/brief.md`.
- **Phase 5** writes How sure as `shaky: read Q<n> first` for an unconfirmed goal, otherwise `Pending grounding.`. "What to build or fix", "Where the unknowns are" and "What you would be guessing" also read `Pending grounding.`; phase 8 rewrites them and "Who to ask" from `board.md`, `context.md`, `assumptions.md` and `questions.md`.
- **Phase 6:** one [evaluator](subagents/requirement-evaluator.md) per requirement needing a fresh status, at most 4 running at once, the rest queued. A requirement already answered in the preset's docs layer is cited, not evaluated. Then each `contradicted` row gets an independent evaluator in refute mode, given only the cited evidence and the verbatim source. The row stays `contradicted` only if the refuter also returns it; otherwise it takes the refuter's status, capped at `medium`, with both evidences recorded. A `blocked` refuter leaves it `contradicted` at `medium` at most.
- **Phase 7:** one [former](subagents/assumption-former.md). The challenge pass is the conductor's own work. Then every candidate question goes down the self-answer ladder in `references/questions.md` (code, docs layer, local database, git history, one recipe) before any question is drafted; only questions needing a person survive. An unconfirmed goal's question stays first in `questions.md`, regardless of verdict-move ordering.
- **Agent returns:** parse and validate each with `scripts/parse-return.mjs`, then check every RISK flag name against the preset's Risk flags; an unknown name is an invalid return. A `needs_input` return is a candidate question: run the ladder in `references/questions.md`. `blocked` leaves the row `unverifiable`.
- **Progress:** report it per capability in phases 3, 4 and 6.

## Hard stops

Stop and ask when:

- A lookup returns empty alongside an error.
- The id resolves to nothing (`ado-fetch` exit 4), or its project or type differs from `state.md` (not compared on the manual branch). A changed title is a history Corrections row, not a stop.
- The fresh fetch contradicts `state.md` outside the cases in `references/state-delta.md`.
- A contradiction invalidates the ticket's whole premise. Any narrower contradiction is a `contradicted` row, a Red reason and a question in `questions.md`; the run continues.
- A later source contradicts a confirmed goal. Record it in Conflicts and stop rather than silently changing the goal.
- An unreadable attachment carries the substance (offer `manual` first).
- The report directory is inside a Git worktree and fails `git check-ignore` (`references/report.md` Artifacts).

## Scripts

Node 18 or later, no dependencies. Run from any directory with the skill-relative path:

| Script | Invocation | Exit |
|---|---|---|
| `scripts/ado-fetch.mjs` | `node <skill dir>/scripts/ado-fetch.mjs <ticket URL or id> --out <report dir>/raw [--org <url>] [--project <name>] [--depth <n>] [--max-bytes <n>] [--secondary-field <ref>]... [--seen-attachments <id,id>] [--download]` | 0 ok, 2 inconclusive, 3 auth failure or `az` missing (offer manual), 4 not found (hard stop), 1 usage |
| `scripts/parse-return.mjs` | `node <skill dir>/scripts/parse-return.mjs <evaluator\|former> <file\|->` | 0 valid, 3 invalid, 1 usage |
| `scripts/check-report.mjs` | `node <skill dir>/scripts/check-report.mjs <report dir>` | 0 ok, 3 violations, 1 usage |

Without Node: do the same steps and checks by hand, and say so in `context.md` Data sources.

## Out of scope

Implementing, implementation plans, sequencing beyond the sources, writing to the ticket or any tracker or secondary source, deciding whether to start a Red task or its priority, estimating effort, recommending the next skill.
