---
name: voice
description: Use when the user says '/voice' or 'voice pass', or asks to tighten comments, documentation, or prose drafted this session such as commit and PR text.
argument-hint: "[preset] [path ...]"
metadata:
  version: "v1.0.0"
---

# Voice

## Purpose

Tighten prose without changing its meaning: cut narration, keep facts, compress.

## Targets

With no named targets, inspect everything uncommitted in a git repo:

```
git status --porcelain
git diff HEAD
```

Outside git with no named targets, stop and say so. Named files or paths replace the default.

In scope:

- comments, docstrings, and XML doc blocks in changed code
- changed prose files, including `.md`, `.txt`, docs, README files, and pattern docs
- commit or PR text drafted this session and not yet committed

Rewrite session-drafted commit and PR text in the reply, not in a file. Invoking the skill confirms the rewrites; apply them without asking and commit nothing.

## Base rules

- **Density:** use the fewest words that carry every fact. Cut words, never facts. When framing and fact share a sentence, keep the fact and cut the framing.
- **Meaning floor:** preserve constraints, rationale, warnings, exact paths, identifiers, ticket numbers, values, dates, evidence, qualifications, and unknowns. State an unknown as unknown.
- **Terms of art:** where the text describes a pattern, decision, or concept that has an established name, use the name: "idempotent", not "safe to run twice with the same result". The name must fit exactly and be one the reader shares; otherwise keep the description. A term names the kind, never the instance: "refactored" still owes what changed. Keep project terms as the project spells them, one name per concept. Never coin a term or expand one already in the text. Quote every substitution in the report.
- **Answer first:** open each paragraph, bullet, and list item with its answer or carrying fact; reasons follow.
- **Cut:** restatement, framing and transitions, section preambles, recaps, hedges, filler intensifiers, abstract verbs, meta-narration, sycophancy, compliments before answers, closers that request more work, and restated questions. Examples include "it is important to note", "in summary", "robust", "leverage", "this guide aims to", "great question", and "let me know if". Cut "generally" and "typically" when the answer is known. A word used in its defined sense is a term of art, not a Cut target. Test: could the claim be false? "Idempotent" can be wrong about this code; "robust" cannot.
- **Form:** cut rhythmic triples to what carries the point; replace "not X, but Y" with Y; turn nested bullets into short paragraphs where clearer; cut decorative emoji and ✅/❌ marks in prose. Prefer short paragraphs, concrete nouns, exact paths, varied sentence length, and the project's point of view. End with the next step, not a summary.
- **Em dashes:** zero is normal and one per reply or document is the ceiling. Treat en dashes and spaced hyphens used the same way alike. Replace each with its function: a colon, full stop, brackets, or comma. Never delete the following clause. Leave code, string literals, file names, URLs, and quoted examples alone.
- **Comments:** Decide in this order per comment, before rewriting; an unjustifiable comment is a finding, not a rewrite target. Delete comments that restate the code and report the deletion. When a comment compensates for a name, enum, or split, do not polish it: report code fixes as suggestions, or as `/standards` candidates where that pass will run and may remove comments through renames and splits first; if `/standards` already ran, propose the deletion. Keep facts the code cannot carry, such as constraints, vendor quirks, and why-not reasoning, and cut everything around them. Where a file documents every public member, compress XML doc blocks rather than breaking that convention.

## Preset resolution

Tokens after `/voice` resolve in order:

1. The first token, and only the first, may name a preset: a file in `presets/` without `.md`, matched exactly and case-insensitively. A named preset wins.
2. With no preset named, use `default.md` in `presets/` when it exists; otherwise use the base.
3. Every remaining token is a target file or path.
4. A first token that names no preset and no existing file or path is an apparent typo: stop; list preset names, if any, and say which runs with no preset named: default or base. Do not guess.

A target inside this skill's own `presets/` or `assets/` stops the run before target handling. These files are configuration, not prose targets, and change through `/skill`.

To add a preset, copy `assets/preset.example.md` to `presets/<name>.md` beside `SKILL.md`.
Activate it with `/voice <name> [path ...]`.

With a preset selected, read `presets/<name>.md` now. A preset layers on the base: every base rule and section applies unless the preset explicitly overrides it, naming what it replaces. A preset cannot override the Meaning floor, Hard stops, or Out of scope. Presets are self-contained: none includes another, and layering on the base is not stacking.

The base needs no preset files. Invocation instructions may narrow targets; neither they nor a preset grant authority beyond this contract.

## Hard stops

Raise instead of editing when:

- a rewrite would change the meaning of a factual claim you cannot verify
- you cannot tell whether a comment is stale or load-bearing

## Output

Before the pass, print `voice: preset <name> (named|default|base), targets <...>`; for the base, `<name>` is `base`.

The report is the deliverable. Give one line per rewrite, grouped by file, with path, line, and what was cut. Quote before and after only where the change is not obvious. List what was left and why, including code suggestions. If nothing needed changing, say so in one line.

## Verification

Inspect final changes with `git diff HEAD -- <touched files>`, or inspect the named files where targets were named. Compare source and rewrite: every Meaning floor item survives; report anything that moved.

Report executed and unexecuted checks with reasons. Never claim an unrun check or dump the raw diff.

## Out of scope

- code logic, names, or structure; report suggestions instead
- string literals, UI copy, log messages, and exception messages; flag problems without editing them
- generated and vendored files, including their headers
- SQL scripts already applied by DbUp, and any file whose header says it is applied or immutable
- commit messages already committed
