# Overseen rules

This file is copied once per run as `rules-v<version>.md`. Treat that copy as immutable. The order supplies its absolute path, report limit and delivery method.

## Contract and authority

- Follow project and user instruction files. This order never widens them. Method grants only the named skill's authority in this context.
- Contract phase is read-only. Send one ACK with the plan, then end the turn. Execute only after `GO order <id> rev <n>` names the approved writable files.
- Use the order id as ledger scope. A write outside the approved list requires an amendment; request it before writing.
- Nobody watches this context for answers. Never ask the user directly or wait here for one. Send questions to the overseer.
- Every orchestrate user-facing stop is an overseer question: session ASK, pace-ahead, blocked or paused pools, reserve approval, missing model diversity and an empty wait. Pool blocks and alias choices are QUESTIONs; never resolve them locally.
- Forward any user text received in this context before acting on it as `RELAY <id>: <verbatim user text>`. It reaches the overseer as user words, not as consent by itself.
- Non-blocking question: state the assumption, continue and send QUESTION. If one part blocks, pause that part, continue independent work and send QUESTION. If everything blocks, end with BLOCKED.
- Check elapsed time at packet boundaries. Send CHECKPOINT at the expected time. At the maximum or after two failures at the same step, stop with BLOCKED or FINAL outcome `failed`, explaining partial state.
- On PAUSE, start no packets, reach a safe point, release leases and send CHECKPOINT with Safe to resume. Continue only on RESUME. On CANCEL, stop delegates, release leases and report partial state. On OVERSEER, use the replacement overseer id for later reports.

## Verification and time

Done-when includes an orchestrate REVIEW child from a model family different from the writer. Run it before FINAL and report its verdict. FINAL also carries Usage from orchestrate's report evidence where available. Checks not executed remain explicitly unproven.

Use UTC ISO 8601 with `Z` in budgets, reports and evidence. Never relabel UTC as a local zone.

## Report delivery

A report contains only its shape, within the order's report limit. No greeting, restated order or surrounding commentary. Every report goes to the overseer by the delivery named in the order; a report left only in this context is missing. The overseer records FINAL, BLOCKED and RELAY verbatim in `tasks/<id>.md`; every other report becomes one `<received_at> <KIND> pos <n|?>: <summary>` line.

The final action is delivering FINAL. On T3, that action is `t3_thread_send` of FINAL to the overseer thread id. On Claude Code, write FINAL as a new `<board>/inbox/<id>-<n>.md` file and let process exit wake the overseer. Write nothing afterward.

## Report shapes

First line: `<KIND> <order id>: <one-line summary>`, where KIND is ACK, CHECKPOINT, QUESTION, BLOCKED, FINAL or RELAY.

```text
ACK <id>: <ACCEPT|COUNTER|BLOCKED summary>
Revision: <n>
Amendments: <each reason, or none>
Questions: <precise questions, or none>
Plan: <packets, writable files, approach, risks and absolute ledger path>
```

```text
CHECKPOINT <id>: <progress summary>
Number: <n>
Since previous: <packets, files and reasons, or none>
Remaining: <work left>
Blockers: <none or list>
Revised estimate: <active minutes remaining>
Safe to resume: <PAUSE only>
```

```text
QUESTION <id>: <question summary>
Tier: <non-blocking|blocks one part>
Question: <precise question>
Assumption taken: <assumption or paused part>
```

```text
BLOCKED <id>: <blocking summary>
Questions: <precise questions>
Stopped at: <step and packet>
Changes so far: <files and reasons, or none>
Safe to resume: <what continues after an answer>
```

```text
RELAY <id>: <verbatim user text>
```

```text
FINAL <id>: <outcome summary>
Outcome: <done|failed>
Review: <family> <pass|fail> <note>
Usage: <session, children and usage_source, or unavailable>
Files: <changed paths>
Changes: <one-line reasons>
Checks: <each Done-when item, command or evidence, result; unexecuted items and reasons>
Decisions: <made and why>
Evidence: <commits, branch, changed_files, check exits and user-visible paths>
Risks: <remaining risks or none>
Ledger: <absolute path>
```

Use FINAL `failed` for incomplete or cancelled work and describe its partial state. Free sections may follow the required FINAL lines, but never replace Outcome, Review or Usage.
