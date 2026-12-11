import test from "node:test";
import assert from "node:assert/strict";

import { KEY } from "./keys.mjs";
import { helpOpen, initialState, reduce } from "./reducer.mjs";

const options = [
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
  { value: "c", label: "Gamma" },
];

function select(overrides = {}) {
  return { kind: "select", title: "Select", prompt: "Choose.", options, ...overrides };
}

function checkbox(overrides = {}) {
  return { kind: "checkbox", title: "Skills", prompt: "Choose.", options, ...overrides };
}

test("select honours its initial value and submits the focused value", () => {
  const state = initialState(select({ initial: "b" }));
  assert.equal(state.cursor, 1);
  assert.deepEqual(reduce(state, KEY.ENTER).outcome, { type: "submit", value: "b" });
});

test("enter on a disabled select row explains why it is disabled", () => {
  const screen = select({
    options: [{ value: "restore", label: "Restore", disabled: true, disabledReason: "Restore needs a saved copy." }],
  });
  const next = reduce(initialState(screen), KEY.ENTER);
  assert.equal(next.outcome, null);
  assert.equal(next.error, "! Restore needs a saved copy.");
});

test("up and down skip disabled rows and stay put when none is left", () => {
  const screen = select({
    options: [
      { value: "a", label: "Alpha" },
      { value: "b", label: "Beta", disabled: true },
      { value: "c", label: "Gamma" },
      { value: "d", label: "Delta", disabled: true },
    ],
  });
  const onGamma = reduce(initialState(screen), KEY.DOWN);
  assert.equal(onGamma.cursor, 2);
  assert.equal(reduce(onGamma, KEY.DOWN).cursor, 2);
  assert.equal(reduce(onGamma, KEY.UP).cursor, 0);
  assert.equal(reduce(reduce(onGamma, KEY.UP), KEY.UP).cursor, 0);
});

test("up and down clamp at both ends without mutating state", () => {
  const initial = initialState(select());
  const unchanged = reduce(initial, KEY.UP);
  assert.equal(unchanged.cursor, 0);
  assert.notEqual(unchanged, initial);
  const middle = reduce(unchanged, KEY.DOWN);
  const end = reduce(reduce(middle, KEY.DOWN), KEY.DOWN);
  assert.equal(middle.cursor, 1);
  assert.equal(end.cursor, 2);
  assert.equal(initial.cursor, 0);
});

test("checkbox space toggles the focused value and a toggles all or none", () => {
  const screen = checkbox({ options: options.map((option) => ({ ...option, checked: option.value === "b" })) });
  const initial = initialState(screen);
  assert.deepEqual(initial.checked, ["b"]);
  const toggled = reduce(initial, KEY.SPACE);
  assert.deepEqual(toggled.checked, ["a", "b"]);
  assert.deepEqual(initial.checked, ["b"]);
  const all = reduce(toggled, KEY.ALL);
  assert.deepEqual(all.checked, ["a", "b", "c"]);
  const none = reduce(all, KEY.ALL);
  assert.deepEqual(none.checked, []);
  const allAgain = reduce(none, KEY.ALL);
  assert.deepEqual(allAgain.checked, ["a", "b", "c"]);
  const withoutBeta = reduce(reduce(allAgain, KEY.DOWN), KEY.SPACE);
  assert.deepEqual(withoutBeta.checked, ["a", "c"]);
  assert.deepEqual(reduce(withoutBeta, KEY.ENTER).outcome, { type: "submit", value: ["a", "c"] });
});

test("enter on an empty checkbox shows an error and does not submit", () => {
  const state = initialState(checkbox());
  const next = reduce(state, KEY.ENTER);
  assert.equal(next.outcome, null);
  assert.equal(next.error, "! Select at least one skill.");
  assert.deepEqual(next.checked, []);
});

test("escape goes back only when back is enabled", () => {
  assert.deepEqual(reduce(initialState(select()), KEY.BACK).outcome, { type: "back" });
  const blocked = reduce(initialState(select({ back: false })), KEY.BACK);
  assert.equal(blocked.outcome, null);
  assert.match(blocked.error, /not available/);
});

test("q quits and Ctrl-C interrupts from every screen", () => {
  const screens = [
    select(),
    checkbox(),
    { kind: "review", title: "Review", prompt: "Check.", summary: [], detail: [] },
    { kind: "confirm", title: "Confirm", prompt: "Sure?", lines: [] },
    { kind: "notice", title: "Notice", lines: [], back: false },
  ];
  for (const screen of screens) {
    const state = initialState(screen);
    assert.deepEqual(reduce(state, KEY.QUIT).outcome, { type: "quit" });
    assert.deepEqual(reduce(state, KEY.INTERRUPT).outcome, { type: "interrupt" });
  }
});

