# Recovery

Read the matching section. `/overseer --resume <scope>` enters from `<project root>/.artifacts/<scope>/overseer/board.json`; never rerun board initialization.

## Session reset

1. Resolve the existing board from scope. Run `board.mjs render` and read board.json, board.md, decisions.md, scope.md and every unfinished task file. Corrupt or unsupported state is a hard stop: preserve it and ask rather than overwriting or migrating it.
2. Compare this session's overseer id with board.json. If different, run `board.mjs rebind --board <dir> --overseer-thread <new id> --reason session-reset`. Previous ids remain in history. Tell every live order `OVERSEER <new id>` through its host adapter, with `send-check --kind order` before each send.
3. Reconcile host contexts with rows. On T3, list matching active and settled threads by project and `overseer:<scope>:` title. On Claude Code, inspect headless process state, its ledger and every uningested inbox report. Compare terminal state, not just process or thread activity.
4. For a pending or launched row with no thread id, locate the launch using its stored `client_request_id`. On T3, retry a genuinely lost launch with the identical `clientRequestId`, then record the returned thread using `board.mjs update --id <id> --thread <threadId>`. Never mint another request id or launch twice.
5. Read complete unrecorded reports and ingest them in order, supplying T3 positions where known. Record actual side effects before retrying any send, merge, cancellation or cleanup. Do not repeat a completed action because its acknowledgement was lost.
6. Reconcile every row through valid board transitions. Settle terminal idle T3 threads and close exited headless processes only after their reports are ingested. Leave blocked and question contexts available for answers.
7. Run `board.mjs next-wake` and establish at most one fresh timer for the nearest maximum. Timers from the old session are gone; pushed reports and headless exits remain event sources.
8. Rebind the read-only orchestrate pool session. Resume the unresolved plan, launch, question or verification decision. Finished work becomes evidence for that decision, never a repeated order.

## Deadlines

Orders send CHECKPOINT at their expected time without a request. A missed expected time alone does not create a nudge or another timer. On any wake, ingest pending reports first.

At `max_at` without FINAL, either grant the single extension within the order ceiling or cancel. Record an ADR and run `board.mjs update --id <id> --max-at <later ISO Z> --reason <text>` for an extension; board.json retains the extension history. Recompute next-wake afterward. A maximum beyond that extension or its ceiling requires the user's decision.

## Pause and resume

For “wrap up … resume later” or any pause request, send PAUSE to every running order through send-check-gated host controls. A stated time is the stop time, never a scheduled resume. Ingest each safe-to-resume CHECKPOINT and transition the row to blocked with `pause:<reason>`.

Resume only when the user says so. Transition each paused row to running with a resume reason, then send RESUME using kind `resume`. Independent work may continue while another order is paused.

## Cancel and cleanup

Send CANCEL with kind `cancel`; interrupt only under the host adapter's rules. Ingest the partial FINAL, transition to cancelled when needed and settle or close the idle context. If no report exists, record the missing report and failed outcome instead of inventing partial state.

Inspect `git status` and `git diff --stat` before reassigning files. Launch a cleanup order only when partial state is unsafe to leave and the approved split covers it, or after asking the user.

## Merge failure

Record the conflict list and an ADR when more than one resolution is reasonable. Launch a merge order whose writable list contains the conflicting files and whose context includes both FINAL reports. After two failed merge orders, consult an advisor and ask the user.
