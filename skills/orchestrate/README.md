# orchestrate

Multi-agent orchestration with an unconfigured base, optional pool-level budget enforcement, machine-wide concurrency leases, usage-pace throttling, and deterministic packet supervision.

## What it does

- **Routes roles by preset and mode.** The base supplies workflow and settings with host-native advisory dispatch. Optional user-local files under `presets/` and `pools.md` map orchestration roles (`RECON`, `RUNNER`, `UNIT`, `FEATURE`, `REVIEW`, `ARCH`, `JUDGE`, optional `ADVISE` and `ESCALATE`) to ordered model aliases.
- **Enforces configured pool budgets and caps.** With pools, tracks machine-wide leases, reads provider usage via `adapters/`, resolves pool or model-key levels, and applies an explicit action when projected pace turns a pool off.
- **Supervises packets and ledgers.** Validates delegation packets, enforces file write ownership and reviewer independence, and tracks attempt timeouts via `scripts/supervise.mjs`; base ledgers need no pools.
- **Reports per-run metrics.** Harness adapters read orchestrator and child thread usage at release and report time; session closeout appends a run history row.

## Invoking

```text
/orchestrate [preset] [mode] [task]
```

Leading words naming an existing preset or mode (`fast`, `balanced`, `cheap`, default `balanced`) configure the session in either order; every later word becomes the task. Without a named preset, resolution tries provider/model rules in `<skill dir>/presets/detect.json`, then user-local `<skill dir>/presets/default.md`, then the built-in base. Detection therefore wins when both a mapping and default file exist.

```text
/orchestrate
/orchestrate cheap fix the flaky parser tests
/orchestrate default fast refactor auth middleware
```

## Base, presets and resume

With no preset files or registry, start returns `orchestrate: preset base (base), mode balanced (default)` plus an advisory warning. Follow the result's `harness.note` and dispatch host-native without acquire/release. Base has no route aliases, pool caps, usage readings, pace actions or budget enforcement; sessions and ledgers still work. A settings-only preset omits `POOLS`, `MODELS` and `ROUTES` and retains base advisory dispatch. A preset with routing tables layers them on the base workflow; presets never stack.

Sessions and ledgers store a resolved base/preset/registry snapshot and `preset_hash`. Attaching when the hash changed asks whether to keep the original snapshot or start a new run; legacy sessions without a hash ask once. `session set --preset` and `!preset` explicitly resolve and store a new snapshot.

Without Node, resolve the same order by reading files and hand-write packets. Disclose unavailable ledgers, leases, budget enforcement and enforced time limits.

## Install the MCP server

Run `node scripts/install.mjs [--harness <id>] [--json]` to print registration instructions; it writes nothing. Harness folders under `adapters/harness/<id>/` supply registration through optional `register.mjs`; without one, the installer prints a generic stdio entry. The JSON form prints `{harness, entry, commands, permission}`. An explicit `--harness` keeps the legacy session-adapter pin; otherwise registration uses the adapter's detection hook, then generic.

The installer forwards only allowlisted non-secret `ORCHESTRATE_*` configuration: state, history, preset, registry, usage-cache, wait and heartbeat paths or settings. It refuses variable names containing `TOKEN`, `SECRET`, `PASSWORD` or `KEY`. Never put secrets in `ORCHESTRATE_*` variables. Run the printed registration yourself at cutover and follow the adapter's reconnect instructions.

## Tools

Registering the server as `orchestrate` exposes deferred tools named `mcp__orchestrate__<tool>`. Only the orchestrator uses them; delegated children never do. Each wraps the existing CLI and returns its result as one text block.

