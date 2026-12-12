import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { acquireLock } from "./lib/lock.mjs";
import { stripAnsi } from "./lib/tui/render.mjs";
import { createSnapshot } from "./lib/snapshot.mjs";
import {
  makeCliFixture as fixture, read, readInstalledRecord as record, replaceSource, write,
} from "./test-support.mjs";

const SETTLE_MS = 60;
const WAIT_TIMEOUT_MS = 5000;
const INTERRUPTED_EXIT = 130;
const DOWN = "\x1b[B";
const UP = "\x1b[A";
const ENTER = "\r";
const ESC = "\x1b";
const CTRL_C = "\x03";
const RESTORE_TERMINAL = "\x1b[?1049l\x1b[?25h";
const SETUP = {
  schema: 2,
  steps: [{
    id: "register", type: "external", description: "register fixture",
    probe: {
      kind: "json-key", file: "{target}/setup-probe.json", keyPath: ["registered"],
      expect: { command: "{node}", args: ["{skillDir}/scripts/server.mjs", "--harness", "claude-code"] },
    },
    command: ["claude", "mcp", "add", "--scope", "user", "alpha", "--", "{node}", "{skillDir}/scripts/server.mjs", "--harness", "claude-code"],
    undo: ["claude", "mcp", "remove", "alpha"],
  }],
};

function registerSetupProbe(box) {
  write(box.target, "setup-probe.json", JSON.stringify({
    registered: {
      command: process.execPath,
      args: [path.join(box.target, "alpha", "scripts", "server.mjs"), "--harness", "claude-code"],
    },
  }));
}

class FakeInput extends PassThrough {
  constructor() {
    super();
    this.isTTY = true;
    this.rawModes = [];
  }

  setRawMode(value) {
    this.rawModes.push(value);
    return this;
  }
}

class FakeOutput extends PassThrough {
  constructor(columns = 100) {
    super();
    this.isTTY = true;
    this.columns = columns;
    this.rows = 40;
  }
}

function textWaiter(stdout, state) {
  return (text) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      stdout.removeListener("data", check);
      reject(new Error(`Timed out waiting for ${JSON.stringify(text)} in:\n${state.output}`));
    }, WAIT_TIMEOUT_MS);
    function check() {
      const index = state.output.indexOf(text, state.offset);
      if (index < 0) return;
      clearTimeout(timeout);
      stdout.removeListener("data", check);
      state.offset = state.output.length;
      resolve();
    }
    stdout.on("data", check);
    check();
  });
}

async function drive(run, args, actions, options = {}) {
  const stdin = new FakeInput();
  const stdout = new FakeOutput(options.columns);
  const state = { output: "", offset: 0, combined: "" };
  let stderr = "";
  stdout.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    state.output += text;
    state.combined += text;
  });
  const waitFor = textWaiter(stdout, state);
  const mainOptions = {
    stdin,
    stdout,
    stderr: { write: (chunk) => {
      stderr += chunk;
      state.combined += chunk;
    } },
    prompterOptions: { staleInputWindowMs: 0 },
  };
  if (options.env) mainOptions.env = options.env;
  const completion = run(args, mainOptions);
  for (const action of actions) {
    if (action.immediate) {
      queueMicrotask(() => stdin.write(action.key));
      continue;
    }
    await waitFor(action.text);
    if (action.settle !== false) await delay(SETTLE_MS);
    action.effect?.();
    stdin.write(action.key);
  }
  const result = await completion;
  return { ...result, stdin, stdout, stderr, output: state.output, combined: state.combined };
}

function selectAllAndReview() {
  return [
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Plan review", key: ENTER },
  ];
}

function confirmInstall() {
  return [...selectAllAndReview(), { text: "Apply this plan to", key: "y" }];
}

function assertRestored(result) {
  assert.deepEqual(result.stdin.rawModes, [true, false]);
  assert.equal(result.stdin.isPaused(), true);
  assert.ok(result.output.includes(RESTORE_TERMINAL), result.output);
  assert.equal(result.output.split(RESTORE_TERMINAL).length - 1, 1);
}

function assertNoInstall(box, output = "") {
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false, output);
  assert.equal(fs.existsSync(path.join(box.target, ".skills-install.json")), false, output);
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false, output);
}

function makeAdoptionTarget(box) {
  write(box.target, "alpha/SKILL.md", read(box.repo, "skills/alpha/SKILL.md"));
  write(box.target, "alpha/a.txt", "mine");
}

async function adoptionFixture(t) {
  const fixtureValue = await fixture(t);
  makeAdoptionTarget(fixtureValue.box);
  return fixtureValue;
}

test("a full TUI install walk applies only after explicit y and NO_COLOR emits no SGR", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["install"], confirmInstall(), { env: { ...box.env, NO_COLOR: "1" } });
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
  assert.deepEqual(Object.keys(record(box).skills), ["alpha"]);
  assert.match(result.output, /Install · step 1 of 4 · Skills/);
  assert.match(result.output, /Install · step 3 of 4 · Plan/);
  assert.match(result.output, /Install · step 4 of 4 · Confirm/);
  assert.match(result.output, /Install · Applying/);
  assert.match(result.output, /ok\s+alpha\s+applied/);
  assert.doesNotMatch(result.output, /\x1b\[[0-9;]*m/);
  assertRestored(result);
  const restoreIndex = result.output.lastIndexOf(RESTORE_TERMINAL);
  assert.ok(result.output.indexOf("alpha  applied", restoreIndex) > restoreIndex);
  assert.ok(result.output.endsWith("Exit: 0\n"));
  assert.equal(stripAnsi(result.output).match(/^Exit: 0$/gm)?.length, 1);
});

test("MUST 6 apply paints Checking files before validation and staging", async (t) => {
  const { run } = await fixture(t);
  const result = await drive(run, ["install"], confirmInstall());
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.output, /Install · Applying[\s\S]*Checking files\.\.\./);
  assert.ok(result.output.indexOf("Checking files...") < result.output.indexOf("alpha: create"));
  assertRestored(result);
});

