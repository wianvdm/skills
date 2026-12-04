# Grounding: docs first, and depth of understanding

Grounding answers two questions per requirement: **does the thing it names exist**, and **does the ticket's claim about it hold**. Ticket claims are hypotheses tested against the code. Cheapest lane first; stop as soon as the answer is decisive. This file is lane 1 (Orient reads only this) and the depth read. Lanes 2 to 5 are in [references/grounding-lanes.md](grounding-lanes.md); investigation methods are in [recipes/](recipes/README.md).

The working tree is read-only for grounding. No edits, no scratch objects in the repo, no commits. Scratch output goes to `<report dir>/evidence/` or the system temp directory.

## Lane 1: the docs layer, before any code

Runs only when the preset declares a Docs layer; otherwise skip it and record "no docs layer" in `context.md` Data sources.

Read the preset's documents in its reading order, and only what the module needs. A corrections document, when the preset lists one, is read before trusting any other. The defect a ticket describes may already be written up, with an evidence level and a re-check command.

### What a doc citation is worth

A citation carries the doc's own stated evidence level, not yours, and caps at `medium` unless you re-ran the check. Record the ref each consulted doc was verified at, read per the preset's ref rule, in `context.md` "What the docs already know" only. Phase 8 builds `docs_refs_seen` from that table merged with `raw/docs-refs.json`.

**Re-derive when the claim is load-bearing:** when it decides a `contradicted` status, sets the verdict to Red, or is the sole basis for `built`. A stale finding laundered into a spec is the failure this lane prevents.

### Paths that do not survive a clean clone

A docs layer that lives in an ignored directory, and the report directory itself, vanish on a clean clone. The report may cite them freely. **Anything destined for the ticket, a PR description or a commit message may not.** Proposed criteria, and any text leaving this workspace, inline the fact instead of citing the path.

## Depth of understanding

No estimate: no hours, no points, no "easy" or "hard". The depth read maps where the unknowns are, one read per area of the work, carried in `context.md` and in prose on the master page.

| Read | Assigned when |
|---|---|
| `charted` | A pattern doc covers this shape and names a reference implementation, and lane 2 found the expected objects where expected |
| `partly charted` | The pattern exists but this case varies from it, or the module has open findings that bear on the work, or a premise is grounded only at `medium` |
| `uncharted` | No pattern and no documentation, or the code contradicts the documented behaviour, or lane 2 could not resolve what the requirement names |

"The extract is charted work against existing grid patterns; the procedure rewrite is partly charted, touching a deployed object with known repo-versus-deployed mismatches." That sentence tells the reader where the time goes without pretending to know how much.

Without a docs layer, `charted` needs a sibling implementation found in the code that lane 2 resolved.

`uncharted` caps the verdict at Amber on its own ([references/verdict.md](verdict.md)). It means investigation has to happen before implementation can; it says nothing about difficulty.