| Tool | Arguments | Wrapped CLI command |
| :--- | :--- | :--- |
| `session` | `op`; start: `words`, `provider`, `model`; attach/report: optional or required `id`; set: `mode`, `preset` | `budget.mjs session start\|set\|end` or `report`; start returns `harness.note` |
| `acquire` | `role`, optional `alias`, `not_models`, `task`, `ttl_min`, `allow_fallback`, `pace`, `wait_s` | `budget.mjs acquire --session <bound>` |
| `release` | `lease_id`, `outcome`, optional `until`, `reason`, `thread` | `budget.mjs release` |
| `command` | `text` | `budget.mjs cmd --session <bound>` |
| `status` | Optional `scope` = `session\|all`, `format` = `text\|json` | `budget.mjs status [--session <bound>] [--text]` |
| `budget` | `op`, `pool`; trip: `kind`, optional `until`, `reason`; approve: optional `until` | `budget.mjs trip` or `approve --session <bound>` |
| `ledger` | `op`; validate: `packet`; init/add: `ledger`, `packets`; record: `ledger`, `event`; check/status: `ledger`, optional `now` | `supervise.mjs validate\|init\|add\|record\|check\|status`; all paths absolute |

`acquire` waits server-side for a cap slot up to the harness budget; pass `wait_s: 0` when other ready work exists. Distant retries return immediately. Ok omits default `fallback`, `skipped`, `waited_s` and `next`. Tool exits 0, 2 and 3 return `isError: false`; exit 1 and gate or argument refusals return true.

## Liveness and versions

`status` marks sessions `live`, `orphaned`, or `unmanaged`. Live means a recent server heartbeat. Orphaned means the heartbeat went stale without a clean stop; its leases gain an `orphaned` marker but stay allocated because delegated agents may outlive the orchestrator. Unmanaged means no active server, including CLI sessions and cleanly ended connections.

The server hashes its loaded scripts and adapters at startup. After a covered skill file changes, `session` start/attach and `acquire` refuse; `release`, `status`, `command`, `budget`, and `ledger` still run with a warning. Run `/mcp` to reconnect, then call `session` with `op: "attach"` and the existing `id`.

## Inline `!` commands

Type these in chat during an orchestrated session. The agent forwards them verbatim through the `command` tool, or `budget.mjs cmd --session <id>` without the server. Budget, pace, trip and approval commands require configured pools.

| Command | Effect | Example |
| :--- | :--- | :--- |
| `!budget <target> <level> [here] [duration]` | Sets a global or session-only (`here`) override. `ok` needs `here`; global `force` needs `for` or `until reset`, never `until cleared` | `!budget main force for 2h` |
| `!budget <target> clear [here]` | Clears a global or session-only override | `!budget model-a clear here` |
| `!budget <pool\|pool:model> untrip` | Clears an active quota or rate-limit trip | `!budget main:model-a untrip` |
| `!mode <fast\|balanced\|cheap>` | Switches the session planning mode (`cheap` caps leases at `cheap_share`, default 2, per pool per session) | `!mode cheap` |
| `!preset <name>` | Switches the session preset and lifts any active pause | `!preset default` |
| `!pace <ask\|fallback\|wait\|force\|default>` | Sets this session's pace-ahead action; `default` restores inheritance | `!pace fallback` |
| `!resume` | Clears a session pause to continue without the blocked or pace-ahead role | `!resume` |
| `!status` | Prints pool, window, override, approval, and session tables for this session | `!status` |
| `!status all` | Prints machine-wide status across all active or recent sessions | `!status all` |

