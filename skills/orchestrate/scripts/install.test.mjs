import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const SCRIPT = fileURLToPath(new URL("./install.mjs", import.meta.url));
const SKILL_DIR = dirname(dirname(SCRIPT));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "orchestrate-install-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const home = join(root, "home space");
  const skillDir = join(root, "skill space");
  mkdirSync(join(home, ".claude"), { recursive: true });
  mkdirSync(join(home, ".claude-personal"), { recursive: true });
  mkdirSync(join(skillDir, "scripts", "core"), { recursive: true });
  mkdirSync(join(skillDir, "adapters", "harness"), { recursive: true });
  copyFileSync(SCRIPT, join(skillDir, "scripts", "install.mjs"));
  copyFileSync(
    join(SKILL_DIR, "scripts", "core", "harness.mjs"),
    join(skillDir, "scripts", "core", "harness.mjs"),
  );
  cpSync(
    join(SKILL_DIR, "adapters", "harness"),
    join(skillDir, "adapters", "harness"),
    { recursive: true },
  );
  writeFileSync(join(skillDir, "scripts", "mcp.mjs"), "// registration target\n");
  return { root, home, skillDir, script: join(skillDir, "scripts", "install.mjs") };
}

function listing(path) {
  return readdirSync(path, { recursive: true }).map(String).sort();
}

function run({ home, script }, args = [], environment = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("ORCHESTRATE_")),
  );
  Object.assign(env, { HOME: home, USERPROFILE: home }, environment);
  const result = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
  assert.equal(result.error, undefined);
  return result;
}

test("claude-code text prints both profiles, project entry, permission and reconnect", (t) => {
  const context = fixture(t);
  const before = listing(context.home);
  const result = run(context, ["--harness", "claude-code"], {
    ORCHESTRATE_STATE_DIR: join(context.root, "state space"),
    ORCHESTRATE_HISTORY_DIR: join(context.root, "history"),
    UNRELATED: "not forwarded",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /claude mcp add --scope user orchestrate/);
  assert.match(result.stdout, /-e '?ORCHESTRATE_STATE_DIR=/);
  assert.match(result.stdout, /-e '?ORCHESTRATE_HISTORY_DIR=/);
  assert.doesNotMatch(result.stdout, /UNRELATED/);
  assert.match(result.stdout, /Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction Ignore; claude mcp add/);
  assert.match(result.stdout, /env -u CLAUDE_CONFIG_DIR claude mcp add/);
  assert.match(result.stdout, /\$env:CLAUDE_CONFIG_DIR = /);
  assert.match(result.stdout, /; Remove-Item Env:CLAUDE_CONFIG_DIR\r?\n/);
  assert.match(result.stdout, /CLAUDE_CONFIG_DIR=/);
  assert.match(result.stdout, /Project \.mcp\.json entry:/);
  assert.match(result.stdout, /mcp__orchestrate__\*/);
  assert.match(result.stdout, /\/mcp to connect/);
  assert.equal(result.stdout.split("claude mcp add").length - 1, 4);
  assert.deepEqual(listing(context.home), before);
});

test("claude-code JSON forwards only allowlisted ORCHESTRATE variables and quotes spaced paths", (t) => {
  const context = fixture(t);
  const before = listing(context.home);
  const environment = {
    ORCHESTRATE_STATE_DIR: join(context.root, "state space"),
    ORCHESTRATE_WAIT_MS: "25",
    ORCHESTRATE_EMPTY: "",
  };
  const result = run(context, ["--harness", "claude-code", "--json"], environment);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.harness, "claude-code");
  assert.deepEqual(output.entry.env, {
    ORCHESTRATE_STATE_DIR: environment.ORCHESTRATE_STATE_DIR,
    ORCHESTRATE_WAIT_MS: "25",
  });
  assert.equal(output.entry.command, process.execPath);
  assert.deepEqual(output.entry.args, [join(context.skillDir, "scripts", "mcp.mjs"), "--harness", "claude-code"]);
  assert.equal(output.commands.length, 4);
  assert.match(output.commands[0], /^Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction Ignore; claude mcp add/);
  assert.doesNotMatch(output.commands[0], /\$env:CLAUDE_CONFIG_DIR/);
  assert.match(output.commands[1], /^env -u CLAUDE_CONFIG_DIR claude mcp add/);
  assert.doesNotMatch(output.commands[1], /^CLAUDE_CONFIG_DIR=/);
  assert.match(output.commands[2], /^\$env:CLAUDE_CONFIG_DIR = /);
  assert.match(output.commands[2], /; Remove-Item Env:CLAUDE_CONFIG_DIR$/);
  assert.match(output.commands[3], /^CLAUDE_CONFIG_DIR=/);
  assert.equal(output.permission, "mcp__orchestrate__*");
  assert.ok(output.commands.every((command) => command.includes(`'${join(context.skillDir, "scripts", "mcp.mjs")}'`)));
  assert.deepEqual(listing(context.home), before);
});

test("generic prints a stdio entry in text and JSON", (t) => {
  const context = fixture(t);
  const before = listing(context.home);
  const text = run(context, ["--harness", "generic"], { ORCHESTRATE_WAIT_MS: "10" });
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /"command"/);
  assert.match(text.stdout, /Any stdio MCP client can use this entry\./);
  const json = JSON.parse(run(context, ["--harness", "generic", "--json"], { ORCHESTRATE_WAIT_MS: "10" }).stdout);
  assert.equal(json.harness, "generic");
  assert.deepEqual(json.entry.env, { ORCHESTRATE_WAIT_MS: "10" });
  assert.deepEqual(json.entry.args, [join(context.skillDir, "scripts", "mcp.mjs"), "--harness", "generic"]);
  assert.deepEqual(json.commands, []);
  assert.equal(json.permission, null);
  assert.deepEqual(listing(context.home), before);
});

test("absent or unknown harness auto-detects claude on PATH", (t) => {
  const context = fixture(t);
  const bin = join(context.root, "bin");
  mkdirSync(bin);
  const executable = join(bin, process.platform === "win32" ? "claude.cmd" : "claude");
  writeFileSync(executable, "");
  if (process.platform !== "win32") chmodSync(executable, 0o755);
  for (const args of [[], ["--harness", "future-harness"]]) {
    const detected = JSON.parse(run(context, [...args, "--json"], { PATH: bin }).stdout);
    assert.equal(detected.harness, "claude-code");
    assert.deepEqual(detected.entry.args, [join(context.skillDir, "scripts", "mcp.mjs")]);
  }
  const generic = JSON.parse(run(context, ["--json"], { PATH: join(context.root, "empty") }).stdout);
  assert.equal(generic.harness, "generic");
  assert.deepEqual(generic.entry.args, [join(context.skillDir, "scripts", "mcp.mjs")]);
});

test("F-006: sensitive ORCHESTRATE names fail setup without exposing values", (t) => {
  const context = fixture(t);
  const secret = "fixture-secret-value";
  const result = run(context, ["--json"], { ORCHESTRATE_X_TOKEN: secret });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /ORCHESTRATE_X_TOKEN/);
  assert.doesNotMatch(result.stderr, new RegExp(secret));
  assert.doesNotMatch(result.stdout, new RegExp(secret));
});

