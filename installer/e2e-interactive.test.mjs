import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";

import { hashBuffer } from "./lib/hash.mjs";
import { acquireLock } from "./lib/lock.mjs";
import { createSnapshot } from "./lib/snapshot.mjs";
import {
  makeCliFixture as fixture, read, readInstalledRecord as record, replaceSource, write,
} from "./test-support.mjs";

const CTRL_C = "\x03";
const EXIT_INTERRUPTED = 130;
const EMPTY_PLAN_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

function isPromptReady(text) {
  return text.endsWith("> ") || text.endsWith(": ") || text.endsWith("[y/N] ") || text.endsWith("[Y/n] ");
}

function ttyPlanJson(output) {
  const jsonStart = output.indexOf('{\n  "plan":');
  assert.notEqual(jsonStart, -1, output);
  return JSON.parse(output.slice(jsonStart));
}

async function runTty(run, args, inputs) {
  const pending = [...inputs];
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.isTTY = true;
  stdout.isTTY = true;
  let captured = "";
  let sincePrompt = "";
  stdout.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    captured += text;
    sincePrompt += text;
    if (!isPromptReady(sincePrompt) || pending.length === 0) return;
    sincePrompt = "";
    const next = pending.shift();
    setImmediate(() => stdin.write(next));
  });
  const result = await run(args, { stdin, stdout });
  assert.equal(pending.length, 0, `Unused TTY inputs: ${pending.join(", ")}`);
  return { ...result, stdout: captured };
}

test("an interactive session without a command opens the menu and runs status", async (t) => {
  const { run } = await fixture(t);
  const result = await run([], { answers: ["1"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /Choose a command/);
  assert.match(result.stdout, /Target:/);
});

test("item 10 the numbered fallback ends after Status and Check with their own exit codes", async (t) => {
  const { box, run } = await fixture(t);
  const status = await run([], { answers: ["1"] });
  assert.equal(status.exit, 0, status.stderr);
  assert.equal(status.stdout.match(/Choose a command \(a number from 1 to \d\):/g)?.length, 1);

  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "new" } } });
  const check = await run(["--source", box.repo], { answers: ["2"] });
  assert.equal(check.exit, 1, check.stderr);
  assert.equal(check.stdout.match(/Choose a command \(a number from 1 to \d\):/g)?.length, 1);
});

test("item 10 the numbered fallback exits with the error code instead of returning to the menu", async (t) => {
  const { run } = await fixture(t);
  const result = await run([], { answers: ["7"] });
  assert.equal(result.exit, 2, result.stderr);
  assert.match(result.stderr, /configure requires an installed skill\./);
  assert.equal(result.stdout.match(/Choose a command \(a number from 1 to \d\):/g)?.length, 1);
});

test("item 10 non-interactive and JSON commands never show a menu and keep their exit codes", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "new" } } });
  const status = await run(["status"]);
  assert.equal(status.exit, 0, status.stderr);
  const check = await run(["check", "--source", box.repo]);
  assert.equal(check.exit, 1, check.stderr);
  const checkJson = await run(["check", "--source", box.repo, "--json"], { answers: [] });
  assert.equal(checkJson.exit, 1, checkJson.stderr);
  const configure = await run(["configure", "missing"]);
  assert.equal(configure.exit, 2, configure.stderr);
  for (const result of [status, check, checkJson, configure]) {
    assert.doesNotMatch(result.stdout, /Choose a command|back to menu/);
  }
});