test("review toggles detail and submits continue", () => {
  const screen = { kind: "review", title: "Review", prompt: "Check.", summary: ["summary"], detail: ["detail"] };
  const initial = initialState(screen);
  const detailed = reduce(initial, KEY.DETAIL);
  assert.equal(detailed.showDetail, true);
  assert.equal(reduce(detailed, KEY.DETAIL).showDetail, false);
  assert.deepEqual(reduce(detailed, KEY.ENTER).outcome, { type: "submit", value: "continue" });
});

test("review, confirm, and notice scroll static lines and clamp at both ends", () => {
  const summary = Array.from({ length: 11 }, (_, index) => `skill ${index + 1}`);
  const review = { kind: "review", title: "Review", prompt: "Check.", summary, detail: ["one", "two"] };
  let state = initialState(review);
  assert.equal(reduce(state, KEY.UP).cursor, 0);
  for (let index = 0; index < 15; index += 1) state = reduce(state, KEY.DOWN);
  assert.equal(state.cursor, 10);
  assert.equal(reduce(state, KEY.UP).cursor, 9);
  assert.equal(reduce(state, KEY.DETAIL).cursor, 0);
  for (const screen of [
    { kind: "confirm", title: "Confirm", prompt: "Sure?", lines: summary },
    { kind: "notice", title: "Notice", lines: summary, back: false },
  ]) {
    state = initialState(screen);
    state = reduce(reduce(state, KEY.DOWN), KEY.DOWN);
    assert.equal(state.cursor, 2);
    assert.equal(reduce(state, KEY.UP).cursor, 1);
  }
});

test("confirm ignores enter for submission and requires explicit y or n", () => {
  const screen = { kind: "confirm", title: "Confirm", prompt: "Apply?", lines: ["Changes follow."] };
  const initial = initialState(screen);
  const enter = reduce(initial, KEY.ENTER);
  assert.equal(enter.outcome, null);
  assert.equal(enter.error, "! Press y to confirm or n to cancel.");
  assert.deepEqual(reduce(enter, KEY.YES).outcome, { type: "submit", value: true });
  assert.deepEqual(reduce(initial, KEY.NO).outcome, { type: "submit", value: false });
});

test("item 20 repeat row toggles without submitting and answers retain the toggle", () => {
  const screen = select({
    repeatOffer: true,
    initial: "b",
    options: [...options, { value: "repeat", label: "Same answer for the remaining 2 skills", repeat: true }],
  });
  let state = initialState(screen);
  state = reduce(reduce(state, KEY.DOWN), KEY.DOWN);
  state = reduce(state, KEY.ENTER);
  assert.equal(state.outcome, null);
  assert.equal(state.applyToRemaining, true);
  state = reduce(reduce(state, KEY.UP), KEY.UP);
  assert.deepEqual(reduce(state, KEY.ENTER).outcome, { type: "submit", value: "b", repeat: true });
});

test("MUST 4 page keys step the payload one page and arrows keep option focus", () => {
  const screen = select({ scrollPayload: true, payloadMaxStart: () => 2 });
  let state = initialState(screen);
  state = reduce(state, KEY.PAGE_DOWN);
  assert.equal(state.payloadCursor, 1);
  assert.equal(state.cursor, 0);
  state = reduce(reduce(reduce(state, KEY.PAGE_DOWN), KEY.PAGE_DOWN), KEY.PAGE_DOWN);
  assert.equal(state.payloadCursor, 2);
  state = reduce(state, KEY.PAGE_UP);
  assert.equal(state.payloadCursor, 1);
  state = reduce(reduce(state, KEY.PAGE_UP), KEY.PAGE_UP);
  assert.equal(state.payloadCursor, 0);
  state = reduce(state, KEY.DOWN);
  assert.equal(state.cursor, 1);
  assert.equal(state.payloadCursor, 0);
});

test("R4 page keys clamp to the live page count after the terminal shrinks", () => {
  let maxStart = 5;
  const screen = select({ scrollPayload: true, payloadMaxStart: () => maxStart });
  let state = initialState(screen);
  for (let index = 0; index < 5; index += 1) state = reduce(state, KEY.PAGE_DOWN);
  assert.equal(state.payloadCursor, 5);
  maxStart = 2;
  assert.equal(reduce(state, KEY.PAGE_UP).payloadCursor, 1);
  assert.equal(reduce(state, KEY.PAGE_DOWN).payloadCursor, 2);
});

