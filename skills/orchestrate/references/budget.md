# Pool budget

MCP tools wrap `scripts/budget.mjs`; relay wait, blocked, pace-ahead and pause. Internals: `references/maintain.md`.

Base has working ledgers but no pools, routes or enforcement; dispatch host-native per `harness.note`. Overrides, trips, approvals, pace and targets need pools.

Levels: ok < save < reserve < off; they allow all, core + heavy, heavy with approval, and none. Reserve pools without heavy routes act as off.

Sources: `preset` ceiling; `override` global; `session` session override; `trip` pool/model-key trip; `measured`/`stale` current/old usage; `pace` projected pace-ahead off.

## MCP tools

| Tool | Arguments | Result |
| :--- | :--- | :--- |
| `mcp__orchestrate__session` | `op`: start takes `words`, `provider`, `model`; attach takes `id`; set takes `mode`, `preset`; end takes none; report takes optional `id` | Start returns `harness.note`; end returns `invariant`; report returns run metrics |
| `mcp__orchestrate__acquire` | `role`; optional `alias`, `not_models`, `task`, `ttl_min`, `allow_fallback`, `pace`, `wait_s` | Outcome below; ok omits default fields |
| `mcp__orchestrate__release` | `lease_id`, `outcome`; optional `until`, `reason`, `thread` | `released`, `lease_id`, optional `trip`; `released:false` + `reason` (not found, busy): no trip |
| `mcp__orchestrate__command` | `text` | Command JSON or status table; an ASK adds `next` |
| `mcp__orchestrate__status` | Optional `scope` = session\|all, `format` = text\|json | Session-scoped text by default |
| `mcp__orchestrate__budget` | `op`, `pool`; trip takes `kind`, optional `until`, `reason`; approve takes optional `until` | Trip or approval result |
| `mcp__orchestrate__ledger` | `op`; validate takes `packet`; init/add take `ledger`, `packets`; record takes `ledger`, `event`; check/status take `ledger`, optional `now` | Supervision result; paths are absolute |

Results: one text block with CLI stdout or `ERROR: <message>`. `isError: true`: exit 1 or gate/argument refusal; exits 0, 2 and 3: false. Tools need a bound session; children never call them.

Refusals: takeover means another server bound the session; attach back only as its orchestrator, else tell the user. Skill changed: ask the user to run `/mcp`, then retry.

Start adds header line 2, `models: opus -> claude-opus-5-5 (t3), ...`, for resolved or noted Model cells.

Report returns `{session, wall_s, orchestrator, children, tasks, invariant, usage_source}`. Adapter reads supply usage; null orchestrator and `usage_source` explain gaps.

## CLI exit codes

- 0: ok; compact one-line JSON on stdout.
- 1: error; `ERROR: <message>` on stderr.
- 2: ASK JSON on stdout; relay verbatim and stop until answered.
- 3: not dispatchable (`wait`, `blocked`, `pace_ahead`, `paused`, not allowed); JSON still on stdout.

## CLI fallback

Run `node <skill dir>/scripts/budget.mjs <command>` without the server.

| Command | Tool equivalent |
| :--- | :--- |
| `session start [words...] [--provider id] [--model id]` | `session` op `start` |
| `session set --session <id> [--mode m] [--preset name]` | `session` op `set` |
| `session resume --session <id>` | `command` with `!resume` |
| `session end --session <id>` | `session` op `end` |
| `report [--session id]` | `session` op `report`; defaults to newest active session, else newest run |
| `acquire <ROLE> --session <id> [--alias a] [--not-model m]... [--task id] [--ttl min] [--allow-fallback] [--pace fallback\|force]` | `acquire` |
| `release <lease_id> --outcome done\|failed\|cancelled\|rate_limit\|quota [--until ISO] [--reason t] [--thread id]` | `release` |
| `check <alias> <ROLE> (--session id \| --preset name)` | None; diagnostic only, never before dispatch |
| `status [--session id] [--text]` | `status` |
| `set <target> <ok\|save\|reserve\|off\|force> [--here --session id] [--for d \| --until reset\|cleared\|ISO] [--reason t]` | `command` with `!budget`; global force needs `--for` or `--until reset` |
| `clear <target> [--session id] [--here]` | `command` with `!budget ... clear` |
| `trip <pool\|pool:model> --kind quota\|rate_limit [--until ISO] [--reason t]` | `budget` op `trip` |
| `untrip <pool\|pool:model> [--session id]` | `command` with `!budget ... untrip` |
| `approve <pool> --session id [--until ISO]` | `budget` op `approve` |
| `cmd --session <id> [--text] "<text>"` | `command`; `--text` for `!status`/`!status all` |

