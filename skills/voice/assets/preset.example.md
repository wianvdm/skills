# example

Copy this file to `presets/<name>.md` beside `SKILL.md`. Saving it as `default.md` in `presets/` makes it the default when no preset is named, including when `/loop` or another skill calls `/voice`. Name `<name>` with lowercase letters, digits, and hyphens, replace every `<placeholder>`, and use `None.` for an empty section.

A preset cannot change the meaning floor, hard stops, or base Out of scope. It cannot grant authority, commit, publish, or invoke another skill. It may narrow targets and output.

## Consumer

<reader-and-concrete-use>

## Targets

<prose-kinds> (documentation only; no detection)

## Rules

- <rule-name>: <additional-rule-in-base-style>

Optional additions:

- Comment length: one to two lines by default; explain any three-line constraint in the report.
- Maintainer test: would a maintainer type this in a PR comment? Rewrite anything that reads like a generated article.
- Em dash check: inspect U+2014, U+2013, and spaced hyphens outside Markdown list markers; report counts before and after.
- Statelessness and artifacts: keep no state files, caches, or script dependencies; put report overflow under `.artifacts/<scope>/voice/` and reference it in one line.

## Overrides

<base-section-or-rule>: <replacement>

Name the replaced base section or rule in every override. Replace text only; never delete a rule silently. Keep the base run-confirmation line.

## Output additions

- <additional-output-requirement>

## Verification additions

- <additional-check-and-unrun-check-disclosure>

## Out of scope additions

- <extra-path-or-text-kind>
