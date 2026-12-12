import test from "node:test";
import assert from "node:assert/strict";

import {
  questionText, cliConfigureHint, reasonText, renderComparison, renderPlan, renderResult, renderStatus, renderVersions, STATE_WORDS,
} from "./output.mjs";
import { setupOptions } from "./tui-prompter.mjs";
import { joinContinuation, renderCommand, tokenize } from "./shell-command.mjs";
import { createPalette } from "./tui/color.mjs";
import { renderOutput } from "./tui/render.mjs";

const COMMAND = "claude mcp add --scope user orchestrate -- node 'a path/mcp.mjs' --harness claude-code";
const TEST_WIDTHS = [60, 80, 120];
const RESULT = {
  results: [],
  setup: {
    alpha: {
      external: [{ id: "register", status: "skipped", detail: "register fixture", commands: [{ shell: "posix", text: COMMAND }], undo: [], env: {} }],
    },
  },
  exit: 1,
};

function commandLines(output, label = "run") {
  const lines = output.trimEnd().split("\n");
  const labelIndex = lines.indexOf(`  ${label}:`);
  assert.notEqual(labelIndex, -1, output);
  const exitIndex = lines.indexOf("Exit: 1", labelIndex);
  assert.notEqual(exitIndex, -1, output);
  return lines.slice(labelIndex + 1, exitIndex);
}

