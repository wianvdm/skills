---
name: council
description: Use on '/council', or for independent review, candidate comparison, or iterative refinement of an existing inspectable artifact.
argument-hint: "[--auto] [preset | preset <name>] [artifact and context]"
metadata:
  version: "v1.0.0"
---

# Council

Hill-climb an existing artifact: preserve the incumbent and replace it only with a proven improvement.

## Input

Require an inspectable, revisable file, diff, excerpt, document, design, or running implementation. Read it first, once Arguments identifies it. Without one, stop and ask; never create an initial artifact, generate concepts, or invoke another skill.

Treat tickets, specs, prototypes, notes, and preferences as optional context. Require no particular input format or skill.

Confirm independent review agents or fresh contexts before framing. Without them, stop; a single-context critique is not a council.

## Arguments

Parse the invocation in this order:

1. `--auto`: optional, any position.
2. Preset: `preset <name>` in any position names one explicitly. Otherwise the first token other than `--auto` is the preset when it has no path separator and `presets/<token>.md` exists. Match names exactly and case-insensitively, without `.md`. A missing name, a name containing a path separator, or a missing `presets/<name>.md` after `preset` is unknown: stop, list preset names, if any, and say whether default or base runs with none named.
3. Artifact: every remaining token that names an existing file or directory, else an artifact pasted or attached in the conversation. Several become candidates for Select only when the invocation calls them versions or alternatives of one artifact, or their file names are identical or differ only by a version, date, or copy suffix; otherwise the artifact is the one the invocation names as the thing to review or improve, else the first, and the rest are context.
4. Every other token is context. Context informs the brief; it never skips a step.

`--auto` approves the brief and the council's recommendation wherever this workflow would ask the user; record each auto-decision and its reason. A missing artifact, missing independent reviewers, and an unknown preset still stop the run. Under `--auto`, each ask resolves as below; where a bullet says ask, the user still answers.

- **Brief:** present it, then continue. When it has an open question, such as no derivable objective or conflicting non-negotiables, ask.
- **Shortlist:** cut the candidate set to three by the brief's ordered priorities, judged by inspecting each candidate.
- **Incumbent selection:** take the pairwise winner; ask when pairwise outcomes leave it unresolved.
- **Scope change:** reject it and report it as unresolved. Asks, such as new dependencies or public behaviour changes, are scope changes.
- **Mixed trade-off or split review:** decide by the brief's ordered priorities; when they do not settle it, retain the incumbent.
- **Write-back:** approved without asking; see Stop and report.

## Preset resolution

Resolve the named preset from Arguments first, otherwise `default.md` in `presets/` when present, otherwise the base. There is no skill-specific detection; domain selection is separate and never picks a preset.

To add a preset, copy `assets/preset.example.md` to `presets/<name>.md` beside `SKILL.md`.

With a preset selected, read `presets/<name>.md` now. Every base rule and section applies unless the preset explicitly overrides it, naming what it replaces. A preset may override, within the resolved domain, focus, criteria, lenses, evidence, change-policy asks, and round budget. It never overrides hard stops, independence, decision rules, write-back authority, or model choice. Presets are self-contained: none includes another, and layering on the base is not stacking.

Neither presets nor domains change this workflow, invoke skills, or assume project tooling. Domains never select models. Add either only for repeated use.

## Frame

Resolve the domain from the artifact and review objective, honouring any natural-language direction. Read `domains/ui.md` or `domains/logic.md` when applicable; otherwise use `generic` and derive lenses from the brief. Select one primary domain for mixed artifacts and keep the others out of scope unless the brief includes their criteria.

Read `templates/brief.md`. Convert the context into one brief with observable criteria, non-negotiables, and ordered priorities. Defaults: three lenses and three challenger rounds. Print `council: preset <name> (named|default|base), domain <ui|logic|generic>, lenses <n>, rounds <n>` immediately before presenting the brief; for the base, `<name>` is `base`. Wait for approval unless `--auto` is set.

