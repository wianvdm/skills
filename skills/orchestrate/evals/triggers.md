# Trigger evals

Check these whenever the `description` in SKILL.md changes.

Should trigger:

- "/orchestrate fast refactor the auth module": trigger; explicit `/orchestrate` invocation.
- "orchestrate this migration across a few agents": trigger; asks for orchestration across agents.
- "fan this review out across cheaper models and supervise them": trigger; fan-out across models with supervision.

Should not trigger:

- "delegate this to my vps": no trigger; one delegation to a named machine, not multi-agent orchestration.
- "which model is cheapest for code review?": no trigger; a question, not a dispatch request.
- "run the review-changes workflow": no trigger; names a different workflow.
- "compare these review candidates in council": no trigger; names the council workflow.
- "oversee these two orchestrators": no trigger; names the overseer workflow rather than direct orchestration.
- "orchestrate the docker containers with compose": no trigger; containers, not agents.
