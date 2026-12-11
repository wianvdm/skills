import test from "node:test";
import assert from "node:assert/strict";

import { renderComparison, renderResult, renderVersions } from "./output.mjs";
import { joinContinuation, renderCommand, tokenize } from "./shell-command.mjs";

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
  assert.match(output, /alpha: unavailable; Malformed metadata; skipped\./);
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
    "alpha: setup register: skipped; register fixture",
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
