import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

import { makeSandbox } from "../test-support.mjs";
import { runExternalStep, runSetup } from "./setup-runner.mjs";
import { defaultSetup } from "./setup-schema.mjs";

const NOW = new Date("2026-12-09T10:00:00.000Z");
const NODE_CHECK = { id: "node", type: "check", kind: "command", name: "node", description: "d" };

function externalStep() {
  return {
    id: "register",
    type: "external",
    description: "register fixture",
    probe: {
      kind: "json-key",
      file: "{claudeJson}",
      keyPath: ["mcpServers", "demo"],
      expect: { command: "{node}", args: ["{skillDir}/scripts/server.mjs", "--harness", "claude-code"] },
      forwardEnv: { names: ["DEMO_STATE_DIR", "DEMO_WAIT_MS"] },
    },
    command: ["claude", "mcp", "add", "--scope", "user", "demo", "{forwardEnv:-e}", "--", "{node}", "{skillDir}/scripts/server.mjs", "--harness", "claude-code"],
    undo: ["claude", "mcp", "remove", "demo", "-s", "user"],
  };
}

function fixture(t) {
  const sandbox = makeSandbox("runner-");
  t.after(sandbox.cleanup);
  const skillDir = join(sandbox.repo, "skills", "demo");
  mkdirSync(skillDir, { recursive: true });
  const sourceSkill = { name: "demo", dir: skillDir, setup: { ...defaultSetup(), steps: [externalStep()] } };
  return { sandbox, sourceSkill };
}

function context(sandbox, env = sandbox.env) {
  return { skill: "demo", target: sandbox.target, configDir: sandbox.configDir, home: sandbox.home, env };
}

function runnerOptions({ sandbox, sourceSkill, ...rest }) {
  return {
    skill: "demo", sourceSkill, entry: null, mode: "applied", target: sandbox.target,
    configDir: sandbox.configDir, env: sandbox.env, now: NOW, ...rest,
  };
}

function expectedRegistration(sandbox, env = sandbox.env) {
  const forwarded = Object.fromEntries(["DEMO_STATE_DIR", "DEMO_WAIT_MS"]
    .filter((name) => env[name] !== undefined)
    .map((name) => [name, env[name]]));
  return {
    command: process.execPath,
    args: [join(sandbox.target, "demo", "scripts", "server.mjs"), "--harness", "claude-code"],
    env: forwarded,
  };
}

function writeRegistration(sandbox, registered, { home = false } = {}) {
  const file = join(home ? sandbox.home : sandbox.configDir, ".claude.json");
  writeFileSync(file, JSON.stringify({ numStartups: 3, mcpServers: registered === undefined ? {} : { demo: registered } }));
}

function probe(sandbox, env = sandbox.env) {
  return runExternalStep({ step: externalStep(), context: context(sandbox, env) });
}

