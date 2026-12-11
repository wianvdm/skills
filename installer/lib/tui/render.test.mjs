import test from "node:test";
import assert from "node:assert/strict";

import { createPalette } from "./color.mjs";
import { KEY } from "./keys.mjs";
import { initialState, reduce } from "./reducer.mjs";
import { noticeLineCount, payloadScrollMetrics, renderFrame, renderOutput, renderTable, stripAnsi, visibleWidth } from "./render.mjs";

const palette = createPalette(false);
const header = {
  step: 2,
  steps: 5,
  stepName: "Skills",
  target: "C:/tmp/skills",
  source: "abc123",
};

function frame(screen, state = initialState(screen), overrides = {}) {
  return renderFrame({ header, state, columns: 60, rows: 12, palette, ...overrides });
}

test("select frame snapshot includes header, focused detail, and footer", () => {
  const screen = {
    kind: "select",
    title: "Choose a skill",
    prompt: "Select one.",
    options: [
      { value: "alpha", label: "Alpha", detail: "First skill.", tone: "ok" },
      { value: "beta", label: "Beta" },
    ],
  };
  assert.deepEqual(frame(screen), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Choose a skill",
    "Select one.",
    "> Alpha",
    "    First skill.",
    "  Beta",
    "up/down move · enter continue · esc back · q quit",
  ]);
});

test("checkbox frame snapshot includes toggles and an error hint", () => {
  const screen = {
    kind: "checkbox",
    title: "Choose skills",
    prompt: "Select at least one.",
    options: [
      { value: "alpha", label: "Alpha", checked: true, detail: "Will be updated." },
      { value: "beta", label: "Beta" },
    ],
  };
  const empty = { ...initialState(screen), checked: [] };
  const errored = reduce(empty, KEY.ENTER);
  assert.deepEqual(frame(screen, errored), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Choose skills",
    "Select at least one.",
    "> [ ] Alpha",
    "    Will be updated.",
    "  [ ] Beta",
    "! Press space to select a skill first.",
    "up/down move · space toggle · a all/none · enter continue...",
  ]);
});

test("review frame snapshots switch between summary and detail", () => {
  const screen = {
    kind: "review",
    title: "Review plan",
    prompt: "Check the changes.",
    summary: [{ text: "alpha: update", tone: "warn" }, "2 files kept"],
    detail: ["replace alpha/SKILL.md", "keep alpha/notes.txt"],
  };
  assert.deepEqual(frame(screen), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Review plan",
    "Check the changes.",
    "alpha: update",
    "2 files kept",
    "d detail · enter continue · esc back · q quit",
  ]);
  assert.deepEqual(frame(screen, reduce(initialState(screen), KEY.DETAIL)).slice(4, -1), [
    "replace alpha/SKILL.md",
    "keep alpha/notes.txt",
  ]);
});

test("confirm and notice frame snapshots use their own key hints", () => {
  const confirm = {
    kind: "confirm",
    title: "Confirm apply",
    prompt: "Apply these changes?",
    lines: [{ text: "2 files will change.", tone: "warn" }],
  };
  assert.deepEqual(frame(confirm), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Confirm apply",
    "Apply these changes?",
    "2 files will change.",
    "y yes · n no · esc back · q quit",
  ]);
  const notice = { kind: "notice", title: "Complete", lines: ["Installed 2 skills."], back: false };
  assert.deepEqual(frame(notice), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Complete",
    "Installed 2 skills.",
    "enter continue · q quit",
  ]);
});

