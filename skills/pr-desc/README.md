# pr-desc

Draft and publish an existing pull request's description from sourced branch evidence, optional conventions and a native or generic template. Creation, commits and pushes are out of scope.

## Layout

| Path | Role |
|---|---|
| `SKILL.md` | Workflow and contracts |
| `assets/generic.template.md` | Generic body structure |
| `assets/state.template.md` | State schema |
| `assets/preset.example.md` | Authoring example; no preset ships by default |
| `references/content-rules.md` | Drafting rules G1-G13 |
| `references/publishing.md` | Approval and publication safety |
| `references/screenshots.md` | Image workflow |
| `references/state.md` | Phase, revisions and resume |
| `references/template-discovery.md` | Native template selection |
| `references/providers/github.md` | GitHub integration |
| `references/providers/azure-devops.md` | Azure DevOps integration |
| `subagents/fact-collector.md` | Sourced evidence prompt |
| `subagents/description-checker.md` | Judgement checks after lint |
| `scripts/pr-desc.mjs` | Deterministic helpers |
| `scripts/pr-desc.test.mjs` | Helper tests |
| `evals/triggers.md` | Trigger cases |
| `evals/resolution.md` | Resolution and safety cases |

## Maintenance

- Change workflow or truthfulness rules in the base, platform behavior in its provider reference, and repeated conventions in presets.
- Keep templates beside their preset and cite extra checker rules as `P<n>`.
- Run `node skills/skill/scripts/check.mjs skills/pr-desc` and script tests after changes; exercise `evals/resolution.md` for resolution changes.

An optional user-requested `/voice` pass may edit the current draft before confirmation; `SKILL.md` requires rechecking and new approval after every edit.