test("MUST 8 successful TUI ending has one exit line and numbered next steps", async (t) => {
  const { run } = await fixture(t);
  const result = await drive(run, ["install"], confirmInstall());
  assert.equal(result.exit, 0, result.stderr);
  const restoreIndex = result.output.lastIndexOf(RESTORE_TERMINAL);
  const summary = stripAnsi(result.output.slice(restoreIndex + RESTORE_TERMINAL.length));
  assert.equal(summary.match(/^Exit: 0$/gm)?.length, 1, summary);
  assert.doesNotMatch(summary, /^exit 0$/m);
  assert.match(summary, /Next[\s\S]*1\. Restart Claude Code to load skill changes\./);
  assert.doesNotMatch(summary, /Reconnect Claude Code MCP clients/);
  assert.doesNotMatch(summary, /enter back to menu|enter close/);
  assertRestored(result);
});

test("MUST 8 mixed results keep labels, tones, skip reason, and relevant notices", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha released" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta released" } },
  });
  makeAdoptionTarget(box);
  write(box.target, "beta/SKILL.md", read(box.repo, "skills/beta/SKILL.md"));
  write(box.target, "beta/b.txt", "beta mine");
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 2 · alpha", key: ENTER },
    { text: "Decision 2 of 2 · beta", key: "\x1b[A" },
    { text: "Save my copy, then install v1.0.0", key: ENTER },
    { text: "Plan review", key: ENTER },
    { text: "Apply this plan to", key: "y" },
  ]);
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.output, /\x1b\[33mskipped\s+alpha/);
  assert.match(result.output, /\x1b\[32mok\s+beta\s+applied/);
  assert.doesNotMatch(result.output, /Reconnect Claude Code MCP clients/);
  const restoreIndex = result.output.lastIndexOf(RESTORE_TERMINAL);
  const summary = stripAnsi(result.output.slice(restoreIndex + RESTORE_TERMINAL.length));
  assert.equal(summary.match(/^Exit: 1 \(1 skill skipped\)$/gm)?.length, 1, summary);
  assert.match(summary, /Next[\s\S]*1\. Restart Claude Code to load skill changes\./);
  assertRestored(result);
});

test("MUST 8 a completed external setup step requests MCP reconnect", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" }, setup: SETUP },
  });
  const result = await drive(run, ["install"], [
    ...confirmInstall(),
    { text: "external setup is not installed", effect: () => registerSetupProbe(box), key: ENTER },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.output, /Reconnect Claude Code MCP clients after changing external setup\./);
  assertRestored(result);
});

test("MUST 8 an already-current external step does not request MCP reconnect", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" }, setup: SETUP },
  });
  registerSetupProbe(box);
  const result = await drive(run, ["install", "--all"], [
    { text: "Plan review", key: ENTER },
    { text: "Apply this plan to", key: "y" },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.doesNotMatch(result.output, /Reconnect Claude Code MCP clients/);
  assertRestored(result);
});

test("a drifted external step completed again requests MCP reconnect", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" }, setup: SETUP },
  });
  registerSetupProbe(box);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "setup-probe.json", JSON.stringify({
    registered: {
      command: process.execPath,
      args: [path.join(box.target, "alpha", "scripts", "server.mjs"), "--harness", "drifted"],
    },
  }));
  replaceSource(box, { alpha: { version: "v1.0.0", files: { "a.txt": "new" }, setup: SETUP } });
  const result = await drive(run, ["install", "--all"], [
    { text: "Plan review", key: ENTER },
    { text: "Apply this plan to", key: "y" },
    { text: "external setup is drifted", effect: () => registerSetupProbe(box), key: ENTER },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.output, /Reconnect Claude Code MCP clients after changing external setup\./);
  assertRestored(result);
});

test("Ctrl-C during Remove setup reports a stop after changes began", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" }, setup: SETUP },
  });
  registerSetupProbe(box);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const result = await drive(run, ["remove", "--all"], [
    { text: "Plan review", key: ENTER },
    { text: "Remove 1 skill from", key: "y" },
    { text: "external setup still needs undo", key: CTRL_C },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(stripAnsi(result.output), /Stopped\. Nothing is left half-written\.\nExit: 130\n$/);
  assert.doesNotMatch(result.output, /Quit\. Nothing was changed\./);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
  assertRestored(result);
});

test("enter alone on confirm neither applies nor submits", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["install"], [
    ...selectAllAndReview(),
    { text: "Apply this plan to", key: ENTER },
    { text: "! Press y to apply or n to cancel.", key: "n" },
  ]);
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.output, /Cancelled\. Nothing was changed\./);
  assertNoInstall(box);
  assertRestored(result);
});

test("escape on create-directory confirmation shows a hint and only n declines", async (t) => {
  const { box, run } = await fixture(t);
  fs.rmSync(box.target, { recursive: true });
  const result = await drive(run, ["install"], [
    { text: "Create missing skills directory", key: ESC },
    { text: "Back is not available on this screen.", key: "n" },
  ]);
  assert.equal(result.exit, 3, result.stderr);
  assert.equal(fs.existsSync(box.target), false);
  assertRestored(result);
  const restoreIndex = result.combined.lastIndexOf(RESTORE_TERMINAL);
  assert.ok(result.combined.indexOf("Error:", restoreIndex) > restoreIndex, result.combined);
  assert.match(stripAnsi(result.output), /Exit: 3\n$/);
});

test("lock diagnostics stay in the confirm frame and final summary", async (t) => {
  const { box, run } = await fixture(t);
  const lock = acquireLock({ stateDir: box.stateDir, command: "install" });
  t.after(() => lock.release());
  const result = await drive(run, ["install"], [
    { text: "Break the held lock?", key: ESC },
    { text: "Back is not available on this screen.", key: "n" },
  ]);
  assert.equal(result.exit, 3, result.stderr);
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), true);
  assertRestored(result);
  const restoreIndex = result.output.lastIndexOf(RESTORE_TERMINAL);
  const beforeRestore = result.output.slice(0, restoreIndex);
  const frames = beforeRestore.split("\x1b[H\x1b[2J").filter((frame) => frame.includes("Lock held by"));
  assert.equal(frames.length, 2, result.output);
  for (const frame of frames) {
    assert.ok(frame.indexOf("Lock held by") < frame.indexOf("Break the held lock?"), frame);
  }
  assert.doesNotMatch(result.stderr, /Lock held by/);
  const summary = result.output.slice(restoreIndex + RESTORE_TERMINAL.length);
  assert.equal(summary.split("Lock held by").length - 1, 1, result.output);
  assert.match(stripAnsi(summary), /Lock held by [^\n]+\nExit: 3\n/);
});

