# Review

Review mode is read-only per Change control in `SKILL.md`, which names the single write exception. Inspect the target skill's actual loading paths:

```text
description → SKILL.md → conditional references → scripts, presets, and templates
```

Inspect every runtime file for a full review. For a perspective review, Classify reads every runtime file, and excluded areas apply to the Audit and Design passes only: inspect the files relevant to that lens, disclose any excluded areas, and keep its Design pass to lens-relevant files.

## Probe copy

Passes that run target code use a disposable probe copy of the target, built only under the system temp root (for example `os.tmpdir()` in Node, `$TMPDIR` or `%TEMP%`), never inside the target skill or its repo tree. The Audit pass's target tests and the Probe pass use the copy; Intake, Classify and the Design pass read the target in place, read-only. Build it once, before the first pass that runs target code; delete only the directory this run created, after confirming it sits under the temp root. A probe copy never performs the target's side effects: no commits, publication, external writes, or edits outside the copy. Repeat this rule in every subagent prompt that runs the copy.

## Passes

Run in order:

1. **Intake:** Establish the target, full or perspective scope, and pain points. Use pain points already in the conversation; when none and the user is present, ask once what went wrong in recent runs; otherwise proceed and list pain points as unknown.
2. **Classify:** Read `references/patterns.md`. State the primary and any secondary archetypes with the signals found (path:line). Classify reads every runtime file, including in a perspective review.
3. **Audit:**
   - Apply the assessment areas below.
   - Produce Defect and Gap findings under the strict evidence bar: inspected text or an executed check.
   - Run this skill's `scripts/check.mjs` against the target path when Node is available; it only reads.
   - Run the target's own tests and scripts only inside the probe copy; otherwise skip them and mark behaviour unknown.
4. **Design pass:**
   - Sketch the target state: the file map and contract you would build from scratch for this skill's goal using its archetype patterns and the Smells table. Build the coverage ledger per Upgrade search.
   - Compare with the current skill; every material difference becomes an Opportunity, Extension, or Overhaul finding.
   - Fresh-context run: optional, except required before reporting zero upgrade findings (see Upgrade search). When the host supports subagents, run the design pass in one given only the target skill path and `references/patterns.md`, to avoid anchoring on the current design; otherwise run it inline. Treat a subagent's result as input to the sketch and findings. Tell that subagent it is read-only: no edits, writes or commits. Include the upgrade finding format and the coverage ledger rule in its brief, and ask it to return its sketch, upgrade findings and ledger in those formats.
5. **Probe (optional, when cheap and safe):**
   - Run the target skill on 2-3 realistic prompts plus one near-miss trigger prompt in a subagent against the probe copy. Give the subagent the copy's `SKILL.md` path and the prompt, and instruct it to read and follow that file. Mark the probe unknown when the host cannot do this.
   - Quote transcript excerpts in Disclosure as executed evidence; do not save transcripts.
   - Without a probe, mark runtime behaviour unknown.

## Findings

Assign stable IDs `F-001`, `F-002`, and so on when first reporting findings. Retain each ID in follow-up reviews even when its class or position changes.

Classes:

- **Defect:** The skill fails its stated contract. Ranked by Severity.
- **Gap:** The contract lacks behavior users expect. Ranked by Severity.
- **Opportunity:** A better pattern for behavior the contract already covers. Ranked by Leverage.
- **Extension:** New functionality beyond the contract. Ranked by Leverage.
- **Overhaul:** Structural redesign spanning files or the contract's shape. Ranked by Leverage.

Severity, by observable impact:

- **High:** Unsafe or unauthorized behavior, data loss, or failure of the primary contract.
- **Medium:** Materially degraded invocation, execution, portability, or recovery with bounded impact or a workaround.
- **Low:** Limited behavioral impact, including clarity, density, and maintainability issues.

Leverage:

- **High:** Changes outcome quality or reliability for most runs.
- **Medium:** Noticeable for a class of runs.
- **Low:** Polish.

Effort: **S** one file, few lines; **M** several files or a new reference; **L** new scripts, restructure, or contract change.

Evidence bars:

- Defect and Gap need Evidence: inspected text or an executed check.
- Opportunity, Extension, and Overhaul need Rationale: the named pattern (from `references/patterns.md` or a proven sibling skill), the failure it prevents or capability it adds, and its cost; plus Confidence High, Medium, or Low.
- A preferred alternative is reported as an Opportunity, never as a Defect.

Assessment areas:

