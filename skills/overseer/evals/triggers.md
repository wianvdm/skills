# Trigger evals

Check these whenever the `description` in SKILL.md changes. SKILL.md never links to this folder; never copy a case into SKILL.md.

Should trigger:

- "/overseer kms fix tickets 52982 and 52984, each through its own orchestrator": explicit invocation with several tasks; start an overseer run.
- "$overseer run $debrief kms on this ticket": explicit invocation with one task; trigger, then print the direct-orchestrate instruction and stop when no run is live.
- "oversee these three orchestrators and keep me posted": asks to oversee several orchestrators.
- "run each of these tasks through its own orchestrator thread": one orchestrator per task.
- "/overseer --release": explicit control of an existing role; trigger even without task text.

Should not trigger:

- "/orchestrate fast refactor the auth module": direct `$orchestrate` invocation.
- "orchestrate these three tasks across agents": fan-out inside one session is `$orchestrate`.
- "have an orchestrator refactor the auth module": single-task near-miss; route directly to `/orchestrate`, with no overseer board or light order.
- "delegate this to my vps": a single delegation to a named machine.
- "review the overseer skill": `$skill` work.
- "what did the overseer thread do yesterday?": a question about a thread, not a request to oversee.

Routing checks after trigger:

- One explicit task, no live run: output exactly `one task: run /orchestrate <task> directly` with the task substituted; create no board and launch no order.
- One follow-up while orders are live: create a light order rather than redirecting.
- Generic host with several tasks: print the resolution line, then stop and name a separate `/orchestrate <task>` route for each task; create no board.
- Claude Code without background headless `claude -p` or exit wake-up: refuse before launch and name the missing capability.
