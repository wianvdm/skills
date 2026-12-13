import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";

import { makeSandbox, write } from "../test-support.mjs";
import {
  commandShell, joinContinuation, renderCommand, tokenize, wrapCommand,
} from "./shell-command.mjs";

const WIDTHS = [40, 80, 120, undefined];
const TRANSCRIPT_SCRIPT = String.raw`C:\Users\user\AppData\Local\Temp\skills-accept-f8a8b63f\claude\skills\orchestrate\scripts\mcp.mjs`;
const NODE_PATH = String.raw`C:\Program Files\nodejs\node.exe`;
const POWERSHELL_TRANSCRIPT = `Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction Ignore; claude mcp add --scope user orchestrate -- '${NODE_PATH}' '${TRANSCRIPT_SCRIPT}' --harness claude-code`;
const POSIX_TRANSCRIPT = `env -u CLAUDE_CONFIG_DIR claude mcp add --scope user orchestrate -- '${NODE_PATH}' '${TRANSCRIPT_SCRIPT}' --harness claude-code`;

function shellQuote(value, shell) {
  if (shell === "powershell") return `'${value.replaceAll("'", "''")}'`;
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

const POWERSHELL_SYNTHETIC_SCRIPT = String.raw`C:\temp\skill's path\mcp.mjs`;
const POSIX_SYNTHETIC_SCRIPT = "/tmp/skill's path/mcp.mjs";
const CASES = [
  { name: "PowerShell transcript line 182", shell: "powershell", command: POWERSHELL_TRANSCRIPT, script: TRANSCRIPT_SCRIPT },
  { name: "POSIX transcript line 183", shell: "posix", command: POSIX_TRANSCRIPT, script: TRANSCRIPT_SCRIPT },
  {
    name: "PowerShell synthetic spaces and quotes",
    shell: "powershell",
    command: `$env:CLAUDE_CONFIG_DIR = 'C:\\temp\\profile'; claude mcp add --scope user orchestrate -- node ${shellQuote(POWERSHELL_SYNTHETIC_SCRIPT, "powershell")} --harness claude-code`,
    script: POWERSHELL_SYNTHETIC_SCRIPT,
  },
  {
    name: "POSIX synthetic spaces and quotes",
    shell: "posix",
    command: `CLAUDE_CONFIG_DIR='/tmp/profile' claude mcp add --scope user orchestrate -- node ${shellQuote(POSIX_SYNTHETIC_SCRIPT, "posix")} --harness claude-code`,
    script: POSIX_SYNTHETIC_SCRIPT,
  },
];

function assertRoundTrip({ command, shell, script }, width) {
  const original = tokenize(command, shell);
  const wrapped = wrapCommand(command, { width, shell });
  const joined = joinContinuation(wrapped, shell);
  assert.deepEqual(tokenize(joined, shell), original);
  assert.deepEqual(original.slice(-3), [script, "--harness", "claude-code"]);
  if (width === undefined || command.length <= width) assert.deepEqual(wrapped, [command]);
}

function realShellExecutable(shell, t) {
  if (shell === "posix") return "sh";
  if (process.platform === "win32") return "powershell.exe";
  t.skip("PowerShell real-shell check only runs on win32");
  return null;
}

function runEcho({ executable, shell, lines, env }) {
  const command = lines.join("\n");
  const args = shell === "powershell"
    ? ["-NoProfile", "-NonInteractive", "-Command", command]
    : ["-c", command];
  return spawnSync(executable, args, { encoding: "utf8", env, timeout: 20000, windowsHide: true });
}

test("commandShell identifies both shell forms", () => {
  assert.equal(commandShell(POWERSHELL_TRANSCRIPT), "powershell");
  assert.equal(commandShell(POWERSHELL_SYNTHETIC_SCRIPT), "posix");
  assert.equal(commandShell("$env:X = 'y'; claude"), "powershell");
  assert.equal(commandShell("claude; Remove-Item Env:CLAUDE_CONFIG_DIR"), "powershell");
  assert.equal(commandShell(POSIX_TRANSCRIPT), "posix");
});

test("renderCommand emits profile-aware cmd commands that wrap with caret continuations", () => {
  const command = renderCommand(["claude", "mcp", "add", "demo", "-e", "DEMO_STATE_DIR=C:/a path/state"], {
    shell: "cmd", configDir: "C:/a path/profile",
  });
  assert.equal(commandShell(command), "cmd");
  assert.match(command, /^set "CLAUDE_CONFIG_DIR=C:\/a path\/profile" && claude mcp add demo -e "DEMO_STATE_DIR=C:\/a path\/state"$/);
  const wrapped = wrapCommand(command, { width: 50, shell: "cmd" });
  assert.ok(wrapped.slice(0, -1).every((line) => line.endsWith(" ^")));
  assert.deepEqual(tokenize(joinContinuation(wrapped, "cmd"), "cmd"), tokenize(command, "cmd"));
  const unwrapped = renderCommand(["claude", "mcp", "list"], { shell: "cmd" });
  assert.equal(unwrapped, "claude mcp list");
});

test("an unwrapped PowerShell command uses backtick continuations and round-trips", () => {
  const command = renderCommand(["claude", "mcp", "add", "demo", "--", "a path/mcp.mjs"], { shell: "powershell" });
  const wrapped = wrapCommand(command, { width: 24, shell: "powershell" });
  assert.ok(wrapped.length > 1);
  assert.ok(wrapped.slice(0, -1).every((line) => line.endsWith(" `")));
  assert.deepEqual(tokenize(joinContinuation(wrapped, "powershell"), "powershell"), tokenize(command, "powershell"));
});

test("tokenize honours shell quotes and semicolons", () => {
  assert.deepEqual(tokenize("claude 'a''b' \"c d\"; next", "powershell"), ["claude", "a'b", "c d", ";", "next"]);
  assert.deepEqual(tokenize(`claude 'a b' "c d" 'x'"'"'y'; next`, "posix"), ["claude", "a b", "c d", "x'y", ";", "next"]);
});

test("wrapped lines fit their width and the rejoined command preserves --harness", () => {
  const command = "claude mcp add --scope user orchestrate -- node script.mjs --harness claude-code";
  for (const width of [40, 80]) {
    const lines = wrapCommand(command, { width, shell: "posix" });
    for (const line of lines) assert.ok(line.length <= width, line);
    assert.deepEqual(tokenize(joinContinuation(lines, "posix")), tokenize(command));
    assert.deepEqual(tokenize(joinContinuation(lines, "posix")).slice(-2), ["--harness", "claude-code"]);
  }
});

test("PowerShell commands with a long profile path round-trip at 64 columns", () => {
  const command = renderCommand([
    "claude", "mcp", "add", "--scope", "user", "orchestrate", "--", NODE_PATH, TRANSCRIPT_SCRIPT, "--harness", "claude-code",
  ], {
    shell: "powershell",
    configDir: String.raw`C:\Users\user\AppData\Local\Temp\skills-tui-pty-KKlxR2\work\full-install\claude`,
  });
  const wrapped = wrapCommand(command, { width: 64, shell: "powershell" });
  assert.ok(wrapped.length > 1);
  assert.deepEqual(tokenize(joinContinuation(wrapped, "powershell"), "powershell"), tokenize(command, "powershell"));
  assert.ok(wrapped.some((line) => line.length > 64));
});

test("PowerShell setup commands with a configured profile round-trip at 64 and 80 columns", () => {
  const command = renderCommand(tokenize("claude mcp add --scope user orchestrate -- node 'a path/mcp.mjs' --harness claude-code"), {
    shell: "powershell",
    configDir: String.raw`C:\Temp\installer-round-trip\a profile with spaces\claude`,
  });
  for (const width of [64, 80]) {
    const wrapped = wrapCommand(command, { width, shell: "powershell" });
    assert.ok(wrapped.length > 1);
    assert.ok(wrapped.slice(0, -1).every((line) => line.endsWith(" `")));
    assert.deepEqual(tokenize(joinContinuation(wrapped, "powershell"), "powershell"), tokenize(command, "powershell"));
  }
});

for (const fixture of CASES) {
  for (const width of WIDTHS) {
    test(`${fixture.name} round-trips at width ${width ?? "unbounded"}`, () => {
      assertRoundTrip(fixture, width);
    });
  }
}

for (const fixture of CASES) {
  test(`${fixture.name} preserves argv through the real shell`, (t) => {
    const executable = realShellExecutable(fixture.shell, t);
    if (!executable) return;
    const box = makeSandbox("shell-command-");
    t.after(box.cleanup);
    const echoPath = path.join(box.root, "arg echo.mjs");
    write(box.root, "arg echo.mjs", "process.stdout.write(JSON.stringify(process.argv.slice(2)));\n");
    const command = fixture.command.replace(/\bclaude\b/, `node ${shellQuote(echoPath, fixture.shell)}`);
    const tokens = tokenize(command, fixture.shell);
    const nodeIndex = tokens.indexOf("node");
    assert.notEqual(nodeIndex, -1);
    const expected = tokens.slice(nodeIndex + 2);
    for (const width of WIDTHS) {
      const lines = wrapCommand(command, { width, shell: fixture.shell });
      const result = runEcho({ executable, shell: fixture.shell, lines, env: box.env });
      if (result.error?.code === "ENOENT") {
        t.skip(`${executable} is unavailable`);
        return;
      }
      assert.equal(result.status, 0, result.stderr || result.error?.message);
      assert.deepEqual(JSON.parse(result.stdout.trim()), expected);
    }
  });
}
