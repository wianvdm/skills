# Trigger evals

Check these whenever the `description` in SKILL.md changes.

Should trigger:

- "/wian-skills-setup --status": trigger; explicit invocation requesting installed skill state.
- "check whether my installed Wian skills have updates": trigger; asks to check these skills through the installer.
- "install the council and loop skills and ask me about every conflict": trigger; requests installation and its decisions.
- "update all managed skills from the approved plan": trigger; requests an installer update.
- "remove the prototype skill, but ask before deleting anything": trigger; requests managed skill removal.
- "restore council from one of its snapshots": trigger; requests snapshot selection and restoration.
- "configure the setup skill with my installer preset": trigger; requests skill configuration.
- "run status in an empty skills sandbox": trigger; requests an isolated installer sandbox action.

Should not trigger:

- "update the dependencies in package.json": no trigger; package maintenance does not request managed skill updates.
- "install the npm test runner": no trigger; requests a package rather than these skills.
- "check this diff for bugs": no trigger; requests code review rather than an installer check.
- "remove the obsolete parser function": no trigger; requests a code edit rather than managed skill removal.
- "restore the database from its latest snapshot": no trigger; database restoration is unrelated to skill snapshots.
- "configure the test framework": no trigger; ordinary tool configuration does not invoke the installer.
- "explain what a process sandbox is": no trigger; a conceptual question without a sandbox action.
- "/standards installer/lib": no trigger; names a standards review rather than skill setup.
