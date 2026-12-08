# UI prototype

One browser-openable HTML file holding **the current baseline built faithfully plus 4-5 structurally different alternatives** of the same screen, stacked vertically, each priced. The viewer scrolls, picks one or steals parts from several, and discards the rest.

Fits a visual decision where prose would bounce back and forth longer than a mockup takes: "what should this screen look like", "show me options for this layout before we commit".
The usual viewer is the client: no technical background, no project history, no earlier round to lean on. Logic, rules, or state questions: [logic.md](logic.md). Rounds, naming, and capture: [rounds.md](rounds.md).

## State the question first

Write the prototype note before markup, in words the viewer already owns. Rule 2 makes it sufficient without the conversation or record.

- **Question.** The screen and the single decision this file settles.
- **Axes.** Under Rule 7, 2-4 axes the alternatives vary along (structure, information hierarchy, primary affordance, density, grouping), what stays fixed, and the dataset they share. Declared axes stop alternatives collapsing into cosmetic edits.
- **N.** Total variants, normally 5-6. Variant 1 is the baseline; variants 2-N are alternatives.
- **Assumptions.** Anything the sources did not answer, marked as such where used.

## Ground it in the project

Use only project components, vocabulary and rules you have read this run; never reproduce them from memory. Draft nothing until these are in hand:

- **Baseline.** The dominant existing pattern for this layer, built faithfully even if you believe it is wrong: it is what the alternatives must beat and the reference point for every price. A preset's baseline, else the closest codebase convention, else the most conventional layout for the domain, stated as such.
- **Survey with counts.** Quantify the conventions the alternatives lean on: "14 of 19 list screens put a toolbar above the grid". Counts belong in the note, where the viewer can check them.
- **Existing classes and components.** Search the project's styles and nearby views for classes already solving the problem (filter bars, badges, empty states, scroll regions) before inventing any. The price footer names what it reused.
- **Domain data.** Under Rule 5, read context for the domain's nouns, units, magnitudes, and edge cases, then synthesise plausible records: real-looking names, quantities, statuses, dates. Never lift sensitive or personal records; synthesise equivalents with the same shape.

## Build the alternatives

- **Variant 1** matches the existing pattern's markup shape, density, and affordances.
- **Variants 2-N** move at least one axis under Rule 7. If two drafts agree on every axis, redo one under an explicit constraint ("no card grid", "exceptions must lead", "single scroll region").
- **Within real constraints.** The component vocabulary, palette, spacing tokens, and density the project ships. Where no equivalent component exists, say what would have to be built and price it.
- **Proposed CSS is labelled.** Feature token (`fx-`, or the project's own prefix) on styles an alternative would ship, one block per alternative or one shared block with sections named per alternative, so the price counts it honestly.

## Present it to the client

- **Plain purpose first.** Say what the screen is for and who uses it, in the note, before any variant. One sentence of context beats a heading like "Information architecture options".
- **Each variant stands alone.** Number, name, one-line bet, then what the viewer is looking at. No "as discussed", no "round 3", no "unlike variant 2".
- **Distinctions in user terms.** State what a variant does differently by describing the viewer's experience of it, then its tradeoff. A distinction that only lands with earlier context gets restated here.
- **Assumptions stay visible.** Label them in the note and again where they bite, e.g. "assumes about 40 open items, not 400".
- **Ask for one specific thing.** End the note with the feedback you want: "which grouping matches how you brief the team", not "thoughts?".
- **Words before jargon.** Name a component only when it changes what the viewer sees. Costs stay honest and specific, phrased as time and effort plus the reason.

## File structure

Fill only these placeholders, literally under Rule 3:

- `{{TITLE}}`: artifact title.
- `<!-- PROTOTYPE_HEAD -->`: preset CSS inlined in its source order, each block commented with its source, plus non-executable head content such as title or viewport meta. For the base, add a comment saying no preset styles were supplied.
- `<!-- PROTOTYPE_STYLES -->`: proposed CSS labelled per alternative, after the Rule 6 chrome block.
- `<!-- PROTOTYPE_BODY -->`: prototype note, then one section per variant; the shell supplies the bar.
- `<!-- PROTOTYPE_SCRIPTS -->`: inline scripts for memory-only interactions under Rule 4. Replace it with nothing when the mockup needs no script.

Body order: note (resolution line, question, date, purpose, axes, survey, assumptions, preset used, feedback wanted), then per variant a header (number, name, one-line bet), a body on realistic data, and a price footer.

Chrome must not fight the project's layout rules. If preset base CSS fixes or hides page scroll, the Rule 6 chrome block restores normal document scrolling so the whole file can be read; comment why.

## Price every alternative

One honest footer line each under Rule 7, readable by someone who will never see the code:

- **Reuses:** existing classes or components, by name.
- **New CSS rules:** count.
- **New classes / markup:** names, as code.
- **Precedent:** "none", or "yes: what it establishes". The first split-pane list, card grid, or inline edit in a product area is a real cost where pattern docs exist.
- **Implementation cost:** small / medium / large, with the reason (new component, new state, new data shape, responsive work).
- **Risk / tradeoff:** what this alternative gives up, or the only thing it gets right.
- **Gain:** the concrete improvement over the baseline, in user terms.

## Hand over and capture

Name alternatives clearly enough to reference by number: the likely reply is a composite such as "header from 2, list from 4". Record the decision per [rounds.md](rounds.md); the artifact stays as the record of options considered.

Browser-test infrastructure and project styling rules are out of scope; styling conventions belong to the preset.