- **Trigger:** Invocation coverage, missing contexts, over-triggering, and metadata bloat.
- **Contract:** Inputs, primary output, completion, side effects, and failure behavior.
- **Routing:** Always-needed rules stay in `SKILL.md`; conditional files have precise read conditions.
- **Density:** Repetition, narration, unnecessary examples, and unused files.
- **Portability:** External paths, other-skill dependencies, and unsupported harness assumptions.
- **Safety:** Authority, approvals, protected actions, and resume or side-effect handling.
- **Artifacts:** Location, purpose, required shape, evidence, naming, and mutation rules.
- **Evidence:** Deterministic checks, script tests, and unverified behavioral claims.

## Upgrade search

- No quota. Report every Opportunity, Extension, or Overhaul finding that meets the Rationale bar; never add one to reach a count or raise its Leverage to qualify.
- Coverage ledger: the Design pass checks every pattern of the classified archetypes and every Any skill pattern in `references/patterns.md`. Mark each present (path:line), absent (finding ID), absent below the Rationale bar (reason), or not applicable (the skill fact, with path:line, that rules it out). It also checks every Smells row, marked hit (finding ID) or clear. Every absent core pattern is an Opportunity finding.
- Disclosure lists every ledger entry except present patterns and clear Smells rows, which it counts; with zero upgrade findings it lists the full ledger.
- Zero upgrade findings is valid only when the ledger is complete and a second Design pass also returned none: a fresh-context subagent when the host supports one, otherwise an inline pass, disclosed as single-pass in the verdict line.
- Keep requires zero upgrade findings under that rule, no Defect or Gap above Low, and a target-state sketch that matches the current skill.
- Refine with only Defects and Gaps requires the same zero rule, and each Defect or Gap above Low names in its Structural fix the pattern it applies, or "none".
- Closest candidate: optional, at most 1, only with zero upgrade findings. Use the upgrade format with Confidence Low and no ID, framed as the nearest upgrade considered and rejected. It gets an ID only when the user accepts it; never re-raise, without new evidence, a candidate the user rejected in this conversation or in text they supply.
- A perspective review applies the same rules to lens-relevant patterns and Smells rows; that subset is its ledger.

Every finding carries a Minimal fix and a Structural fix (or "none"), plus Recommended: which one and why. Recommend the structural fix whenever it removes the root cause of two or more findings.

## Perspectives

Apply the user's perspective across the same evidence rules. Useful lenses include trigger accuracy, token efficiency, artifact quality, portability, safety, agent ergonomics, and missing functionality. A perspective changes emphasis while preserving the evidence standard. Map the user's perspective to the assessment areas; when none fits, use the perspective as the sole area and disclose the mapping.

## Output

Order:

1. **Verdict:** Keep, Refine, Restructure, or Rebuild, one line with reason. Scope a perspective review's verdict to its lens. With zero upgrade findings, append "upgrade search dry: N ledger entries checked, M Design passes".
   - **Refine:** local fixes or opportunities only.
   - **Restructure:** file map changes, routed through Opportunity findings with file-map approval in `references/change.md`, or through the Overhaul path when the contract shape changes. Requires at least one Opportunity or Overhaul finding that names the file-map change.
   - **Rebuild:** contract shape changes, routed to the Overhaul path in `references/change.md`. Requires at least one Overhaul finding.
   - A target-state sketch that adds, removes or moves files requires Restructure or higher; a contract-shape change requires Rebuild.
2. **Target-state sketch:** proposed file map vs current, a few lines.
3. **Top moves:** up to 3, fewer when fewer qualify: High Defects and Gaps first, then Overhaul, Opportunity, or Extension findings by leverage, then lower effort. When an upgrade finding has Leverage High or Medium and High Defects and Gaps leave a slot free, give it to the highest. A closest candidate never takes a slot. Under Keep, state none. Medium and Low Defects and Gaps stay in the findings list, not in top moves.
4. **Findings:** Defects and Gaps by severity, then Overhaul, Opportunity, and Extension by leverage then effort. Never renumber IDs.
5. **Closest candidate:** optional, per Upgrade search; omit the heading when none.
6. **Disclosure:** inspected files, executed checks, probes run, coverage ledger per Upgrade search, unknowns, and areas excluded.

Canonical formats:

```text
[F-001] [path:line] [Defect|Gap] [High|Medium|Low] [assessment area]
Evidence: Inspected text or executed check that supports the finding.
Issue: Observable defect or missing behavior.
Consequence: Effect on invocation, execution, or artifacts.
Fix: Minimal ... Structural ... Recommended ...; name the file, section and replacement when the fix is exact.
```

```text
[F-004] [path or path:line] [Opportunity|Extension|Overhaul] [Leverage H|M|L] [Effort S|M|L] [Confidence H|M|L] [pattern name]
Current: What the skill does today.
Proposal: The pattern applied to this skill.
Rationale: Failure prevented or capability added.
Cost: Effort, added files, and risks.
Fix: Minimal ... Structural ... Recommended ...; name the file, section and replacement when the fix is exact.
```

Analysis-only requests still get recommendations.