test("notices render in the next TUI frame and summary but retain plain output", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, ".skills-install.json", "{broken");
  const result = await drive(run, ["install", "--all"], [
    { text: "Record is corrupt:", key: "y" },
    { text: "Plan review", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertRestored(result);
  const restoreIndex = result.output.lastIndexOf(RESTORE_TERMINAL);
  const beforeRestore = result.output.slice(0, restoreIndex);
  const frames = beforeRestore.split("\x1b[H\x1b[2J").filter((frame) => frame.includes("Corrupt record set aside:"));
  assert.equal(frames.length, 1, result.output);
  assert.ok(frames[0].indexOf("Corrupt record set aside:") < frames[0].lastIndexOf("Plan review"), frames[0]);
  assert.match(stripAnsi(result.output.slice(restoreIndex + RESTORE_TERMINAL.length)), /Corrupt record set aside: [^\n]+\nQuit\. Nothing was changed\.\nExit: 130\n/);
  assert.doesNotMatch(result.stderr, /Corrupt record set aside:/);

  const plainFixture = await fixture(t);
  write(plainFixture.box.target, ".skills-install.json", "{broken");
  const plain = await drive(plainFixture.run, ["install", "--all"], [
    { text: "Record is corrupt:", key: "yes\n" },
    { text: "Apply this plan?", key: "no\n" },
  ], { columns: 50 });
  assert.equal(plain.exit, 1, plain.stderr);
  assert.match(plain.output, /(?:^|\n)Corrupt record set aside: [^\n]+\n/);
  assert.equal(plain.output.split("Corrupt record set aside:").length - 1, 1);
  assert.doesNotMatch(plain.output, /\x1b\[\?1049[hl]/);
  assert.equal(plain.stderr, "");
});

test("escape on corrupt-record confirmation shows a hint and preserves the record", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, ".skills-install.json", "{broken");
  const result = await drive(run, ["install"], [
    { text: "Record is corrupt:", key: ESC },
    { text: "Back is not available on this screen.", key: "n" },
  ]);
  assert.equal(result.exit, 2, result.stderr);
  assert.equal(read(box.target, ".skills-install.json"), "{broken");
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
  assertRestored(result);
});

test("escape on prune confirmation shows a hint and preserves snapshots", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, "alpha/a.txt", "mine");
  const snapshot = createSnapshot({
    stateDir: box.stateDir,
    skill: "alpha",
    fromDir: path.join(box.target, "alpha"),
    files: ["a.txt"],
    pinned: false,
    version: "v1.0.0",
    reason: "test",
    now: new Date(0),
  });
  const result = await drive(run, ["restore", "--prune", "--older-than", "0"], [
    { text: "Plan review", key: ENTER },
    { text: "Delete 1 old saved copy?", key: ESC },
    { text: "Back is not available on this screen.", key: "n" },
  ]);
  assert.equal(result.exit, 1, result.stderr);
  assert.equal(fs.existsSync(snapshot.dir), true);
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
  assertRestored(result);
});