test("an invalid menu answer is rejected and asked again", async (t) => {
  const { run } = await fixture(t);
  const result = await run([], { answers: ["9", "1"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /Invalid answer "9": enter a number from 1 to 8\./);
  assert.equal(result.stdout.match(/Choose a command \(a number from 1 to \d\):/g)?.length, 2);
  assert.match(result.stdout, /Target:/);
});

test("the third invalid menu answer stops before any target write", async (t) => {
  const { box, run } = await fixture(t);
  const result = await run([], { answers: ["9", "text", ""] });
  assert.equal(result.exit, 2);
  assert.match(result.stderr, /Invalid answer "": enter a number from 1 to 8\./);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);
  assert.equal(fs.existsSync(path.join(box.target, ".skills-install.json")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
});

test("interactive skill selection accepts multiple names", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" } },
    beta: { version: "v1.0.0", files: { "b.txt": "b" } },
    gamma: { version: "v1.0.0", files: { "g.txt": "g" } },
  });
  const result = await run(["install"], { answers: ["1, 2", "yes"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.deepEqual(Object.keys(record(box).skills), ["alpha", "beta"]);
  assert.equal(fs.existsSync(path.join(box.target, "gamma")), false);
});

test("interactive conflict and adoption choices apply their selected updates", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha old" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta released" } },
  });
  assert.equal((await run(["install", "--skill", "alpha", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "alpha mine");
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "alpha new" } } });
  write(box.target, "beta/SKILL.md", read(box.repo, "skills/beta/SKILL.md"));
  write(box.target, "beta/b.txt", "beta mine");

  const result = await run(["install", "--skill", "alpha,beta"], { answers: ["1", "1", "yes"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha new");
  assert.equal(read(box.target, "beta/b.txt"), "beta released");
  assert.match(result.stdout, /alpha: applied/);
  assert.match(result.stdout, /beta: applied/);
});

test("numbered fallback asks separately for two adoption decisions", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha released" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta released" } },
  });
  write(box.target, "alpha/SKILL.md", read(box.repo, "skills/alpha/SKILL.md"));
  write(box.target, "alpha/a.txt", "alpha mine");
  write(box.target, "beta/SKILL.md", read(box.repo, "skills/beta/SKILL.md"));
  write(box.target, "beta/b.txt", "beta mine");

  const result = await run(["install", "--all"], { answers: ["1", "2", "yes"] });

  assert.equal(result.exit, 1, result.stderr);
  assert.equal(result.stdout.match(/What should happen to your copy\?/g)?.length, 2);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha released");
  assert.equal(read(box.target, "beta/b.txt"), "beta mine");
  assert.deepEqual(Object.keys(record(box).skills), ["alpha"]);
});

test("a declined downgrade skips only that skill and later major prompts still apply", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v2.0.0", files: { "a.txt": "alpha two" } },
    beta: { version: "v2.0.0", files: { "b.txt": "beta two" } },
  });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha one" } },
    beta: { version: "v3.0.0", files: { "b.txt": "beta three" } },
  });

  const result = await run(["install", "--all"], { answers: ["2", "1", "yes"] });
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.stdout, /alpha: skipped/);
  assert.match(result.stdout, /beta: applied/);
  assert.doesNotMatch(result.stdout, /decision:/);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha two");
  assert.equal(read(box.target, "beta/b.txt"), "beta three");
  assert.equal(record(box).skills.alpha.version, "v2.0.0");
  assert.equal(record(box).skills.beta.version, "v3.0.0");
});

test("a declined cross-version restore reports nothing to apply", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "one" } },
  });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const saved = createSnapshot({
    stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"),
    files: ["SKILL.md", "a.txt"], pinned: true, version: "v1.0.0", reason: "restore choice",
  });
  replaceSource(box, { alpha: { version: "v2.0.0", files: { "a.txt": "two" } } });
  assert.equal((await run(["install", "--all", "--allow-major", "--apply"])).exit, 0);

  const result = await run(["restore", "--skill", "alpha", "--snapshot", saved.id], { answers: ["2"] });
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.stdout, /alpha: skip/);
  assert.match(result.stdout, /Nothing to apply\./);
  assert.doesNotMatch(result.stdout, /Apply this plan\?/);
  assert.equal(read(box.target, "alpha/a.txt"), "two");
  assert.equal(record(box).skills.alpha.version, "v2.0.0");
});

