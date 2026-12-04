---
name: skill
description: Use on '/skill', or when creating, reviewing, revising, or extending a skill.
argument-hint: "[create|review|revise|extend] [skill or instructions] [perspective]"
metadata:
  version: "v1.0.0"
---

# Skill

Create and change skills through explicit contracts, conditional loading, and minimal artifacts. Apply these rules to this skill and its outputs.

## Resolve

Choose one mode from the request and current context:

| Mode | Work | Read |
|---|---|---|
| `create` | Draft a new skill. | `references/create.md`, `references/patterns.md`, `references/review.md` (Design pass) |
| `review` | Inspect without editing. | `references/review.md`, `references/patterns.md` |
| `revise` | Apply accepted improvements. | `references/change.md`; add `references/patterns.md` for Opportunity or Overhaul findings, `references/review.md` (Design pass) for an Overhaul without a finding |
| `extend` | Add functionality or scope. | `references/change.md`, `references/patterns.md` |

Resolve the target from a given path. For a name, search the workspace for a directory named `<name>` containing `SKILL.md`: one match, use it; zero or several, ask. `create` skips the search: the first token is the new skill's name, and its path follows `references/create.md`. A request to overhaul routes to `revise`.

A perspective modifies review criteria; it does not authorize edits. In `review`, tokens after the target skill path or name are the perspective. For `create`, `revise` and `extend`, tokens after the target are instructions. Stop when the mode, target, trigger, goal, primary output, or requested authority is ambiguous.

Read conditional guidance only when relevant:

- `references/artifacts.md`: Generated artifacts or artifact review.
- `references/presets.md`: Preset creation, selection, or review; add `references/artifacts.md` when a preset sets or refines scope.
- Persisted workflow, resume, retries, or side-effect recovery: read both `references/state.md` and `references/artifacts.md`.
- `references/testing.md`: Trigger evals, execution evals, or test strategy.

Read `assets/SKILL.template.md` only when creating a skill.

## Contract

- **Description:** Use one or two sentences to state when the skill must be invoked. Exclude workflows, features, outputs, and implementation details.
- **Loading:** Keep always-needed rules in `SKILL.md`. Route conditional work to the specialized references named above. Moving always-read text into another file saves no tokens.
- **Density:** Lead with the subject, use direct imperatives, and cut narration, recaps, repetition, and filler. Preserve every fact.
- **Structure:** Create only directories and files the workflow uses. Show the proposed file map before creating or expanding a skill.
- **Portability:** Keep runtime references relative and inside the skill. Require no machine paths, global instructions, other skills, or harness-specific behavior without a fallback.
- **Artifacts:** `references/artifacts.md` defines location, contract, and rules; templates constrain shape without replacing judgment.
- **Evidence:** Distinguish inspected facts, executed checks, and unknown behavior. Never invent test results or defects.
- **Ambition:** Judge a skill by how well it does its job, not only by conformance to these rules. Review recommends the strongest design for the skill's archetype. Edits still need approval.

## Change control

- Review mode never edits the target skill or its repo; the single write exception is the probe copy in `references/review.md`.
- Use `references/change.md` for accepted revisions and extensions.
- Overhaul findings run under `revise` via the Overhaul path in `references/change.md`.
- Revise preserves the existing contract; extend changes it only as `references/change.md` Extend allows.
- An accepted Overhaul may change its shape when the parity check in `references/change.md` passes.
- An independent goal still gets a separate-skill recommendation.
- Create, revise, extend, and Overhaul: a target path outside the current workspace root resolves to an installed or global skills directory; stop, offer a workspace copy, and edit only after the user answers. Review of an installed skill stays allowed because review is read-only.

A change to the description, mode set, file map, approvals, artifact contract, or scripts is non-trivial. Present non-trivial changes and wait for confirmation unless the user already approved that exact change. Keep source edits separate from installation or synchronization.

## Validate

Run `node <skill-dir>/scripts/check.mjs <skill-path>` after creation or revision and during reviews when Node is available. Use validator output as mechanical evidence alongside semantic review.

Create, revise, and extend: run existing script tests within the requested scope. Review: see `references/review.md`. Add tests for non-trivial deterministic logic. Run trigger evals per `references/testing.md`. Run execution evals for verifiable behavior changes; they are not mandatory for every skill.

## Output

Creation and revision: report the file map, relevant artifact contract, changes, and executed checks; for an Overhaul, include the parity table (`references/change.md`).

Review: report the verdict, target-state sketch, and top moves. Use `references/review.md` for the canonical finding format, severity, evidence, and disclosure requirements.
