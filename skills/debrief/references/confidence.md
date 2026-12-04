# Confidence

Every status and every synthesized requirement carries a confidence: a verb plus a calibrated percentage, e.g. `high (92%)`. The verb sets the band. The number is the probability that the status is correct. 100% is never assigned, because every status rests on at least one assumption nobody executed.

| Verb | Band | Evidence class |
|---|---|---|
| `high` | 85 to 99% | Executed evidence: a query, a build, or a trace that ran against real code or data |
| `medium` | 60 to 84% | Strong inference: code read, or a docs-layer finding cited at its stated evidence level |
| `low` | 1 to 59% | Uncertainty remains |

## Rules

- **Where it appears.** Percentages appear in the child files only (`board.md`, `assumptions.md`, `context.md`). The master page says it in words: "almost certainly", "worth confirming with the author".
- **Absence claims.** "This does not exist yet" or "nothing calls it" from a single source is never `high`. Corroborate with a second source, or mark the capability degraded.
- **Doc citations.** When the preset has a docs layer, a citation carries the doc's own stated evidence level and caps at `medium` unless you re-ran the check (`references/grounding.md`, lane 1).
- **Manual sources.** A requirement resting only on a pasted source caps at `medium`.
- **Format.** `assets/evaluator-return.schema.json` checks the format: a percentage outside its verb's band is invalid.