test("interactive lock takeover requires confirmation", async (t) => {
  const { box, run } = await fixture(t);
  const held = acquireLock({ stateDir: box.stateDir, command: "test", isAlive: () => true });
  t.after(() => held.release());
  const result = await run(["install", "--all"], { answers: ["yes", "yes"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stderr, /Lock held by host/);
  assert.match(result.stdout, /Break the held lock/);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
});

test("interactive restore offers a snapshot picker", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "one" } },
  });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const saved = createSnapshot({
    stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"),
    files: ["SKILL.md", "a.txt"], pinned: true, version: "v1.0.0", reason: "picker",
  });
  write(box.target, "alpha/a.txt", "edited");

  const result = await run(["restore", "--skill", "alpha"], { answers: ["1", "yes"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /Choose a saved copy to restore/);
  assert.equal(read(box.target, "alpha/a.txt"), "one");
});

test("interactive pruning confirms inclusion of pinned snapshots", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const saved = createSnapshot({
    stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"), files: ["a.txt"],
    pinned: true, version: "v1.0.0", reason: "old pinned", now: new Date("2020-01-01T00:00:00.000Z"),
  });
  const result = await run(["restore", "--prune", "--older-than", "1", "--include-pinned"], {
    answers: ["yes", "yes"],
  });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /Also delete old saved copies/);
  assert.equal(fs.existsSync(path.join(box.stateDir, "snapshots", "alpha", saved.id)), false);
});

test("interactive preflight confirms creation of a missing skills directory", async (t) => {
  const { box, run } = await fixture(t);
  fs.rmSync(box.target, { recursive: true, force: true });
  const result = await run(["install", "--all"], { answers: ["yes", "yes"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /Create missing skills directory/);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
});

test("declining creation of a missing skills directory stops before writing", async (t) => {
  const { box, run } = await fixture(t);
  fs.rmSync(box.target, { recursive: true, force: true });
  const result = await run(["install", "--all"], { answers: ["no"] });
  assert.equal(result.exit, 3);
  assert.match(result.stderr, /Skills directory does not exist/);
  assert.equal(fs.existsSync(box.target), false);
});

test("a target write-permission failure stops before installation", async (t) => {
  const { box, run } = await fixture(t);
  const originalAccess = fs.accessSync;
  t.mock.method(fs, "accessSync", (target, mode) => {
    if (path.resolve(target) === path.resolve(box.target) && mode === fs.constants.W_OK) {
      const error = new Error("EACCES: fixture target is not writable");
      error.code = "EACCES";
      throw error;
    }
    return originalAccess(target, mode);
  });
  const result = await run(["install", "--all", "--apply"]);
  assert.equal(result.exit, 3);
  assert.match(result.stderr, /EACCES/);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);
});

test("a linked skills directory resolves to its real target", async (t) => {
  const { box, run } = await fixture(t);
  const actualTarget = path.join(box.root, "actual-skills");
  fs.mkdirSync(actualTarget);
  fs.rmSync(box.target, { recursive: true, force: true });
  fs.symlinkSync(actualTarget, box.target, process.platform === "win32" ? "junction" : "dir");
  const result = await run(["status", "--json"]);
  assert.equal(result.exit, 0, result.stderr);
  assert.equal(result.json().target, fs.realpathSync(actualTarget));
});

test("loop and overseer plans print the orchestrate companion notice", async (t) => {
  const { run } = await fixture(t, {
    loop: { version: "v1.0.0", files: { "l.txt": "l" }, setup: { schema: 2, companions: ["orchestrate"] } },
    overseer: { version: "v1.0.0", files: { "o.txt": "o" }, setup: { schema: 2, companions: ["orchestrate"] } },
  });
  const result = await run(["install", "--skill", "loop,overseer", "--json"]);
  assert.equal(result.exit, 1, result.stderr);
  for (const skill of result.json().plan.skills) {
    assert.ok(skill.notices.includes("suggests orchestrate"));
  }
});

test("a missing journal pre-image marks incomplete and the next repair run succeeds", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "new");
  write(box.stateDir, "journal/alpha.json", `${JSON.stringify({
    schema: 1, skill: "alpha", started_at: new Date().toISOString(),
    ops: [{
      op: "replace", path: "a.txt", preimage_hash: hashBuffer(Buffer.from("a")),
      planned_hash: hashBuffer(Buffer.from("new")), preimage_file: "preimage/alpha/missing/a.txt",
    }],
  })}\n`);

  const failed = await run(["install", "--skill", "alpha", "--json"]);
  assert.equal(failed.exit, 3);
  assert.ok(record(box).skills.alpha.incomplete);
  assert.equal(fs.existsSync(path.join(box.stateDir, "journal", "alpha.json")), false);

  const repaired = await run(["install", "--skill", "alpha", "--repair", "--apply", "--json"]);
  assert.equal(repaired.exit, 0, repaired.stderr);
  assert.equal(record(box).skills.alpha.incomplete, null);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
});