test("json-key absent renders PowerShell, cmd and POSIX commands with forwarded env and undo", async (t) => {
  const { sandbox } = fixture(t);
  const env = {
    ...sandbox.env,
    DEMO_STATE_DIR: join(sandbox.root, "demo state"),
    DEMO_WAIT_MS: "50",
    DEMO_UNLISTED: "not-forwarded",
    DEMO_API_KEY: "never-expose-this",
  };
  const outcome = await probe(sandbox, env);
  assert.equal(outcome.state, "absent");
  assert.equal(outcome.commands.length, 3);
  assert.deepEqual(outcome.commands.map((command) => command.shell), ["powershell", "cmd", "posix"]);
  assert.match(outcome.commands[0].text, /^\$env:CLAUDE_CONFIG_DIR = .*; claude mcp add/);
  assert.match(outcome.commands[1].text, /^set "CLAUDE_CONFIG_DIR=.*" && claude mcp add/);
  assert.match(outcome.commands[2].text, /^CLAUDE_CONFIG_DIR=.* claude mcp add/);
  for (const command of outcome.commands) {
    assert.match(command.text, /-e ["']?DEMO_STATE_DIR=/);
    assert.match(command.text, /DEMO_WAIT_MS=50/);
    assert.match(command.text, /--harness claude-code/);
    assert.doesNotMatch(command.text, /DEMO_UNLISTED|not-forwarded|DEMO_API_KEY|never-expose-this/);
  }
  assert.deepEqual(outcome.env, { DEMO_STATE_DIR: join(sandbox.root, "demo state"), DEMO_WAIT_MS: "50" });
  assert.doesNotMatch(JSON.stringify(outcome), /DEMO_UNLISTED|not-forwarded|DEMO_API_KEY|never-expose-this/);
  assert.equal(outcome.undo.length, 3);
  assert.ok(outcome.undo.every((command) => command.text.includes("claude mcp remove demo -s user")));
});

test("json-key current compares paths, arguments and forwarded env but ignores unrelated env", async (t) => {
  const { sandbox } = fixture(t);
  const expected = expectedRegistration(sandbox);
  writeRegistration(sandbox, { ...expected, env: { ...expected.env, UNRELATED: "ignored" } });
  const outcome = await probe(sandbox);
  assert.equal(outcome.state, "current");
  assert.deepEqual(outcome.commands, []);
  assert.equal(outcome.undo.length, 3);
});

test("json-key ignores unlisted registered secrets without reporting their names or values", async (t) => {
  const { sandbox } = fixture(t);
  const expected = expectedRegistration(sandbox);
  writeRegistration(sandbox, {
    ...expected,
    env: { ...expected.env, DEMO_API_KEY: "registered-secret", DEMO_UNLISTED: "registered-extra" },
  });
  const outcome = await probe(sandbox);
  assert.equal(outcome.state, "current");
  assert.doesNotMatch(JSON.stringify(outcome), /DEMO_API_KEY|registered-secret|DEMO_UNLISTED|registered-extra/);
});

test("json-key reads home config when CLAUDE_CONFIG_DIR is unset", async (t) => {
  const { sandbox } = fixture(t);
  const env = { ...sandbox.env };
  delete env.CLAUDE_CONFIG_DIR;
  const absent = await probe(sandbox, env);
  assert.equal(absent.commands.length, 1);
  assert.equal(absent.commands[0].shell, process.platform === "win32" ? "powershell" : "posix");
  assert.doesNotMatch(absent.commands[0].text, /CLAUDE_CONFIG_DIR/);
  writeRegistration(sandbox, expectedRegistration(sandbox, env), { home: true });
  const outcome = await probe(sandbox, env);
  assert.equal(outcome.state, "current");
  assert.equal(outcome.undo.length, 1);
  assert.equal(outcome.undo[0].text, "claude mcp remove demo -s user");
});

test("json-key drifted names missing binaries, different arguments and stale forwarded env", async (t) => {
  const { sandbox } = fixture(t);
  const expected = expectedRegistration(sandbox);
  writeRegistration(sandbox, { ...expected, command: join(sandbox.root, "gone", "node") });
  const missing = await probe(sandbox);
  assert.equal(missing.state, "drifted");
  assert.match(missing.detail, /no longer exists/);
  assert.match(missing.detail, /undo command first/);
  assert.equal(missing.commands.length, 3);

  writeRegistration(sandbox, { ...expected, args: [expected.args[0]] });
  assert.match((await probe(sandbox)).detail, /arguments differ/);

  const env = { ...sandbox.env, DEMO_STATE_DIR: join(sandbox.root, "current") };
  writeRegistration(sandbox, { ...expectedRegistration(sandbox, env), env: { DEMO_STATE_DIR: join(sandbox.root, "stale") } });
  const stale = await probe(sandbox, env);
  assert.equal(stale.state, "drifted");
  assert.match(stale.detail, /DEMO_STATE_DIR/);
});

test("json-key rethrows non-ENOENT path resolution failures", async (t) => {
  const { sandbox } = fixture(t);
  const expected = expectedRegistration(sandbox);
  writeRegistration(sandbox, { ...expected, args: ["invalid\0path", "--harness", "claude-code"] });
  await assert.rejects(probe(sandbox), (error) => error.code !== "ENOENT");
});

test("json-key foreign points outside skillDir and never offers install commands", async (t) => {
  const { sandbox } = fixture(t);
  const expected = expectedRegistration(sandbox);
  writeRegistration(sandbox, { ...expected, args: [join(sandbox.root, "dev", "server.mjs"), "--harness", "claude-code"] });
  const outcome = await probe(sandbox);
  assert.equal(outcome.state, "foreign");
  assert.deepEqual(outcome.commands, []);
  assert.equal(outcome.undo.length, 3);
});

test("json-key unknown covers unreadable JSON and wrong registration shapes", async (t) => {
  const { sandbox } = fixture(t);
  const file = join(sandbox.configDir, ".claude.json");
  writeFileSync(file, "{ not json");
  assert.equal((await probe(sandbox)).state, "unknown");
  writeRegistration(sandbox, { type: "stdio" });
  assert.equal((await probe(sandbox)).state, "unknown");
  writeRegistration(sandbox, null);
  assert.equal((await probe(sandbox)).state, "unknown");
  writeFileSync(file, JSON.stringify({ mcpServers: "wrong" }));
  assert.equal((await probe(sandbox)).state, "unknown");
});

test("runSetup non-interactive absent is pending; current is recorded with its undo and timestamp", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  const pending = await runSetup(runnerOptions({ sandbox, sourceSkill }));
  assert.equal(pending.exit, 1);
  assert.equal(pending.external[0].status, "pending");
  assert.equal(pending.external[0].commands.length, 3);
  assert.deepEqual(pending.applied, {});

  writeRegistration(sandbox, expectedRegistration(sandbox));
  const current = await runSetup(runnerOptions({ sandbox, sourceSkill }));
  assert.equal(current.exit, 0);
  assert.equal(current.external[0].status, "current");
  assert.equal(current.applied.register.at, NOW.toISOString());
  assert.equal(current.applied.register.undo.length, 3);

  const entry = { setup: { applied: { register: { undo: [{ shell: "posix", text: "old" }], at: "2026-01-01T00:00:00.000Z" } }, declined: {} } };
  const later = await runSetup(runnerOptions({ sandbox, sourceSkill, entry }));
  assert.equal(later.applied.register.at, "2026-01-01T00:00:00.000Z");
});

test("foreign and unknown steps are reported and never pending", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  writeFileSync(join(sandbox.configDir, ".claude.json"), "{ bad");
  const outcome = await runSetup(runnerOptions({ sandbox, sourceSkill }));
  assert.deepEqual(outcome.external.map((report) => report.status), ["unknown"]);
  assert.equal(outcome.exit, 0);
});

