# Create

## Capture

Extract answers from the current conversation before asking questions:

- **Trigger:** User requests that should invoke the skill.
- **Goal:** Primary outcome and intended user.
- **Input:** Required artifacts, paths, arguments, and context.
- **Output:** Response, source edits, or generated artifacts.
- **Authority:** Permitted side effects and reserved approvals.
- **Completion:** Observable evidence and hard stops.
- **Runtime:** Required tools, scripts, and portability constraints.

Ask only for missing decisions. Do not invent requirements to fill a template.

## Choose the structure

Classify the skill's archetype with `references/patterns.md` and adopt its core patterns unless the skill states a reason not to. Place each component per the Placement table in `references/patterns.md`.

Create no unused directory. Keep related instructions in one file until a conditional branch justifies splitting them.

Default target path: the workspace directory that already holds other skill directories, each containing `SKILL.md`, else `<workspace>/<skill-name>/`. With several candidates, ask. Ask before selecting installed or global skill paths. Stop when the target directory already exists; offer `revise`, `extend` or another name.

## Draft

1. Show the file map and target path, then wait for confirmation.
2. Copy `assets/SKILL.template.md` and delete unused optional sections, including `argument-hint` when unused.
3. Write the one- or two-sentence invocation description.
4. Define input resolution, routing, invariants, and completion in `SKILL.md`.
5. Put branch-specific instructions behind explicit read conditions.
6. Define artifacts using `references/artifacts.md` when applicable.
7. Keep templates minimal and placeholders explicit.
8. Remove every unresolved template placeholder before validation.
9. Validate the result and run relevant tests.

Presets must be self-contained and must not grant their own authority. Scripts must not make semantic judgments. Resolve bundled script invocations from the skill directory rather than the caller's current working directory. Examples must resolve ambiguity rather than decorate the instructions.

## Review the draft

Check the created skill against its own instructions:

- Description covers invocation only.
- Every runtime file has a purpose and loading condition.
- No rule is repeated across files without a portability reason.
- Inputs, outputs, authority, completion, and hard stops are observable.
- Artifact paths and end states match the contract.
- All relative references resolve.
- Claims about executed checks are accurate.
- The draft passes one review Design pass (`references/review.md`): fix every High-leverage Opportunity, Extension or Overhaul finding and every Defect or Gap above Low, or list each in the report with a reason. A fix that touches the non-trivial list in `SKILL.md` needs renewed confirmation.

Report the file map and checks. Suggest evals only when they can answer a specific trigger or behavior question.