test("escape from Skills returns to Command and releases the lock", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["install"], [
    { text: "On this machine", key: ESC },
    { text: "Choose a command.", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertNoInstall(box);
  assertRestored(result);
});

test("escape from Decisions returns to Skills and displays option consequences", async (t) => {
  const { box, run } = await adoptionFixture(t);
  const result = await drive(run, ["install"], [
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "What should happen to your copy?", key: "\x1b[A" },
    { text: "Your copy is kept as a saved copy you can put back with Restore.", key: ESC },
    { text: "On this machine", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(result.output, /Your copy is kept as a saved copy you can put back with Restore/);
  assert.match(result.output, /Nothing changes\. alpha stays on disk, not tracked, and gets no updates/);
  assert.equal(read(box.target, "alpha/a.txt"), "mine");
  assert.equal(fs.existsSync(path.join(box.target, ".skills-install.json")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
  assertRestored(result);
});

test("escape from Plan review returns to Skills without writes", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["install"], [
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Plan review", key: ESC },
    { text: "On this machine", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertNoInstall(box);
  assertRestored(result);
});

test("escape from Confirm returns to Plan review without writes", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["install"], [
    ...selectAllAndReview(),
    { text: "Apply this plan to", key: ESC },
    { text: "Plan review", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertNoInstall(box);
  assertRestored(result);
});

for (const keyName of ["q", "ctrl-c"]) {
  const key = keyName === "q" ? "q" : CTRL_C;
  test(`${keyName} at Command exits 130 and restores the terminal`, async (t) => {
    const { box, run } = await fixture(t);
    const result = await drive(run, [], [{ text: "Choose a command.", key }]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assertNoInstall(box);
    assertRestored(result);
    const restoreIndex = result.output.lastIndexOf(RESTORE_TERMINAL);
    assert.ok(result.output.indexOf("Quit. Nothing was changed.", restoreIndex) > restoreIndex);
    assert.match(stripAnsi(result.output), /Quit\. Nothing was changed\.\nExit: 130\n$/);
  });

  test(`${keyName} at Skills exits 130 and releases the lock`, async (t) => {
    const { box, run } = await fixture(t);
    const result = await drive(run, ["install"], [{ text: "On this machine", key }]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assertNoInstall(box);
    assertRestored(result);
  });

  test(`${keyName} at Decisions exits 130 without adoption writes`, async (t) => {
    const { box, run } = await adoptionFixture(t);
    const result = await drive(run, ["install"], [
      { text: "On this machine", key: "a" },
      { text: "[x] alpha", key: ENTER },
      { text: "What should happen to your copy?", key },
    ]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assert.equal(read(box.target, "alpha/a.txt"), "mine");
    assert.equal(fs.existsSync(path.join(box.target, ".skills-install.json")), false);
    assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
    assertRestored(result);
  });

  test(`${keyName} at Plan review exits 130 without writes`, async (t) => {
    const { box, run } = await fixture(t);
    const result = await drive(run, ["install"], [
      { text: "On this machine", key: "a" },
      { text: "[x] alpha", key: ENTER },
      { text: "Plan review", key },
    ]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assertNoInstall(box);
    assertRestored(result);
  });

  test(`${keyName} at Confirm exits 130 without writes`, async (t) => {
    const { box, run } = await fixture(t);
    const result = await drive(run, ["install"], [
      ...selectAllAndReview(),
      { text: "Apply this plan to", key },
    ]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assertNoInstall(box);
    assertRestored(result);
  });

  test(`${keyName} during Apply staging exits 130 without writes`, async (t) => {
    const { box, run } = await fixture(t);
    const result = await drive(run, ["install"], [
      ...confirmInstall(),
      { text: "Checking files...", key, settle: false },
    ]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assertNoInstall(box, result.output);
    assert.match(stripAnsi(result.output), /Stopped\. Nothing is left half-written\.\nExit: 130\n$/);
    assert.doesNotMatch(result.output, /Quit\. Nothing was changed\./);
    assertRestored(result);
  });

  test(`${keyName} at Setup exits 130 and releases the lock`, async (t) => {
    const { box, run } = await fixture(t, {
      alpha: { version: "v1.0.0", files: { "a.txt": "a" }, setup: SETUP },
    });
    const result = await drive(run, ["install"], [
      ...confirmInstall(),
      { text: "external registration is absent", key },
    ]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
    assertRestored(result);
  });
}

test("q after the first Apply operation rolls back and removes the new empty skill directory", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["install"], [
    ...confirmInstall(),
    { text: "alpha: create", key: "q", settle: false },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertNoInstall(box, result.output);
  assertRestored(result);
});

test("MUST 1 adoption decisions explain files, labels, defaults, and every consequence", async (t) => {
  const { run } = await adoptionFixture(t);
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 1 · alpha", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(result.output, /Install · step 2 of 4 · Decide/);
  assert.match(result.output, /~ a\.txt/);
  assert.match(result.output, /What should happen to your copy\?/);
  assert.match(result.output, /Save my copy, then install v1\.0\.0/);
  assert.match(result.output, /Your copy is kept as a saved copy you can put back with Restore\./);
  assert.match(result.output, /Leave it as it is[^\n]*\(default\)/);
  assert.match(result.output, /Nothing changes\. alpha stays on disk, not tracked, and gets no updates\./);
  assertRestored(result);
});

test("MUST 1 conflict decisions name the new version and show every consequence", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "mine");
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "new" } } });
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 1 · alpha", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(result.output, /Install · step 2 of 4 · Decide/);
  assert.match(result.output, /~ a\.txt/);
  assert.match(result.output, /Use the new version \(my changes are overwritten\)/);
  assert.match(result.output, /The new version \(v1\.1\.0\) replaces your edited files/);
  assert.match(result.output, /Save my copy, then update/);
  assert.match(result.output, /Keep my files \(skip this update\)[^\n]*\(default\)/);
  assert.match(result.output, /Nothing changes\. Your edited files stay and this update is skipped\./);
  assertRestored(result);
});

test("item 20 applies one repeated answer per remaining skill", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta" } },
  });
  write(box.target, "alpha/SKILL.md", read(box.repo, "skills/alpha/SKILL.md"));
  write(box.target, "alpha/a.txt", "alpha mine");
  write(box.target, "beta/SKILL.md", read(box.repo, "skills/beta/SKILL.md"));
  write(box.target, "beta/b.txt", "beta mine");
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 2 · alpha", key: DOWN },
    { text: "Same answer for the remaining 1 skill", key: " " },
    { text: "[x] Same answer for the remaining 1 skill", key: "\x1b[A" },
    { text: "Leave it as it is", key: "\x1b[A" },
    { text: "Save my copy, then install v1.0.0", key: ENTER },
    { text: "Plan review", key: ENTER },
    { text: "Apply this plan to", key: "y" },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha");
  assert.equal(read(box.target, "beta/b.txt"), "beta");
  assert.deepEqual(Object.keys(record(box).skills), ["alpha", "beta"]);
  assertRestored(result);
});

test("Restore is enabled when saved copies exist", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  createSnapshot({
    stateDir: box.stateDir,
    skill: "alpha",
    fromDir: path.join(box.target, "alpha"),
    files: ["SKILL.md", "a.txt"],
    pinned: true,
    version: "v1.0.0",
    reason: "menu test",
  });
  const actions = Array.from({ length: 5 }, () => ({ text: "Choose a command.", key: DOWN }));
  actions.push(
    { text: "Choose a command.", key: ENTER },
    { text: "Restore · step 1 of 4 · Skills", key: "q" },
  );
  const result = await drive(run, [], actions);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(result.output, /Restore · step 1 of 4 · Skills/);
  assert.doesNotMatch(result.output, /! Restore needs a saved copy\./);
  assertRestored(result);
});

test("MUST 2 Restore is disabled without saved copies and Remove cannot select unmanaged skills", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" } },
    beta: { version: "v1.0.0", files: { "a.txt": "b" } },
  });
  write(box.target, "beta/a.txt", "mine");
  const actions = Array.from({ length: 4 }, () => ({ text: "Choose a command.", key: DOWN }));
  actions.push(
    { text: "Choose a command.", key: ENTER },
    { text: "not installed by this tool", key: DOWN },
    { text: "not installed by this tool", key: ENTER },
    { text: "! Select at least one skill.", key: "q" },
  );
  const result = await drive(run, [], actions);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(result.output, /Restore {4}no saved copies/);
  const menuFrames = result.output.split("\x1b[H\x1b[2J").filter((frame) => frame.includes("Choose a command."));
  assert.ok(menuFrames.every((frame) => (frame.match(/no saved copies/g) ?? []).length === 1));
  assert.match(result.output, /Remove · step 1 of 4 · Skills[\s\S]*beta[^\n]*not installed by this tool/);
  assert.match(result.output, /! Select at least one skill\./);
  assertRestored(result);
});

test("MUST 2 a blocked Remove explains recovery and returns to its picker", async (t) => {
  const { run } = await adoptionFixture(t);
  const result = await drive(run, ["remove", "--skill", "alpha"], [
    { text: "Remove · Cannot continue", key: ENTER },
    { text: "Remove · step 1 of 4 · Skills", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(result.output, /! alpha was not installed by this tool, so it cannot be removed here\./);
  assert.match(result.output, /To manage it, run Install and choose "Save my copy, then install"\./);
  assert.match(result.output, /enter back to skills · q quit/);
  assertRestored(result);
});

test("MUST 2 q on a blocked Remove keeps the blocked exit code", async (t) => {
  const { run } = await adoptionFixture(t);
  const result = await drive(run, ["remove", "--skill", "alpha"], [
    { text: "Remove · Cannot continue", key: "q" },
  ]);
  assert.equal(result.exit, 2, result.stderr);
  assert.match(stripAnsi(result.output), /! alpha was not installed by this tool[\s\S]*Exit: 2\n$/);
  assertRestored(result);
});

test("MUST 5 Update retains versions on the comparison, plan, detail, and result", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "mine");
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "new" } } });
  const result = await drive(run, ["update", "--source", box.repo], [
    { text: "enter review the update plan · esc back · ? help · q quit", key: ENTER },
    { text: "Decision 1 of 1 · alpha", key: "\x1b[A" },
    { text: "Save my copy, then update", key: ENTER },
    { text: "Plan review", key: "d" },
    { text: "conflicts: a.txt", key: "d" },
    { text: "Plan review", key: ENTER },
    { text: "Apply this plan to", key: "y" },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.output, /Skill\s+Installed\s+New[\s\S]*alpha\s+v1\.0\.0\s+v1\.1\.0/);
  assert.match(result.output, /alpha\s+update\s+v1\.0\.0 -> v1\.1\.0\s+[^\n]*copy saved/);
  assert.match(result.output, /version: v1\.0\.0 -> v1\.1\.0[\s\S]*conflicts: a\.txt/);
  const planFrame = result.output.split("\x1b[H\x1b[2J").find((frame) => {
    return frame.includes("Update · step 2 of 3 · Plan") && frame.includes("copy saved");
  });
  assert.match(planFrame, /Skill[\s\S]*Installed[\s\S]*New[\s\S]*alpha[\s\S]*v1\.0\.0[\s\S]*v1\.1\.0[\s\S]*alpha[\s\S]*v1\.0\.0 -> v1\.1\.0[\s\S]*copy saved/);
  assert.match(result.output, /Update · Done[\s\S]*ok\s+alpha\s+applied · v1\.0\.0 -> v1\.1\.0/);
  assert.match(result.output, /enter review the update plan · esc back · \? help · q quit/);
  assertRestored(result);
});