test("review scrolling moves every line at 80x12 with hidden-line markers", () => {
  const summary = Array.from({ length: 11 }, (_, index) => `Skill ${index + 1}`);
  const screen = {
    kind: "review",
    title: "Plan review",
    prompt: "Review the install plan.",
    summary,
    detail: Array.from({ length: 11 }, (_, index) => `Detail ${index + 1}`),
  };
  const initial = frame(screen, initialState(screen), { columns: 80, rows: 12 });
  assert.deepEqual(initial.slice(4, -1), [...summary.slice(0, 6), "... 5 more"]);
  let state = reduce(initialState(screen), KEY.DOWN);
  const next = frame(screen, state, { columns: 80, rows: 12 });
  assert.deepEqual(next.slice(4, -1), ["... 1 more", ...summary.slice(1, 6), "... 5 more"]);
  for (let index = 0; index < 10; index += 1) state = reduce(state, KEY.DOWN);
  const last = frame(screen, state, { columns: 80, rows: 12 });
  assert.deepEqual(last.slice(4, -1), ["... 10 more", "Skill 11"]);
  let previous = last;
  for (let index = 0; index < 10; index += 1) {
    state = reduce(state, KEY.UP);
    const scrolled = frame(screen, state, { columns: 80, rows: 12 });
    assert.notDeepEqual(scrolled, previous, `Up ${index + 1} did not change the frame`);
    previous = scrolled;
  }
  assert.equal(state.cursor, 0);
  assert.deepEqual(previous, initial);
  state = reduce(state, KEY.DETAIL);
  const detail = frame(screen, state, { columns: 80, rows: 12 });
  assert.deepEqual(detail.slice(4, -1), [...screen.detail.slice(0, 6), "... 5 more"]);
  for (const line of [...initial, ...next, ...last, ...detail]) assert.ok(visibleWidth(line) <= 80, line);
});

test("review shows the scroll hint only when the lines overflow the frame", () => {
  const review = (count) => ({
    kind: "review",
    title: "Plan review",
    prompt: "Review the install plan.",
    summary: Array.from({ length: count }, (_, index) => `Skill ${index + 1}`),
    detail: ["detail"],
  });
  const footerAt = (screen, overrides) => frame(screen, initialState(screen), overrides).at(-1);
  assert.doesNotMatch(footerAt(review(4), { columns: 80, rows: 12 }), /scroll/);
  assert.doesNotMatch(footerAt(review(7), { columns: 80, rows: 12 }), /scroll/);
  assert.match(footerAt(review(8), { columns: 80, rows: 12 }), /^up\/down scroll · d detail/);
});

test("option windows scroll around the cursor", () => {
  const screen = {
    kind: "select",
    title: "Command",
    prompt: "Choose.",
    options: Array.from({ length: 10 }, (_, index) => ({ value: index, label: `Option ${index + 1}` })),
  };
  let state = initialState(screen);
  for (let index = 0; index < 8; index += 1) state = reduce(state, KEY.DOWN);
  assert.deepEqual(frame(screen, state), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Command",
    "Choose.",
    "  Option 4",
    "  Option 5",
    "  Option 6",
    "  Option 7",
    "  Option 8",
    "> Option 9",
    "  Option 10",
    "up/down move · enter continue · esc back · q quit",
  ]);
});

test("focused detail wraps and every long line truncates at 60 columns", () => {
  const longTitle = "This title is deliberately much longer than sixty columns so it must be truncated";
  const screen = {
    kind: "select",
    title: longTitle,
    prompt: "Choose.",
    options: [{
      value: "alpha",
      label: "Alpha with a label that is also deliberately far too long to fit within the requested width",
      detail: "This focused detail wraps across lines instead of truncating its words at the terminal edge.",
    }],
  };
  const lines = frame(screen);
  assert.equal(lines[2], `${longTitle.slice(0, 57)}...`);
  const longOption = `> ${screen.options[0].label}`;
  assert.equal(lines[4], `${longOption.slice(0, 57)}...`);
  assert.deepEqual(lines.slice(5, -1), [
    "    This focused detail wraps across lines instead of",
    "    truncating its words at the terminal edge.",
  ]);
  for (const line of lines) assert.ok(visibleWidth(line) <= 60, line);
});

test("printed output keeps the header and last lines that fit", () => {
  assert.deepEqual(renderOutput({
    header,
    lines: ["one", "two", "three", "four"],
    columns: 60,
    rows: 4,
    palette,
  }), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "three",
    "four",
  ]);
});

test("select screens render setup payload lines inside the frame", () => {
  const screen = {
    kind: "select",
    title: "Setup",
    prompt: "External setup is absent.",
    lines: ["Registration is missing.", "  run:", "claude mcp list"],
    options: [{ value: "skip", label: "Skip" }],
  };
  assert.deepEqual(frame(screen).slice(4, -1), [
    "Registration is missing.",
    "  run:",
    "claude mcp list",
    "> Skip",
  ]);
});