test("plan ids distinguish no-op decisions and guard unchanged and drifting apply targets", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha released" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta released" } },
  });
  write(box.target, "alpha/a.txt", "alpha mine");
  write(box.target, "beta/b.txt", "beta mine");
  const alpha = await run(["install", "--skill", "alpha", "--adopt", "leave", "--json"]);
  const beta = await run(["install", "--skill", "beta", "--adopt", "leave", "--json"]);
  assert.notEqual(alpha.json().plan.fingerprint, beta.json().plan.fingerprint);
  assert.notEqual(alpha.json().plan.fingerprint, EMPTY_PLAN_HASH);
  assert.notEqual(beta.json().plan.fingerprint, EMPTY_PLAN_HASH);

  const unchanged = await run([
    "install", "--skill", "alpha", "--adopt", "leave", "--plan-id", alpha.json().plan.fingerprint, "--apply", "--json",
  ]);
  assert.equal(unchanged.exit, 1, unchanged.stderr);

  const adopting = await run(["install", "--skill", "alpha", "--adopt", "snapshot", "--json"]);
  write(box.target, "alpha/a.txt", "drift after planning");
  const drift = await run([
    "install", "--skill", "alpha", "--adopt", "snapshot", "--plan-id", adopting.json().plan.fingerprint,
    "--apply", "--json",
  ]);
  assert.equal(drift.exit, 3);
  assert.match(drift.stderr, /Plan id does not match/);
});

test("interactive confirmation prints one result without a plan exit or repeated plan", async (t) => {
  const { run } = await fixture(t);
  const result = await run(["install", "--all"], { answers: ["yes"] });
  assert.equal(result.exit, 0, result.stderr);
  const confirmationIndex = result.stdout.indexOf("Apply this plan?");
  assert.notEqual(confirmationIndex, -1);
  const preview = result.stdout.slice(0, confirmationIndex);
  const confirmed = result.stdout.slice(confirmationIndex);
  assert.doesNotMatch(preview, /^Exit:/m);
  assert.doesNotMatch(confirmed, /install plan|Plan id:/);
  assert.match(confirmed, /Checking files\.\.\./);
  assert.match(confirmed, /alpha: applied/);
  assert.match(confirmed, /Next\n  1\. Restart Claude Code to load skill changes\./);
  assert.doesNotMatch(confirmed, /Reconnect Claude Code MCP clients/);
  assert.equal(confirmed.match(/^Exit:/gm)?.length, 1);
});

test("numbered fallback confirmation accepts 1", async (t) => {
  const { box, run } = await fixture(t);
  const result = await run(["install", "--all"], { answers: ["1"] });
  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /alpha: applied/);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
});

