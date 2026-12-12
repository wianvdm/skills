import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { joinContinuation, renderCommand, wrapCommand } from "../shell-command.mjs";
import { createSetupScreen } from "../tui-prompter.mjs";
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

function pinnedFrame(screen, state = initialState(screen), overrides = {}) {
  return renderFrame({ header, state, columns: 60, rows: 12, palette, ...overrides });
}

function frame(screen, state = initialState(screen), overrides = {}) {
  const lines = pinnedFrame(screen, state, overrides);
  const afterCount = state.error ? 2 : 1;
  const upper = lines.slice(0, lines.length - afterCount);
  while (upper.at(-1) === "") upper.pop();
  return [...upper, ...lines.slice(lines.length - afterCount)];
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
    "up/down move · enter continue · esc back · ? help · q quit",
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
    "Select at least one.                        0 of 2 selected",
    "> [ ] Alpha",
    "    Will be updated.",
    "  [ ] Beta",
    "! Select at least one skill.",
    "up/down · space · a · enter · esc back · ? help · q quit",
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
    "d detail · enter continue · esc back · ? help · q quit",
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
    "y yes · n no · esc back · ? help · q quit",
  ]);
  const notice = { kind: "notice", title: "Complete", lines: ["Installed 2 skills."], back: false };
  assert.deepEqual(frame(notice), [
    "skills installer · step 2 of 5 · Skills",
    "target C:/tmp/skills · source abc123",
    "Complete",
    "Installed 2 skills.",
    "enter continue · ? help · q quit",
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
    "up/down move · enter continue · esc back · ? help · q quit",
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

test("printed output clips colored table rows at the terminal width without splitting escapes", () => {
  const table = renderTable({
    columns: [
      { key: "name", label: "Name" },
      { key: "state", label: "State" },
      { key: "installed", label: "Installed" },
      { key: "source", label: "Source" },
      { key: "flags", label: "Flags" },
    ],
    rows: [{ name: "wian-skills-setup", state: "on disk, not tracked", installed: "none", source: "v1.0.2", flags: "update skipped (your changes kept)" }],
    palette: createPalette(true),
    toneOf: (row, key) => key === "state" ? "dim" : null,
  });
  const lines = renderOutput({ header: null, lines: table, columns: 60, rows: 12, palette });
  for (const line of lines) {
    assert.ok(visibleWidth(line) <= 60, line);
    assert.doesNotMatch(stripAnsi(line), /\x1b/);
  }
  assert.match(stripAnsi(lines[0]), /^Name {15}State +Installed/);
  assert.match(stripAnsi(lines[1]), /^wian-skills-setup {2}on disk, not tracked/);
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
    "... 5 more",
    "payload 6",
    "payload 7",
    "payload 8",
    "payload 9",
    "payload 10",
    "> Recheck",
    "up/down move · enter continue · ? help · q quit",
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

test("a wrapped notice counts terminal rows and keeps its overflow marker", () => {
  const longPath = `C:/tmp/${"x".repeat(183)}`;
  const base = {
    kind: "notice",
    title: "Cannot continue",
    lines: [longPath, ...Array.from({ length: 8 }, (_, index) => `detail ${index + 1}`)],
    wrapLines: true,
    back: false,
  };
  const screen = { ...base, scrollLineCount: noticeLineCount(base, 60) };
  const lines = pinnedFrame(screen, initialState(screen), { columns: 60, rows: 12 });
  assert.ok(lines.includes("... 5 more"), lines.join("\n"));
  assert.ok(lines.includes("detail 3"), lines.join("\n"));
  assert.ok(!lines.includes("detail 4"), lines.join("\n"));
  assert.equal(screen.scrollLineCount, 12);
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

function scrollFrames(screen, overrides, render = frame) {
  const { maxStart } = payloadScrollMetrics({ screen, header, ...overrides });
  const frames = [];
  let state = initialState({ ...screen, payloadMaxStart: () => maxStart });
  for (let index = 0; index <= maxStart + 1; index += 1) {
    frames.push(render(screen, state, overrides));
    state = reduce(state, KEY.PAGE_DOWN);
  }
  return frames;
}

const SCREEN26_ROOT = String.raw`C:\Users\Wian\AppData\Local\Temp\rt-root-iCWaNu`;
const SCREEN26_CONFIG_DIR = `${SCREEN26_ROOT}\\claude-config`;
const SCREEN26_STATE_DIR = `${SCREEN26_ROOT}\\orchestrate-state`;
const SCREEN26_HEADER = {
  command: "Install",
  step: null,
  stepName: "Setup · 1 of 1 · orchestrate/mcp-server",
  target: `${SCREEN26_CONFIG_DIR}\\skills`,
  source: "89eb751",
};

function screen26Payload() {
  const setup = JSON.parse(readFileSync(new URL("../../skills/orchestrate.json", import.meta.url), "utf8"));
  const step = setup.steps.find((candidate) => candidate.id === "mcp-server");
  const values = {
    node: String.raw`C:\Program Files\nodejs\node.exe`,
    skillDir: `${SCREEN26_CONFIG_DIR}\\skills\\orchestrate`,
  };
  const expand = (token) => token.replace(/\{([^{}]+)\}/g, (match, name) => values[name] ?? match);
  const tokens = step.command.flatMap((token) => token === "{forwardEnv:-e}"
    ? ["-e", `ORCHESTRATE_STATE_DIR=${SCREEN26_STATE_DIR}`]
    : [token]);
  const command = (parts) => ({
    shell: "powershell",
    text: renderCommand(parts.map(expand), { shell: "powershell", configDir: SCREEN26_CONFIG_DIR }),
  });
  return {
    kind: "external",
    skill: "orchestrate",
    step,
    setupIndex: 1,
    setupCount: 1,
    state: "absent",
    detail: "external registration is absent",
    commands: [command(tokens)],
    undo: [command(step.undo)],
    env: { ORCHESTRATE_STATE_DIR: SCREEN26_STATE_DIR },
  };
}

function screen26Screen(columns) {
  return createSetupScreen(screen26Payload(), { columns }, {
    CLAUDE_CONFIG_DIR: SCREEN26_CONFIG_DIR,
    ORCHESTRATE_STATE_DIR: SCREEN26_STATE_DIR,
  });
}

function setupCommandBlocks(screen) {
  const blocks = [];
  for (let index = 0; index < screen.lines.length; index += 1) {
    const label = screen.lines[index];
    if (label !== "  Run:" && label !== "  Undo:") continue;
    const block = [label];
    while (screen.lines[index + 1]?.command) {
      index += 1;
      block.push(screen.lines[index].text);
    }
    blocks.push(block);
  }
  return blocks;
}

function assertPagingConstraints(screen, overrides) {
  const frames = scrollFrames(screen, overrides, pinnedFrame).slice(0, -1);
  for (const block of setupCommandBlocks(screen)) {
    assert.ok(frames.some((lines) => block.every((line) => lines.includes(line))), `Block is never whole:\n${block.join("\n")}`);
  }
  for (const [index, lines] of frames.slice(0, -1).entries()) {
    const used = lines.reduce((count, line) => count + Math.ceil(visibleWidth(line) / overrides.columns), 0);
    const blanks = overrides.rows - used;
    assert.ok(blanks <= 2, `Page ${index + 1} has ${blanks} blank rows:\n${lines.join("\n")}`);
  }
  const lastLine = screen.lines.at(-1);
  const lastText = lastLine.text ?? lastLine;
  assert.ok(frames.at(-1).some((line) => line.trim() && lastText.trim().endsWith(line.trim())), `Paging did not reach the last payload line:\n${frames.map((lines) => lines.join("\n")).join("\n---\n")}`);
  return frames;
}

test("P7 an oversized Run block fills page one and paging reaches the last line", () => {
  const base = setupScreen();
  const screen = {
    ...base,
    lines: [
      ...base.lines.slice(0, 2),
      "  Run:",
      ...Array.from({ length: 30 }, (_, index) => ({ text: `run command part ${index + 1}`, command: true })),
      ...base.lines.slice(base.lines.findIndex((line) => line === "  Undo:")),
    ],
  };
  const frames = scrollFrames(screen, { columns: 60, rows: 24 });
  assert.ok(frames[0].includes("run command part 1"), frames[0].join("\n"));
  const marker = frames[0].findIndex((line) => /^\.\.\. \d+ more$/.test(line));
  assert.ok(marker > 0, frames[0].join("\n"));
  assert.match(frames[0][marker - 1], /^run command part \d+$/, frames[0].join("\n"));
  assert.ok(frames.at(-1).includes("powershell line 12"), frames.at(-1).join("\n"));
});

test("R1 pagination keeps a following command block only when it fits with both markers", () => {
  const screen = {
    ...setupScreen(),
    lines: [
      ...Array.from({ length: 5 }, (_, index) => `prefix ${index + 1}`),
      "  Run:",
      ...Array.from({ length: 8 }, (_, index) => ({ text: `run command part ${index + 1}`, command: true })),
      ...Array.from({ length: 10 }, (_, index) => `tail ${index + 1}`),
    ],
  };
  const frames = scrollFrames(screen, { columns: 60, rows: 17 });
  const marker = frames[0].findIndex((line) => /^\.\.\. \d+ more$/.test(line));
  assert.ok(marker > 0, frames[0].join("\n"));
  assert.equal(frames[0][marker - 1], "run command part 3", frames[0].join("\n"));
  assert.ok(frames.at(-1).includes("tail 10"), frames.at(-1).join("\n"));
});

test("P7 scrolling keeps the Undo block whole in one viewport and reaches the last line", () => {
  const screen = setupScreen();
  const frames = scrollFrames(screen, { columns: 60, rows: 18 });
  const undoLines = ["  Undo:", ...Array.from({ length: 6 }, (_, index) => `undo command part ${index + 1}`)];
  assert.ok(frames.some((lines) => undoLines.every((line) => lines.includes(line))), frames.map((lines) => lines.join("\n")).join("\n---\n"));
  const seen = new Set(frames.flat());
  for (const line of screen.lines.map((entry) => entry.text ?? entry).filter(Boolean)) assert.ok(seen.has(line), line);
  for (const lines of frames) assert.ok(lines.length <= 18, lines.join("\n"));
});

test("P7 every Run and Undo block is whole on some page and non-last pages have at most 2 blank rows", () => {
  assertPagingConstraints(setupScreen(), { columns: 60, rows: 18 });
});

test("P7 screen-26 payload overlaps a cut Run block with an overflow hint at 60x24 and 80x24", () => {
  for (const columns of [60, 80]) {
    const screen = screen26Screen(columns);
    const overrides = { header: SCREEN26_HEADER, columns, rows: 24 };
    const frames = assertPagingConstraints(screen, overrides);
    if (columns !== 60) continue;
    const run = setupCommandBlocks(screen)[0];
    assert.ok(run.slice(1).some((line) => frames[0].includes(line)), frames[0].join("\n"));
    assert.ok(!run.every((line) => frames[0].includes(line)), frames[0].join("\n"));
    assert.ok(frames[0].some((line) => /^\.\.\. \d+ more$/.test(line)), frames[0].join("\n"));
  }
});

test("RV1 R3 setup commands soft-wrap only an overlong token", () => {
  const longPath = String.raw`C:\Users\Wian\AppData\Local\Temp\installer-e2e-long\orchestrate-state`;
  const command = `claude mcp add --scope user orchestrate -- node '${longPath}' --harness claude-code`;
  const columns = 40;
  const wrapped = wrapCommand(command, { width: columns - 1, shell: "powershell" });
  assert.ok(wrapped.some((line) => line.includes(longPath) && visibleWidth(line) > columns));
  const screen = {
    kind: "select",
    title: "Setup",
    prompt: "External setup is absent.",
    lines: ["  Run:", ...wrapped.map((text) => ({ text, command: true }))],
    options: [{ value: "skip", label: "Skip" }],
    scrollPayload: true,
    back: false,
  };
  const lines = frame(screen, initialState(screen), { columns, rows: 24 });
  const actual = lines.slice(lines.indexOf("  Run:") + 1, lines.indexOf("> Skip"));
  assert.deepEqual(actual, wrapped);
  assert.equal(joinContinuation(actual, "powershell"), command);
  for (const line of actual.filter((line) => !line.includes(longPath))) {
    assert.ok(visibleWidth(line) <= columns, line);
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

const PICKER_COLUMNS = [
  { key: "name", label: "Skill" },
  { key: "version", label: "Version", optional: true },
  { key: "state", label: "On this machine" },
  { key: "action", label: "If selected" },
];

function pickerOption(name, state, action, extra = {}) {
  return {
    value: name, label: name, cells: { name, version: "v1.0.0", state, action }, ...extra,
  };
}

function pickerScreen() {
  return {
    kind: "checkbox",
    title: "Skills",
    prompt: "Which skills do you want to install?",
    columns: PICKER_COLUMNS,
    options: [
      pickerOption("commit", "on disk, not tracked", "you decide", { checked: true }),
      pickerOption("council", "not installed", "install", { checked: true }),
      pickerOption("loop", "not installed", "install"),
      pickerOption("wian-skills-setup", "not installed by this tool", "", {
        disabled: true,
        sizingCells: { name: "wian-skills-setup", version: "v1.0.0", state: "", action: "" },
      }),
    ],
  };
}

test("item 12 picker aligns a header over every column and counts the selection", () => {
  const lines = frame(pickerScreen(), initialState(pickerScreen()), { columns: 80, rows: 16 });
  assert.deepEqual(lines.slice(2), [
    "Skills",
    "Which skills do you want to install?                            2 of 3 selected",
    "      Skill              Version  On this machine       If selected",
    "> [x] commit             v1.0.0   on disk, not tracked  you decide",
    "  [x] council            v1.0.0   not installed         install",
    "  [ ] loop               v1.0.0   not installed         install",
    "  [ ] wian-skills-setup  v1.0.0   not installed by this tool",
    "up/down · space · a all/none · enter continue · esc back · ? help · q quit",
  ]);
});

test("item 12 picker keeps selectable rows normal weight and marks checked boxes green", () => {
  const colored = createPalette(true);
  const state = reduce(initialState(pickerScreen()), KEY.DOWN);
  const lines = frame(pickerScreen(), state, { columns: 80, rows: 16, palette: colored });
  const commit = lines.find((line) => line.includes("commit"));
  assert.ok(commit.includes(colored.ok("[x]")), commit);
  assert.doesNotMatch(commit, /\x1b\[2m/);
  assert.doesNotMatch(lines.find((line) => line.includes("loop")), /\x1b\[/);
  assert.match(lines.find((line) => line.includes("wian-skills-setup")), /^\x1b\[2m/);
});

test("RV6 R10 picker count is bold and marked spans colour only their text", () => {
  const colored = createPalette(true);
  const lines = frame(pickerScreen(), initialState(pickerScreen()), { columns: 80, rows: 16, palette: colored });
  const prompt = lines.find((line) => line.includes("Which skills"));
  assert.ok(prompt.endsWith(colored.bold("2 of 3 selected")), prompt);
  assert.doesNotMatch(prompt.slice(0, prompt.indexOf("\x1b[1m")), /\x1b\[/);
  const screen = {
    kind: "select", title: "Command", prompt: "Choose.", options: [{ value: "a", label: "Alpha" }],
    lines: [{ text: "a b c", marks: [{ start: 0, end: 1, tone: "ok" }, { start: 4, end: 5, tone: "dim" }] }],
  };
  const marked = frame(screen, initialState(screen), { palette: colored }).find((line) => stripAnsi(line) === "a b c");
  assert.equal(marked, `${colored.ok("a")} b ${colored.dim("c")}`);
});

test("item 12 picker drops the version column before clipping a row at 60 columns", () => {
  const lines = frame(pickerScreen(), initialState(pickerScreen()), { columns: 60, rows: 16 });
  const rows = lines.filter((line) => /\[[x ]\]/.test(line));
  assert.equal(rows.length, 4);
  for (const row of rows) {
    assert.ok(visibleWidth(row) <= 60, row);
    assert.ok(!row.includes("..."), row);
    assert.ok(!row.includes("v1.0.0"), row);
  }
  assert.ok(rows[3].includes("not installed by this tool"), rows[3]);
});

test("item 14 a select screen lists a description beside every command without a header", () => {
  const screen = {
    kind: "select",
    title: "Command",
    prompt: "Choose a command.",
    lines: [{ text: "12 available · 1 installed", tone: "dim" }],
    columns: [{ key: "label", label: "Command" }, { key: "description", label: "Description" }],
    header: false,
    options: [
      { value: "status", label: "Status", cells: { label: "Status", description: "See what is installed" } },
      { value: "restore", label: "Restore", cells: { label: "Restore", description: "no saved copies" }, disabled: true },
    ],
  };
  assert.deepEqual(frame(screen, initialState(screen), { columns: 80 }).slice(2, -1), [
    "Command",
    "Choose a command.",
    "12 available · 1 installed",
    "> Status   See what is installed",
    "  Restore  no saved copies",
  ]);
});

const LONG_TARGET = "C:\\Users\\Wian\\AppData\\Local\\Temp\\installer-e2e-88F0ZW\\home\\.claude\\skills";

function plainScreen() {
  return {
    kind: "select",
    title: "Command",
    prompt: "Choose.",
    options: [{ value: "a", label: "Alpha" }, { value: "b", label: "Beta" }],
  };
}

test("item 13 the footer sits on the last row with the error on the row above", () => {
  const screen = plainScreen();
  const errored = { ...initialState(screen), error: "! Pick one." };
  const lines = pinnedFrame(screen, errored, { rows: 14 });
  assert.equal(lines.length, 14);
  assert.equal(lines.at(-2), "! Pick one.");
  assert.equal(lines.at(-1), "up/down move · enter continue · esc back · ? help · q quit");
  assert.equal(lines[7], "");
  const quiet = pinnedFrame(screen, initialState(screen), { rows: 14 });
  assert.equal(quiet.length, 14);
  assert.equal(quiet.at(-1), "up/down move · enter continue · esc back · ? help · q quit");
});

test("item 13 at 60 columns the footer drops verbs but keeps esc and q", () => {
  const screen = pickerScreen();
  const wide = frame(screen, initialState(screen), { columns: 100, rows: 16 }).at(-1);
  assert.equal(wide, "up/down move · space toggle · a all/none · enter continue · esc back · ? help · q quit");
  const eighty = frame(screen, initialState(screen), { columns: 80, rows: 16 }).at(-1);
  assert.equal(eighty, "up/down · space · a all/none · enter continue · esc back · ? help · q quit");
  const narrow = frame(screen, initialState(screen), { columns: 60, rows: 16 }).at(-1);
  assert.ok(visibleWidth(narrow) <= 60, narrow);
  assert.ok(!narrow.includes("..."), narrow);
  assert.match(narrow, /esc back · \? help · q quit$/);
  assert.match(narrow, /^up\/down · space · a · enter · /);
});

test("item 13 the header middle-elides a long target and keeps the source whole", () => {
  const longHeader = { command: "Install", step: 1, steps: 4, stepName: "Skills", target: LONG_TARGET, source: "f97179e*" };
  const lines = frame(plainScreen(), initialState(plainScreen()), { header: longHeader, columns: 60 });
  assert.equal(lines[0], "Install · step 1 of 4 · Skills");
  assert.ok(visibleWidth(lines[1]) <= 60, lines[1]);
  assert.match(lines[1], /^target C:\\Users\\.*\.\.\..*\.claude\\skills · source f97179e\*$/);
  const roomy = frame(plainScreen(), initialState(plainScreen()), { header: longHeader, columns: 120 });
  assert.equal(roomy[1], `target ${LONG_TARGET} · source f97179e*`);
});

test("item 16 the help notice shows the keys and glossary whole at 80x24 and fits 60x12", () => {
  const screen = plainScreen();
  const help = reduce(initialState(screen), KEY.HELP);
  const roomy = frame(help.screen, help, { columns: 80, rows: 24 });
  const text = roomy.join("\n");
  for (const term of ["Keys", "Words", "esc       go back", "on disk, not tracked", "yours, never overwritten"]) {
    assert.ok(text.includes(term), term);
  }
  assert.equal(roomy.at(-1), "up/down scroll · any other key goes back");
  const cramped = frame(help.screen, help, { columns: 60, rows: 12 });
  assert.ok(cramped.length <= 12, cramped.join("\n"));
  for (const line of cramped) assert.ok(visibleWidth(line) <= 60, line);
  assert.match(cramped.at(-1), /any other key goes back$/);
});
