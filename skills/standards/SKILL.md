---
name: standards
description: Use when the user invokes '/standards' or asks for a standards pass over code changes or named files.
argument-hint: "[preset] [path | branch | range ...]"
metadata:
  version: "v1.0.0"
---

# Standards

The canonical coding standards below are the base and work with no presets directory. Presets layer on top of these rules.

## Rules

Applies to all languages and frameworks. When editing existing code, match the file's existing conventions over these rules.

- Simplicity: ship the simplest solution that works. No abstractions for hypothetical requirements (YAGNI).
- Nesting: max 2 levels. Need a third? Extract a function.
- Early returns: guard clauses over else-chains.
- Naming: clear over short, no abbreviations except universal ones. A name should say what a thing is or does without a comment.
- Functions: one job each, three parameters or fewer (group related ones into an object). No boolean flag params; split the function instead.
- Reuse: abstract on the third repetition, not the first. Two duplicates beat the wrong abstraction.
- Comments: explain why, not what. Code that needs a comment to be understood should be renamed or split first.
- References: cite only what survives a clean clone: tracked files, ticket or PR numbers, public vendor docs. Never `.tmp/`, `*.local.md`, other ignored paths, machine paths, or private notes. Won't survive the clone? Inline the fact or drop it.
- Dead code: delete it, never comment it out. Version control remembers. Editing a file means leaving it free of unused imports/usings, variables, parameters, private members, unreachable branches, and comments describing code that is gone. Removal only. Restructuring a file you touched is its own task.
- Magic values: named constants over bare numbers and strings.
- Errors: fail fast, validate at boundaries, never swallow exceptions silently.
- Queries: always parameterized. Never build SQL, file paths or command lines by concatenating caller input.
- State: minimize mutability, smallest possible scope, declare close to use.
- Resources: create anything disposable in a scoped disposal construct (e.g. C# `using`). No Dispose in a finally, no relying on finalizers.
- Collections: return an empty sequence, never null.
- Scope: change only what the task requires. No drive-by refactors.
- Diffs: the cleanup above is welcome; reformatting, reordering and renaming around your change are not. Every behaviour change should be visible without hunting.

## Judgment calls

**"Match the file's existing conventions over these rules."** When a file is consistently against a standard, the file wins. Leave it, name it in the report, do not convert the file. This outranks every rule above. The standards apply to code you are adding or changing, not to the file you are changing it in.

**"Abstract on the third repetition."** A repetition is the same logic with the same intent, not the same shape. Three grid Read actions that each project a different entity are not repetition. Count occurrences that already exist in the codebase, not ones you expect. At two, leave it and say so.

**"No drive-by refactors."** If a fix reaches past the changed hunks into code the change did not touch, do not make it. Report it as something you found and left.

**Nesting inside a framework shape.** A `foreach` over rows inside a `using` inside a `try` is three levels by the letter of the rule. Count only levels that carry a decision. If extracting would produce a function that exists solely to un-indent, leave it.

**Nesting within the limit.** Depth is a symptom, not the check. A conditional inside the limit still has to earn its level: if its predicate restates something the surrounding code already assumes, it guards nothing and pushes the real failure further down. Ask what breaks if the condition is deleted. If the answer is "nothing, and the crash just moves later", delete it.

## Preset resolution

Tokens after `/standards` resolve in order:

1. The first token, and only the first, may name a preset: a file in `presets/` (name without `.md`, exact, case-insensitive). A named preset wins.
2. With no preset named, use `default.md` in `presets/` when it exists; otherwise use the base.
3. Every remaining token is a target: a file, path, branch, or commit range.
4. A first token that names no preset and no existing file, path, branch, or range is an apparent typo: stop; list preset names, if any, and say the base runs when none match. Do not guess.

`/standards <name> src/api` loads `presets/<name>.md` and targets `src/api`. `/standards src/api` runs `default.md` in `presets/` when it exists, otherwise the base, since `src/api` names no preset.

To add a preset, copy `assets/preset.example.md` to `presets/<name>.md` beside `SKILL.md`.
Activate it with `/standards <name> [targets]`.

With a preset selected, read `presets/<name>.md` now. It adds to the rules above and overrides where it says so; it never removes a rule silently. Presets are self-contained: no preset references, inherits, or builds on another preset.

## Core contract

Invoking the skill is the confirmation: apply the fixes rather than asking first.

No targets: default to everything uncommitted, which requires a git repo. Outside git, stop and say so.

```
git status --porcelain
git diff HEAD
```

Modified and staged files: only the changed hunks, plus whatever the change directly drags in (a caller whose signature you had to touch). Untracked files: the whole file, it is all new.

Named targets replace the default. A branch or commit range targets `git diff <range>`; a file or directory target is treated whole.

## Workflow

Work each file once, in this order, so an early fix does not get undone by a later one.

1. **Structure**: simplicity (no speculative abstraction), nesting depth, guard clauses over else-chains, function size and job count, parameter count, boolean flag params, premature reuse. Splitting a function changes what the rest of the pass sees, so it goes first. When the change adds a block that does the same job as an existing method, diff the two shapes, not just the logic: a sibling that does it flat is the strongest signal the new one is nested for no reason.
2. **Naming**: names that need a comment to be understood, abbreviations, names that describe the type instead of the role, comments that explain what instead of why. When a rename or split makes a nearby comment obsolete, delete the comment with the change; it is inside the blast radius, not a drive-by.
3. **Values**: magic numbers and strings, dead and commented-out code, references that would not survive a clean clone.
4. **Errors and state**: swallowed exceptions, validation that should sit at the boundary, unparameterized queries, mutable state that could be narrower or declared closer to use, disposables not in a `using`, collections returned as null.
5. **Scope**: every fix stays inside the task's blast radius; the diff stays free of reformatting, reordering, and unrelated renames.

Preset additions slot into this order by category; a preset may add steps but never removes the five above.

## Hard stops

Raise instead of fixing when:

- a fix changes behaviour, public signatures, or anything a caller outside the diff depends on
- you are not confident in the fix

Record every hard stop under Left alone with the reason, then continue with the files that are safe to fix.

## Output

Before the pass, print `standards: preset <name> (named|default|base), targets <...>`; for the base, `<name>` is `base`.

The report is the deliverable. Three parts:

1. **Changes**: short, one line per change, grouped by file. Path and line, what rule, what you did.
2. **Left alone**: what you found and deliberately left, with the reason. If nothing needed changing, say that in one line and stop.
3. **Verification**: name the ruleset that ran, then inspect the final changes with `git diff HEAD -- <touched files>` and report two concise lists: checks you executed (build, lint, diff inspection) and checks you did not execute, with the reason. Never claim a check you did not run; never dump the raw diff into the report.

## Statelessness and artifacts

The skill keeps no state between runs: no state files, no caches, no scripts it depends on. If a pass produces output too large for the report (a long file list, a big comparison), write it under `.artifacts/<scope>/standards/` and reference it in one line.

## Out of scope

- generated and vendored code, even when it shows in the diff: designer output, `*.Designer.cs`, `packages/`, minified or bundled JS, anything with a generated-file header
- prose rewrites beyond the comment deletions the naming step justifies
- bug hunting: this is a quality pass over the standards, not a review
