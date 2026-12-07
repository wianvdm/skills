# Grounding lanes 2 to 5

Run after lane 1 ([references/grounding.md](grounding.md)), cheapest first, stopping when the answer is decisive. For questions these lanes can't settle with one lookup (consumers of a state change, competing readings of a rule), use [recipes/](recipes/README.md).

A lane the merged profile leaves `None.` is skipped, and the skip is recorded as a limit on every row it would have settled: "build lane not available" or "data lane not available".

## Lane 2: resolve the named object

Every requirement names something. Resolve it before anything else, through the preset's Object map (named thing to where to look first). With no map, grep the tree for the name and its plausible alternate spellings.

Both outcomes are findings: it exists where expected, or it does not and the requirement is `not-built`. A third outcome, it exists elsewhere under another name, is worth more than either.

**Check the build graph before concluding.** A tracked file the build never includes is dead code, and a screen nothing links to is not reachable. Apply the preset's registration checks where it names them.

## Lane 3: trace the claim through code

For claims like "the `@endDate` parameter is never referenced":

- Grep for the symbol across the tree, including generated files and script files.
- Read the decisive lines and cite `file:line`. The clickable reference is the evidence; a summary of it is not.
- Confirm a negative twice: the symbol's own file, and a tree-wide grep. One source caps at `medium`.

## Lane 4: build

When a requirement is about something compiling, or grounding turns up a registration gap, run the preset's Build lane command. Building is slow; do it only when a requirement turns on it.

Contract for every build lane:

- It declares its **byproducts**: tracked files the build rewrites. They are never reported as changes.
- It **never discards changes that existed before it.** The safety guard checks the byproduct paths before building. Pre-existing changes there: skip the lane and record "verified by construction only". Clean: build, then restore only those paths.
- Logs go to `<report dir>/evidence/`.

## Lane 5: data

Only when `data_lane` is on and the preset declares a Data lane. **Reads only. No DDL, no DML, no scratch objects, never production.** Use the preset's connection recipe; credentials are used, never printed.

When the preset declares a deployed source of truth, the deployed definition outranks the repo script, and a premise about a deployed object's body grounded on the repo script alone caps at `medium`.

## Stating limits

When the decisive check cannot run here (no production data, behaviour under load, an unreachable environment, a lane the preset omits or a guard that skipped it), say "verified by construction only" and name the assumption. Do not upgrade inspection to "tested", do not upgrade a doc citation to a check you ran, and do not let a requirement leave the board without a status.
