<!--
Template: the payload the conductor appends to subagents/requirement-evaluator.md.
Fill every slot. Slot 2 holds facts with sources, never the conductor's own reading:
an evaluator that sees the hypothesis stops being an independent check.
Never include Understanding, goal text, Goal status or D ids: the evaluator grades only the cited R.
Refute mode: slot 2 holds only the evidence the contradicted row cites; slot 3 asks the evaluator to break the contradiction.
Delete this comment when filling.
-->
## 0. Mode

{evaluate | refute}

## 1. Requirement

- **Id / type:** R{n} / {type}
- **Source:** {citation}
- **Verbatim:** "{source text, exactly}"

## 2. Established facts

- {Fact}. Source: {file:line | query | doc path@ref | state.md Established Facts}

## 3. Questions your evidence must answer

1. {A question whose answer decides the status}
2. {…}

## 4. Project profile

- **Object map:** {named thing to where to look first, from the preset \| grep and read}
- **Docs layer:** {path and reading order \| none}
- **Risk flags:** {flag names allowed in RISK \| none}

## 5. Grounding switches

- **Repo:** {path} at {short sha}, read-only.
- **Build lane:** {command, byproducts and guard \| not available}.
- **Data lane:** {off | read-only SELECTs on {instance}/{database}; credentials from {source}, never printed}.
- **Output directory:** `<report dir>/evidence/R{n}/`. Large output goes here; read it selectively.

## 6. Return

Return the `RETURN:` block in `subagents/requirement-evaluator.md`, conforming to `assets/evaluator-return.schema.json`.