test("numbered fallback confirmation rejects 3 and accepts 2", async (t) => {
  const { box, run } = await fixture(t);
  const result = await run(["install", "--all"], { answers: ["3", "2"] });
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.stdout, /Invalid answer "3": enter 1, 2, y, yes, n, or no\./);
  assert.match(result.stdout, /Cancelled\. Nothing was changed\./);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);
});

test("an all-leave interactive plan reports nothing to apply without confirmation", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, "alpha/a.txt", "mine");
  const result = await run(["install", "--all"], { answers: ["2"] });
  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.stdout, /Nothing to apply\./);
  assert.match(result.stdout, /Exit: 1 \(1 skill skipped\)/);
  assert.doesNotMatch(result.stdout, /Apply this plan\?/);
  assert.equal(result.stdout.match(/^Exit:/gm)?.length, 1);
  assert.equal(fs.existsSync(path.join(box.target, ".skills-install.json")), false);
});

test("an up-to-date skill with pending setup is rechecked without an apply confirmation", async (t) => {
  const setup = {
    schema: 2,
    steps: [{
      id: "register", type: "external", description: "register fixture",
      probe: {
        kind: "json-key", file: "{target}/setup-probe.json", keyPath: ["registered"],
        expect: { command: "{node}", args: ["{skillDir}/scripts/server.mjs"] },
      },
      command: ["claude", "mcp", "add", "alpha", "--", "{node}", "{skillDir}/scripts/server.mjs"],
      undo: ["claude", "mcp", "remove", "alpha"],
    }],
  };
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" }, setup },
  });
  assert.equal((await run(["install", "--all", "--apply", "--json"])).exit, 1);

  const result = await run(["install", "--all"], { answers: ["2"] });

  assert.equal(result.exit, 1, result.stderr);
  assert.match(result.stdout, /alpha\/register: external setup is not installed/);
  assert.match(result.stdout, /  1\) I ran it, check again\n  2\) Skip for now - asked again next run\n  3\) Never ask again - recorded, this step stays off/);
  assert.doesNotMatch(result.stdout, /recheck|decline/);
  assert.doesNotMatch(result.stdout, /Apply this plan\?/);
  assert.doesNotMatch(result.stdout, /Nothing to apply\./);
  assert.equal(fs.existsSync(path.join(box.target, "setup-probe.txt")), false);
});

test("TTY JSON emits a plan when an interactive no-op needs no confirmation", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, "alpha/a.txt", "mine");

  const result = await run(["install", "--all", "--json"], { answers: ["2"] });

  assert.equal(result.exit, 1, result.stderr);
  assert.equal(ttyPlanJson(result.stdout).plan.command, "install");
  assert.equal(ttyPlanJson(result.stdout).plan.skills[0].action, "none");
  assert.equal(ttyPlanJson(result.stdout).result, null);
});

test("TTY JSON emits a plan when apply confirmation is declined", async (t) => {
  const { box, run } = await fixture(t);

  const result = await run(["install", "--all", "--json"], { answers: ["no"] });

  assert.equal(result.exit, 1, result.stderr);
  assert.equal(ttyPlanJson(result.stdout).plan.command, "install");
  assert.equal(ttyPlanJson(result.stdout).result, null);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);
});

test("TTY JSON Ctrl-C never appends a human ending to stdout", async (t) => {
  const { run } = await fixture(t);

  const result = await runTty(run, ["install", "--json"], [CTRL_C]);

  assert.equal(result.exit, EXIT_INTERRUPTED, result.stderr);
  assert.doesNotMatch(result.stdout, /Quit\. Nothing was changed\.|Stopped\. Nothing is left half-written\./);
});

test("a pasted empty line cannot answer the first adoption prompt", async (t) => {
  const { box, run } = await fixture(t);
  write(box.target, "alpha/SKILL.md", read(box.repo, "skills/alpha/SKILL.md"));
  write(box.target, "alpha/a.txt", "alpha mine");

  const result = await run(["install", "--skill", "alpha"], {
    answers: ["1", "yes"],
    initialInput: "\n",
    answerDelayMs: 60,
    prompterOptions: { staleInputWindowMs: 30 },
  });

  assert.equal(result.exit, 0, result.stderr);
  assert.match(result.stdout, /alpha: applied/);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
  assert.equal(record(box).skills.alpha.version, "v1.0.0");
});

