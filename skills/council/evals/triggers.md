# Trigger evals

Check these whenever the `description` in SKILL.md changes.

Should trigger:

- "/council improve src/parser.ts through independent review": trigger; explicit `/council` invocation with an inspectable artifact.
- "compare these two candidate designs independently and recommend one": trigger; candidate comparison is the council workflow.
- "iteratively refine this diff with fresh reviewers and three challenger rounds": trigger; iterative refinement of an existing artifact.
- "review this document in council and keep the incumbent unless a challenger proves better": trigger; names council and its improvement gate.

Should not trigger:

- "/code-review src/parser.ts": no trigger; names a different review workflow.
- "/skill review skills/council": no trigger; requests a skill review rather than a council run.
- "/standards src/parser.ts": no trigger; requests a standards pass.
- "/prototype a settings page": no trigger; requests an initial prototype, which council cannot create.
- "review this function for bugs": no trigger; plain review without comparison or iterative refinement.
- "compare the advantages of two database engines": no trigger; conceptual comparison without an inspectable artifact.