test("runSetup reports requires and checks alongside external steps", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  sourceSkill.setup = {
    ...defaultSetup(),
    requires: [{ kind: "node", min: "999.0.0" }],
    steps: [{ id: "nowhere", type: "check", kind: "path-exists", path: "{target}/nowhere", description: "d" }],
  };
  const outcome = await runSetup(runnerOptions({ sandbox, sourceSkill }));
  assert.equal(outcome.requires[0].ok, false);
  assert.equal(outcome.checks[0].ok, false);
  assert.equal(outcome.exit, 0);
});

test("a held skill runs the recorded installed-version checks only", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  sourceSkill.setup.steps = [{ ...NODE_CHECK, id: "source-only", name: "no-such-command-anywhere" }];
  const entry = { setup: { checks: [NODE_CHECK], applied: {}, declined: {} } };
  const env = { ...sandbox.env, PATH: dirname(process.execPath) };
  const outcome = await runSetup(runnerOptions({ sandbox, sourceSkill, entry, mode: "held", env }));
  assert.deepEqual(outcome.external, []);
  assert.deepEqual(outcome.requires, []);
  assert.deepEqual(outcome.checks.map((check) => [check.id, check.ok]), [["node", true]]);
  assert.equal(outcome.exit, 0);
});

test("three re-checks ask exactly three times and leave an absent step pending", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  const questions = [];
  const outcome = await runSetup(runnerOptions({
    sandbox, sourceSkill, ask: async (question) => {
      questions.push(question);
      return "recheck";
    },
  }));
  assert.equal(questions.length, 3);
  assert.equal(questions[0].kind, "external");
  assert.equal(questions[0].commands.length, 3);
  assert.equal(outcome.external[0].status, "pending");
  assert.equal(outcome.exit, 1);
});

test("interactive re-check that finds current records the step", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  const outcome = await runSetup(runnerOptions({
    sandbox, sourceSkill,
    ask: async () => {
      writeRegistration(sandbox, expectedRegistration(sandbox));
      return "recheck";
    },
  }));
  assert.equal(outcome.external[0].status, "current");
  assert.deepEqual(Object.keys(outcome.applied), ["register"]);
  assert.equal(outcome.exit, 0);
});

