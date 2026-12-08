# Maintaining presets and adapters

Read when editing presets, the pool registry, a Usage column, or adding an adapter. User-local `<skill dir>/references/models.md` may contain private model observations; read it only when present and needed, and never ship it.

The base needs no files: absent conventional `presets/` and `pools.md` paths mean no configured routing or pools, with built-in settings. `ORCHESTRATE_PRESETS_DIR` overrides `presets/` and `ORCHESTRATE_REGISTRY` overrides `pools.md`; an explicitly configured missing path is an error naming its variable. Resolution is named preset, provider/model detection, `default.md`, then base. Presets layer on the base workflow and never include another preset.

## Registry: `pools.md`

Pool ids are global, defined once here. Caps are machine-wide.

```
# pools
Placeholder registry: replace every example value with local configuration.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | 3 | example:provider/short_window,long_window? | Placeholder pool and usage binding. |

MODEL WINDOWS
| Pool | Model | Usage |
| :--- | :--- | :--- |
| main | model-a | example:provider/model_window |

COSTS
| Key | Window | Points |
| :--- | :--- | :--- |
| main:model-a | model_window | 5 |
```

- Usage: `-` or `<adapter>:<source>/<window>[,<window>...]`; adapter matches `^[a-z0-9-]+$`; source and window ids have no `/`, `,`, whitespace. A trailing `?` on a window id marks it optional: absent from the reading means idle (no warning). Without `?` an absent window is unknown and adds a warning.
- Cap: positive integer, machine-wide.
- MODEL WINDOWS: optional section; Pool must exist in POOLS; Model matched case-insensitively to MODELS `Model`; the windows apply only to aliases of that pool with that model.
- COSTS: optional registry-only section (`| Key | Window | Points |`, strictly three columns); Key is `<pool>` or `<pool>:<model>` for an existing pool, Window must belong to that key's bound usage windows (POOLS or MODEL WINDOWS), Points is a positive number `< 100`, and `(Key, Window)` cannot duplicate. `COSTS` in a preset file is an error.
- Every adapter named must exist as `adapters/<adapter>.mjs` (checked by file existence, never imported by resolve).
- The registry lives at the skill root, outside `presets/`; `detect.json` is not a preset either. Start from `assets/pools.example.md`; its `example` adapter token is a placeholder for an installed usage reader.

## Presets: `presets/<name>.md`

Base workflow and built-in settings always apply. A routing preset declares `POOLS`, `MODELS` and `ROUTES`; a settings-only preset declares only `SETTINGS` and retains base host-native advisory dispatch without pools or leases. A declared `ROUTES` table must cover every required role. No preset includes or stacks another.

POOLS becomes `| Pool | Level | Ahead | Notes |`: Level is this preset's ceiling. `Ahead` is optional: `ask`, `fallback`, `wait`, `force`, or `-` to inherit. Every POOLS pool must exist in the registry. MODELS gains optional `Tier`, an integer 1 (strongest) to 3 (cheapest); missing means 3. ROUTES is unchanged. Every MODELS pool must be in the preset's POOLS; every ROUTES alias in MODELS; ADVISE and ESCALATE routes optional.

### Model cell

The MODELS `Model` cell is resolved at session start against the models the provider's adapter reports (`discover`, below).

| Cell | Meaning |
| :--- | :--- |
| `claude-opus-5-5` | Pin: an id or alias the provider offers; kept even when a newer family member exists (note `newer <id> available`). A pin not offered falls back to the newest in its family with a warning. |
| `opus`, `opus@latest` | Newest offered version of family `opus` for this row's provider. |
| `opus@>=5.5` | Newest member with version >= 5.5. |
| `opus@5.5` | Exactly version 5.5. |

Family and version come from `parseModelId` (`scripts/core/discovery.mjs`): vendor prefix and namespace dropped, `claude-opus-5-5` is family `opus` version 5.5, an 8-digit token is a snapshot (tie-break only). The family before `@` has no digits; the part after is `latest`, `>=<version>` or `<version>`; a malformed cell fails preset load. A family with no match leaves the alias `off` (reason `model not discovered`) so routes fall through. Unknown option keys or values are dropped with a warning where the adapter lists option descriptors. A provider no adapter answers keeps its literal cell. The snapshot stores resolved ids; the preset hash covers the unresolved cells, so a new model release neither changes a running session nor triggers a resume ASK. A registry MODEL WINDOWS or COSTS row keyed by family or the cell (`fable`) still binds to the resolved id.

Pace fallback accepts only an equal or lower tier number. Tier belongs to the MODELS row, not its route position.

Edit user-local `presets/*.md` directly; start from `assets/preset.example.md` and rerun the validator:

```
node <skill dir>/scripts/resolve.mjs [words] --provider <id> --model <id>
```

It prints the header line, `ARGS: n`, then the preset tables followed by the registry rows the preset uses. Zero configuration prints the base header and empty registry. Exit 0 ok, 2 ASK, 1 error with a precise message. Prefer family aliases; pin an ID only for a reason (price, discount window, behaviour), recorded in `Why pinned`. Personal presets and registry files stay user-local and are not shared.

