---
name: <skill-name>
description: <Use on '/<skill-name>', or when the skill should be invoked.>
# Optional: delete this field when unused.
argument-hint: "<optional-arguments>"
metadata:
  version: "v1.0.0"
---

<!-- Remove every unresolved template placeholder and this guidance before validation. -->

# <Skill name>

<One sentence stating the skill's contract.>

## Resolve

<Define arguments, presets, required input, and mode selection.>

## Route

| Condition | Read |
|---|---|
| <conditional work> | `references/<topic>.md` |

Delete this section for a single-file skill.

## Contract

<Define scope, authority, invariants, hard stops, and completion.>

## Output

<Define the response, source edits, or artifact contract.>
