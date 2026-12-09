# Deterministic delegation supervision

`scripts/supervise.mjs` validates packets, maintains a JSON run ledger, and converts recorded events into supervision actions. It has no dependencies and does not dispatch agents itself.

`mcp__orchestrate__ledger` takes the same ops and events with absolute `ledger`, `packets`, and `packet` paths. The tool adds `--session <id>` to `init`/`add`; configured-pool sessions check levels and Model independence. Base ledgers work without pools or lease renewal. Examples below remain CLI.

## Host boundary

The host adapter owns operations that a Markdown skill cannot provide:

- Start an agent and translate the selected alias to host options.
- Forward tool, process, file-change, message, checkpoint, and lifecycle events.
- Request a checkpoint or structured status when supported.
- Stop or cancel an agent and capture partial results.
- Invoke `check` from an external scheduler or host wakeup.

The script owns validation, state transitions, active-time accounting, and threshold detection. It never infers semantic task quality. A single writer should update a ledger; the CLI uses atomic replacement, not distributed locking.

Where no host adapter records events, the orchestrator runs `record` itself: `start` before dispatch; `succeed`, `fail`, `cancel` and `confirm_stop` on host notices; `activity` and `checkpoint` when reported. If the host prohibits polling, forward events and run checks only on permitted wakeups.

## Host profiles

`session start` selects the profile from the active adapter's `report.profile` and returns it as `harness.profile`. Follow `harness.note` for host operations.

- Activity profile: the host forwards activity events and allows wakeups. Full packets for every role except the orchestrator's own [ADVISE], which takes a brief; run `check` on wakeups.
- Completion-only profile: the host reports only completion. The ledger holds packets with writable files, reviews of them, [JUDGE], [ADVISE] of a ledgered asker, and [ESCALATE]; every other dispatch takes a brief. ADVICE_NEEDED takes the fail path unless the host can continue the returned agent (`references/failures.md`).
  - Read-only dispatches that stay out of the ledger (RECON, RUNNER, reviews of unledgered subjects, and [ADVISE] of an unledgered asker or the orchestrator) get a brief with ID, role, goal, context (facts and contract), scope, done-when, child stop conditions and a time limit taken from the dispatch tool's timeout; they omit risk, difficulty and ambiguity and get no ledger entry.
  - Every ledgered packet sets `checkpoint_after_minutes`, `expected_active_minutes`, `max_active_minutes` and `max_inactivity_minutes` all to the dispatch timeout, so `check` emits only `stop_task`. Convert the dispatch timeout to minutes.
  - On each wakeup, record the completion first, with `at` from the host's completion time when given, then run `check`.
  - With no dispatch timeout and no wakeup, say so in the brief and disclose that time limits are unenforced.
  - Use bounded packets; do not claim continuous supervision; disclose that inactivity supervision is unavailable.

Under every host profile, writers keep ledger entries unless the session's `trivial_ledger` is `skip` and the writer is trivial.

### Dispatch translation

Translate the selected model, options, isolation, stop, continuation and timeout per the active adapter note. Ask when the note requires an exact model ID or an unsupported translation; never invent host option names.

## Ledger location

- Ledgers live in `.artifacts/<scope>/orchestrate/`.
- Scope: the work item named in the request or task, else the branch with slashes replaced by hyphens; detached HEAD: `detached-<short sha>`.
- Use that path only after `git check-ignore` passes for it; outside a repo or when the path is not ignored, use the host scratch directory and disclose it.
- Create the ledger directory on the first ledger write.
- One ledger per run: `ledger-<n>.json`, n one more than the highest existing `ledger-*.json`; `init` refuses an existing file.
- Write packets as `packet-<id>.json` beside the ledger; later plans in the same run join it with `add`.
- A [REVIEW] of a ledgered writer, an [ADVISE] for a ledgered asker, and every [JUDGE] or [ESCALATE], enters the ledger with `depends_on` naming the task it reviews, advises or judges, so the script checks dependency state and alias independence (and Model independence with configured routing); [JUDGE], [ADVISE] and [ESCALATE] may depend on failed or stopped tasks, and [ADVISE] on a blocked one.
- Session-only state (mode, session overrides, pause) lives in the session file owned by `budget.mjs`; global overrides, trips and approvals live in the state dir (`references/budget.md`). A quota the user reports counts as a quota error: `budget.mjs trip`.