test("notice submits continue and cannot go back", () => {
  const screen = { kind: "notice", title: "Done", lines: ["Finished."], back: false };
  const initial = initialState(screen);
  assert.deepEqual(reduce(initial, KEY.ENTER).outcome, { type: "submit", value: "continue" });
  assert.equal(reduce(initial, KEY.BACK).error, "! Back is not available on this screen.");
});

test("MUST 2 disabled skills cannot be selected and empty submit names the recovery key", () => {
  const screen = checkbox({
    options: [
      { value: "a", label: "Alpha", disabled: true },
      { value: "b", label: "Beta", disabled: true },
      { value: "c", label: "Gamma" },
    ],
  });
  let state = { ...initialState(screen), cursor: 0 };
  state = reduce(state, KEY.SPACE);
  assert.deepEqual(state.checked, []);
  state = reduce(state, KEY.ENTER);
  assert.equal(state.outcome, null);
  assert.equal(state.error, "! Select at least one skill.");
  state = reduce(state, KEY.ALL);
  assert.deepEqual(state.checked, ["c"]);
});

test("keys that do not apply and settled outcomes leave state unchanged", () => {
  const initial = initialState(select());
  assert.equal(reduce(initial, KEY.SPACE), initial);
  assert.equal(reduce(initial, KEY.YES), initial);
  assert.equal(reduce(initial, null), initial);
  const settled = reduce(initial, KEY.QUIT);
  assert.equal(reduce(settled, KEY.DOWN), settled);
});

test("R2 an initial repeat starts the toggle on and the answer submits it", () => {
  const screen = select({
    repeatOffer: true,
    initial: "b",
    initialRepeat: true,
    options: [...options, { value: "repeat", label: "Same answer for the remaining 2 skills", repeat: true }],
  });
  const state = initialState(screen);
  assert.equal(state.applyToRemaining, true);
  assert.deepEqual(reduce(state, KEY.ENTER).outcome, { type: "submit", value: "b", repeat: true });
});

test("item 16 ? opens the help notice and any key returns to the same screen", () => {
  const screen = checkbox();
  let state = reduce(reduce(initialState(screen), KEY.DOWN), KEY.SPACE);
  const before = state;
  state = reduce(state, KEY.HELP);
  assert.equal(state.screen.kind, "notice");
  assert.equal(state.screen.title, "Help");
  assert.equal(state.outcome, null);
  for (const key of [KEY.BACK, KEY.QUIT, KEY.ENTER, KEY.HELP, KEY.SPACE]) {
    assert.deepEqual(reduce(state, key), before);
  }
  assert.deepEqual(before.checked, ["b"]);
});

test("RV7 R6 helpOpen is true only while the help screen shows", () => {
  const screen = select();
  const state = initialState(screen);
  assert.equal(helpOpen(state), false);
  const help = reduce(state, KEY.HELP);
  assert.equal(helpOpen(help), true);
  assert.equal(helpOpen(reduce(help, KEY.ENTER)), false);
});

test("item 16 help scrolls with the arrows and Ctrl-C still interrupts", () => {
  const help = reduce(initialState(select()), KEY.HELP);
  assert.equal(reduce(help, KEY.DOWN).cursor, 1);
  assert.equal(reduce(help, KEY.DOWN).screen.kind, "notice");
  assert.deepEqual(reduce(help, KEY.INTERRUPT).outcome, { type: "interrupt" });
});

test("item 16 help lists the keys and five glossary terms", () => {
  const text = reduce(initialState(select()), KEY.HELP).screen.lines.map((line) => line.text ?? line).join("\n");
  for (const key of ["up/down", "space", "pgup/pgdn", "apply to remaining", "enter", "esc", "q"]) assert.ok(text.includes(key), key);
  for (const term of ["on disk, not tracked", "take over", "saved copy", "update skipped", "yours, never overwritten"]) {
    assert.ok(text.includes(term), term);
  }
});

test("R11 the cursor starts on the first enabled option when initial is missing or disabled", () => {
  const disabledFirst = [
    { value: "a", label: "Alpha", disabled: true },
    { value: "b", label: "Beta" },
    { value: "c", label: "Gamma" },
  ];
  assert.equal(initialState(select({ options: disabledFirst })).cursor, 1);
  assert.equal(initialState(select({ options: disabledFirst, initial: "a" })).cursor, 1);
  assert.equal(initialState(select({ options: disabledFirst, initial: "c" })).cursor, 2);
});