test("interactive Ctrl-C at live prompts exits 130 with lock released and no target writes", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha old" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta released" } },
  });
  const lockPath = path.join(box.stateDir, "lock");
  const recordPath = path.join(box.target, ".skills-install.json");

  const atMenu = await runTty(run, [], [CTRL_C]);
  assert.equal(atMenu.exit, EXIT_INTERRUPTED, atMenu.stderr);
  assert.equal(atMenu.stderr, "");
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(recordPath), false);

  const atSkills = await runTty(run, ["install"], [CTRL_C]);
  assert.equal(atSkills.exit, EXIT_INTERRUPTED, atSkills.stderr);
  assert.equal(atSkills.stderr, "");
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(recordPath), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);

  const atConfirm = await runTty(run, ["install", "--all"], [CTRL_C]);
  assert.equal(atConfirm.exit, EXIT_INTERRUPTED, atConfirm.stderr);
  assert.equal(atConfirm.stderr, "");
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(recordPath), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);

  write(box.target, "beta/SKILL.md", read(box.repo, "skills/beta/SKILL.md"));
  write(box.target, "beta/b.txt", "beta mine");
  const atAdoption = await runTty(run, ["install", "--skill", "beta"], [CTRL_C]);
  assert.equal(atAdoption.exit, EXIT_INTERRUPTED, atAdoption.stderr);
  assert.equal(atAdoption.stderr, "");
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(fs.existsSync(recordPath), false);
  assert.equal(read(box.target, "beta/b.txt"), "beta mine");

  assert.equal((await run(["install", "--skill", "alpha", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "alpha mine");
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "alpha new" } } });
  const atConflict = await runTty(run, ["install", "--skill", "alpha"], [CTRL_C]);
  assert.equal(atConflict.exit, EXIT_INTERRUPTED, atConflict.stderr);
  assert.equal(atConflict.stderr, "");
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha mine");
  assert.equal(record(box).skills.alpha.version, "v1.0.0");
});

test("Ctrl-C at adoption after an apply leaves record and state directories clean", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta released" } },
  });
  assert.equal((await run(["install", "--skill", "alpha", "--apply"])).exit, 0);
  write(box.target, "beta/SKILL.md", read(box.repo, "skills/beta/SKILL.md"));
  write(box.target, "beta/b.txt", "beta mine");
  const recordBefore = read(box.target, ".skills-install.json");

  const interrupted = await runTty(run, ["install", "--skill", "beta"], [CTRL_C]);

  assert.equal(interrupted.exit, EXIT_INTERRUPTED, interrupted.stderr);
  assert.equal(read(box.target, ".skills-install.json"), recordBefore);
  assert.equal(read(box.target, "beta/b.txt"), "beta mine");
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "staging")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "journal")), false);
});

test("non-terminal stdout prompts rely on process SIGINT without an extra stdin data listener", async (t) => {
  const { box, run } = await fixture(t);
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.isTTY = true;
  let dataListeners = 0;
  stdin.on("newListener", (event) => {
    if (event === "data") dataListeners += 1;
  });
  let sincePrompt = "";
  let signaled = false;
  stdout.on("data", (chunk) => {
    sincePrompt += chunk.toString("utf8");
    if (!isPromptReady(sincePrompt) || signaled) return;
    signaled = true;
    setImmediate(() => process.emit("SIGINT"));
  });

  const result = await run(["install", "--all"], { stdin, stdout });
  assert.equal(result.exit, EXIT_INTERRUPTED, result.stderr);
  assert.equal(dataListeners, 1);
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);
});
