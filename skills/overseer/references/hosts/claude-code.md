# Claude Code host

Each order is one background headless `claude -p` process. Its exit wakes the managing session; this is the completion event. If background headless Claude or exit wake-up is unavailable, refuse to launch and tell the user which capability is missing. Do not substitute a foreground process, polling loop or generic thread behavior.

## Prepare and launch

Read the session id, model and runtime permissions from harness metadata. Use the session id as the overseer id in board initialization. Discover models and read the orchestrate pool through available read-only host interfaces; an unreadable or unavailable pool blocks launch.

Create the board row before launch. Build the short order with `Report delivery: claude-code inbox`, select the shared checkout or an isolated worktree, and start `claude -p` in the background with that working directory and the resolved model and non-interactive permission settings. Never exceed this session's authority. Pass the complete order as the process prompt, including absolute board and immutable rules paths.

Record the process identity in the order's ledger and the returned host context id with `board.mjs update` when an id exists. Keep one order per process. A lost launch result follows the recovery path; inspect existing processes and artifacts before retrying rather than starting a duplicate.

## Reports and control

The order writes each report to a new `<board>/inbox/<order id>-<n>.md`. On process exit or another supported inbox-report wake, ingest every unrecorded file in sequence with `board.mjs ingest --id <id> <report path>`. The board records FINAL, BLOCKED and RELAY verbatim and other kinds as one-line summaries.

ACK, COUNTER and BLOCKED follow the normal handshake. Deliver GO, revisions, answers, PAUSE, RESUME, OVERSEER and CANCEL through the headless host's supported control input. Run `board.mjs send-check` first with the corresponding kind and refuse forbidden sends. If the headless interface cannot deliver a required control, stop that order and escalate instead of editing its report files or killing it silently.

RELAY is user text and follows Authority. Process exit without FINAL is not success: inspect the inbox and ledger, record the failure and apply recovery. Do not treat an ACK file, a partial log or a quiet process as completion.

## Verification and close

Inspect the order's worktree and orchestrate ledger as SKILL.md requires. Use available headless session activity as the activity record, identifying orchestrator commands, edits, git operations, sends and child results. Mark unavailable activity explicitly; never invent it.

A terminal, ingested report and exited process close the host context. Keep blocked and question orders available for supported resume or answer delivery. A cancelled process still needs its partial-state report, or an explicit missing-report failure and worktree inspection, before cleanup.

## Advisors

Call native `Agent` with `subagent_type: Plan` and a read-only brief; when no other family is reachable, ask the user or record the same-family advisor as an ADR on the board.