test("MUST 5 Check reviews versions and an unchanged Update has a clear ending", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "new" } } });
  const checked = await drive(run, ["check", "--source", box.repo], [
    { text: "enter close · ? help · q quit", key: ENTER },
  ]);
  assert.equal(checked.exit, 1, checked.stderr);
  assert.match(checked.output, /alpha\s+v1\.0\.0\s+v1\.1\.0/);
  assert.match(checked.output, /enter close · \? help · q quit/);
  assert.doesNotMatch(checked.output, /enter back to menu/);
  assertRestored(checked);

  replaceSource(box, { alpha: { version: "v1.0.0", files: { "a.txt": "a" } } });
  const current = await drive(run, ["update", "--source", box.repo], [
    { text: "Everything is up to date.", key: ENTER },
  ]);
  assert.equal(current.exit, 0, current.stderr);
  assert.doesNotMatch(current.output, /No skill updates\./);
  assertRestored(current);
});

test("the command menu is first and Status alone renders and summarizes the table", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, [], [
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: "q" },
  ], { env: { ...box.env, NO_COLOR: "1" } });
  assert.equal(result.exit, 0, result.stderr);
  const menuIndex = result.output.indexOf("Choose a command.");
  const tableIndex = result.output.indexOf("Name   State");
  assert.ok(menuIndex >= 0, result.output);
  assert.ok(tableIndex > menuIndex, result.output);
  assert.doesNotMatch(result.output.slice(0, menuIndex), /Target:|Name\s+State/);
  assert.match(result.output.slice(tableIndex), /alpha\s+not installed/);
  assertRestored(result);
  const restoreIndex = result.output.lastIndexOf(RESTORE_TERMINAL);
  assert.ok(result.output.indexOf("Saved copies use", restoreIndex) > restoreIndex);
  assert.match(stripAnsi(result.output), /Exit: 0\n$/);
});

test("item 10 Status returns to the menu on enter and q there exits with the Status code", async (t) => {
  const { run } = await fixture(t);
  const result = await drive(run, [], [
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: ENTER },
    { text: "Choose a command.", key: "q" },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.output.match(/Choose a command\./g)?.length, 2);
  assertRestored(result);
  assert.match(stripAnsi(result.output), /Exit: 0\n$/);
});

test("item 10 q at the first menu still exits 130", async (t) => {
  const { run } = await fixture(t);
  const result = await drive(run, [], [{ text: "Choose a command.", key: "q" }]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertRestored(result);
});

test("RV6 R5 Check stays enabled with nothing installed and still compares versions", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["--source", box.repo], [
    { text: "Choose a command.", key: DOWN },
    { text: "Choose a command.", key: ENTER },
    { text: "Everything is up to date.", key: "q" },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.match(stripAnsi(result.output), /Update {5}nothing installed/);
  assert.doesNotMatch(stripAnsi(result.output), /Check {6}nothing installed/);
  assertRestored(result);
});

test("RV6 R4 a damaged install record is named on the menu instead of nothing installed", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, ".skills-install.json", "{broken");
  const result = await drive(run, [], [{ text: "Choose a command.", key: "q" }]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  const menu = stripAnsi(result.output);
  assert.match(menu, /Install record unreadable: /);
  assert.match(menu, /Update {5}record unreadable/);
  assert.doesNotMatch(menu, /nothing installed|0 installed/);
});

test("RV8 R2 Back from a command keeps the earlier error for the final exit", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, ".skills-install.json", "{broken");
  const result = await drive(run, [], [
    { text: "Choose a command.", key: ENTER },
    { text: "Cannot continue", effect: () => fs.rmSync(path.join(box.target, ".skills-install.json")), key: ENTER },
    { text: "Choose a command.", key: DOWN },
    { text: "Choose a command.", key: DOWN },
    { text: "Choose a command.", key: ENTER },
    { text: "Install · step 1 of 4 · Skills", key: ESC },
    { text: "Choose a command.", key: "q" },
  ]);
  assert.equal(result.exit, 3, result.combined);
  assert.match(result.stderr, /^Error: .+\n$/);
});