test("scrollable prose payload wraps at word boundaries", () => {
  const screen = {
    kind: "select",
    title: "Setup",
    prompt: "External setup is absent.",
    lines: ["Keep this prose wrapping at word boundaries"],
    options: [{ value: "skip", label: "Skip" }],
    scrollPayload: true,
  };
  const lines = frame(screen, initialState(screen), { columns: 20, rows: 12 });
  assert.deepEqual(lines.slice(4, 7), ["Keep this prose", "wrapping at word", "boundaries"]);
});

test("setup payload overflow keeps the selected option and footer visible", () => {
  const screen = {
    kind: "select",
    title: "Setup",
    prompt: "External setup is absent.",
    lines: Array.from({ length: 10 }, (_, index) => `payload ${index + 1}`),
    options: [
      { value: "recheck", label: "Recheck" },
      { value: "skip", label: "Skip" },
      { value: "decline", label: "Decline" },
    ],
    back: false,
  };
  assert.deepEqual(frame(screen), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Setup",
    "External setup is absent.",
    "… 5 more lines",
    "payload 6",
    "payload 7",
    "payload 8",
    "payload 9",
    "payload 10",
    "> Recheck",
    "up/down move · enter continue · q quit",
  ]);
});

test("ANSI stripping, visible widths, and tables align semantic cells", () => {
  assert.equal(stripAnsi("\x1b[32mok\x1b[39m"), "ok");
  assert.equal(visibleWidth("\x1b[32mok\x1b[39m"), 2);
  assert.equal(visibleWidth("界"), 2);
  const columns = [{ key: "name", label: "Name" }, { key: "state", label: "State" }];
  const rows = [{ name: "alpha", state: "clean" }, { name: "beta", state: "held" }];
  assert.deepEqual(renderTable({ columns, rows, palette, toneOf: (row) => row.state === "clean" ? "ok" : "warn" }), [
    "Name   State",
    "alpha  clean",
    "beta   held",
  ]);
  const coloured = renderTable({ columns, rows, palette: createPalette(true), toneOf: (row, key) => key === "state" ? "ok" : null });
  assert.equal(visibleWidth(coloured[1]), visibleWidth("alpha  clean"));
  assert.match(coloured[1], /\x1b\[32mclean\x1b\[39m/);
});

const VERSIONS_TABLE = [
  "skill   installed  available",
  "commit       v1.0.0     v1.2.0",
  "council      v1.1.0     v1.1.0",
];

test("R1 a notice keeps its column gaps unless it opts into wrapping", () => {
  const screen = { kind: "notice", title: "Versions", lines: VERSIONS_TABLE };
  const body = frame(screen, initialState(screen)).join("\n");
  for (const line of VERSIONS_TABLE) assert.ok(body.includes(line), line);
  const wrapped = { ...screen, wrapLines: true };
  const fitting = frame(wrapped, initialState(wrapped)).join("\n");
  for (const line of VERSIONS_TABLE) assert.ok(fitting.includes(line), line);
});

test("R2 a wrapped notice scrolls to its last wrapped line at small rows", () => {
  const lines = [
    { text: "! commit was not installed by this tool, so it cannot be removed here.", tone: "error" },
    "",
    "  To manage it, run Install and choose the save option.",
  ];
  const columns = 20;
  const rows = 6;
  const base = { kind: "notice", title: "Cannot continue", lines, wrapLines: true };
  const screen = { ...base, scrollLineCount: noticeLineCount(base, columns) };
  assert.ok(screen.scrollLineCount > lines.length);
  let state = initialState(screen);
  const seen = new Set();
  for (let index = 0; index < screen.scrollLineCount + 2; index += 1) {
    for (const line of frame(screen, state, { columns, rows })) seen.add(line.trim());
    state = reduce(state, KEY.DOWN);
  }
  assert.ok(seen.has("the save option."), [...seen].join("|"));
  assert.ok(seen.has("! commit was not"), [...seen].join("|"));
});

const NEXT_ITEM = "  2. Optional: council has a preset example. Choose Configure to copy it.";

test("P6 wrap-marked output lines wrap at the terminal width and keep their indent", () => {
  const lines = renderOutput({
    header,
    lines: [{ text: NEXT_ITEM, tone: null, wrap: true }],
    columns: 60,
    rows: 24,
    palette,
  }).slice(2);
  assert.ok(lines.length > 1, lines.join("|"));
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 60, line);
    assert.ok(line.startsWith("  "), line);
    assert.ok(!line.includes("..."), line);
  }
  assert.equal(lines.map((line) => line.trim()).join(" "), NEXT_ITEM.trim());
});