Override `<target>` accepts a registry pool id, a session preset alias (resolved to `<pool>:<model>`), or a literal `<pool>:<model>` key. Durations take `for <n><m|h|d>`, `until reset` (target's latest measured reset), or `until cleared`; `here` and the duration may appear in either order. Inline targets must belong to the session's preset: every inline command runs through `budget.mjs cmd --session <id>`, so a pool or alias outside that preset is an unknown target.

```text
!budget model-a save here until reset
!budget main off until cleared
!budget main ok here for 45m
!budget main force here for 1h
!budget main force for 2h
!pace ask
```

## Reading status

Use `!status` for the current session (filtered to its preset's pools and warnings) or `!status all` for the global machine view. From a terminal, run `node scripts/budget.mjs status [--session <id>] --text` (or omit `--text` for compact JSON).

Global `status --text` displays these sections in output order when they have content:

- **pools**: Pool `cap`, resolved `level`, binding `source`, active `leases`, `trip until`, and `level until` time.
- **windows**: Usage windows with `used`, `projected`, `elapsed`, `gap` (all rounded to one decimal), `pace`, window `level`, `stale` flag, `level until`, and real `resets`.
- **costs**: Declared `COSTS` entries and learned per-model estimates from `history/estimates.json`.
- **overrides**: Active global (`scope: global`) and session (`scope: <session_id>`) overrides with `level`, `duration`, and `expires`. Global view includes `here` overrides from listed sessions.
- **trips**: Active pool or `pool:model` trips with `key`, `kind`, and `until`.
- **approvals**: Active reserve approvals with `scope` (`machine` or `<session_id>`) and `until`.
- **leases**: Live leases holding pool slots, showing `lease`, `task`, `session`, `alias`, `role`, `age`, and `expires`.
- **sessions** and **session levels**: Listed sessions (holding a live lease or updated within 24 hours) with `preset`, `mode`, `paused` (`paused (<role>, <resume_at>)`), `updated`, `server`, and `leases`. The `session × pool` level matrix (`-` where a pool is absent from that session's preset) appears only in the global view (`!status all`).
- **warnings**: Unreadable state, missing usage, retired settings, `<target> forced globally until <time>`, and other non-fatal warnings.

### Level legend

| Level | Meaning |
| :--- | :--- |
| `ok` | All roles allowed (light, core, heavy). |
| `save` | Core (`UNIT`, `FEATURE`, `REVIEW`) and heavy roles allowed; light roles (`RECON`, `RUNNER`) blocked. |
| `reserve` | Heavy roles (`ARCH`, `JUDGE`, `ADVISE`, `ESCALATE`) allowed only with an active approval; other roles blocked. Reserve pools without heavy routes act as `off`. |
| `off` | No roles allowed. |

### Source legend

| Source | Meaning |
| :--- | :--- |
| `preset` | Preset `POOLS` table ceiling. |
| `override` | Global override (only tightens relative to preset). |
| `session` | Session `here` override (replaces preset ceiling, never beating global overrides or trips; `force` also lifts pace-ahead). |
| `trip` | Active `quota` or `rate_limit` trip. |
| `measured` | Current adapter reading (`<= 15` minutes old); measured usage at `off_percent` is hard off. |
| `stale` | Adapter reading older than 15 minutes (still enforced); hard off still binds. |
| `pace` | Projected usage is pace-ahead; the pool is off until its close time or an explicit action. |
| `none` | No limit applies (nothing binds; the default). |

### Pace labels

| Pace | Meaning |
| :--- | :--- |
| `below_floor` | Clocked projected usage is under `pace_floor_percent` (default 10%); no pace limit. |
| `on_pace` | No pace-ahead condition holds; the window imposes no limit. |
| `ahead` | Projected gap exceeds `pace_save_gap` (default 5), projection exceeds 100%, or no-clock projection reaches `save_percent` (default 70%); level `off`, source `pace`. |

A window at `>= off_percent` (default 95%) measured usage is hard `off` with source `measured` or `stale`; no pace action, force or approval lifts it. Unopened windows with a known duration and usage below the floor count as elapsed `0%`; a non-overrun unopened pace-ahead has no timed close.

### Projected usage and costs

Acquire evaluates `projected = max(used, baseline + S) + E + own` per window using declared rows in `pools.md` `COSTS` (`| Key | Window | Points |`), else learned estimates from `history/estimates.json`, else `0`. Live leases with matching `resets_at` snapshots anchor `baseline` and sum into `S`; older leases without matching snapshots add to `E`; `own` is the incoming claim's estimate.

```text
# With a pools.md COSTS row | main | weekly | 27 |
# Unopened weekly main window at 0% used (elapsed 0%):
projected = 0 + 27 = 27%  ->  gap = 27  ->  pace ahead, off
# Non-overrun unopened windows have level_until = null: no timed wait option.
```

Approvals answer preset or override reserve, never pace-only off. A reserve approval lasts until its `until`. If a primary alias hits a full pool and the next route candidate is estimated at `>= pace_save_gap`, acquire stops with `wait` instead of overflowing onto it. When a claim succeeds past refused aliases, `ok` includes those passed-over blockers in `skipped`.

## Pace-ahead actions and model tiers

The first pace-only refusal applies the first configured action: acquire `pace` carrying out a user's choice, session `!pace`, preset POOLS `Ahead`, preset SETTINGS `pace_ahead`, registry `pace_ahead`, then built-in `ask`. POOLS `-` inherits.

| Action | Result |
| :--- | :--- |
| `ask` | Return `pace_ahead`, pause, and offer session force for a computed number of hours, timed wait when `level_until` exists, same-or-better-tier fallback when available, or `!resume` to continue without the role. |
| `fallback` | Claim an allowed alias of equal or better tier; skip further pace-ahead aliases without another action. `pace.substituted_by` names the claim. If none qualifies, return the original ask options. |
| `wait` | Return `wait` immediately with `retry_at` at the earlier of `level_until` and any earlier cap-holder expiry; no pause and no MCP blocking wait. |
| `force` | Claim the refused alias with pace ignored for that claim only; no override is written. Hard off, trips, overrides, caps and the overflow guard still apply. |

Results carrying `pace` include `{pool, alias, action, action_source, substituted_by?}` and a one-line `next` to report. Choose an ask fallback with acquire `pace: "fallback"`, or pass its session-force command through `command` and re-run acquire. `!pace default` clears the session choice. Global `!budget <target> force for 2h` lifts pace for every session until expiry; `clear` removes it. Hard off and trips still bind.

Preset MODELS tables declare optional `Tier` 1 (strongest) through 3 (cheapest); missing means 3. Pace fallback never moves to a higher tier number. Each preset assigns its own tiers.

## CLI fallback

Without MCP registration, the skill uses these CLIs for the same session, budget, lease, command, and ledger operations. `references/budget.md` maps each agent operation to its CLI equivalent; `references/supervision.md` covers ledger commands. Run `node scripts/install.mjs` for the install pointer.

## CLI reference

All examples run `node scripts/...` from the skill directory and require Node 22+; scripts have zero external dependencies.

### `budget.mjs`

`node scripts/budget.mjs <command> [args]` (all commands also accept `--now <ISO>` to pin the clock in tests).

| Command | Purpose | Inline |
| :--- | :--- | :--- |
| `session start [words...] [--provider <id>] [--model <id>]` | Start a session and return id, header, routes and preset pools; named, detected, default, then base resolution; an unknown configured preset ASKs | `/orchestrate [preset] [mode]` |
| `session set --session <id> [--mode <m>] [--preset <p>]` | Update mode or preset (`--preset` alone clears any pause) | `!mode`, `!preset` |
| `session resume --session <id>` | Clear an active session pause; chosen blocked options already lift it | `!resume` |
| `session end --session <id>` | Close out ledgers, release terminal-task leases, return unfinished `invariant`, and append a run history row | `-` |
| `report [--session <id>] [--text]` | Report active or ended run metrics; defaults to newest active session, else newest run | `session` op `report` |
| `acquire <ROLE> --session <id> [--alias <a>] [--not-model <m>]... [--task <id>] [--ttl <min>] [--allow-fallback] [--pace <fallback\|force>]` | Claim the first allowed route alias with a free slot; `pace` carries out an ask choice | `-` |
| `release <lease_id> --outcome <done\|failed\|cancelled\|rate_limit\|quota> [--until <ISO>] [--reason <text>] [--thread <id>]` | Release a lease, write any `quota` or `rate_limit` trip, and append adapter-read child usage to history. Unknown/mismatched leases return `released:false`, `reason:"not found"` and never trip; busy slots return `reason:"busy"`; both warn and exit 0. For a real provider refusal without a lease, use `trip` | `-` |
| `check <alias> <ROLE> (--session <id> \| --preset <name>)` | Inspect `{allowed, approved, fallback_eligible, alias, model, pool, level, source, reason, resets_at, warnings}` without claiming a slot; exit 3 when disallowed. Never use before dispatch; acquire decides | `-` |
| `status [--session <id>] [--text]` | Show pools, windows, trips, overrides, approvals, leases, and sessions | `!status`, `!status all` |
| `set <target> <ok\|save\|reserve\|off\|force> [--here --session <id>] [--for <n><m\|h\|d> \| --until <reset\|cleared\|ISO>] [--reason <text>]` | Write an override. Global force lifts pace for every session and requires `--for` or `--until reset`; `--here` lifts pause. Ordinary global replacement requires equal-or-stricter level and equal-or-later expiry | `!budget <target> <level> ...` |
| `clear <target> [--here --session <id>]` | Remove a global or session-only override; returns `{cleared, existed}` | `!budget <target> clear ...` |
| `trip <pool\|pool:model> --kind <quota\|rate_limit> [--until <ISO>] [--reason <text>]` | Record an active trip and return its `key` (`rate_limit` backs off exponentially and uses pool windows only); only release quota selects a model key from the binding window | `-` |
| `untrip <pool\|pool:model> [--session <id>]` | Clear an active trip; returns `{untripped, existed}` | `!budget <key> untrip` |
| `approve <pool> --session <id> [--until <ISO>]` | Approve preset or override reserve until its level close or 24h fallback; pace-only off never qualifies. Scope is session-only when no non-session input binds reserve or stricter | `-` |
| `migrate [--from <dir>] [--dry-run]` | Copy active v1 overrides, trips, and approvals into v2 state | `-` |
| `cmd --session <id> [--text] "<text>"` | Parse and run a user `!` command verbatim; output adds `command` except for `!mode` and `!preset` | Any `!` command |

Session results: start returns `{session, header, args, preset, preset_source, mode, mode_source, aliases, routes, pools, warnings}` filtered to the session preset, plus `settings`; MCP also returns `harness`. Base has empty aliases, routes and pools. `header` is `orchestrate: preset <p> (<source>), mode <m> (<source>), session <id>`. Set returns only `{session, header, preset, mode}` plus `settings` for a preset change.

### `sample.mjs`

`node scripts/sample.mjs [--now <ISO>] [--dry-run]` reads every registry usage source and the state lease slot files, appends window and reset records when a source's `checked_at` advances, and learns clean usage deltas into `history/estimates.json`. It never writes, renames, or deletes state files. `--dry-run` prints each record it would write before the summary and writes nothing. See [references/maintain.md](references/maintain.md#usage-history) for record shapes, learner rules, retention, and five-minute scheduling.

### `supervise.mjs`

`node scripts/supervise.mjs <command> [args]`

| Command | Purpose | Inline |
| :--- | :--- | :--- |
| `validate <packet.json>` | Validate a delegation packet against `schemas/delegation.schema.json` | `-` |
| `init <ledger.json> [--preset <name>] [--session <id>] <packet.json...>` | Create a supervision ledger from validated packets | `-` |
| `add <ledger.json> [--preset <name>] [--session <id>] <packet.json...>` | Append validated tasks to an existing ledger | `-` |
| `record <ledger.json> <event.json \| inline JSON>` | Apply `start`, `activity`, `checkpoint`, `block`, `resume`, `succeed`, `fail`, `cancel`, `confirm_stop`, `reject`, `extend`, or `decision` | `-` |
| `check <ledger.json> [--now <ISO>]` | Emit supervision actions: `stop_task`, `request_checkpoint`, `budget_exceeded`, `request_activity` | `-` |
| `status <ledger.json> [--now <ISO>]` | Summarize task states, write locks, and stalled/timed-out tasks | `-` |

### `resolve.mjs`

| Command | Purpose | Inline |
| :--- | :--- | :--- |
| `node scripts/resolve.mjs [preset] [mode] [--provider <id>] [--model <id>]` | Validate arguments, preset tables, registry pools, and adapter bindings | `/orchestrate [preset] [mode]` |

## Exit codes

| Code | Meaning | Output |
| :--- | :--- | :--- |
| `0` | Success (or `release` on a missing/busy slot with a warning) | Compact JSON on stdout (or plain tables with `--text`) |
| `1` | Error (bad arguments, invalid state schema, missing preset) | `ERROR: <message>` on stderr |
| `2` | `ASK` (ambiguous preset/mode, partial target, missing duration) | `{"ask": "...", "candidates": [...]}` on stdout; relay verbatim |
| `3` | Not dispatchable (`budget.mjs`: `wait`, `blocked`, `pace_ahead`, `paused`, or `check` disallowed) | Compact JSON payload on stdout |

## Files and state locations

| Path / Variable | Purpose |
| :--- | :--- |
| `presets/` | Optional user-local presets and `detect.json`; named, detected, `default.md`, then base resolution. |
| `pools.md` | Optional user-local global `POOLS` (caps and usage bindings), `MODEL WINDOWS`, `COSTS` and `SETTINGS`; absent means an empty base registry. |
| `<skill dir>/references/models.md` | Optional user-local model observations, read only when present and needed. |
| `ORCHESTRATE_PRESETS_DIR` | Environment override for `presets/`; an explicitly configured missing directory is an error naming this variable. |
| `ORCHESTRATE_REGISTRY` | Environment override for `pools.md`; an explicitly configured missing file is an error naming this variable. |
| `~/.orchestrate-state/v2` | Machine-wide v2 state (`overrides/`, `trips/`, `approvals/`, `leases/<pool>/`, `sessions/`, `heartbeats/`). |
| `ORCHESTRATE_STATE_DIR` | Environment override for the v2 state directory. |
| `~/.orchestrate-state/history` | Default location (with the default state dir): monthly `samples-YYYY-MM.jsonl`, `leases-YYYY-MM.jsonl` and `runs-YYYY-MM.jsonl` streams plus `sampler-state.json` and `estimates.json`; kept outside the v2 state dir. |
| `ORCHESTRATE_HISTORY_DIR` | Environment override for the usage history directory; otherwise `history` beside the state dir. |
| `ORCHESTRATE_T3_CACHE_DIR` | Environment override for T3 usage cache files read by `adapters/t3.mjs` (default `~/.t3/caches`). |
| `ORCHESTRATE_T3_STATE_DB` | Environment override for the read-only T3 thread-usage database (default `~/.t3/userdata/statev2.sqlite`). |

## Settings

Thresholds, lease TTLs, the cheap-session share, the MCP wait budget, trivial-task rules and `pace_ahead` have built-in defaults. Optional `pools.md` settings override them; presets may override preset-scoped keys. Retired `reserve_percent` and `pace_reserve_gap` rows load with warnings and have no effect. Keys, rules and precedence: [references/maintain.md](references/maintain.md).

## Adding a preset or adapter

Start from `assets/preset.example.md`, `assets/pools.example.md` and `assets/detect.example.json`. Add usage readers as `adapters/<name>.mjs` exporting `readUsage(source, { now, signal })` and optionally `readThreadUsage(threadId, { since, until })`; add harnesses as `adapters/harness/<id>/` folders with a `usage` reader declaration. Run `node scripts/resolve.mjs` to validate routing. See [references/maintain.md](references/maintain.md) for both adapter contracts and all configuration grammar.

User-local `presets/`, `pools.md` and `<skill dir>/references/models.md` are not shipped. A mirror sync from this repo to an installed skill can delete them: back them up first or use `ORCHESTRATE_PRESETS_DIR` and `ORCHESTRATE_REGISTRY` outside the skill. Keep model notes outside mirrored references as well.

## Migrating from v1 and rolling back

Run `migrate` to copy active v1 state into v2 without editing or deleting `~/.orchestrate-state`:

```bash
node scripts/budget.mjs migrate --dry-run
node scripts/budget.mjs migrate
```

- `--from <dir>` overrides the v1 source root (default `~/.orchestrate-state`, never the `v2` subdirectory).
- Migration is idempotent: existing v2 overrides skip with `exists`, ambiguous or unknown targets report under `skipped`, and source v1 files stay untouched.

To roll back to v1, switch the installed skill back to the v1 copy; because `migrate` leaves `~/.orchestrate-state` intact, v1 continues using its original state files (and you may optionally remove `~/.orchestrate-state/v2`).