## Packet validation and plan creation

```bash
node <skill dir>/scripts/supervise.mjs init ledger-1.json --session <id> packet-1.json packet-2.json
node <skill dir>/scripts/supervise.mjs add ledger-1.json --session <id> packet-3.json
```

`init` and `add` validate packets automatically and accept `--session <id>` and `--preset <name>` after the ledger path; `--session` without `--preset` is allowed and implies the session's preset. `init` stores `preset` and `session` on the ledger; `add` sets them when absent. Sessions and ledgers store the resolved base/preset/registry snapshot and `preset_hash`. Ledger snapshots and hashes are audit copies; sessions enforce the hash. Attaching after the hash changes ASKs whether to keep the original snapshot or start a new run; a session with no resolved snapshot or hash is unsupported state: commands error and leave it untouched, so start a new session. `session set --preset` and `!preset` explicitly resolve and store a new snapshot. `init` still needs at least one packet. With configured routing on the ledger, `record start` checks the task's alias and role with `checkAlias` (using the session when present) and throws when the pool does not allow it (`<id>: alias <alias> not allowed for <role>: pool <pool> is <level> (<source>[, until <resets_at>])[; needs approval]`). `record start` accepts `"fallback": true` only when the acquire reported the alias fallback-eligible (`ledger-events.md`). Base starts omit a lease and skip pool checks. A live lease matching session, task, role and alias is trusted without double-counting projected usage.

`init` rejects invalid packets, duplicate IDs, unknown dependencies, cycles, and overlapping writable files without a dependency ordering them. Writable entries name files relative to the repo root: no trailing `/`, no absolute or `..` paths; readable entries are only normalized and accept `.`, directories, and absolute or `..` paths. Overlap checks ignore case. `add` applies the same checks to the existing packets plus the new ones and appends them; it errors when the ledger does not exist. An explicit dependency permits sequential ownership of the same file. Starting an agent enforces dependency state and write ownership.

Time constraints:

```text
checkpoint_after_minutes <= expected_active_minutes <= max_active_minutes
max_inactivity_minutes > 0
1 <= max_attempts <= 2
```

All time values are minutes. Active time is measured per attempt and excludes pending and blocked intervals. Retry limits bound the total number of attempts.

## Ledger events

Event fields, effects, preconditions and examples: `references/ledger-events.md`.

## Check and status

```bash
node <skill dir>/scripts/supervise.mjs check ledger-1.json
node <skill dir>/scripts/supervise.mjs status ledger-1.json
```

Both accept `--now <ISO timestamp>` for deterministic testing. `check` updates the ledger and prints a JSON array of actions; a `warnings` block can follow its output:

- `stop_task`: maximum active time reached; task becomes `timed_out` and retains ownership until `confirm_stop`.
- `request_checkpoint`: first checkpoint threshold reached.
- `budget_exceeded`: expected active time reached; maximum not yet reached.
- `request_activity`: inactivity threshold reached.

Only the highest-priority pending action for a task is emitted per check, in the priority order above. A later check can emit another distinct action. Repeated checks do not repeat an action already emitted for that attempt and threshold.

The adapter must handle every emitted action and record its outcome where relevant. `status` reports derived active minutes, current write ownership, and pending attention without changing the ledger; a `timed_out` task without `stop_confirmed_at` shows attention `confirm_stop`.

## Run closeout and metrics

`init` and `add` register their ledger on the session. `session end` releases terminal-task leases, warns for unfinished work, returns `invariant`, and appends a `runs` history row. Use `mcp__orchestrate__session` op `report` (optional `id`) or `node <skill dir>/scripts/budget.mjs report [--session <id>]` for active or ended run metrics.
