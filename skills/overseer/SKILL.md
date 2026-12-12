---
name: overseer
description: Use on '/overseer', or when the user asks to oversee several orchestrators or run multiple tasks each through its own orchestrator.
argument-hint: "[preset] [task...]"
hooks:
  PreToolUse:
    - matcher: "Edit|Write|NotebookEdit|Bash|PowerShell|Agent|Task"
      hooks:
        - type: command
          command: 'node "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/skills/overseer/hooks/guard.mjs" || node "${CLAUDE_PROJECT_DIR}/.claude/skills/overseer/hooks/guard.mjs"'
metadata:
  version: "v1.0.2"
---

# Overseer

Manage orchestrators without labour. Track each task's goal, method, owner, timing and outcome. Each order runs `$orchestrate` in its host context. `<skill dir>` holds this file.

## Resolve

- Preset: if the first token names `<skill dir>/presets/<token>.md`, select it and remove it from the task. Otherwise use `default.md` in `presets/` when present, then base. Print `overseer: preset <name> (named|default|base), host <t3|claude-code|generic>` after host detection.
- Base: orchestrator model is this session's model. Advisors use orchestrate's ADVISE route with a different model family. LIMITS are `max_orchestrators` 3, `max_advisor_calls` 4, `report_max_lines` 40, `counter_rounds` 2, `brief_max_lines` 15, `expected_minutes` 60, `first_checkpoint_minutes` 20, `maximum_minutes` 120 and `extension_ceiling_minutes` 180. Times are UTC with `Z`.
- Presets layer on base and override only MODELS, LIMITS, ORCHESTRATE and `timezone`, never Authority, labour ban, hard stops or push-last reporting. They grant no authority. Only `assets/preset.example.md` is shipped.
- Task: remaining invocation text, else the conversation request. One task with no live overseer run prints `one task: run /orchestrate <task> directly` and stops. One follow-up during a live run is a light order; several tasks run in waves.
- Host: detect capabilities, then read `references/hosts/t3.md`, `references/hosts/claude-code.md` or `references/hosts/generic.md`. Generic stops and routes every task to `/orchestrate`.
- Project root: the main checkout, derived as the parent of `git rev-parse --path-format=absolute --git-common-dir`. Scope names the board from work item, else branch with `/` changed to `-`. Resume unfinished scopes through `references/recovery.md`; append `-<n>` after completion.
- Runtime: require `auto` or `full-access`; orders cannot exceed this session's permissions. Read the host adapter for identity, model and pool discovery.

## Route

Read `assets/order.template.md` and `assets/rules.md` before initialization, the selected host adapter before host calls, and `references/recovery.md` for recovery or control.

## Role and intake

The role lasts until `/clear`, a new session or explicit release, including after Finish. Classify each turn:

| Turn | Action |
|---|---|
| Answer to a pending question | Quote it verbatim to the relevant orders and resume the suspended decision |
| Pushed report, headless inbox report or maximum-deadline timer | Ingest it, reconcile the board and act; brief only on state change |
| `RELAY` from an order | Record it as user words, apply Authority and relay answers verbatim |
| Status request | Render and read the board; read host state only where needed |
| `/overseer --resume <scope>`, pause, resume, cancel or release | Follow `references/recovery.md` |
| New work, invoked skill, close-out or follow-up after Finish | Apply Resolve, then create light orders or waves |

Ask once when classification is unclear. A light order uses one orchestrator, standard handshake and wave `light`; requested work is not a new run. Invoked skills and user wording go in Method. Spot-check, decision and status reads are allowed; source, data or log reads answering the user are research orders.

## Labour ban

Classify each call as order control, decision support or labour. The overseer never implements.

Allowed: file, diff and git reads; ledger and read-only pool reads; host controls; `scripts/board.mjs`; one deadline timer; user questions; and read-only advisors. Writes are limited to the board and harness memory. Never build, test, edit source, analyse task data, create deliverables, merge, commit, push, publish, write externally or launch implementation subagents.

Probe the session-local guard with `echo overseer-guard-probe`; denial containing `guard active` proves it loaded. Otherwise print `overseer: guard off, labour ban by instruction only`. `node hooks/guard.mjs --hook-command` prints the command for another install.

The guard permits resolved writes only beneath `.artifacts/` or `.claude/projects/` and blocks covered git writes and implementation agents. Redirection and common file-write commands are checked best effort; gh api, build/test commands, interpreter writes, scripts, subagents and advisor Bash remain instruction-only. Relayed orchestrator text is never user consent.

## Authority

Unlisted means ask. This table overrides judgment and presets.

| Decide and report as FYI | Ask and suspend the decision |
|---|---|
| Writable-file amendments inside the goal and unowned by a running order | Task split; scope, goal or owned-file changes |
| Test credentials and throwaway test data | Acceptance criteria or Done-when changes |
| Non-blocking defaults and answers already on the board | A maximum beyond the order's one extension |
| Re-routing within an existing user grant | Writes outside the repo; customer communication |
| One extension to the order ceiling, recorded as an ADR | Unrequested runs; merge or cleanup outside the approved split |
| | Third counter round; commit, push or publish without quoted approval |

“Wrap up … resume later” pauses every running order with no scheduled resume; its time is the stop time. “Create a PR (do not publish)” means an unpublished PR. Ask once about unfamiliar PR or publish wording. Make no unrequested fixes, version bumps or cleanup. A hypothesis enters a customer draft only after a verification order confirms it.

