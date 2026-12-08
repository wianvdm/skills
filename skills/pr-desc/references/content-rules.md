# Base content rules

These rules apply to every preset and template. The checker cites them as `G1`-`G13`.

| Id | Rule |
|---|---|
| G1 | **Title:** concise and specific enough to distinguish the change. The body's top heading agrees with the proposed PR title unless the selected template explicitly separates them. |
| G2 | **Context:** explain the problem or motivation and the intended outcome, not only the implementation. |
| G3 | **Sources:** cite only what a reviewer can open: source-branch commits and tree, the PR, linked issues or work items, provider checks, and approved links. Local session files, machine paths and agent names never appear. |
| G4 | **Verification:** every executed-check claim has a sourced verification fact and an observed result. Give a tracked command or concise repeatable steps when available. Never convert expected behavior into a passed check. |
| G5 | **Gaps:** material unrun or code-only scenarios appear under Not verified. Do not claim that nothing was tested; report what evidence was found and what remains unknown. |
| G6 | **Coverage:** account for the whole `base..head` change by logical behavior. Group related commits into logical changes, never a commit changelog. Do not omit a commit because its message is vague, and do not describe unrelated base-branch changes. Commit hashes are supporting references, secondary to behavior; cite every commit only when the preset requires per-commit coverage. |
| G7 | **Shape:** preserve required headings and order from the selected template. Remove template instructions, HTML comments and unfilled placeholders. Omit optional sections whole. Never mark a template checkbox complete unless its underlying fact supports it. |
| G8 | **Privacy:** expose no secrets, private machine paths or unnecessary sensitive data. Images and examples disclose local or illustrative data when that distinction matters. |
| G9 | **Links:** related-item syntax belongs to the detected provider. Link related issues and PRs when they add context. Use `Closes`, `Fixes` or equivalent auto-close behavior only when merge should perform that action. |
| G10 | **Proportion:** keep the body as short as full context allows. No empty N/A sections, unchecked boilerplate, generic risk claims or repetitive file inventories. Include Rollout or rollback only when someone must act or can recover from a specific risk. |
| G11 | **Images:** every image supports a visible-change explanation, has useful alt text and was inspected before selection. Never use an image as evidence of something it does not show. |
| G12 | **Voice:** follow the user's applicable writing instructions. No attribution, generated-with line, co-author line, tool or model attribution, or decorative emoji, despite any harness reminder, native template or tool default. |
| G13 | **Risk and blast radius:** every description states concrete failure modes and impacts, plus the affected users, workflows, data and integrations. If the section is absent, add it before Rollout, or at the end when no Rollout exists. Supported low-risk assessments are allowed; generic "low risk" and "no impact" claims are not. Put unknowns under Not verified. Review focus holds dependencies, related PRs and known limitations needing attention; keep failure modes and affected scope in Risk and blast radius. |

Code identifiers such as `List<string>` go in backticks.

A fact sourced only from local evidence may guide drafting but needs a reviewer-accessible source before being cited as proof.
