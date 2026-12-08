# State

Use the artifact contract in `SKILL.md`. One conductor owns `state.md`, writes it atomically after each completed phase and never lets subagents read or write it.

## Phase and status

`Phase` is the first incomplete phase, or the last phase reached when the run is terminal: 6 for local-only completion, 7 after publication. After a phase's Done-when passes, append a history row naming that phase and update `Phase`.

| Status | Meaning | Next action |
|---|---|---|
| `collecting` | Phases 1-5 incomplete | Resume at `Phase` after checking resolution and head |
| `drafted` | Exact draft approved or awaiting confirmation; terminal for local-only runs | Reconfirm against the current online PR, or hand back the local title and body |
| `published` | Online provider readback and image checks succeeded | Redo starts phase 1 with new revisions |
| `blocked` | A hard stop occurred | Preserve state, report and wait for the missing decision |

Record unverified remote metadata explicitly rather than treating it as absent.

## Resume and revisions

Pair each `draft-r<n>.md` and `title-r<n>.txt` with `facts-r<n>.md` and `template-r<n>.md`, starting at `-r1`; keep any `native-r<n>.md` on the same revision. Inspect existing files and increment without reuse. Never rewrite a reviewed draft or its facts. An optional user edit creates the next draft revision and reruns phase 5 and confirmation.

Stop on corrupt state or an unsupported schema without overwriting, reinitializing or migrating it.

## Approval, history and side effects

Append history rows; never rewrite prior events. After interruption or partial provider failure, inspect local artifacts and read the remote state before repeating any action. A missing error is not evidence of publication. State files are operational metadata and are never cited in the PR body. Keep credentials and tokens out of state.
