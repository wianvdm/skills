import test from "node:test";
import assert from "node:assert/strict";

import { renderComparison, renderResult } from "./output.mjs";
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
