# Tracker: manual

Use when the preset's tracker is `manual`, or as the manual branch when the real tracker is unreachable and `manual_fallback` is on. The user pastes the ticket; nothing is fetched.

## Ask

One request, listing everything needed:

- Id and title, type (task, bug, story) and state.
- Description, and repro steps on a bug.
- Acceptance criteria, if the ticket has any.
- Discussion, one comment per block with author and date.
- Attachments: the files themselves, or their text.
- Parent, children and linked items worth knowing, plus the parent ticket's description when available.

Never invent content the user did not paste. A field the user cannot supply is a Sources row with `Read: no` and a candidate question.

## Raw files (phase 1)

Save the paste verbatim, then write the same files a fetch would:

| File | Holds |
|---|---|
| `raw/manual-ticket.md` | The paste, unedited, with the date received |
| `raw/comments.json` | `[{ "id": "m1", "author": ..., "date": ..., "text": ... }]`, ids numbered in paste order |
| `raw/relations.json` | Linked items as pasted, `[]` when none |
| `raw/delta-keys.json` | `id`, `project` (the existing `state.md` project, else `manual`), `type`, `title`, `state`, `rev`, `changed_date` (date received), `comment_ids`, `comment_count`, `attachments` (`[{id, name, bytes}]`, id `m<n>`), `secondary` (`{}`) |

`rev` is `manual-` plus the first 12 hex characters of the paste's sha256, so a re-paste of changed text reads as amended.

## Rules

- Every source from a paste is `manual` in Sources Seen and `context.md` Sources.
- As a fallback on a ticket with an existing `state.md`: keep that state's `project`, `type` and `tracker`, skip the project and type comparison in `references/state-delta.md`, and record the paste as a `manual` row in Sources Seen. The real tracker resumes on the next reachable run.
- Confidence on any requirement resting only on a manual source caps at `medium`.
- Pasted attachments are read per `references/attachments.md` from `attachments/`.
- The delta compares pastes: an unchanged paste carries; a changed one amends what it sourced.

## Writes

None. The user owns the ticket.