test("item 10 Check returns to the menu and the exit code is the last command's", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "new" } } });
  const quitAfterCheck = await drive(run, ["--source", box.repo], [
    { text: "Choose a command.", key: DOWN },
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: ENTER },
    { text: "Choose a command.", key: "q" },
  ]);
  assert.equal(quitAfterCheck.exit, 1, quitAfterCheck.stderr);
  assertRestored(quitAfterCheck);
  assert.match(stripAnsi(quitAfterCheck.output), /Exit: 1\n$/);

  const statusAfterCheck = await drive(run, ["--source", box.repo], [
    { text: "Choose a command.", key: DOWN },
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: ENTER },
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: "q" },
  ]);
  assert.equal(statusAfterCheck.exit, 0, statusAfterCheck.stderr);
  assert.match(stripAnsi(statusAfterCheck.output), /Exit: 0\n$/);
});

test("R3 an unchanged Update chosen from the menu ends the run", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const result = await drive(run, ["--source", box.repo], [
    { text: "Choose a command.", key: DOWN },
    { text: "Choose a command.", key: DOWN },
    { text: "Choose a command.", key: ENTER },
    { text: "Everything is up to date.", key: ENTER },
  ]);
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.output, /enter close · \? help · q quit/);
  assert.equal(result.output.match(/Choose a command\./g)?.length, 3);
  assertRestored(result);
});

test("item 10 an explicit Status and a failing Configure keep one command per run", async (t) => {
  const { run } = await fixture(t);
  const status = await drive(run, ["status"], []);
  assert.equal(status.exit, 0, status.stderr);
  assert.doesNotMatch(status.output, /Choose a command\.|back to menu/);
  assertRestored(status);
  const missing = await drive(run, ["configure", "missing"], []);
  assert.equal(missing.exit, 2, missing.stderr);
  assert.doesNotMatch(missing.output, /Choose a command\.|back to menu/);
});

test("item 10 a recoverable error offers the menu and the exit code is the last command's", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, ".skills-install.json", "{broken");
  const failedThenStatus = await drive(run, [], [
    { text: "Choose a command.", key: ENTER },
    { text: "Cannot continue", effect: () => fs.rmSync(path.join(box.target, ".skills-install.json")), key: ENTER },
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: "q" },
  ]);
  assert.equal(failedThenStatus.exit, 0, failedThenStatus.stderr);
  assert.match(failedThenStatus.output, /Status · Cannot continue/);
  assertRestored(failedThenStatus);

  write(box.target, ".skills-install.json", "{broken");
  const quitAtError = await drive(run, [], [
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: "q" },
  ]);
  assert.equal(quitAtError.exit, 3, quitAtError.stderr);
  assert.match(stripAnsi(quitAtError.output), /! Expected property name[\s\S]*Exit: 3\n$/);

  const quitAtMenu = await drive(run, [], [
    { text: "Choose a command.", key: ENTER },
    { text: "enter back to menu · ? help · q quit", key: ENTER },
    { text: "Choose a command.", key: "q" },
  ]);
  assert.equal(quitAtMenu.exit, 3, quitAtMenu.stderr);
  assert.match(quitAtMenu.stderr, /^Error: .+\n$/);
});

test("R1 a blocked plan after a recoverable error ends with its own exit and no stale error", async (t) => {
  const { run } = await restoreFixture(t);
  const down = { text: "Choose a command.", key: DOWN };
  const result = await drive(run, ["--snapshot", "alpha/missing"], [
    down, down, down,
    { text: "Choose a command.", key: ENTER },
    { text: "require restore", key: ENTER },
    down, down, down, down, down,
    { text: "Choose a command.", key: ENTER },
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Restore · Cannot continue", key: "q" },
  ]);
  assert.equal(result.exit, 2, result.combined);
  assert.equal(result.stderr, "", result.combined);
});

