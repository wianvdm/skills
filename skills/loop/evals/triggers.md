# Trigger evals

Check these whenever the `description` in SKILL.md changes.

Should trigger:

- "/loop implement ticket-123 through verified units until every acceptance criterion passes": trigger; explicit `/loop` invocation with a repeated implementation goal.
- "repeat this implement, review, and test cycle until the migration plan is complete": trigger; asks to repeat a workflow until completion.
- "run the delivery cycle for the approved checkout changes": trigger; asks for a named implementation cycle.
- "/loop --resume ticket-123": trigger; explicitly resumes a suspended loop run.
- "resume the suspended refactor workflow after approving its proposal": trigger; asks to resume a suspended workflow.

Should not trigger:

- "orchestrate this refactor": no trigger; requests multi-agent orchestration rather than a repeated workflow.
- "oversee these orchestrators until their runs finish": no trigger; requests the overseer workflow.
- "/overseer resume the migration board": no trigger; names the overseer skill and its run supervision.
- "run the review-changes workflow once": no trigger; one workflow run without repetition or loop resume.
- "explain how while loops work": no trigger; a programming question, not a workflow request.

Known collision: "/loop 5m check CI" invokes the harness's built-in `/loop` with an interval; the shared name can also trigger this skill.