Detection rules live in `<skill dir>/presets/detect.json`; start from `assets/detect.example.json`. The file is an array evaluated in order. Each rule has optional exact `provider`, optional case-sensitive `modelPrefix`, and required `preset`; omitted conditions match anything. A missing, empty or no-match file falls through to `default.md`, then base. A matched missing preset remains an ASK.

## Settings

Optional `SETTINGS` section in `pools.md`: `| Setting | Value | Notes |`, a separator, then rows starting and ending with `|`. Missing headers or separators, non-table lines and repeated headings are errors naming the file and line. A missing row or section means the built-in default; `-` also means the default (or the registry value, in a preset). Built-in defaults are canonical in `resolve.mjs`; no shipped registry duplicates them.

Machine-wide keys (registry only; a preset row with one is an error, since every session must reach the same level):

| Key | Default | Rule |
| :--- | :--- | :--- |
| `off_percent` | 95 | number, `save_percent < off_percent <= 100` |
| `save_percent` | 70 | number `> 0`; no-clock pace-ahead threshold |
| `pace_floor_percent` | 10 | number, `0 <= x < off_percent` |
| `pace_save_gap` | 5 | number, `0 <= x < 100` |
| `stale_minutes` | 15 | positive safe integer |

Preset-scoped keys (registry default; a preset file may carry its own `SETTINGS` section to override; the session's preset decides):

| Key | Default | Rule |
| :--- | :--- | :--- |
| `ttl_light_min` | 30 | positive safe integer in `--ttl` range; RECON, RUNNER lease TTL |
| `ttl_core_min` | 90 | positive safe integer in `--ttl` range; UNIT, FEATURE, REVIEW |
| `ttl_heavy_min` | 120 | positive safe integer in `--ttl` range; ARCH, JUDGE, ADVISE, ESCALATE |
| `cheap_share` | 2 | positive safe integer; leases per pool per cheap session |
| `wait_budget_s` | adapter default (30) | non-negative number; MCP blocking acquire budget |
| `trivial_max_files` | 1 | non-negative safe integer; a writer is trivial at this many files or fewer against a fixed contract; 0 disables the trivial path |
| `trivial_path` | `UNIT` | `UNIT`, `RECON,UNIT`, `UNIT,RUNNER` or `RECON,UNIT,RUNNER`; roles a trivial task runs |
| `trivial_ledger` | `keep` | `keep` or `skip`; whether a trivial writer gets a ledger entry (read-only dispatches stay unledgered either way) |
| `pace_ahead` | `ask` | `ask`, `fallback`, `wait` or `force`; action when pace turns a pool off |

- Validation: unknown or duplicate keys, unsafe integers, out-of-range TTLs, other bad values and broken cross-rules are errors naming the file, row and rule, from `resolve.mjs` and every command that loads the registry or preset. Retired `reserve_percent` and `pace_reserve_gap` rows load with one warning per key; their values are ignored and excluded from validation and settings results.
- `wait_budget_s` precedence: `ORCHESTRATE_WAIT_MS` (tests) over this setting over the harness adapter `waitBudgetMs`; always capped at `toolTimeoutMs - 5000`.
- `session start`, `session set --preset` and MCP `session` op `attach` return `settings` (the session preset's values, every key). `status` returns `settings` with only values that differ from the defaults, machine-wide and per listed session's preset; text prints one `settings: key=value ...` line.
- Tune from evidence: the Phase 4 history report (waits, TTL use, trivial-task outcomes) is where tuning data comes from. Change one key, compare, keep or revert. The sampler reads `stale_minutes` for estimate learning and ignores other settings.

`evals/triggers.md` is the trigger eval set; check it whenever the `description` in SKILL.md changes.

## Adapter contract

`budget.mjs` collects the distinct (adapter, source) pairs of the registry pools in force, imports each adapter once per command and calls `readUsage` once per pair.

- `adapters/<name>.mjs` exports `async function readUsage(source, { now, signal })` returning `{ checked_at: ISO, windows: [{ id, used_percent, resets_at?, window_minutes? }] }`, or `null` when the source is absent. `window_minutes` is the window's length in minutes and enables the pace clock (Window level, below); `adapters/t3.mjs` maps `windowDurationMins` to it.
- The adapter owns its settings and defaults (env vars); the core passes no credentials or paths. It must not block synchronously.
- Harness usage readers additionally export `readThreadUsage(threadId, {since, until})`. The T3 reader opens `$ORCHESTRATE_T3_STATE_DB`, else `~/.t3/userdata/statev2.sqlite`, read-only and returns per-turn tokens, tool calls and incomplete count, or null when unavailable.
- `signal` is an `AbortSignal` the core aborts at the timeout (3000 ms, `ADAPTER_TIMEOUT_MS`); an adapter may ignore it or use it to cancel work.
- A missing adapter file, a throw, a timeout, `null` or an invalid shape makes that source unknown and adds a warning naming adapter and source. After writing output the CLIs exit explicitly, so a timed-out adapter's pending handles cannot hold the process.

### Discovery

An adapter may also export `async function discover(provider, { signal })` returning `null` (nothing to say about this provider) or `{ source, checked_at, kind: "catalogue" | "aliases", models: [{ id, aliases: [], options: { <id>: [values] | "boolean" } }], reason? }`. `catalogue` lists every offered id; `aliases` lists family names only (the harness picks the version, so constraints cannot be checked and warn). An empty `models` with a `reason` means the provider is known but unusable. Adapters are asked in order `t3`, `claude-code`; the first non-null answer wins, once per provider per session start, with the same 3000 ms timeout and warning handling as `readUsage`. Return no account fields.

- `adapters/t3.mjs` reads `<ORCHESTRATE_T3_CACHE_DIR or ~/.t3/caches>/<provider>.json`; usable means `enabled`, `status` ready and `auth.status` authenticated. It reads only the instance, status, checkedAt and model slug, alias and option-descriptor fields.
- `adapters/claude-code.mjs` answers `claude`, `anthropic` and `claudeAgent` with `opus`, `sonnet`, `haiku`, `fable`; `ANTHROPIC_DEFAULT_<FAMILY>_MODEL` replaces that alias with the concrete id.

### Add an adapter

1. Create `adapters/<name>.mjs` exporting `readUsage` as above. Read adapter-specific configuration or a host secret store; never read secrets from `ORCHESTRATE_*` variables. The installer forwards only allowlisted `ORCHESTRATE_*` keys and refuses names containing `TOKEN`, `SECRET`, `PASSWORD` or `KEY`.
2. Bind a pool in the registry: `| my-pool | 2 | <name>:<source>/<window> | ... |`.
3. Add `adapters/<name>.test.mjs`; `node --test` picks it up. No core edit.

## Harness adapters

Each harness is a folder `adapters/harness/<id>/` containing `adapter.json` and `note.md`, plus optional `register.mjs`. The seven-field contract is:

- `identify`: `clientNames`, environment `env` rules and model-visible `tools`; generic has empty identifiers. `identify.tools` is model-facing: before dispatching a path, the model confirms its listed tools exist. Validation does not select or expose tools.
- `dispatch`: a selection rule and paths describing tool, model, options, isolation, stop, continuation and timeout translation.
- `report`: supervision `profile` (`activity` or `completion-only`) and `wakeup` semantics.
- `modelIdentity`: the metadata source for provider, model and options; never self-identification.
- `session`: transport `keyEnv`, `toolTimeoutMs` and `waitBudgetMs`.
- `usage`: `reader` names `adapters/<reader>.mjs` for per-thread metrics, or is null with `reason` explaining why the host exposes none.
- `registration`: optional `register.mjs` exports `registration()` and `instructions()`, plus optional `detect(env)` for installer selection. Other folders use the generic stdio registration.

`adapter.json` also carries `id` and a unique numeric `priority`; `id` equals the folder. Environment rules contain `name` and exactly one of `equals` or `present:true`. `note.md` is the model-facing dispatch note returned by session start and stays under the docs-test word cap.

Server detection is per block: session adapter = explicit `--harness`, then MCP `clientInfo.name` against `clientNames`, then generic; an unknown explicit id warns and uses generic. Dispatch surface = the highest-priority adapter with a matching environment rule, else the session adapter. Start returns `harness: {id, profile, note}`; attach returns full detection and dispatch details. The session file persists the session adapter id and `host_thread` from its `keyEnv`. The model confirms note-selected tools are available and follows generic semantics for unavailable paths.

Add a harness by adding its folder, adapter data, note, optional registration module and tests. The server and installer enumerate folders; usage readers and budget routing need no edits. `adapters/<name>.mjs` remains the separate usage-source contract bound by the registry Usage column.

## MCP server process model

One stdio server process serves one agent session and holds one bound orchestrate session. `session` start binds; other tools are gated until then. A new process with the active session adapter's stable key rebinds the most recently updated matching session and reports a warning. Children with distinct keys stay gated. Any shared-server child limitation belongs in the active adapter note.

Mutating calls use an in-process FIFO; `status` can overlap. Blocking acquire sleeps outside that queue. Attaching or rebinding over a live heartbeat takes over with a fresh bind time and warns; the old server unbinds and refuses later gated calls until it attaches back. Stdin end finishes in-flight work, marks only its own heartbeat ended, and exits.

## Heartbeats and liveness

`heartbeats/<encoded session id>/<instance>.json` holds `{schema:1, session, instance, pid, harness, started_at, at, ended}`, one file per server instance; a server writes only its own, atomically and without the session lock. Binding sets a fresh `started_at`; the owner is the unended file with the latest `started_at` (larger instance breaks ties), so a late beat never changes ownership. An unref'd timer beats every `ORCHESTRATE_HEARTBEAT_MS` or 30000 ms; four intervals make a file stale (120 s by default). Unbind writes `ended:true`; `session end` deletes the folder.

Liveness comes from the owner: `live` = recent; `orphaned` = stale; `unmanaged` = no owner (no unended file). Orphaned leases are marked but never freed early. Heartbeats never renew leases or modify sessions. Session-start cleanup preserves idle sessions with a live owner, never deletes an existing session's owner file, and deletes ended files past the stale window, files older than `SESSION_IDLE_DAYS`, folders of deleted sessions and empty folders; newer-schema files stay. It ignores ENOENT and warns on other failures.

## Skill version hash

Version = sha256 over sorted relative paths and contents of `scripts/**/*.mjs`, adapter `*.mjs`, `*.json` and `note.md`, excluding `*.test.mjs` and `scripts/test-support.mjs`; `serverInfo.version` uses the first 12 hex characters. The server stats covered files and rehashes at most once per call only after size/mtime changes. Changed code or adapter data refuses session start/attach and acquire with reconnect/attach instructions; release, status, command, budget and ledger continue with `skill changed on disk; reconnect soon`.

## Budget state

`$ORCHESTRATE_STATE_DIR`, else `~/.orchestrate-state/v2`. Every file is JSON with `"schema": 1`, written to `<file>.<pid>.tmp` then renamed (`renameWithRetry`). A higher `schema` is an error naming the file; missing or malformed files are ignored with a warning naming the file. File names are `encodeURIComponent(key.toLowerCase())` + `.json`. Entries whose `expires_at`/`until` is at or before now are ignored on read, not deleted.

- `overrides/<pool or pool:model>.json`: `{schema, target, level, set_at, expires_at, duration: "for"|"reset"|"cleared"|"until", reason}`
- `trips/<pool or pool:model>.json`: `{schema, level:"off", at, until, kind:"quota"|"rate_limit", strikes, reason}`
- `approvals/<pool>.json`: `{schema, at, until}`
- `leases/<pool>/<slot>.json`: `{schema, lease_id, pool, slot, session, alias, model, options, role, task, usage_at_acquire, acquired_at, expires_at}`
- `sessions/<id>.json`: `{schema, id, preset, mode, resolved, preset_hash, harness?: {id, key?, host_thread}, ledgers?, created_at, updated_at, overrides: {<key>: {level, set_at, expires_at, duration}}, approvals?: {<pool>: {at, until}}, pace_ahead?, paused: null|{at, role, reason, resume_at, blocked?, pace?, options}}`. `resolved` snapshots base/preset/registry routing and settings. Attach asks keep-original or start-new when `preset_hash` changes; legacy sessions without it ask once. `session set --preset` and `!preset` store a fresh snapshot. Session override levels include `ok` and `force`; overrides store and show `duration` like global ones. `pace_ahead` is the session's `!pace` choice; `default` deletes it. Pause `options` and pace detail return with a `paused` result; `approvals` appears with the first session-scoped approval.

A pause whose `resume_at` is set ends at `resume_at`, ignored on read like other expiries; `resume_at: null` stays until lifted.

Session writes: every read-modify-write creates `sessions/<id>.lock` with `wx`, retries `EEXIST`, `EPERM`, `EBUSY` and `EACCES` every 20 ms for up to 5 s, and removes a lock older than 10 s as stale. Failure to lock exits 1 naming the session.

### Session-start cleanup

Before creating a session, `session start` deletes expired overrides, quota trips and approvals; expired rate_limit trips only after both `until` and `at` + 2 h have passed; expired lease files and `.reclaim` tombstones; `*.tmp` files older than 1 h; and session files whose `updated_at` is more than `SESSION_IDLE_DAYS` (3) days old when they hold no live lease. Expired slots use the same reclaim marker and take-aside path as claims, so a reclaimed slot's new live lease survives. Lease and `.reclaim` deletes ignore ENOENT and busy codes; other deletes ignore ENOENT only. Every other failure warns, naming the exact file.

## Usage history

History lives in `$ORCHESTRATE_HISTORY_DIR`, else in `history` beside the state dir (`~/.orchestrate-state/history` next to the default `v2`, so a run with only `ORCHESTRATE_STATE_DIR` set never touches the real history dir), outside state cleanup and migration. Monthly UTC JSON Lines files `leases-YYYY-MM.jsonl`, `samples-YYYY-MM.jsonl` and `runs-YYYY-MM.jsonl` contain one object per line with `v: 1` and ISO `at`. Appends are best-effort: failures warn without changing a budget command's outcome or exit code. Reads skip blank, torn, and interleaved invalid lines. Session start and each sampler run delete only these three stream types when their month is more than `HISTORY_RETENTION_MONTHS` (3) whole months before the current UTC month.

Lease records:

- Acquire ok: `{v, at, event:"acquire", session, preset, mode, role, alias, pool, model, options?, route_index, ttl_min, lease_id, fallback, waited_s, usage_at_acquire, estimate, forced?, pace_action?, action_source?}`. `model` is the model key, `route_index` is the alias's zero-based route position or null outside the route, `usage_at_acquire` is the snapshot array `[{window, used, checked_at, resets_at}]`, `estimate` maps bound window ids to claim estimates, and CLI `waited_s` is 0. `forced:true` appears only for a forced claim; pace fields appear when an action fired.
- Acquire wait: `{v, at, event:"wait", session, role, pools, retry_at, waited_s, pace_action?, action_source?}`. `pools` contains full pools (empty for pace wait). `waited_s` is the blocking MCP cap wait; CLI waits record 0, and immediate pace waits also record 0.
- Pace ask: `{v, at, event:"pace_ahead", session, role, alias, pool, level_until, waited_s:0, pace_action, action_source}`.
- Acquire blocked: `{v, at, event:"blocked", session, role, blockers:[{alias, pool, level, source}], resume_at}`. Paused results write nothing.
- Release: `{v, at, event:"release", lease_id, pool, model, role, task, alias, session, outcome, held_min, thread, usage, usage_source}`. `held_min` has one decimal. The adapter reads `usage` for `thread` from lease acquisition; no thread, reader or data gives null and a reason without failing release. Unknown leases write nothing.
- Run: `{v, at, event:"run", session, preset, mode, harness, host_thread, started_at, ended_at, ledgers, tasks, attempts, invariant}`. Session end appends this after closeout releases; task counts cover every ledger state and attempts sum ledger attempts.

`node <skill dir>/scripts/sample.mjs [--now ISO] [--dry-run]` reads every distinct registry usage source through its adapter with the core timeout and validation. It reads `leases/<pool>/*.json` directly and counts a lease only when `expires_at` is after now. It never calls `listLeases`, `cleanupState`, or the session lock, and never creates, renames, or deletes anything under the state dir. `history/sampler-state.json` atomically tracks each source's last `checked_at`, each window's last usage and reset, and `processed_releases`; a missing or malformed file starts fresh. A source produces records only when `checked_at` advances. After sampling, the learner reads `leases-*.jsonl` and `samples-*.jsonl` and updates `history/estimates.json` (`{v:1, entries: {"<pool>:<model>|<options>": {<window>: {samples, estimate}}}}`, keeping the last 3 clean deltas and using `max`). A release yields a clean delta (`settled_used - acquire_used`) only when it has a `usage_at_acquire` snapshot, a settled window sample sits `>= stale_minutes` and `<= 6` hours after release in the acquire snapshot's window, no `reset` record occurred between acquire and sample, no overlapping lease held the same pool during `[acquired_at, settled_at]`, and the delta is non-negative. Windows match by `sameResetsAt` (`<= 60` s), or when the snapshot has null `resets_at` and the sampled window started at or after `acquired_at - 60 s`. Estimates resolve in order: declared `COSTS` `pool:model`, declared `COSTS` `pool`, learned exact `<pool>:<model>|<options>`, max learned across option variants of `<pool>:<model>`, else `0`. Missing `history/estimates.json` is silent and returns `0`; malformed or unreadable warns once per command naming `estimates.json` and returns `0`.

Sample records:

- Window: `{v, at:checked_at, sampled_at, kind:"window", pool, model, window, used_percent, resets_at, window_minutes, live_leases}`. `model` is null for pool windows. `live_leases` maps each model key to its live lease count on that pool.
- Reset: when `resets_at` advances by more than one minute, the preceding sample produces `{v, at, sampled_at, kind:"reset", pool, model, window, previous_resets_at, last_used_percent, unused_percent}` before the new window record. `unused_percent` is `100 - last_used_percent`.

A run exits 0 with adapter or history warnings on stderr and prints `{sampled, skipped, records, warnings}` as one-line JSON. An unreadable registry exits 1. `--dry-run` prints each would-be record before the summary and performs no history writes, state writes, or retention deletes.

Schedule the sampler every five minutes on Windows (the user registers it, not the orchestrator):

```text
schtasks /Create /SC MINUTE /MO 5 /TN "orchestrate-sampler" /TR "\"<node path>\" \"<skill dir>\\scripts\\sample.mjs\""
schtasks /Delete /TN "orchestrate-sampler" /F
```

Cron equivalent and removal:

```text
*/5 * * * * node <skill dir>/scripts/sample.mjs
```

Run `crontab -e` and delete that line to remove the cron schedule.

## Level resolution

Per alias, for a session; final = strictest of:

1. Ceiling: the session's override for the model key, else its override for the pool, else the session preset's Level for the alias's pool. Source `session` or `preset`. A session override may be any level, `ok` included, and may sit above the preset Level. Session-only `force` acts as an `ok` ceiling.
2. `override`: global overrides for the pool and for the model key.
3. `trip`: active trip on the pool, or on the model key for aliases of that pool with that model.
4. `measured` / `stale`: windows of the pool plus MODEL WINDOWS for the alias's model.

A session override replaces the preset Level; it never replaces inputs 2 to 4. `force here`, global `force`, and a per-claim pace force lift only pace-ahead: hard-off windows, trips and stricter overrides still bind. Forced results report source `session` or `override`, reason `forced in this session|globally; pace ahead ignored`; a per-claim force uses `forced for this claim`. Force does not answer preset or override reserve.

Global `ok` is rejected. Ordinary global replacements must be equal-or-stricter and equal-or-longer; global force requires `for` or `until reset`, never `until cleared`, cannot replace a stricter global override, and yields to a later stricter set. Session overrides replace freely. Source ties prefer any non-pace source over pace, then trip, measured/stale, session, override, preset. `level_until` = the binding input's close time (trip `until`, window pace/reset close, override `expires_at`), else null; blocked `resume_at` uses it. Check results, pool rows and blocked entries call this close `resets_at`; only status windows use `level_until` beside the real adapter `resets_at`. Model key: `<pool>:<model>`, the MODELS Model column lowercased. Mode affects planning only; a cheap session also holds at most `cheap_share` of its own leases per pool.

### Window level

Adapter reading: `{ checked_at, windows: [{ id, used_percent, resets_at?, window_minutes? }] }`.

- Unknown (skipped): `used_percent` not finite; `resets_at` present but invalid (warning) or at/before now.
- Absent window: optional (`?` in the Usage column) means idle, skipped silently; required means unknown plus warning `<adapter>:<source> window <id> absent`.
- Measured `used_percent >= off_percent` (default 95) → hard off, source `measured` or `stale`; no pace action, force or approval lifts it. Projection alone never causes hard off.
- Clock (valid `resets_at` with `window_minutes > 0` and `resets_at > checked_at`, or unopened when `resets_at` is absent, `window_minutes > 0`, and `used_percent < pace_floor_percent`): unopened sets `elapsed = 0`; otherwise pace time = `min(now, checked_at + stale_minutes)` and `elapsed = clamp01((L - (resets_at - pace_time)) / L)` with L = `window_minutes`. Projection: `projected = max(used, baseline + S) + E + own` (where `baseline` is the lowest `usage_at_acquire` snapshot matching `resets_at` among live leases, `S` is their estimate sum, `E` is the estimate sum of live leases without matching snapshots, `own` is the candidate claim's estimate). A null-reset snapshot also matches when the current window started at or after `acquired_at - 60 s`. `gap = projected - elapsed*100`. Pace-ahead means `projected > 100`, or projected is at least `pace_floor_percent` and `gap > pace_save_gap` (default 5). Pace-ahead → off with source `pace`, `pace_ahead:true`, and a reason naming window, gap and projection; otherwise the window imposes no limit. `level_until` is when gap returns to `pace_save_gap`, capped at the real reset. An unopened, non-overrun pace-ahead reports null `level_until`/`resets_at`, so no timed wait or resume; an unopened overrun uses `now + L`. Real `resets_at` stays unchanged.
- No clock: `projected >= save_percent` (default 70) or `projected > 100` → pace-ahead off; otherwise no limit.
- Pool measured level: strictest known window; ties take the latest level close time, so both windows must lift. No known windows: measured is null, never ok.
- Stale: `now - checked_at > stale_minutes` (default 15) or an invalid `checked_at` → source `stale`, still applied, since usage only rises inside a window.
- Thresholds are the machine-wide settings (see Settings); the numbers above are their defaults. `ADAPTER_TIMEOUT_MS 3000` is fixed.

Pace labels: `below_floor` (clocked `projected < pace_floor_percent`), `ahead` (pace-ahead), else `on_pace`. `far_ahead` and `no_clock` are retired labels.

## Pace-ahead actions

At the first alias refused only by pace, action precedence is: acquire `pace` (`fallback` or `force`, carrying out the user's choice), session `!pace`, preset POOLS `Ahead`, preset SETTINGS `pace_ahead`, registry `pace_ahead`, built-in `ask`. `!pace <ask|fallback|wait|force|default>` is session-only; `default` clears it, and POOLS `-` inherits. The session choice and `!pace default` lift only a pace-ahead pause; other pauses stay. Acquire `pace` likewise carries out a choice only for a pace-ahead pause.

- `ask`: exit 3 `{status:"pace_ahead", role, alias, pool, level:"off", source:"pace", pace_ahead:true, projected_percent?, reason, level_until, waited_s:0, options, pace, next}` and pause. Options offer `!budget <pool> force here for <n>h`, `wait until <level_until>` when known, `fallback to <alias>` when an allowed same-or-better-tier alias exists, and `!resume (continue without <ROLE>)`; never `approve`. Re-run acquire after force; use acquire `pace:"fallback"` for fallback. `!resume` continues without the role.
- `fallback`: walk only allowed aliases whose tier is equal or better (lower number), passing further pace-ahead aliases without another action. A claim carries `pace.substituted_by`; no qualifier returns the ask result for the first refusal.
- `wait`: immediate `{status:"wait", retry_at, reason, holders, skipped, waited_s:0, pace, next}`, without pause or MCP blocking. Earlier cap-full aliases contribute their holders; `retry_at` is the earlier of pace `level_until` and their earliest expiry.
- `force`: ignore pace for this claim only, without writing an override. A claim carries `forced:true`; hard off, trips, overrides, caps and the overflow guard still apply.

Every fired action adds `pace:{pool, alias, action, action_source:session|pool|preset|registry|default, substituted_by?}` and a one-line `next` for the agent to relay. Acquire, wait and pace-ahead history records add `pace_action` and `action_source`. A pace-only level never offers approval; approvals still answer preset or override reserve.

## Leases

- Claim: for slot `0..cap-1`, create `leases/<pool>/<slot>.json` with flag `wx`. On `EEXIST` read it: before reclaiming an expired or malformed slot, create `<slot>.json.reclaiming` with `wx`; failure means the slot is occupied. Only the marker holder renames the slot to `<slot>.json.<random>.reclaim`, inspects the tombstone, deletes it when expired or malformed, retries `wx` once and removes the marker; anything else is put back (below). A marker older than 5 s is stale and removed through take-aside, never a blind unlink. A loser moves on to the next slot, or reports wait when none is free. A live lease stranded in a `.reclaim` tombstone still occupies its slot and appears in lease lists; an expired one is deleted on sight.
- Lost rename: `ENOENT` on the rename, or a missing tombstone right after it, means another racer took the file. On Windows two concurrent renames of one file can both succeed; the file ends at the later racer's tombstone, so the earlier racer finds its own gone. It must restore nothing: the holder of the file decides. A restore whose tombstone vanished (`ENOENT`) is likewise a no-op.
- Grace: a malformed slot file modified within the last 5 s (`IN_PROGRESS_GRACE_MS`) is reported busy, not reclaimed, so a write in progress survives. A slot that cannot be read (anything but `ENOENT`) is busy too.
- `lease_id` = `<pool>.<slot>.<8 hex>`. TTL minutes: `--ttl`, else `ttl_light_min`, `ttl_core_min` or `ttl_heavy_min` by role weight.
- Cheap share: after claiming, recount this session's live leases on the pool; above `cheap_share`, delete the newly claimed slot and return `wait`, with `holders` and `retry_at` from its own live leases. No lock.
- Ledger renewal: `record start` may store the acquire `lease_id` as `lease` on the task attempt. `extend` sets its `expires_at` to `max(current, now + (new max_active_minutes - active minutes so far))`. A missing lease adds a warning to the recorded extension instead of throwing. No new CLI command; unledgered leases keep fixed TTLs.
- Renew and release pre-check the slot before taking the `<slot>.json.reclaiming` marker: a missing slot or a readable file holding another `lease_id` answers at once, renew with `unknown lease`, release with `{released:false, reason:"not found"}`. Only a matching or unreadable slot goes under the marker, where it is read again. Both retry the marker every 20 ms up to 2000 ms; a release still blocked reports `busy`, a renewal still blocked records the extend with `lease <id> slot busy; extend recorded without renewing`. The marker is taken by renew and release, not only by reclaiming claims.
- Release reads the slot file and compares `lease_id` before moving anything; mismatch or missing → `{released:false, reason:"not found"}`; a slot still locked (`EPERM`/`EBUSY`/`EACCES`) after the rename retries, or unreadable → `{released:false, reason:"busy"}` plus a warning to retry. A restore after a mistaken reclaim never overwrites. It retries `link` on the busy codes like the rename. If the link stays busy, or fails with any code other than `ENOENT` and `EEXIST` (for example `EXDEV`), it creates the slot from the moved content with `wx`, then deletes the tombstone. `EEXIST` (slot taken again) deletes the moved file and warns naming the slot. If `wx` created the slot but the write fails, the partial slot file is deleted (it would read as malformed and free the slot for a second holder), the tombstone stays and the warning names it; any other failure leaves the tombstone and warns naming it too. A moved file that cannot be read is restored and reported busy, so release says `busy`, not `not found`.

## Trips

- `quota`: until = `--until`, else latest `resets_at` among known windows at >= 95, else 60 min. Direct `trip <pool>` always writes the pool key; direct `trip <pool:model>` writes that model key. Only `release --outcome quota` selects a model key when the alias's binding window at >= 95 is a MODEL WINDOWS window. A model-key trip applies only to aliases of that pool and model. `untrip` accepts either key. Trip and release results name the written `key`.
- `rate_limit`: strikes = previous rate_limit trip on the key with `at` within 2 h → its strikes + 1, else 1; duration = `min(15 * 2^(strikes-1), 60)` min. Acts as quota only when a pool window is >= 95; model windows never affect this decision. Release rate limits stay pool-wide.
- Merge with an active trip: explicit `--until` replaces its `until`; otherwise later `until` wins. Quota wins.

## Approvals

`approve <pool> --session <id>`: refused unless the pool, or an alias on it, resolves to reserve from a preset or override in that session; pace-only off never qualifies and blocked pace options omit `approve`. Until = `--until`, else latest computed level close among windows at reserve or off, else 24 h. Cap `until` at override expiries only when every reserve-or-stricter binding is an override; a `here` expiry never caps a machine-wide approval. Scope is session-only only when no non-session input (preset, global override, trip, measured/stale) binds the pool at reserve or stricter for any alias. Then the approval goes into that session's file (`approvals.<pool>`) and only that session sees it. Otherwise it writes machine-wide `approvals/<pool>.json`. Reserve checks read the session approval first, then the machine-wide one. Every approval remains active until its `until`. The `approve` result carries `scope`: `session` or `machine`.

## Status fields

`status` JSON: pools carry `pool`, `cap`, `level`, `source`, `reason`, `resets_at`, `projected_percent?`, `pace_ahead?`, `windows`, `costs`, `trip`, `trips`, `overrides`, `approval`, `leases` (`status --text` labels the pool close column `level until` and adds a `costs` section showing declared and learned estimates). Pace-ahead pools and windows show level `off`, source `pace`, `pace_ahead:true`; session levels likewise show `off`. Global force adds warning `<target> forced globally until <time>`. `trips` lists every active pool or model-key trip as `{key, kind, until}`; `trip` retains the pool trip's full detail. `status --text` has a trips table with the same key, kind and until. Overrides and approvals carry `scope` (`global`/`machine` or the session id) in both views and `--text`. Windows carry `id`, `used_percent`, `projected_percent`, `elapsed_percent`, `gap`, `pace`, `level`, `source?`, `pace_ahead?`, `level_until`, `resets_at`, `stale` (plus `model` on model windows), with percentages and `gap` rounded to one decimal in JSON and text (`resets_at` stays the real adapter reset). Unopened windows show `elapsed_percent` 0 with their computed gap and pace label. Leases carry `lease_id`, `session`, `alias`, `model`, `role`, `task`, `age_minutes`, `expires_at`. Sessions carry `id`, `preset`, `mode`, `paused`, `updated_at`, `lease_count`; global `status` adds `overrides`, `approvals`, `levels` (`{<pool>: {level, source}}`) and `--text` adds a compact `session × pool` level matrix (`-` where a pool is absent from that preset). `status --text` windows have a separate `stale` column.

With `--session`, `status` lists only that session preset's pools and warnings only for those pools; `session start` applies the same pool and warning filter. Sessions listed have a live lease or `updated_at` within 24 h.

## Output size

JSON stdout is compact, one line; `status --text` stays human-formatted. `session set` returns `{session, header, preset, mode}`, plus `settings` with `--preset` or `!preset`. A blocked result lists each refused alias once in `blocked`, and `skipped` contains `--not-model` exclusions and full pools; `ok` results include passed-over blockers in `skipped` (`{alias, pool, level, source, reason}`) alongside exclusions and full pools. When an earlier alias hit a full pool and a later candidate has claim estimate `>= pace_save_gap`, the overflow guard stops walking and returns `wait`. `paused` carries `options` once.

Acquire results: ok = `{status:"ok", lease_id, alias, pool, provider, model, options, level, source, projected_percent?, expires_at, fallback?, skipped?, forced?, pace?, next?}`; default fallback and empty skipped are omitted, and MCP ok omits `waited_s` and `next`; cap wait = `{status:"wait", retry_at, holders:[{pool, session, alias, role, expires_at}], skipped}`; blocked = `{status:"blocked", role, blocked, skipped, resume_at, options}`; paused = `{status:"paused", paused:{..., options}}`. Pace wait and pace-ahead shapes are under Pace-ahead actions. MCP adds `waited_s` and `next` where the core did not already supply them.

## Run reports

`mcp__orchestrate__session` op `report` accepts optional `id` (default bound session); `budget.mjs report [--session <id>]` defaults to the newest active session, else newest run. Active reports use the session file and now; ended reports use the `runs` row. Compact JSON contains `{session, wall_s, orchestrator, children, tasks, invariant, usage_source}`. The harness reader supplies orchestrator turns and tool calls between run boundaries; lease history supplies child dispatches, releases, waits and adapter-read usage. Missing orchestrator data is null with `usage_source` explaining why.

## Migrating v1 state

```bash
node <skill dir>/scripts/budget.mjs migrate [--from <dir>] [--dry-run]
```

`migrate` reads v1 from `--from` (default `~/.orchestrate-state`, the v1 root, never the v2 dir) and writes v2 without deleting or editing v1. A missing source directory is an error. Output: `{migrated:[{file, key, level, expires_at}], skipped:[{file, reason}]}`. Trip and approval entries report their stored `until` as `expires_at`; approvals report level `reserve`. It is idempotent.

- Overrides: a registry pool name maps to that pool; an alias in exactly one model key across all presets maps to that key. Several keys skip with `ambiguous alias`; none skip with `unknown`. Level `ok` skips with `would loosen`; expired entries skip. Null `expires_at` becomes until reset at the target's latest known window reset; no known reset keeps it until cleared with a warning. An existing v2 override skips with `exists`.
- Trips: copy active registry pool trips, with `strikes` 1 for rate_limit; skip expired or unknown-pool ones.
- Approvals: copy active registry pool approvals machine-wide; skip expired or unknown-pool ones.

Cutover replaces the live skill only after hands-on testing and remains the user's step, not part of the draft.

## Known limits

- Unledgered leases keep fixed TTLs; tasks past their TTL can lose their slot.
- Two cheap-share racers can both withdraw, leaving fewer than two leases; this fails safe as `wait`.
