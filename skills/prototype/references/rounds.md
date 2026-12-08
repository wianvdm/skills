# Rounds and the decision record

Four artifact shapes, one file each. The user asks for them in whatever order the conversation needs: a decisions file can arrive before the first variation, or after the last build. Never a pipeline. Produce the shape that answers the current question and say what could come next.

| Artifact | Answers | Shape |
|---|---|---|
| `-variations` | "What could this look like?" | Baseline plus structurally different variants, each priced, axes declared before drafting. [ui.md](ui.md). |
| `-logic` | "Does this rule or state model hold up?" | One interactive file: free play plus guided scenarios. [logic.md](logic.md). |
| `-decisions` | "What must the user choose to unblock the build?" | A document: numbered decisions, options, recommendation, downstream effects. |
| `-build` | "Is this the design we build?" | The settled design at full fidelity, edge states shown. |

- Decisions opens with the current purpose, the context a first-time viewer needs, and the feedback needed. Then what is already settled, so settled points are not relitigated, then the numbered open choices. Rule 2 applies.
- Build opens the same way, then the settled design at full fidelity with edge states. It omits the Rule 7 price footer: the chosen alternative is already priced. Its proposed CSS becomes the build CSS, still labelled and counted. A winning build is a specification, not an implementation.

## Naming and rounds

Name files `{feature}-{artifact}-r<n>[-<label>].html`, with a lowercase, hyphenated feature slug. Start at `-r1` and increment without reuse after inspecting existing files.

Compute the next name with `node scripts/prototype.mjs next <dir> <feature> <artifact>`. It prints `{round, name}`, where `name` is `<feature>-<artifact>-r<round>.html`; insert `-<label>` before `.html` when the change has a meaningful name.

Under Rule 8, a revision from any source, including another skill, lands as the next round file; decline write-back over a reviewed round. One artifact type per file: never merge variants into a build or a build into decisions.

## The decision record

`{feature}-record.md` is the sole living metadata. Create it the first time the user makes or changes a decision; update it only when another decision lands or an earlier one is revisited. No decision, no record.

A ledger, not a transcript: no conversation, no rationale past the stated reason, no artifact content pasted in. Schema in order, empty sections omitted:

```markdown
# {feature}

- Preset: <name> (named|default|base)
- Source: {the question this arc answers, one line}

## Selected
{Chosen variation, or the mixture with its provenance.}

## Rejected
- {Option}: {reason, one line.}

## Settled
- {Decision}: {what was decided, and why.}

## Open
- {Question}: {what would settle it.}

## Artifacts
- [{filename}.html]({filename}.html): {what it shows, one line.}
```

- **Mixtures are explicit.** "The header from variant 2 with the grid from variant 4" is written as exactly that, naming each source. A composite with unnamed parts is a decision nobody can rebuild.
- **Rejections carry reasons.** An option dropped without a recorded reason comes back.
- **Open questions stay open** until the user answers. Never promote a recommendation to settled.
- **Preset has no path.** Record only its resolved name and source kind.
- **Only decisions.** Layout notes, pricing, counts and open exploration belong in the artifacts.
No other state files exist. The record and artifacts are the whole memory of an arc.