test("a new adapter folder supplies detection and registration without core edits", (t) => {
  const context = fixture(t);
  const fakeDir = join(context.skillDir, "adapters", "harness", "fake");
  mkdirSync(fakeDir);
  const generic = JSON.parse(readFileSync(join(SKILL_DIR, "adapters", "harness", "generic", "adapter.json"), "utf8"));
  generic.id = "fake";
  generic.priority = 20;
  writeFileSync(join(fakeDir, "adapter.json"), JSON.stringify(generic));
  copyFileSync(join(SKILL_DIR, "adapters", "harness", "generic", "note.md"), join(fakeDir, "note.md"));
  writeFileSync(join(fakeDir, "register.mjs"), `import { join } from "node:path";
export function detect(env) { return env.FAKE_HARNESS === "yes"; }
export function registration({ skillDir, nodePath, env }) {
  return { type: "stdio", command: nodePath, args: [join(skillDir, "scripts", "mcp.mjs")], env };
}
export function instructions() { return { commands: [], permission: null, text: "fake" }; }
`);
  const result = run(context, ["--json"], { FAKE_HARNESS: "yes", PATH: join(context.root, "empty") });
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.harness, "fake");
  assert.deepEqual(output.entry.args, [join(context.skillDir, "scripts", "mcp.mjs")]);
  assert.deepEqual(output.commands, []);
  assert.equal(output.permission, null);
});

test("no profile directories produces no registration commands and writes nothing", (t) => {
  const context = fixture(t);
  rmSync(join(context.home, ".claude"), { recursive: true });
  rmSync(join(context.home, ".claude-personal"), { recursive: true });
  const before = listing(context.home);
  const result = run(context, ["--harness", "claude-code"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No ~\/\.claude or ~\/\.claude-personal profile directory found\./);
  assert.doesNotMatch(result.stdout, /claude mcp add/);
  assert.deepEqual(listing(context.home), before);
});

test("unknown flags fail without writing", (t) => {
  const context = fixture(t);
  const before = listing(context.home);
  const result = run(context, ["--register"]);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /ERROR: unknown argument: --register/);
  assert.deepEqual(listing(context.home), before);
});