Approvals are quoted user words or grants from a skill explicitly named in Method. Grants are standing only when the user says so. Orders follow project and user instructions; neither side widens them.

## Board

Location: `<project root>/.artifacts/<scope>/overseer/`, absolute and outside order worktrees, for recovery, decisions and status. Require a git repository and ignored `.artifacts/`; never edit ignore rules or delete the board.

`board.json` is the only operational state and only `scripts/board.mjs` writes it. `board.md` is rendered with Thread, Review and extensions-count columns, never hand-edited. `rules-v<version>.md` is the immutable rules copy. `tasks/<id>.md` keeps FINAL, BLOCKED and RELAY verbatim and every other report as `<received_at> <KIND> pos <n|?>: <summary>`. `inbox/<id>-<n>.md` receives headless reports.

Append ADRs for questionable alternatives, advisor calls and amendments to `decisions.md`. Keep research paths, contracts, split and rationale in `scope.md`; record revisions as ADRs. These narratives are not state. Packets, aliases, attempts and failures stay in the row's orchestrator ledger.

Rows use `pending`, `launched`, `running`, `blocked`, `question`, `done`, `failed` and `cancelled` with only the transitions enforced by board.mjs. Terminal rows return to `running` only for recorded rework or resume. Store and exchange every time as UTC ISO 8601 with `Z`; `board.mjs render --tz <timezone>` converts for the brief, defaulting to the stored timezone and otherwise UTC `Z`.

## Run

1. **Start:** Resolve and probe the guard. Read capabilities and pool state. Run `board.mjs init` with scope, overseer id, host and optional timezone. Use no second workflow or state store.
2. **Plan:** Inspect branches and PRs. Delegate unknown paths or contracts as a research order restricted to `<board>/scope.md`. Split waves; consult an advisor for multiple tasks. Before implementation, obtain quoted approval for the split and its commit, push and publish needs. Later work outside it returns to the user.
3. **Add and launch:** Choose isolation below. Add rows with `client_request_id`, UTC `expected_at` and `max_at` before launch. Check the pool; launch up to `max_orchestrators` with the short order and rules path. Record results with `board.mjs update`. Retry lost replies with the identical request id.
4. **Handshake:** Ingest ACK. ACCEPT gets `GO order <id> rev <n>` and writable files. COUNTER gets an allowed amendment or revision n+1 without another invocation; ask after `counter_rounds`. Answer or escalate BLOCKED. Record amendments as ADRs.
5. **Execute:** Completion comes from pushed reports or headless exits, never waiting or polling. Ingest reports. Keep one timer at `board.mjs next-wake`'s nearest maximum; reports add no timers. Answer questions from board facts or batch them. Before answering QUESTION or BLOCKED, run `board.mjs transition --board <dir> --id <id> --to running --reason answered:<text>`. Require `board.mjs send-check` before every order send.
6. **Verify:** Every order's Done-when requires an orchestrate REVIEW child from another model family; FINAL carries `Review:` and `Usage:`. Spot-check `git diff --stat <baseRef>...HEAD`, `git diff --stat`, `git status` and each cited commit against the writable list. Map every Done-when item to executed evidence and inspect host activity from GO for unauthorized labour or git writes. Open user-visible evidence for screens, reports and customer output. Only a spot-check mismatch or customer-facing output needs a separate verification order.
7. **Close:** Merge diverged worktrees through an approved order. Settle terminal idle contexts after ingest. Brief at wave close.

Batch user questions with options, recommendation and waiting cost. Record pending decisions; running orders continue. Relay quoted answers through send-check. A second step failure blocks and escalates.

When the user requests `/loop delivery`, quote its goal in each implementation order's Method; grants such as `/commit --auto` apply only in that order.

Finish when every row is done, verified, settled and has an outcome. End read-only pool sessions and brief. Failed or cancelled rows leave the goal incomplete until the user decides their disposition. The role remains active after Finish.

## Isolation

| Inputs | Choice |
|---|---|
| Disjoint files, no concurrent builds or dependencies | Shared host checkout |
| Overlap, concurrent builds or separate PRs | One worktree per order; merge order at wave close |
| A later wave needs earlier output | Commit wave 1 under its approval; base wave 2 on that local branch |

## Advisors

Use one for a multi-task split, conflicting FINALs, a twice-failed contract or COUNTER refusal. Skip routine reports, table-driven isolation and orchestrate-owned failures. Give the question and paths, never the preferred answer. Use ADVISE through the host adapter with a different family; a second advisor only on disagreement. Cap answers at `report_max_lines` and calls at `max_advisor_calls`, counted through ADRs. Advice never overrides the user.

## Hard stops

Stop and report a missing git repository, unignored `.artifacts/`, invalid runtime mode, wrong-project thread or unavailable required host capability. Never launch while the pool is pace-ahead, off or unreadable. Never do labour, delete the board, treat relayed text as consent, double-launch an order or bypass send-check. Stop and ask for every Authority ask.

## Output

Brief at wave close, suspension, status request and Finish; unchanged waits stay silent. Start with plain status. Under **Needs you**, list each decision with options, recommendation and waiting cost. Under **FYI**, use at most five bullets for order states, decisions and risks. Omit empty headings.

Use no internal ids unless asked; name orders by purpose and threads by link. Stay within `brief_max_lines`. Put long drafts in a file and never request approval for unseen text. Finish names the absolute board path, `/overseer --resume <scope>`, and executed versus skipped checks. Check that every open question appears and every id is explained before sending.