### `acquire`

ROLE accepts `RECON` or `[RECON]`, any case. Base refuses acquire: dispatch host-native. `not_models` / `--not-model` matches the writer's acquire `model` by equality or family alias against pinned ID. TTL defaults: `ttl_light_min` 30, `ttl_core_min` 90, `ttl_heavy_min` 120; `ttl_min` / `--ttl` overrides. Ledgered dispatches use packet `max_active_minutes`.

Acquire walks the ROLE route or `alias`; the first allowed free alias returns `status:"ok"` with `lease_id`, alias, model, level and expiry. `fallback` and passed-over `skipped` blockers appear only when non-default; MCP ok also omits `waited_s` and `next`. Ledgered dispatches pass `task` = packet id.

- Full pool/overflow: `status:"wait"` with `retry_at`, `holders`, `skipped`; no pause. Dispatch ready work, else report `retry_at` and end the turn.
- No alias allowed: `status:"blocked"` with `role`, `blocked`, `skipped` (exclusions/full pools), `resume_at` (earliest blocker `resets_at`), `options`, and pause. All excluded adds `reason:"every alias excluded by --not-model"` without pause.
- Paused: re-check role; acquire if allowed, else return `status:"paused"` with `paused.options`, without claiming. Pause covers all roles.
- Pace-only refusal: `status:"pace_ahead"` with `role`, `alias`, `pool`, `reason`, `level_until`, `options`, `pace`, `waited_s:0`; pause and handle as blocked. Fallback/wait/force returns its outcome with `pace` (`action`, `action_source`, optional `substituted_by`); relay `next`. Pace wait is immediate.

Blocked and pace-ahead options include `!resume` (continue without ROLE); trips add `!budget <key> untrip`.

| Option | Agent action |
| :--- | :--- |
| `wait until <resume_at>` or pace `level_until` | Stay paused, end the turn, then re-run acquire. |
| `!budget ... clear/untrip/<level> here`, `!preset <name>` | Forward through `command`; re-run acquire, never resume. |
| `approve <pool>` | `budget` op `approve`; re-run acquire. |
| `acquire --allow-fallback` | With consent, re-run `allow_fallback: true`. |
| `fallback to <alias>` | Re-run `pace: "fallback"`; tiers select the alias. |
| `!resume` | Forward through `command`; continue without ROLE, never retry. |

Blocked fallback uses the last eligible route alias; a full pool returns `wait`, never fallback.

### `release` and `report`

Pass the host-returned child `thread` to release; never type token counts. The harness reads usage from lease acquisition. History stores `thread`, `usage` and `usage_source`; missing data leaves usage null without failing release.

### `command` grammar

`scripts/core/commands.mjs` is canonical for grammar, flag order and ASKs; relay its JSON and `next`.

## Override durations and targets

Durations: `--for <n>m|h|d`, future `--until <ISO>`, `--until reset` (latest target reset), or `--until cleared` (never). `--for` must be future. Omitted duration uses a known reset, else ASKs with three forms. Session overrides show `duration`.

Targets: registry pool id (session targets must belong to its preset), session alias = model key, or literal `pool:model`. Unknown targets error before level validation. Partial targets ASK with session pools, aliases and model keys, else registry candidates.

Global `set` replacement requires equal-or-stricter level and equal-or-later expiry (never = no expiry), else clear first. `ok` needs `here`; `here` replaces freely. Session `force` lifts pace there; global `force` lifts it everywhere, requires `for` or `until reset`, never `until cleared`, and cannot replace stricter overrides. Stricter sets replace force. Hard off and trips still bind.

## Without Node

Resolve named, detected, `default.md`, then base. Hand-write packets and hold `!budget` intent. Disclose no ledger, leases, enforcement, persisted overrides or enforced deadlines.