Reviewers receive only the approved brief, current artifacts, assigned lens, and `templates/review.md`. Exclude raw context, candidate history, earlier reviews, builder notes, and peer findings.

## Review

Use one independent, fresh [REVIEW] reviewer per lens for each incumbent review and each comparison. When the host offers more than one model family, comparison reviewers differ in family from the builder; otherwise fresh contexts suffice. Builders never review their own challengers.

For comparisons, anonymize artifacts where practical and reverse their order between reviews. Evaluate every criterion. Require evidence, prohibit numeric scores and averaged ratings, and mark unverifiable criteria `unknown`.

## Select

Skip when one artifact was supplied or the user already chose an incumbent. Otherwise:

- Compare candidates pairwise; with more than three, first request a shortlist of three (under `--auto`, the Shortlist bullet applies).
- Report unresolved pairwise outcomes instead of forcing a ranking.
- Return preferences, ranking, trade-offs, and useful elements in rejected candidates.
- Ask the user to select the incumbent, then record the choice as a settled decision. Under `--auto`, the Incumbent selection bullet applies.

## Climb

Run one challenger per round. Rerun a failed dispatch (no result, timeout, or broken template) once with a fresh agent; a second failure stops the round and is reported.

1. **Review:** In round 1, find issues in the incumbent by lens; in later rounds, start from the winner's Compare findings. Prioritise high- and medium-severity findings affecting primary scenarios. Deduplicate findings by observable issue. Accept findings within the brief; scope changes and trade-offs follow the `--auto` bullets when set, otherwise ask the user.
2. **Build:** Dispatch the builder as [UNIT] for a single-file challenger or [FEATURE] for a multi-file one. Keep challengers apart from the original artifact; it changes only at write-back. Build a separate working copy, revision, or patch that addresses only accepted findings and follows existing conventions. The builder receives the brief, incumbent, and accepted findings, never reviewer discussion. No scope expansion, reopened decisions, or new concepts. Ask before adding dependencies or changing public behaviour.
3. **Compare:** Run blind reviews of incumbent and challenger against every criterion. Run relevant existing checks. Inspection and executed checks are evidence; expected behaviour and unexecuted checks are not.
4. **Decide:** Replace the incumbent only on material improvement: at least one criterion moves `fail` to `pass` or a high- or medium-severity finding is resolved, no criterion moves `pass` to `fail`, and every non-negotiable passes. Anything else is a tie, regression, or mixed trade-off under the rules below. Check the full brief for regressions.

Decision rules:

- **Improvement:** replace the incumbent after recording the result.
- **Regression or no improvement:** retain the incumbent and discard the challenger.
- **Mixed trade-off:** ask the user to decide; under `--auto`, the Mixed trade-off or split review bullet applies.
- **Tie:** retain the incumbent unless the brief values simplicity and the challenger is simpler with equivalent outcomes.
- **Split reviews:** resolve through evidence, not votes. Recheck a contested fact once. Ask the user about a remaining priority trade-off (under `--auto`, the Mixed trade-off or split review bullet applies); otherwise retain the incumbent.

A rejected challenger consumes a round without proving a plateau. Use remaining rounds on different accepted findings unless no actionable improvement remains.

## Stop and report

Stop when all criteria pass without unresolved high- or medium-severity findings, no actionable improvement remains, or the budget expires. A plateau covers this direction only.

Write-back: when the final incumbent differs from its original and that original is a file or directory, write over it after user approval; under `--auto`, write without asking. When the original is neither, or approval is declined, leave it untouched and report where the final incumbent is. The original is the selected incumbent's own path; never write over another candidate or a context file. For a directory, write changed and added files; delete none.

Report the final incumbent and location, rounds and decisions, evidence for accepted improvements, unresolved findings, trade-offs, and unknown criteria, and whether the result passed, plateaued, or exhausted its budget. Under `--auto`, repeat the brief the run used and list every auto-decision with its reason. Write no report file unless asked.
