# Ledger events

Events are JSON objects with `type` and `task_id`; `at` is an optional ISO 8601 timestamp and defaults to the current time. Pass `at` when the host reports a time earlier than now. Only ledgered tasks get `start` and `reject`; unledgered dispatches record nothing. Record an event inline or from a file. Where the shell mangles inline JSON (for example Windows PowerShell 5.1), pass an event file.

`mcp__orchestrate__ledger` op `record` takes the same events as an `event` object, not a string, with an absolute `ledger` path; examples below remain CLI. Example paths are relative to the ledger directory; pass full paths:

```bash
node <skill dir>/scripts/supervise.mjs record ledger-1.json '{"type":"resume","task_id":"U1"}'
node <skill dir>/scripts/supervise.mjs record ledger-1.json event.json
```

| Type | Extra required fields | Effect | Preconditions |
| --- | --- | --- | --- |
| `start` | `alias`; optional `fallback` (`true` only when `budget.mjs acquire` returned `"fallback": true`, which requires the alias to be `fallback_eligible`; see `budget.md`); optional `lease` (the acquire `lease_id`) | Starts the task, stores `lease` on the attempt, consumes an attempt and resets the per-attempt budget | State `pending`, `failed`, or `timed_out` with `confirm_stop` recorded; attempts left; dependencies complete ([JUDGE], [ADVISE] and [ESCALATE] also accept failed, cancelled, or confirmed-stopped; [ADVISE] also accepts blocked); writable files free; a reviewer alias has not written a dependency; an adviser alias or Model differs from each direct dependency's latest attempt and, for a reviewing dependency, from the writers it reviews; with a ledger session or preset, the alias's level allows the role, or `"fallback": true` with the alias fallback-eligible |
| `reject` | `reason` | Dispatch refused before the agent ran (quota, unavailable provider): returns the task to its state before that `start`, restores the previous attempt count, clears the alias that start set, releases ownership, and records the reason in history; never consumes an attempt | State `running`; valid only within 2 active minutes of `start` and before any checkpoint or activity event; a later refusal records `fail` instead |
| `activity` | None; include `kind` and `detail` | Clears an inactivity notification; does not satisfy a requested checkpoint | State `running`; `at` not before the last activity |
| `checkpoint` | `checkpoint` object (example below) | Satisfies a requested checkpoint; counts as activity | State `running` |
| `block` | `reason` | Stops the attempt clock; time before the block counts, time blocked does not | State `running` |
| `resume` | None | Starts a new active interval | State `blocked`; the blocker answered or the packet revised |
| `succeed` / `fail` / `cancel` | None; include a `result` or `reason` | Terminal state; releases running write ownership | State `running` (`cancel` also `pending` or `blocked`) |
| `confirm_stop` | None | Releases the write ownership of a timed-out task; a replacement writer cannot start before it | State `timed_out`; stop not already confirmed |
| `decision` | `action`, `decision`, `reason` | Clears the pending attention item `action` names, without changing task state or budget | State `running` or `blocked` |
| `extend` | `max_active_minutes`, `reason` | Raises the maximum active time; with a `lease` on the attempt, sets its `expires_at` to `max(current, now + (new max_active_minutes - active minutes so far))` | State `running` or `blocked`; new maximum above the current one and not yet reached |

Start after a failure: the adapter must include the enriched failure context in the new dispatch. When a writer exhausts its attempts, cancel its pending dependents; reviews move to the implementing writer's packet. Cancel a running task only after the host confirms the stop; ownership is released on cancel. Record `block` only after the child stopped or returned BLOCKED or ADVICE_NEEDED. Cancelled tasks require a new packet and explicit user intent rather than an automatic restart. Revised checkpoint estimates never extend a deadline automatically; only `extend` does. Report meaningful host observations as `activity`.

### Checkpoint example

```json
{
  "type": "checkpoint",
  "task_id": "U1",
  "at": "2026-01-01T10:05:00Z",
  "checkpoint": {
    "understanding": "Implement the fixed pagination contract.",
    "files_and_contract": "src/repository.ts uses Page<T> from src/contracts.ts.",
    "approach": "Apply offset and limit at the existing query boundary.",
    "progress": "Located the query boundary and added one failing test.",
    "unknowns": [],
    "remaining": "Implement the query change and run repository tests.",
    "revised_active_minutes": 12
  }
}
```

All checkpoint fields are required. `revised_active_minutes` is informational; it does not extend the hard limit.

### Fail example

```json
{
  "type": "fail",
  "task_id": "U1",
  "at": "2026-01-01T10:20:00Z",
  "reason": "Repository tests fail on empty offsets.",
  "result": {
    "changed_files": ["src/repository.ts"],
    "error_excerpt": "Expected an empty page, received one record."
  }
}
```

Partial source changes remain the orchestrator's responsibility until inspected.