test("R6 wrapped numbered items hang under the text after the number", () => {
  const lines = renderOutput({
    header,
    lines: [{ text: NEXT_ITEM, tone: null, wrap: true }],
    columns: 40,
    rows: 24,
    palette,
  }).slice(2);
  assert.ok(lines.length > 1, lines.join("|"));
  assert.ok(lines[0].startsWith("  2. Optional:"), lines[0]);
  for (const line of lines.slice(1)) assert.match(line, /^ {5}\S/);
});

test("R5 a wrapped result row keeps the double-space gaps between its columns", () => {
  const row = "ok  council  applied · v1.0.0 -> v1.1.0 · restart Claude Code to load it";
  const lines = renderOutput({
    header,
    lines: [{ text: row, tone: null, wrap: true }],
    columns: 40,
    rows: 24,
    palette,
  }).slice(2);
  assert.ok(lines.length > 1, lines.join("|"));
  assert.ok(lines[0].startsWith("ok  council  applied"), lines[0]);
});

test("P6 output lines without the wrap mark still truncate", () => {
  const lines = renderOutput({ header, lines: [NEXT_ITEM], columns: 60, rows: 24, palette }).slice(2);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].endsWith("..."), lines[0]);
});

function setupScreen() {
  const commandLines = (label, count) => [
    `  ${label}:`,
    ...Array.from({ length: count }, (_, index) => ({ text: `${label.toLowerCase()} command part ${index + 1}`, command: true })),
  ];
  return {
    kind: "select",
    title: "Setup",
    prompt: "External setup is absent.",
    lines: [
      "Registration is missing.",
      "Run this in another terminal.",
      ...commandLines("Run", 4),
      ...commandLines("Undo", 6),
      "Sandbox C:/tmp: set the matching environment lines.",
      "PowerShell:",
      ...Array.from({ length: 12 }, (_, index) => `powershell line ${index + 1}`),
    ],
    options: [
      { value: "recheck", label: "I ran it, check again" },
      { value: "skip", label: "Skip for now", detail: "asked again next run" },
    ],
    scrollPayload: true,
    back: false,
  };
}

function scrollFrames(screen, overrides) {
  const { maxStart } = payloadScrollMetrics({ screen, header, ...overrides });
  const frames = [];
  let state = initialState({ ...screen, payloadMaxStart: () => maxStart });
  for (let index = 0; index <= maxStart + 1; index += 1) {
    frames.push(frame(screen, state, overrides));
    state = reduce(state, KEY.PAGE_DOWN);
  }
  return frames;
}

test("P7 scrolling keeps the Undo block whole in one viewport and reaches the last line", () => {
  const screen = setupScreen();
  const frames = scrollFrames(screen, { columns: 60, rows: 18 });
  const undoLines = ["  Undo:", ...Array.from({ length: 6 }, (_, index) => `undo command part ${index + 1}`)];
  assert.ok(frames.some((lines) => undoLines.every((line) => lines.includes(line))), frames.map((lines) => lines.join("\n")).join("\n---\n"));
  const seen = new Set(frames.flat());
  for (const line of screen.lines.map((entry) => entry.text ?? entry).filter(Boolean)) assert.ok(seen.has(line), line);
  for (const lines of frames) assert.ok(lines.length <= 18, lines.join("\n"));
});

test("P7 no viewport starts or ends inside the Run or Undo block", () => {
  const frames = scrollFrames(setupScreen(), { columns: 60, rows: 18 });
  for (const lines of frames) {
    const payload = lines.filter((line) => /command part|^  (Run|Undo):$/.test(line));
    for (const label of ["Run", "Undo"]) {
      const present = payload.filter((line) => line === `  ${label}:` || line.startsWith(`${label.toLowerCase()} command part`));
      if (present.length === 0) continue;
      assert.equal(present.length, label === "Run" ? 5 : 7, lines.join("\n"));
    }
  }
});

test("R7 wrapped detail collapses tabs and newlines into single spaces", () => {
  const screen = {
    kind: "select",
    title: "Choose",
    options: [{ value: "alpha", label: "Alpha", detail: "one\ttwo\nthree" }],
  };
  const lines = frame(screen);
  assert.ok(lines.includes("    one two three"), lines.join("|"));
  assert.ok(lines.every((line) => !/[\t\n]/.test(line)));
});
