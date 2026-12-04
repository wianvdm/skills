# Report

The report is a fixed set of small files. A person reads the master page, then `questions.md`; each other child file holds one kind of evidence. No file except `state.md`, `history.md` and `questions.md` passes about 1,000 tokens.

## Artifacts

Purpose: tell the developer about to build (or a stakeholder) what the ticket asks, what exists, what they would be guessing, and whether they can start without guessing.

Location: `<repo>/.artifacts/<ticket-id>/debrief/`, where `<repo>` is the Git top level (else the workspace root). When the preset's `legacy_location` names a directory that already exists for this id, keep using it, because existing reports and other documents link there; new ids use the default.

Scope: one directory per ticket id, resolved once in phase 1 from the tracker's id and never moved mid-run. An explicit output path from the user overrides both.

Authority: writes only inside the report directory. Read-only on the ticket, the tracker, secondary sources, the working tree and any database. Scratch output goes to `evidence/` or the system temp directory. No tracker writes, ever, and no preset can request them. Inside a Git worktree, `git check-ignore -q <report dir>` must pass before the first write; otherwise stop and never edit the ignore file. Outside Git, record `Git ignore: not applicable (non-Git workspace).` in `context.md` Data sources.

Recovery: `report_status: partial` on arrival means a run died; resume re-runs phases 1 and 2, keeps finished files, and continues at `last_phase_complete + 1`. The `*_seen` keys change only in phase 8, so the delta always compares against the last complete report. `raw/` is overwritten by every fetch.

| File | Required content | Mutation |
|---|---|---|
| `debrief-<id>.md` | Master: Understanding, Current state, the rest of the brief, index (`assets/master.template.md`) | state: rewritten when its content moves |
| `questions.md` | Questions still open, in the fixed format, plus answered, settled and retired ones (`assets/questions.template.md`) | state; Q ids never reused |
| `board.md` | Requirements, contradictions, conflicts (`assets/board.template.md`) | state |
| `assumptions.md` | The ledger, with test run and result per row (`assets/assumptions.template.md`) | state |
| `criteria.md` | Proposed criteria, paste-ready (`assets/criteria.template.md`) | state; accepted and rejected rows never reworded |
| `context.md` | Facts, sources, docs, watch-outs, consumers, depth (`assets/context.template.md`) | state |
| `state.md` | Machine state for delta runs (`assets/state.template.md`) | state |
| `history.md` | Runs and change history (`assets/history.template.md`) | append-only |
| `raw/` | `raw-workitem.json`, `comments.json`, `relations.json`, `delta-keys.json`, `secondary-<source>.json`, `docs-refs.json`, or the manual paste | overwritten per fetch |
| `evidence/` | Agent outputs, queries, saved definitions, build logs | append; never cited in ticket-bound text |
| `attachments/` | Downloaded attachments; replaced revisions kept beside the new one | append |

Completion: every file in the set exists, `scripts/check-report.mjs` exits 0 (or its checks were done by hand and disclosed), `report_status: complete`, and the chat reply is sent.

**The set is fixed.** An empty section is one line ("None."), never a missing file or heading. Readers and later skills always know where to look. Never cite the report directory or any other ignored path in text destined for the ticket.

## Filling a file

Copy its template, replace every `{Token}`, keep or drop each `{WHEN …:}` block, and delete the template comment. Do not add sections the template lacks; a new kind of content means a template change.

## Who reads what

| Reader | Reads |
|---|---|
| A person deciding whether to start | master page, then `questions.md` |
| Implementer | master, `board.md`, `context.md` |
| A delta run | `state.md`, then only the child files whose rows moved |
| A follow-up skill | master's Current state, `assumptions.md` |

## Writing order

Each phase writes its file as it completes. The master page lands at phase 5, with the brief, `Report: partial`, Goal status recorded, and the D gaps, "Where the unknowns are" and "What you would be guessing" reading `Pending grounding.`. How sure reads `shaky: read Q<n> first` for an unconfirmed goal and `Pending grounding.` otherwise. A run that dies at requirement eleven has still delivered the brief. Phase 7 writes `questions.md`, goal question first when present. Phase 8 rewrites How sure, the D gaps, the unknowns, the guessing and "Who to ask" from `board.md`, `context.md`, `assumptions.md` and `questions.md`, fills the verdict and the index counts, writes the delta keys, runs `scripts/check-report.mjs`, fixes every violation, and only then flips the status to complete.

**Delta runs** rewrite only the child files whose rows changed, plus the master's changed goal and D-gap text, Current state block and index counts, and append to `history.md`. They never rewrite an unchanged file.

## Size control

- `board.md` past about 20 requirements splits by id range into `board-2.md` and onward; the master index lists each part.
- `context.md` past the limit moves its longest section into `context-<section>.md` and links it.
- `questions.md` is exempt from the size limit, like `state.md` and `history.md`: five open questions with pictures outgrow it, and splitting them would scatter what one reply must settle.
- The brief stays under a page by rule ([references/brief.md](brief.md)), so the master never needs to split.

## Vocabulary boundary

No file paths, symbol names, `R`/`A`/`PC` ids or confidence percentages appear in the master page above `## Index`; D and Q ids may. R, A and PC ids live in the child files. D ids never appear in `board.md` table rows. Rules for the brief are in [references/brief.md](brief.md).

## Chat delivery

Fill `assets/chat.template.md`. Order: Understanding (the fields compressed, including numbered D conditions and Goal status), Verdict (its single reason and what clears it), Questions (at most 5, in the `references/questions.md` format, goal question first and the rest by verdict move), Contradictions if any, one line on proposed criteria (how many, that they are proposals, that pasting them is the user's call), and the master page path. Technical detail stays in the files.

Two short variants replace the full reply:

- **Nothing changed:** two lines, the verdict and the not-built count, then stop.
- **Answers received:** the verdict move (`Amber → Green`) or the Q ids still blocking, what each answer settled, and the questions still open.

## What the report never does

- Estimate effort in time or points, or call work easy or hard.
- Order the work beyond the sequencing the sources declare.
- Decide whether to start a Red task.
- Present a proposed criterion as something the ticket asked for.
- Carry an implementation plan.
