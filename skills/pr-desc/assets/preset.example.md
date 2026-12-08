# Example preset

Copy this file to `presets/<name>.md` only for repeated conventions. Remove unused optional settings.

Provider: any
Detect: git.example.invalid, code.example.invalid
Template: example.template.md
Scope: <ticket>/<branch-slug>
Issue context: required; look up the issue or work item linked by the branch or PR
Title: <type>: <concise change>
Image ceiling: 3
Budget: 4000
Commit hash coverage: optional

## Rules

- **P1:** Name the user or maintainer outcome in the first paragraph.
- **P2:** Link the required issue or work item without an auto-closing keyword unless merge should close it.

`Provider:` accepts `any`, `github` or `azure-devops`. `Detect:` contains comma-separated, case-sensitive substrings of `git remote get-url origin`; the first matching preset filename wins. Omit it for named-only or default use.

`Template:` resolves relative to this preset file. Keep `example.template.md` beside the copy or remove `Template:` for native then generic structure.

`Issue context:` is `none` or required context plus its lookup. `Title:` states a convention, not literal text. Character budget is the lower provider/preset limit. `Commit hash coverage: required` cites every commit; otherwise hashes support behavior. Extra rules use stable `P<n>` ids in checker findings.