for (const columns of TEST_WIDTHS) {
  test(`renderResult wraps result commands at ${columns} columns`, () => {
    const output = renderResult(RESULT, { columns, platform: "posix" });
    const wrapped = commandLines(output);
    assert.ok(wrapped.length > 0);
    assert.ok(wrapped.every((line) => line.length <= columns), output);
    assert.equal(joinContinuation(wrapped, "posix"), COMMAND);
    assert.match(joinContinuation(wrapped, "posix"), /mcp\.mjs' --harness/);
  });
}

test("RV1 R3 printed result output soft-wraps an overlong PowerShell path", () => {
  const longPath = String.raw`C:\Users\Wian\AppData\Local\Temp\installer-e2e-long\orchestrate-state`;
  const command = `claude mcp add --scope user orchestrate -- node '${longPath}' --harness claude-code`;
  const result = structuredClone(RESULT);
  result.setup.alpha.external[0].commands = [{ shell: "powershell", text: command }];
  const columns = 40;
  const lines = renderResult(result, { columns, platform: "win32" }).trimEnd().split("\n");
  const printed = renderOutput({
    header: null,
    lines: lines.map((text) => ({ text, wrap: true })),
    columns,
    rows: 24,
    palette: createPalette(false),
  });
  const output = printed.join("\n");
  assert.ok(printed.some((line) => line.includes(longPath)), output);
  const wrapped = commandLines(output);
  assert.deepEqual(tokenize(joinContinuation(wrapped, "powershell"), "powershell"), tokenize(command, "powershell"));
});

test("renderComparison shares the installer notice and reports unavailable reasons", () => {
  const output = renderComparison({
    installer: { local: "1.1.0", remote: "1.2.0", changed: true },
    source: { url: "file:///fixture.git", commit: "abc" },
    skills: [
      { name: "alpha", installed: "v1", available: null, changed: false, status: "unavailable", reason: "Malformed metadata; skipped." },
      { name: "beta", installed: "v1", available: "v1", changed: false },
    ],
  });
  assert.match(output, /Installer 1\.1\.0 -> 1\.2\.0 available:/);
  assert.match(output, /alpha: unavailable · Malformed metadata; skipped\./);
  assert.match(output, /beta: up to date \(v1\)/);
});

test("renderResult prints only the requested platform shell and retains every JSON variant", () => {
  const result = structuredClone(RESULT);
  const tokens = tokenize(COMMAND);
  const commands = ["powershell", "cmd", "posix"].map((shell) => ({
    shell,
    text: renderCommand(tokens, { shell, configDir: "C:/profile" }),
  }));
  result.setup.alpha.external[0].commands = commands;
  const windows = renderResult(result, { columns: 120, platform: "win32" });
  assert.equal((windows.match(/  run:/g) ?? []).length, 1);
  assert.match(windows, /\$env:CLAUDE_CONFIG_DIR/);
  assert.doesNotMatch(windows, /set "CLAUDE_CONFIG_DIR|CLAUDE_CONFIG_DIR=C:\/profile/);
  const posix = renderResult(result, { columns: 120, platform: "linux" });
  assert.equal((posix.match(/  run:/g) ?? []).length, 1);
  assert.match(posix, /CLAUDE_CONFIG_DIR=C:\/profile/);
  assert.doesNotMatch(posix, /Remove-Item|set "CLAUDE_CONFIG_DIR/);
  assert.equal(result.setup.alpha.external[0].commands.length, 3);

  const unset = structuredClone(RESULT);
  unset.setup.alpha.external[0].commands = [{ shell: "powershell", text: COMMAND }];
  const unwrapped = renderResult(unset, { columns: 120, platform: "win32" });
  assert.equal((unwrapped.match(/  run:/g) ?? []).length, 1);
  assert.doesNotMatch(unwrapped, /CLAUDE_CONFIG_DIR|Remove-Item|env -u/);
});

test("MUST 5 renderResult retains plan versions without adding result JSON fields", () => {
  const result = { results: [{ name: "alpha", status: "applied" }], notices: [], exit: 0 };
  const plan = { skills: [{ name: "alpha", version: { from: "v1.0.0", to: "v1.1.0" } }] };
  const output = renderResult(result, { columns: null, plan });
  assert.match(output, /alpha: applied · v1\.0\.0 -> v1\.1\.0/);
  assert.deepEqual(result, { results: [{ name: "alpha", status: "applied" }], notices: [], exit: 0 });
});

test("Versions aligns skill, installed, and new columns", () => {
  const lines = renderVersions({
    installer: { changed: false },
    skills: [
      { name: "a", installed: "v1.0.0", available: "v1.1.0", changed: true },
      { name: "longer-skill", installed: "v2.0.0", available: "v2.0.0", changed: false },
    ],
  });
  assert.equal(lines[0], "Skill         Installed  New");
  assert.equal(lines[1].indexOf("v1.0.0"), lines[0].indexOf("Installed"));
  assert.equal(lines[1].indexOf("v1.1.0"), lines[0].indexOf("New"));
  assert.equal(lines[2].indexOf("up to date"), lines[0].indexOf("New"));
});

test("MUST 8 Next numbers restart and points preset examples at Configure", () => {
  const output = renderResult({
    results: [{ name: "council", status: "applied" }],
    notices: [
      "Restart Claude Code to load skill changes.",
      "council: copy assets/preset.example.md to presets/<name>.md",
    ],
    exit: 0,
  }, { columns: null });
  assert.match(output, /Next\n  1\. Restart Claude Code to load skill changes\.\n  2\. Optional: council has a preset example\. Choose Configure to copy it\./);
  const commandOutput = renderResult({
    results: [{ name: "council", status: "applied" }],
    notices: ["council: copy assets/preset.example.md to presets/<name>.md"],
    exit: 0,
  }, { columns: null, configureHint: cliConfigureHint });
  assert.match(commandOutput, /1\. Optional: council has a preset example\. Run `skills configure council` to copy it\./);
});

test("human results filter MCP reconnect unless external setup changed", () => {
  const result = {
    results: [{ name: "alpha", status: "applied" }],
    notices: ["Restart Claude Code to load skill changes.", "Reconnect Claude Code MCP clients after changing external setup."],
    exit: 0,
  };
  assert.doesNotMatch(renderResult(result, { columns: null }), /Reconnect Claude Code/);
  assert.match(renderResult(result, { columns: null, externalChanged: true }), /Reconnect Claude Code/);
  assert.deepEqual(result.notices, [
    "Restart Claude Code to load skill changes.",
    "Reconnect Claude Code MCP clients after changing external setup.",
  ]);
});

test("MUST 8 a declined apply says it cancelled without changes", () => {
  assert.equal(renderResult(null), "Cancelled. Nothing was changed.\n");
});

test("renderResult keeps non-TTY commands inline and unwrapped", () => {
  const result = structuredClone(RESULT);
  result.setup.alpha.external[0].undo = [{ shell: "posix", text: COMMAND }];
  assert.equal(renderResult(result, { columns: null, platform: "posix" }), [
    "alpha: setup register: skipped · register fixture",
    `  run: ${COMMAND}`,
    `  undo: ${COMMAND}`,
    "Exit: 1",
    "",
  ].join("\n"));
});

test("P1 Next lists the restart notice first without reordering result notices", () => {
  const result = {
    results: [{ name: "council", status: "applied" }],
    notices: [
      "council: copy assets/preset.example.md to presets/<name>.md",
      "Restart Claude Code to load skill changes.",
    ],
    exit: 0,
  };
  const output = renderResult(result, { columns: null });
  assert.match(output, /Next\n  1\. Restart Claude Code to load skill changes\.\n  2\. Optional: council has a preset example\./);
  assert.deepEqual(result.notices, [
    "council: copy assets/preset.example.md to presets/<name>.md",
    "Restart Claude Code to load skill changes.",
  ]);
});

function planSkill(overrides) {
  return {
    name: "alpha", action: "adopt", state: "unmanaged", reason: "adopt existing folder",
    version: { from: null, to: "v1.1.0", label: "same" }, ops: [], conflicts: [], extras: ["extra.txt"],
    userOwned: ["presets/mine.md"], notices: [], needs: null,
    snapshots: [{ from: "skill", files: ["a.txt"], pinned: true, reason: "snapshot" }],
    pending: { delete: true, replace: [{ path: "a.txt" }, { path: "b.txt" }] },
    ...overrides,
  };
}

function planDocument(skills, overrides = {}) {
  return { command: "install", target: "C:/skills", source: { commit: "abc" }, fingerprint: "f", skills, exit: 1, ...overrides };
}

test("renderPlan speaks the glossary and leaves internal values to --json", () => {
  const output = renderPlan(planDocument([planSkill({
    needs: { flag: "--adopt", question: "Snapshot and adopt this skill?", options: ["snapshot", "leave"] },
  })]));
  assert.match(output, /alpha: take over \(on disk, not tracked\) · take over the existing folder/);
  assert.match(output, /saved copy of your files: 1 file · kept until you delete it · before take over/);
  assert.match(output, /clear the new version waiting/);
  assert.match(output, /new version waiting \(2 files\)/);
  assert.match(output, /not part of the skill, left alone: extra\.txt/);
  assert.match(output, /yours, never overwritten: presets\/mine\.md/);
  assert.match(output, /decision: What should happen to your copy\? \[--adopt\]/);
  assert.doesNotMatch(output, /unmanaged|snapshot|adopt this|upstream|user-owned|extras:|pending/i);
});

test("renderPlan names held skills, deleted saved copies and an up-to-date plan", () => {
  const held = renderPlan(planDocument([planSkill({
    action: "hold", state: "held", reason: "keep local files", snapshots: [], pending: null, extras: [], userOwned: [],
  })]));
  assert.match(held, /^alpha: update skipped \(your changes kept\)$/m);
  assert.doesNotMatch(held, /update skipped \(update skipped/);
  const prune = renderPlan(planDocument([], { prune: { olderThanDays: 30, includePinned: false, candidates: [] } }));
  assert.match(prune, /Delete saved copies older than 30 days, not deleting those kept until you delete them/);
  assert.match(prune, /No saved copies match\./);
  assert.match(renderPlan(planDocument([], { exit: 0 })), /Everything is up to date\./);
  assert.match(renderPlan(planDocument([], { exit: 2 })), /No skills selected\./);
  const deleted = renderResult({ results: [], removed: [{ skill: "alpha", id: "1" }], exit: 0 });
  assert.match(deleted, /deleted saved copy alpha\/1/);
});

test("renderPlan keeps the action when the state only shares its first letters", () => {
  const output = renderPlan(planDocument([planSkill({
    action: "install", state: "clean", reason: "apply released files", snapshots: [], pending: null, extras: [], userOwned: [],
  })]));
  assert.match(output, /^alpha: install \(installed\) · apply the source files$/m);
});

test("renderStatus names states, flags and saved copies in glossary words", () => {
  const skill = {
    name: "alpha", state: "unmanaged", held: true, retired: false, edited: false, incomplete: false,
    pendingSetup: ["register"], version: { installed: null, source: "v1" },
    snapshots: [{ id: "1", pinned: true, created_at: "2026-01-01T00:00:00Z", bytes: 5 }],
  };
  const output = renderStatus({
    target: "C:/skills", source: { commit: "abc" }, record: { status: "ok" }, skills: [skill], snapshotBytes: 5,
  }, { env: { NO_COLOR: "1" }, stream: { isTTY: false } });
  assert.match(output, /alpha\s+on disk, not tracked\s+none\s+v1\s+update skipped \(your changes kept\), setup step to finish: register/);
  assert.match(output, /saved copy 1 · 2026-01-01T00:00:00Z · 5 bytes · kept until you delete it/);
  assert.match(output, /Saved copies use 5 bytes/);
  assert.doesNotMatch(output, /unmanaged|snapshot|held/i);
});

test("renderResult names a pending setup step to finish and a declined one", () => {
  const external = (status) => ({ setup: { alpha: { external: [{ id: "register", status, detail: "d", commands: [], undo: [], env: {} }] } }, exit: 1 });
  assert.match(renderResult(external("pending"), { columns: null }), /alpha: setup step to finish: register · d/);
  assert.match(renderResult(external("declined"), { columns: null }), /alpha: setup register: never ask again · d/);
  assert.match(renderResult(external("skipped"), { columns: null }), /alpha: setup register: skipped · d/);
});

test("R1 R3 R4 R9 display wording maps questions and reasons to glossary words", () => {
  assert.equal(questionText("Skill is busy; update anyway?"), "Skill is busy · update anyway?");
  assert.equal(questionText("snapshot required"), "saved copy required");
  assert.equal(questionText("snapshot not found"), "saved copy not found");
  assert.equal(questionText("unknown skill or snapshot"), "unknown skill or saved copy");
  assert.equal(reasonText("linked"), "linked folder");
  assert.equal(reasonText("busy"), "skill is busy");
  assert.equal(reasonText("downgrade"), "older than the installed version");
  assert.equal(reasonText("major upgrade"), "new major version");
});

test("R6 R7 status flags and the held state use glossary words", () => {
  assert.equal(STATE_WORDS.held, "update skipped (your changes kept)");
  const skill = {
    name: "alpha", state: "clean", held: false, retired: true, edited: true, incomplete: true,
    pendingSetup: [], version: { installed: "v1", source: "v1" }, snapshots: [],
  };
  const output = renderStatus({
    target: "C:/skills", source: { commit: "abc" }, record: { status: "ok" }, skills: [skill], snapshotBytes: 0,
  }, { env: { NO_COLOR: "1" }, stream: { isTTY: false } });
  assert.match(output, /no longer offered, you edited it, install unfinished/);
});

test("R8 an interrupted item reads as stopped in human output only", () => {
  const result = { results: [{ name: "beta", status: "interrupted", error: "Interrupted before apply." }], notices: [], exit: 130 };
  assert.match(renderResult(result, { columns: null }), /beta: stopped · Stopped\. Nothing is left half-written\./);
  assert.equal(result.results[0].error, "Interrupted before apply.");
});

test("R15 setupOptions takes the payload kind", () => {
  assert.deepEqual(setupOptions("undo").map((option) => option.value), ["recheck", "leave", "cancel"]);
  assert.deepEqual(setupOptions("external").map((option) => option.value), ["recheck", "skip", "decline"]);
});

test("renderComparison and renderVersions mark a downgrade row", () => {
  const report = {
    installer: { local: "1.1.0", remote: "1.1.0", changed: false },
    source: { path: "/src", commit: "abc" },
    skills: [{ name: "alpha", installed: "v2.0.0", available: "v1.0.0", changed: true, status: "downgrade" }],
  };
  assert.match(renderComparison(report), /alpha: v2\.0\.0 -> v1\.0\.0 \[downgrade\]\n/);
  assert.match(renderVersions(report).join("\n"), /v1\.0\.0 \[downgrade\]/);
});
