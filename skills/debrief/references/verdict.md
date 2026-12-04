# Readiness verdict

One verdict per report, answering "could someone start this now without guessing". It is stated with its **single worst reason**. Verdicts are never averaged or scored, and a count of green rows does not offset one red one.

Here, **goal** means the end goal plus its D set. A failed two-way link test is a candidate question covered by the existing Amber wording, not a new verdict condition.

| Verdict | Assigned when |
|---|---|
| **Red** | An unresolved assumption spans a requirement carrying a flag the preset marks red-on-unresolved; or a `contradicted` row has not been put to the author; or a source the description defers to is unread; or two sources conflict and the user has not settled it. |
| **Amber** | The goal is unconfirmed; or a D has no serving R and its gap is not a settled question; or every assumption is recorded and none unresolved on a red flag, but at least one is `unresolved` on a requirement with no red-on-unresolved flag, or `challenged`, or `inconclusive`; or a requirement is `unverifiable`; or an area reads `uncharted`; or a load-bearing premise is grounded only at `medium`. |
| **Green** | The goal is confirmed or sourced with standing; every D is served by at least one R or its gap is a settled question; every requirement has a status with evidence, every assumption `holds`, no unreported contradictions, no open conflicts, no `uncharted` area. |

Red describes the report, not the task: starting now means guessing, and Red names the guess. The skill does not decide whether to start anyway.

## Where it is written

- **Master page:** the Current state block gets the verdict, the single worst reason in plain words, and what clears it (`assets/master.template.md`).
- **State file:** `state.md` frontmatter gets `readiness`.
- **History:** `history.md` Runs gets the verdict per run, so a reader can see it move.

The worst reason names the row it comes from in `state.md` and `history.md`, never in the master page's brief.
