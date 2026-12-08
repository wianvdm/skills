# Logic prototype

One browser-openable `.html` file that drives a rule, calculation or state model by clicking buttons. The question is behavioural: what happens at a boundary, an unmentioned case, or across a real sequence of events. Rounds and capture: [rounds.md](rounds.md).

## Question and assumptions

Visible above any modelled behaviour under Rule 2.

- **Question**: one sentence, answerable by clicking, naming the domain subject rather than the internals.
- **Context**: the few facts a newcomer needs to know what is at stake.
- **Assumptions**: numbered list of what the sources left open and what you decided instead, phrased in domain terms.
- **Instructions**: one line on how to work the page, covering reset, scenarios and the state panel.
- **Feedback sought**: the answer you want back, such as which rule holds at the boundary or which assumption is wrong.

An assumption that drives a result is named in the state panel (`assumed: requests over the limit queue rather than reject`). "Assumption 2 is wrong" is a result.

Labels are domain labels under Rule 5: `Queue depth`, not `state.q.length`. A term the domain owns stays; a term only the implementation owns gets replaced or defined once in the panel.

## Portable logic module

Everything that answers the question goes in one `<script>` block written as a small pure module: no DOM, no `document`, no globals, no clock, no randomness. The page calls in; nothing flows back out.

| Shape | Use when | Signature |
|---|---|---|
| Pure reducer | discrete events over one state value | `(state, action) => state` |
| State machine | which actions are legal now is part of the question | `(state, action) => {state, error}` plus a transition table |
| Pure functions over plain data | no current state, only transformations | `(input) => output` |

Determinism:

- Time and identity arrive as action payloads (`{type: 'submit', at: '2026-03-04T09:15:00'}`), never read inside.
- Ordering, iteration and formatting are explicit, not incidental.
- An illegal action returns a named rejection; state is never silently dropped, and no rule leans on the UI hiding a button.

A state machine wins when the question is legality. Its transition table is then the centre: states down the side, actions across the top, every cell legal or carrying a named reason. Render the table as the model's own documentation.

## Fixtures and scenarios

A scenario is a fixed fixture plus an ordered action list. Starting one resets to that fixture, so it repeats on every machine and every round. No scenario reads what the previous one left behind; no path depends on a hidden default, a remembered click or `Date.now()`.

Each scenario explains itself: a name, the situation in plain language, and what to watch for.

Cover, in this order:

1. Happy path, once, so the model is understood.
2. Boundary: exactly at the threshold, one unit either side, first and last item.
3. Awkward case that resists paper reasoning: missing value, duplicate key, empty set, out-of-order event.
4. Illegal attempt, showing the rejection and its reason.
5. Replay: the same event twice, or one arriving after state moved on.

Use plausible magnitudes and domain names under Rule 5, never live data.

## Shell

One column, top to bottom:

1. Title, question, context, assumptions, instructions.
2. **Current state** as a labelled panel of readable fields, not a JSON dump, re-rendered after every action; call out what just changed.
3. **Free-play buttons**, one per action, always available, including orders the business would never allow.
4. **Guided scenarios**, one per tab: situation, what to watch for, then ordered step buttons firing the real actions.
5. **Action log**, plus the transition table where one exists. The log is what a reviewer reads to say "that shouldn't be possible".

Clean typography, one accent colour, nothing animated, nothing competing with state and buttons.

## Variations

Comparing competing rules: declare the axis under Rule 7 before drawing any alternative.

| Varies | Fixed |
|---|---|
| the rule under test | the fixture data |
| the branch or transition table | the action vocabulary |
| rejection behaviour | shell layout and state panel |
| ordering or rounding policy | scenarios and step order |

Each alternative states:

- **Rule**: the one thing that differs, in a sentence.
- **Cost**: added states, extra data, new failure modes, what gets harder to explain.
- **Gain**: the case it settles that the others get wrong.
- **Verdict**: who should prefer it.

Presentation-only differences belong elsewhere; three genuinely different rules beat five rearrangements of one.

## File shape

Re-read preset stylesheets, tokens, fonts, component classes and domain cautions each round; base runs use the generic shell under Rule 3. Replace five placeholders:

- `{{TITLE}}`: artifact title.
- `<!-- PROTOTYPE_HEAD -->`: preset CSS inlined in the prescribed order, plus non-executable head content such as meta tags, comments or data blocks. Nothing here executes.
- `<!-- PROTOTYPE_STYLES -->`: proposed panel, button and scenario-tab styles, after the Rule 6 chrome block.
- `<!-- PROTOTYPE_BODY -->`: page content in Shell order, with the resolution line in its note.
- `<!-- PROTOTYPE_SCRIPTS -->`: the pure deterministic module first, then rendering and event wiring. Rendering calls the module and never reaches inside it.

The logic module carries no styling. Identify visible chrome with the prototype bar and say when it is not part of the proposal under Rule 6.

## Capture

Record the winning rule, the decisions it settles and the assumptions it rests on per [rounds.md](rounds.md). The validated module is the specification worth carrying into a separate implementation request; the shell is not.