test("apply and JSON on a TTY never enter the alternate screen", async (t) => {
  const { run } = await fixture(t);
  const applied = await drive(run, ["install", "--all", "--apply"], []);
  assert.equal(applied.exit, 0, applied.stderr);
  assert.doesNotMatch(applied.output, /\x1b\[\?1049[hl]/);
  const json = await drive(run, ["status", "--json"], []);
  assert.equal(json.exit, 0, json.stderr);
  assert.doesNotMatch(json.output, /\x1b\[\?1049[hl]/);
  assert.equal(JSON.parse(json.output).command, "status");
});

test("a narrow terminal uses the numbered prompter without raw mode", async (t) => {
  const { box, run } = await fixture(t);
  const result = await drive(run, ["install"], [
    { text: "Skills (numbers separated by commas, or a for all):", key: "a\n" },
    { text: "Apply this plan?", key: "yes\n" },
  ], { columns: 50 });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.output, /  1\) alpha/);
  assert.match(result.output, /alpha: applied/);
  assert.doesNotMatch(result.output, /\x1b\[\?25l/);
  assert.doesNotMatch(result.output, /\x1b\[\?1049[hl]/);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
});

for (const [label, args, env] of [
  ["--no-tui", ["--no-tui", "install"], undefined],
  ["SKILLS_NO_TUI=1", ["install"], { SKILLS_NO_TUI: "1" }],
  ["SKILLS_NO_TUI=true", ["install"], { SKILLS_NO_TUI: "true" }],
  ["SKILLS_NO_TUI=TRUE", ["install"], { SKILLS_NO_TUI: "TRUE" }],
]) {
  test(`item 15 ${label} selects the numbered prompter on a capable terminal`, async (t) => {
    const { box, run } = await fixture(t);
    const result = await drive(run, args, [
      { text: "Skills (numbers separated by commas, or a for all):", key: "a\n" },
      { text: "Apply this plan? (enter 1, 2, y, yes, n, or no):", key: "yes\n" },
    ], env ? { env: { ...box.env, ...env } } : {});
    assert.equal(result.exit, 0, result.stderr);
    assert.match(result.output, /  1\) alpha/);
    assert.doesNotMatch(result.output, /\x1b\[\?(1049|25)[hl]/);
  });
}

test("item 15 FORCE_COLOR does not turn on the alternate screen without a TTY", async (t) => {
  const { box, run } = await fixture(t);
  const stdout = new FakeOutput();
  stdout.isTTY = false;
  let output = "";
  stdout.on("data", (chunk) => { output += chunk.toString("utf8"); });
  const stdin = new FakeInput();
  const result = await run(["status"], { stdin, stdout, env: { ...box.env, FORCE_COLOR: "1" } });
  assert.equal(result.exit, 0, output);
  assert.doesNotMatch(output, /\x1b\[\?1049h/);
  assert.deepEqual(stdin.rawModes, []);
});

test("item 16 ? opens the help screen on the skill picker and any key returns to it", async (t) => {
  const { run } = await fixture(t);
  const result = await drive(run, ["install"], [
    { text: "On this machine", key: "?" },
    { text: "yours, never overwritten", key: "x" },
    { text: "[ ] alpha", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(stripAnsi(result.output), /Help\nKeys[\s\S]*Words/);
  assertRestored(result);
});

test("sandbox is hidden from the menu inside a sandbox and the header shows its id", async (t) => {
  const { box, run } = await fixture(t);
  const env = { ...box.env, SKILLS_SANDBOX_ROOT: box.root, SKILLS_SANDBOX_ID: "deadbeef" };
  const result = await drive(run, [], [{ text: "Choose a command.", key: "q" }], { env });
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.match(result.output, /sandbox deadbeef/);
  assert.doesNotMatch(result.output, /> Sandbox/);
  assertRestored(result);
});

test("the command menu launches sandbox and restores the parent terminal", async (t) => {
  const { box, run } = await fixture(t);
  const tmpRoot = path.join(box.root, "menu-sandboxes");
  fs.mkdirSync(tmpRoot, { recursive: true });
  const env = { ...box.env, TMP: tmpRoot, TEMP: tmpRoot, TMPDIR: tmpRoot };
  const actions = Array.from({ length: 7 }, () => ({ text: "Choose a command.", key: DOWN }));
  actions.push({ text: "Choose a command.", key: ENTER });
  const result = await drive(run, [], actions, { env });
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(fs.readdirSync(tmpRoot).length, 1);
  assert.match(result.output, /> Sandbox/);
  assert.deepEqual(result.stdin.rawModes, [true, false]);
  assert.match(result.output, /\x1b\[\?25h/);
  assert.equal(result.stdin.isPaused(), true);
});

test("install.mjs sandbox creates an isolated target for its subcommand", async (t) => {
  const { box } = await fixture(t);
  const tmpRoot = path.join(box.root, "sandboxes");
  fs.mkdirSync(tmpRoot, { recursive: true });
  const env = { ...box.env, TMP: tmpRoot, TEMP: tmpRoot, TMPDIR: tmpRoot };
  const child = spawnSync(process.execPath, [
    path.join(box.repo, "installer", "install.mjs"), "sandbox", "--seed", "empty", "--json", "status",
  ], {
    cwd: box.repo, env, encoding: "utf8", timeout: WAIT_TIMEOUT_MS, killSignal: "SIGKILL", windowsHide: true,
  });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stderr, /PowerShell:/);
  assert.match(child.stderr, /POSIX:/);
  const status = JSON.parse(child.stdout);
  assert.notEqual(status.target, box.target);
  assert.equal(status.sandbox.root, path.dirname(path.dirname(status.target)));
  assert.equal(status.sandbox.env.CLAUDE_CONFIG_DIR, path.dirname(status.target));
  assert.ok(status.target.startsWith(tmpRoot), status.target);
  assert.equal(fs.existsSync(path.join(box.target, ".skills-install.json")), false);
});

const ALPHA_SAVE = "> Save my copy, then install v1.0.0";

async function twoAdoptionFixture(t) {
  const fixtureValue = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta" } },
  });
  const { box } = fixtureValue;
  for (const [name, file] of [["alpha", "a.txt"], ["beta", "b.txt"]]) {
    write(box.target, `${name}/SKILL.md`, read(box.repo, `skills/${name}/SKILL.md`));
    write(box.target, `${name}/${file}`, `${name} mine`);
  }
  return fixtureValue;
}

test("item 11 escape on decision 2 returns to decision 1 with its answer kept", async (t) => {
  const { run } = await twoAdoptionFixture(t);
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 2 · alpha", key: UP },
    { text: ALPHA_SAVE, key: ENTER },
    { text: "Decision 2 of 2 · beta", key: ESC },
    { text: ALPHA_SAVE, key: ENTER },
    { text: "Decision 2 of 2 · beta", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.doesNotMatch(result.output, /Select at least one skill/);
  assertRestored(result);
});

test("item 11 escape on the first decision still returns to the picker", async (t) => {
  const { run } = await twoAdoptionFixture(t);
  const result = await drive(run, ["install"], [
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Decision 1 of 2 · alpha", key: ESC },
    { text: "On this machine", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertRestored(result);
});

test("item 11 escape from Plan review returns to the last decision with its answer kept", async (t) => {
  const { box, run } = await adoptionFixture(t);
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 1 · alpha", key: UP },
    { text: ALPHA_SAVE, key: ENTER },
    { text: "Plan review", key: ESC },
    { text: ALPHA_SAVE, key: ENTER },
    { text: "Plan review", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "mine");
  assertRestored(result);
});

test("item 11 a decision answered again after going back replaces the earlier one", async (t) => {
  const { box, run } = await twoAdoptionFixture(t);
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 2 · alpha", key: UP },
    { text: ALPHA_SAVE, key: ENTER },
    { text: "Decision 2 of 2 · beta", key: ESC },
    { text: ALPHA_SAVE, key: DOWN },
    { text: "> Leave it as it is", key: ENTER },
    { text: "Decision 2 of 2 · beta", key: UP },
    { text: "> Save my copy, then install v1.0.0", key: ENTER },
    { text: "Plan review", key: ENTER },
    { text: "Apply this plan to", key: "y" },
  ]);
  assert.equal(result.exit, 1, result.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha mine");
  assert.equal(read(box.target, "beta/b.txt"), "beta");
});

function restoreFixture(t) {
  return fixture(t).then(async (value) => {
    const { box, run } = value;
    assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
    const ids = [];
    for (const [index, content] of ["first", "second"].entries()) {
      write(box.target, "alpha/a.txt", content);
      const { id } = createSnapshot({
        stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"),
        files: ["SKILL.md", "a.txt"], pinned: true, version: "v1.0.0", reason: "item 11",
        now: new Date(Date.UTC(2026, 0, 1 + index)),
      });
      ids.push(id);
    }
    write(box.target, "alpha/a.txt", "a");
    return { ...value, ids };
  });
}

test("item 11 escape from the Restore review returns to the snapshot picker with the pick kept", async (t) => {
  const { box, run, ids } = await restoreFixture(t);
  const older = `> alpha/${ids[0]}`;
  const result = await drive(run, ["restore"], [
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Choose a saved copy to restore.", key: DOWN },
    { text: older, key: ENTER },
    { text: "Plan review", key: ESC },
    { text: older, key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
  assertRestored(result);
});

test("item 11 escape from the snapshot picker returns to the skill picker", async (t) => {
  const { run } = await restoreFixture(t);
  const result = await drive(run, ["restore"], [
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Choose a saved copy to restore.", key: ESC },
    { text: "On this machine", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertRestored(result);
});

test("item 11 a menu-chosen Restore starts from the snapshot picker again after backing out", async (t) => {
  const { run, ids } = await restoreFixture(t);
  const toRestore = Array.from({ length: 5 }, () => ({ text: "Choose a command.", key: DOWN }));
  const result = await drive(run, [], [
    ...toRestore,
    { text: "Choose a command.", key: ENTER },
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Choose a saved copy to restore.", key: DOWN },
    { text: `> alpha/${ids[0]}`, key: ENTER },
    { text: "Plan review", key: ESC },
    { text: `> alpha/${ids[0]}`, key: ESC },
    { text: "On this machine", key: ESC },
    ...toRestore,
    { text: "Choose a command.", key: ENTER },
    { text: "Restore · step 1 of 4 · Skills", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: `> alpha/${ids[1]}`, key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertRestored(result);
});

test("R1 a blocked Restore with --snapshot returns to the picker and asks for a snapshot", async (t) => {
  const { run } = await restoreFixture(t);
  const result = await drive(run, ["restore", "--snapshot", "alpha/missing"], [
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Restore · Cannot continue", key: ENTER },
    { text: "On this machine", key: "a" },
    { text: "[x] alpha", key: ENTER },
    { text: "Choose a saved copy to restore.", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assertRestored(result);
});

test("R2 going back to a repeated decision keeps the repeat toggle on", async (t) => {
  const { box, run } = await twoAdoptionFixture(t);
  const result = await drive(run, ["install", "--all"], [
    { text: "Decision 1 of 2 · alpha", key: DOWN },
    { text: "Same answer for the remaining 1 skill", key: " " },
    { text: "[x] Same answer for the remaining 1 skill", key: UP },
    { text: "Leave it as it is", key: UP },
    { text: ALPHA_SAVE, key: ENTER },
    { text: "Plan review", key: ESC },
    { text: "[x] Same answer for the remaining 1 skill", key: "q" },
  ]);
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  assert.equal(read(box.target, "beta/b.txt"), "beta mine");
  assertRestored(result);
});

test("item 14 the menu shows a state line and descriptions and never checks the network at startup", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" } },
    beta: { version: "v1.0.0", files: { "a.txt": "b" } },
  });
  write(box.target, "beta/a.txt", "mine");
  const result = await drive(run, [], [{ text: "Choose a command.", key: "q" }], { env: { ...box.env, NO_COLOR: "1" } });
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  const frame = stripAnsi(result.output);
  assert.match(frame, /2 available · 1 installed · 1 on disk, not tracked/);
  assert.match(frame, /> Status {5}See what is installed \(changes nothing\)/);
  assert.match(frame, /Restore {4}no saved copies/);
  assert.doesNotMatch(frame, /Checking /);
});

test("item 12 the install picker is an aligned table with plain state words and a count", async (t) => {
  const { box, run } = await fixture(t);
  replaceSource(box, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" } },
    beta: { version: "v1.2.0", files: { "a.txt": "b" } },
  });
  write(box.target, "beta/a.txt", "mine");
  const result = await drive(run, ["install"], [
    { text: "On this machine", key: " " },
    { text: "1 of 2 selected", key: "q" },
  ], { env: { ...box.env, NO_COLOR: "1" } });
  assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
  const frame = stripAnsi(result.output);
  assert.match(frame, /Which skills do you want to install\? +0 of 2 selected/);
  assert.match(frame, /Skill +Version +On this machine +If selected/);
  assert.match(frame, /alpha +v1\.0\.0 +not installed +install/);
  assert.match(frame, /beta +v1\.2\.0 +on disk, not tracked +you decide/);
  assert.doesNotMatch(frame, /absent|unmanaged/);
});

async function stalledRemote(t) {
  const connected = Promise.withResolvers();
  const sockets = new Set();
  const server = http.createServer(() => connected.resolve());
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}/remote.git`, connected: connected.promise };
}

const CACHE_ENTRY = /(^|[\\/])cache([\\/]|$)/;

function treeOutsideCache(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true }).filter((entry) => !CACHE_ENTRY.test(entry)).sort();
}

for (const [keyName, key] of [["Ctrl-C", CTRL_C], ["Esc", ESC], ["q", "q"]]) {
  test(`${keyName} during the TUI Check phase exits 130 and leaves no partial state`, async (t) => {
    const { box, run } = await fixture(t);
    assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
    const remote = await stalledRemote(t);
    const stateBefore = treeOutsideCache(box.stateDir);
    const targetBefore = treeOutsideCache(box.target);
    const result = await drive(run, ["check", "--remote", remote.url], [
      { text: "for new versions...", key },
    ]);
    assert.equal(result.exit, INTERRUPTED_EXIT, result.stderr);
    assert.match(stripAnsi(result.output), /for new versions\.\.\./);
    assert.deepEqual(treeOutsideCache(box.stateDir), stateBefore);
    assert.deepEqual(treeOutsideCache(box.target), targetBefore);
    const cacheRoot = path.join(box.target, ".skills-installer", "cache");
    const cacheEntries = fs.existsSync(cacheRoot) ? fs.readdirSync(cacheRoot) : [];
    assert.deepEqual(cacheEntries.filter((entry) => !entry.startsWith("remote.git")), []);
    assert.match(stripAnsi(result.output), /Quit\. Nothing was changed\./);
    assertRestored(result);
  });
}
