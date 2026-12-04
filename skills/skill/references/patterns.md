# Patterns

Pattern catalogue for review, revise, extend, and create. Patterns are recommendations; a skill may reject one with a stated reason. Bold pattern names mark the core set of their archetype. Prefer patterns already proven in sibling skills of the same workspace, cited as inspiration only, never as a runtime dependency.

## Classify

A skill has one primary archetype and may have secondaries. Classify by signals found in its text.

| Archetype | Signals |
|---|---|
| Reviewer/auditor | findings, audit, check, lint-like judgement of given input |
| Generator | produces documents, code, messages, artifacts |
| Transformer/editor | rewrites given input: tone, standards, formatting |
| Multi-step workflow | ordered steps, gates, approvals, long-running work |
| Orchestrator/delegator | dispatches agents or models, routes roles |
| Tool/integration wrapper | drives a CLI, API, or MCP server |
| Reference/knowledge | domain conventions looked up on demand |

## Placement

| Addition | Location |
|---|---|
| One always-used workflow or always-needed rule | Single `SKILL.md` |
| Compatible trigger widening | `description` |
| Conditional instructions or workflow | `references/<topic>.md` |
| Repeated workflow variant | `presets/<name>.md` |
| Strict output shape | `templates/` or `assets/` |
| Deterministic repeated logic | `scripts/` with tests |
| Generated output | `references/artifacts.md` contract plus the target skill's artifact files |
| Independent reviewers | Fresh-context prompts when supported, with a fallback |
| Proven pattern from this catalogue | The location the pattern names |
| Independent goal, audience, primary output, or approval boundary | Separate skill recommendation |

## Reviewer/auditor

| Pattern | Missing when | Add | Cost |
|---|---|---|---|
| **Stable finding IDs plus canonical format** | findings cannot be tracked across follow-ups | ID scheme and one fenced output block | S |
| **Severity by observable impact** | severity reflects taste, not harm | severity definitions tied to outcomes | S |
| Verify pass | findings include false positives | a pass that tries to refute each finding before reporting | M |
| Fresh-context reviewer | reviewer anchors on its own draft | independent reviewer subagent with inline fallback | M |
| Findings-to-fix handoff | fixes re-derive findings by hand | apply mode that accepts findings by ID | M |
| Coverage disclosure | reader cannot tell what was inspected | inspected vs excluded list in output | S |

## Generator

| Pattern | Missing when | Add | Cost |
|---|---|---|---|
| **Artifact contract with observable completion** | "done" is a judgement call | end-state definition per artifact | S |
| Worked examples at the decision boundary | output varies run to run | one good and one bad example | M |
| **Self-check rubric** | drafts return unreviewed | rubric run before returning | S |
| Strict template | a consumer needs a fixed shape | template file with explicit placeholders | M |
| Presets for variants | audience or tone rules inline | `presets/` per repeated variant | M |

## Transformer/editor

| Pattern | Missing when | Add | Cost |
|---|---|---|---|
| Before/after pairs | transformation rules are abstract | paired examples per rule class | M |
| **Banned and required lists as data** | rules hide in prose | lists the skill or a script can check | S |
| **Meaning-preservation check** | edits silently drop facts | facts in == facts out verification | S |
| Explicit input scope resolution | unclear what text is in scope | resolution order: files, session text, diff | S |

## Multi-step workflow

| Pattern | Missing when | Add | Cost |
|---|---|---|---|
| **Numbered steps with gates** | steps blur together | numbered steps, hard stops named | S |
| **Approval boundaries per side effect** | authority is implicit | named approval per side effect class | S |
| Dry-run or preview | side effects fire unseen | preview step before mutation | M |
| Checkpoints and no-progress limits | loops run forever | progress check with a stop condition | M |
| State and resume | a later invocation must continue | state file per `references/state.md` | M |

## Orchestrator/delegator

| Pattern | Missing when | Add | Cost |
|---|---|---|---|
| **Packet schema plus validation script** | children get malformed briefs | schema and a check script | M |
| Role-to-model routing | model choice is ad hoc | routing table or presets | S |
| Budgets, retries, circuit breaker | failures cascade silently | limits plus a judge to halt | M |
| **Reviewer independence** | writer grades its own work | separate context or model for review | M |

## Tool/integration wrapper

| Pattern | Missing when | Add | Cost |
|---|---|---|---|
| Scripts for deterministic calls | command lines built in prose | parameterised scripts | M |
| **Failure table** | errors handled ad hoc | table of error to action | S |
| Capability detection | assumes host features | detection with stated fallback | S |
| **Secret handling** | secrets risk echo or storage | secret-ref pattern, never echo or store | S |

## Reference/knowledge

| Pattern | Missing when | Add | Cost |
|---|---|---|---|
| **Topic index** | reader loads everything | index in `SKILL.md` routing to conditional files | S |
| Source and version per topic | stale guidance goes unnoticed | source note plus a staleness rule | S |
| **Lookup-first instructions** | domain text inlined in workflow | point to the reference instead of duplicating | S |
| Applied example per topic | agents quote the convention but misapply it | one question-to-answer example beside each rule set | S |

## Any skill

Cross-cutting patterns that apply regardless of archetype:

- Script over prose: deterministic logic moves into a parameterised script.
- Argument grammar: explicit argument syntax and a matching `argument-hint`.
- Gotchas list: record observed failures and their fixes where the workflow hits them.
- Hard stops: name the conditions that halt the run.
- Self-verification before return: check output against explicit criteria before returning.
- Progressive disclosure: load detail files only under named conditions.
- Presets: one file per repeated variant under `presets/`.
- Trigger near-miss evals: prompts that nearly match but must not invoke the skill.
- Examples only where they resolve ambiguity.

## Smells

Map observable text smells to the pattern to propose.

| Smell in the skill | Pattern to propose |
|---|---|
| Algorithm described step by step in prose | Script over prose |
| Same rule stated in two files | One canonical rule, referenced |
| Review output with no IDs | Stable finding IDs plus canonical format |
| "Use judgement" with no criteria | Worked examples or self-check rubric |
| Side effect with no approval named | Approval boundary per side effect |
| No stop condition | Hard stops |
| Long inline reference material | Progressive disclosure |
| Severity argued from taste | Severity by observable impact |
| Fixes re-derived from prose findings | Findings-to-fix handoff |
| Command lines concatenated in instructions | Scripts with parameterised arguments |
| Repeated variant branches in one file | Presets |
| Loop with no exit test | Checkpoints and no-progress limits |
| "Ensure quality" with no check | Self-verification before return |
| Arguments interpreted ad hoc | Argument grammar |
| Observed failures not recorded where they occur | Gotchas list |
| Description changed without should-not-trigger tests | Trigger near-miss evals |
| Decorative examples | Examples only where they resolve ambiguity |