test("skip stays pending; decline is recorded and later runs do not probe it", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  const skipped = await runSetup(runnerOptions({ sandbox, sourceSkill, ask: async () => "skip" }));
  assert.equal(skipped.external[0].status, "skipped");
  assert.equal(skipped.exit, 1);
  const declined = await runSetup(runnerOptions({ sandbox, sourceSkill, ask: async () => "decline" }));
  assert.equal(declined.external[0].status, "declined");
  assert.deepEqual(declined.declined, { register: NOW.toISOString() });
  assert.equal(declined.exit, 0);
  writeFileSync(join(sandbox.configDir, ".claude.json"), "{ bad");
  const entry = { setup: { applied: {}, declined: declined.declined } };
  const later = await runSetup(runnerOptions({ sandbox, sourceSkill, entry }));
  assert.equal(later.external[0].status, "declined");
  assert.equal(later.exit, 0);
});

test("an answer outside the offered set counts as skip", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  const outcome = await runSetup(runnerOptions({ sandbox, sourceSkill, ask: async () => "whatever" }));
  assert.equal(outcome.external[0].status, "skipped");
});

const APPLIED_ENTRY = { setup: { applied: { register: { undo: [{ shell: "posix", text: "saved undo" }], at: "2026-01-01T00:00:00.000Z" } }, declined: {} } };

test("remove current without ask needs a decision; absent and foreign are gone", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  writeRegistration(sandbox, expectedRegistration(sandbox));
  const current = await runSetup(runnerOptions({ sandbox, sourceSkill, entry: APPLIED_ENTRY, mode: "remove" }));
  assert.equal(current.exit, 2);
  assert.equal(current.external[0].status, "pending");
  assert.equal(current.external[0].undo.length, 3);

  writeRegistration(sandbox, undefined);
  const absent = await runSetup(runnerOptions({ sandbox, sourceSkill, entry: APPLIED_ENTRY, mode: "remove" }));
  assert.equal(absent.external[0].status, "gone");
  assert.equal(absent.exit, 0);

  const expected = expectedRegistration(sandbox);
  writeRegistration(sandbox, { ...expected, args: [join(sandbox.root, "other", "server.mjs")] });
  const foreign = await runSetup(runnerOptions({ sandbox, sourceSkill, entry: APPLIED_ENTRY, mode: "remove" }));
  assert.equal(foreign.external[0].status, "gone");
});

test("remove leave exits 0, cancel exits 2, undone-and-rechecked is gone", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  writeRegistration(sandbox, expectedRegistration(sandbox));
  const left = await runSetup(runnerOptions({ sandbox, sourceSkill, entry: APPLIED_ENTRY, mode: "remove", ask: async () => "leave" }));
  assert.deepEqual([left.external[0].status, left.exit], ["left", 0]);
  const cancelled = await runSetup(runnerOptions({ sandbox, sourceSkill, entry: APPLIED_ENTRY, mode: "remove", ask: async () => "cancel" }));
  assert.deepEqual([cancelled.external[0].status, cancelled.exit], ["cancelled", 2]);
  const rechecked = await runSetup(runnerOptions({
    sandbox, sourceSkill, entry: APPLIED_ENTRY, mode: "remove",
    ask: async () => {
      writeRegistration(sandbox, undefined);
      return "recheck";
    },
  }));
  assert.deepEqual([rechecked.external[0].status, rechecked.exit], ["gone", 0]);
});

test("remove of a retired skill uses recorded undo without probing", async (t) => {
  const { sandbox } = fixture(t);
  const asked = [];
  const outcome = await runSetup(runnerOptions({
    sandbox, sourceSkill: null, entry: APPLIED_ENTRY, mode: "remove",
    ask: async (question) => {
      asked.push(question);
      return "leave";
    },
  }));
  assert.equal(asked[0].kind, "undo");
  assert.deepEqual(asked[0].undo, [{ shell: "posix", text: "saved undo" }]);
  assert.equal(asked[0].state, "unknown");
  assert.equal(outcome.external[0].status, "left");
});

test("remove without recorded steps does nothing", async (t) => {
  const { sandbox, sourceSkill } = fixture(t);
  const outcome = await runSetup(runnerOptions({ sandbox, sourceSkill, entry: null, mode: "remove" }));
  assert.deepEqual(outcome, { requires: [], checks: [], external: [], declined: {}, applied: {}, exit: 0 });
});
