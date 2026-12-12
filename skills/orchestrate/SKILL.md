---
name: orchestrate
description: Use on '/orchestrate', or when the user asks to orchestrate, delegate, or fan work out across agents or models.
argument-hint: "[preset] [fast|balanced|cheap] [task]"
metadata:
  version: "v1.3.0"
---

# Orchestrate

Run as orchestrator under `rules.md`. Base supplies workflow and settings; user-local presets add routing and overrides. `<skill dir>` holds this file.

## Session start

- MCP: load all orchestrate tools in one host tool-search call (select `session`, `acquire`, `release`, `ledger`, `status`, `budget`, `command`); retry once if connecting. Call `session` op `start`, `words` = the first two invocation words, plus known `provider` and `model`.
- CLI fallback: `node <skill dir>/scripts/budget.mjs session start [first two words] --provider <id> --model <id>`. Tell the user once: `orchestrate MCP server not registered; using the CLI. To install: node <skill dir>/scripts/install.mjs`.
- Args: at most two leading words, each a separate CLI argument or `words` item. Preset and mode (`fast|balanced|cheap`, default balanced) are case-insensitive; `args` reports the count. Later words are task text. Reword a task starting with a preset or mode. Split a joined preset/mode argument when it ASKs.
- Resolution: named preset, provider/model detection through `detect.json` in the presets directory, `default.md` there, then base. `default` names the user's file, never base.
- Provider/model: use harness metadata, never self-identification; omit unknown values. Model alone suffices for most presets.
- Success: follow `harness.note` for dispatch and model identity. Results include session id, header, pool levels and `settings`. Base warns that routing and budgets are advisory. Relay ASKs verbatim and stop. Exit codes: `references/budget.md`.
- Without Node: read named, detected, `default.md`, then base. With no files, print `orchestrate: preset base (base), mode balanced (default)`. Hand-write packets; disclose no ledger, leases, budget enforcement or enforced time limits.

## Then

- Always read `rules.md` and `references/failures.md`.
- Before dispatch, read `references/budget.md` and `references/supervision.md` (Host profiles determines ledger membership). Read `references/ledger-events.md` before `record`.
- For preset, registry, Usage or adapter edits, read `references/maintain.md`; read user-local `<skill dir>/references/models.md` only when present and needed.
- Reply with the header only; start any invocation task.
