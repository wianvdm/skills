# Artifacts

Artifacts give the agent a concrete end state. Define their purpose and required shape before execution while leaving design and implementation choices to the agent.

## Location

```text
Project: <workspace>/.artifacts/<scope>/<skill>/
Global:  ~/.artifacts/<scope>/<skill>/
```

Choose the root from artifact ownership, not skill installation. A global skill working on a project uses the project root. Global scopes include project identity when work belongs to a project.

Resolve scope once and keep it stable. Nest only real hierarchy:

```text
<project>/<ticket>/<run>/<skill>/
```

Presets may refine scope but cannot reverse the scope and skill positions. When discovery finds multiple active scopes, ask instead of guessing.

Use `git rev-parse --is-inside-work-tree` to identify Git worktrees. Inside one, require project `.artifacts/` to pass `git check-ignore` before the first write. Stop when it is not ignored; never edit the ignore file automatically. Outside a Git worktree, proceed without the check and record `Git ignore: not applicable (non-Git workspace).` Global artifacts need no repository ignore check.

Explicit user output paths take precedence. Source edits and evaluation workspaces are not generated artifacts.

## Contract

Define this contract in the target skill before generating files:

```markdown
## Artifacts

Purpose: <audience and supported decision>.
Location: <project-or-global-root>/<scope>/<skill>/.
Scope: <deterministic resolution and permitted overrides>.
Authority: <permitted writes, external actions, and reserved approvals>.
Recovery: <partial-artifact handling, retry limits, and resume evidence>.

| File | Required content | Mutation |
|---|---|---|
| <name> | <sections, evidence, or schema> | <immutable, append-only, or state> |

Completion: <observable end state and required verification>.
```

Add an output-specific template under `assets/` or `templates/` when consumers need a strict shape. Templates define required sections and evidence; they do not prescribe the agent's choices.

## Rules

- Generate only files needed for the outcome, resume, or evidence.
- Keep state, drafts, attachments, and reports within the same skill scope.
- Record actual side effects before resume or retry.
- Preserve immutable revisions; never overwrite reviewed artifacts. Name revisions `<name>-r<n><ext>`, starting at `-r1` and incrementing without reuse after inspecting existing files.
- Treat partial artifacts as incomplete until every Completion requirement has passing evidence.
- Do not cite temporary paths, private notes, or machine paths in durable artifacts.
- Write no report file when a chat response is sufficient.
