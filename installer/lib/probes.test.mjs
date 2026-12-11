import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { makeSandbox } from "../test-support.mjs";
import { checkRequires, findCommand, runBusyProbes, runCheckSteps } from "./probes.mjs";
import { resolveTarget } from "../targets/claude-code.mjs";
import { defaultSetup } from "./setup-schema.mjs";

const MANIFESTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "skills");
const NOW = new Date("2026-12-09T10:00:00.000Z");
const FRESH_AT = "2026-12-09T09:59:30.000Z";
const STALE_AT = "2026-12-09T09:50:00.000Z";

function loadSetup(skill) {
  return JSON.parse(readFileSync(join(MANIFESTS_DIR, `${skill}.json`), "utf8"));
}

function withSandbox(run) {
  const sandbox = makeSandbox("probes-");
  try {
    return run(sandbox);
  } finally {
    sandbox.cleanup();
  }
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function heartbeat(overrides = {}) {
  return { session: "s", instance: "i", pid: 1, harness: "t3", started_at: STALE_AT, at: FRESH_AT, ended: false, ...overrides };
}

function initRepo(sandbox) {
  execFileSync("git", ["init", "-q"], { cwd: sandbox.repo, env: sandbox.env });
  return sandbox.repo;
}

test("orchestrate busy: a live heartbeat under ORCHESTRATE_STATE_DIR is busy", () => {
  withSandbox((sandbox) => {
    writeJson(join(sandbox.orchestrateState, "heartbeats", "s", "i.json"), heartbeat());
    const result = runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env: sandbox.env, now: NOW });
    assert.equal(result.busy, true);
    assert.match(result.detail, /live session/);
    assert.match(result.detail, /i\.json/);
  });
});

test("orchestrate busy: ended or stale heartbeats are not busy", () => {
  withSandbox((sandbox) => {
    writeJson(join(sandbox.orchestrateState, "heartbeats", "s", "ended.json"), heartbeat({ ended: true }));
    writeJson(join(sandbox.orchestrateState, "heartbeats", "s", "stale.json"), heartbeat({ at: STALE_AT }));
    writeJson(join(sandbox.orchestrateState, "heartbeats", "s", "bad-date.json"), heartbeat({ at: "nope" }));
    const result = runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env: sandbox.env, now: NOW });
    assert.deepEqual(result, { busy: false, detail: "" });
  });
});

test("orchestrate busy: the window is exactly 4 heartbeats of 30 s", () => {
  withSandbox((sandbox) => {
    const edge = new Date(NOW.getTime() - 120000).toISOString();
    const beyond = new Date(NOW.getTime() - 120001).toISOString();
    writeJson(join(sandbox.orchestrateState, "heartbeats", "s", "edge.json"), heartbeat({ at: edge }));
    assert.equal(runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env: sandbox.env, now: NOW }).busy, true);
    writeJson(join(sandbox.orchestrateState, "heartbeats", "s", "edge.json"), heartbeat({ at: beyond }));
    assert.equal(runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env: sandbox.env, now: NOW }).busy, false);
  });
});

test("orchestrate busy: without ORCHESTRATE_STATE_DIR it reads <home>/.orchestrate-state/v2", () => {
  withSandbox((sandbox) => {
    writeJson(join(sandbox.home, ".orchestrate-state", "v2", "heartbeats", "s", "i.json"), heartbeat());
    const env = { ...sandbox.env };
    delete env.ORCHESTRATE_STATE_DIR;
    const result = runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env, now: NOW });
    assert.equal(result.busy, true);
  });
});

test("orchestrate busy: a missing state directory is not busy", () => {
  withSandbox((sandbox) => {
    const env = { ...sandbox.env, ORCHESTRATE_STATE_DIR: join(sandbox.root, "absent") };
    assert.equal(runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env, now: NOW }).busy, false);
  });
});

test("orchestrate busy: an unparseable heartbeat is busy and names the file", () => {
  withSandbox((sandbox) => {
    const heartbeatPath = join(sandbox.orchestrateState, "heartbeats", "s", "broken.json");
    mkdirSync(dirname(heartbeatPath), { recursive: true });
    writeFileSync(heartbeatPath, "{ half-written");
    const result = runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env: sandbox.env, now: NOW });
    assert.equal(result.busy, true);
    assert.ok(result.detail.includes(heartbeatPath));
    assert.match(result.detail, /JSON|Unexpected|position/i);
  });
});

test("orchestrate busy: an unreadable heartbeat directory is busy and names the directory", { skip: process.platform === "win32" && "Windows does not reproduce this directory permission denial" }, () => {
  withSandbox((sandbox) => {
    const directory = join(sandbox.orchestrateState, "heartbeats", "s");
    mkdirSync(directory, { recursive: true });
    chmodSync(directory, 0);
    let result;
    try {
      result = runBusyProbes({ setup: loadSetup("orchestrate"), cwd: sandbox.root, env: sandbox.env, now: NOW });
    } finally {
      chmodSync(directory, 0o700);
    }
    assert.equal(result.busy, true);
    assert.ok(result.detail.includes(directory));
    assert.match(result.detail, /EACCES|permission denied/i);
  });
});

test("loop busy: a running state.json in the repo is busy, other statuses are not", () => {
  withSandbox((sandbox) => {
    const repo = initRepo(sandbox);
    const statePath = join(repo, ".artifacts", "scope", "loop", "state.json");
    writeJson(statePath, { status: "running" });
    mkdirSync(join(repo, "sub"));
    assert.equal(runBusyProbes({ setup: loadSetup("loop"), cwd: join(repo, "sub"), env: sandbox.env, now: NOW }).busy, true);
    writeJson(statePath, { status: "stopped" });
    assert.equal(runBusyProbes({ setup: loadSetup("loop"), cwd: repo, env: sandbox.env, now: NOW }).busy, false);
  });
});

test("overseer busy: any board row outside done, failed, cancelled is busy", () => {
  withSandbox((sandbox) => {
    const repo = initRepo(sandbox);
    const boardPath = join(repo, ".artifacts", "scope", "overseer", "board.json");
    writeJson(boardPath, { rows: [{ id: "a", status: "done" }, { id: "b", status: "cancelled" }] });
    assert.equal(runBusyProbes({ setup: loadSetup("overseer"), cwd: repo, env: sandbox.env, now: NOW }).busy, false);
    writeJson(boardPath, { rows: [{ id: "a", status: "done" }, { id: "b", status: "running" }] });
    assert.equal(runBusyProbes({ setup: loadSetup("overseer"), cwd: repo, env: sandbox.env, now: NOW }).busy, true);
  });
});

test("overseer busy: a row without status and a board without rows are ignored", () => {
  withSandbox((sandbox) => {
    const repo = initRepo(sandbox);
    writeJson(join(repo, ".artifacts", "a", "overseer", "board.json"), { rows: [{ id: "x" }] });
    writeJson(join(repo, ".artifacts", "b", "overseer", "board.json"), { rows: "nope" });
    writeJson(join(repo, ".artifacts", "c", "overseer", "board.json"), null);
    assert.equal(runBusyProbes({ setup: loadSetup("overseer"), cwd: repo, env: sandbox.env, now: NOW }).busy, false);
  });
});

test("repo probes skip quietly outside a git repository", () => {
  withSandbox((sandbox) => {
    const outside = join(sandbox.root, "plain");
    writeJson(join(outside, ".artifacts", "s", "loop", "state.json"), { status: "running" });
    assert.deepEqual(runBusyProbes({ setup: loadSetup("loop"), cwd: outside, env: sandbox.env, now: NOW }), { busy: false, detail: "" });
  });
});

test("a setup without busy probes is never busy", () => {
  assert.deepEqual(runBusyProbes({ setup: defaultSetup(), cwd: process.cwd(), env: {}, now: NOW }), { busy: false, detail: "" });
});

function installFakeCommand(directory, name) {
  mkdirSync(directory, { recursive: true });
  const file = join(directory, process.platform === "win32" ? `${name}.cmd` : name);
  writeFileSync(file, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n");
  chmodSync(file, 0o755);
  return file;
}

test("checkRequires: node minimum compares the running version", () => {
  const setup = { ...defaultSetup(), requires: [{ kind: "node", min: "0.0.1" }, { kind: "node", min: "999.0.0", hint: "upgrade" }] };
  const [passing, failing] = checkRequires({ setup, env: {} });
  assert.equal(passing.ok, true);
  assert.equal(passing.name, "node");
  assert.equal(failing.ok, false);
  assert.match(failing.detail, /below 999\.0\.0/);
  assert.equal(failing.hint, "upgrade");
});

test("checkRequires: commands are found on PATH without spawning, missing ones report their hint", () => {
  withSandbox((sandbox) => {
    const bin = join(sandbox.root, "bin");
    const file = installFakeCommand(bin, "fakegh");
    const env = { PATH: bin, PATHEXT: ".CMD;.EXE" };
    const setup = {
      ...defaultSetup(),
      requires: [
        { kind: "command", name: "fakegh", hint: "https://cli.github.com" },
        { kind: "command", name: "fakeaz", hint: "https://az" },
      ],
    };
    const [found, missing] = checkRequires({ setup, env });
    assert.equal(found.ok, true);
    assert.equal(found.detail.toLowerCase(), file.toLowerCase());
    assert.equal(missing.ok, false);
    assert.equal(missing.hint, "https://az");
    assert.equal(findCommand({ name: "fakegh", env: { PATH: "" } }), null);
  });
});

test("runCheckSteps: overseer guard resolves when the target is the default profile", () => {
  withSandbox((sandbox) => {
    const guard = join(sandbox.target, "overseer", "hooks", "guard.mjs");
    mkdirSync(dirname(guard), { recursive: true });
    writeFileSync(guard, "");
    const bin = join(sandbox.root, "bin");
    installFakeCommand(bin, "node");
    const env = { PATH: bin, PATHEXT: ".CMD" };
    const results = runCheckSteps({ setup: loadSetup("overseer"), target: sandbox.target, home: sandbox.home, env });
    assert.deepEqual(results.map(({ id, ok }) => ({ id, ok })), [{ id: "guard-path", ok: true }, { id: "node-on-path", ok: true }]);
  });
});

function writeGuard(skillsDir) {
  const guard = join(skillsDir, "overseer", "hooks", "guard.mjs");
  mkdirSync(dirname(guard), { recursive: true });
  writeFileSync(guard, "");
}

function guardCheckFor({ sandbox, configDir, targetFlag }) {
  const env = { PATH: "", CLAUDE_CONFIG_DIR: configDir, HOME: sandbox.home, USERPROFILE: sandbox.home };
  const resolved = resolveTarget({ targetFlag, env });
  const [guardCheck] = runCheckSteps({ setup: loadSetup("overseer"), target: resolved.skillsDir, home: sandbox.home, env });
  return guardCheck;
}

test("runCheckSteps: CLAUDE_CONFIG_DIR with the default target passes the guard check", () => {
  withSandbox((sandbox) => {
    const configDir = join(sandbox.root, "cfg");
    writeGuard(join(configDir, "skills"));
    assert.equal(guardCheckFor({ sandbox, configDir }).ok, true);
  });
});

test("runCheckSteps: an explicit target outside CLAUDE_CONFIG_DIR fails the guard check", () => {
  withSandbox((sandbox) => {
    const configDir = join(sandbox.root, "cfg");
    const outsideTarget = join(sandbox.root, "elsewhere", "skills");
    writeGuard(join(configDir, "skills"));
    writeGuard(outsideTarget);
    const guardCheck = guardCheckFor({ sandbox, configDir, targetFlag: outsideTarget });
    assert.equal(guardCheck.ok, false);
    assert.match(guardCheck.detail, /different file/);
  });
});

test("runCheckSteps: an explicit target outside the default config dir fails the guard check", () => {
  withSandbox((sandbox) => {
    const outsideTarget = join(sandbox.root, "elsewhere", "skills");
    writeGuard(outsideTarget);
    const [guardCheck] = runCheckSteps({
      setup: loadSetup("overseer"), target: outsideTarget, home: sandbox.home, env: { PATH: "", HOME: sandbox.home, USERPROFILE: sandbox.home },
    });
    assert.equal(guardCheck.ok, false);
    assert.match(guardCheck.detail, /does not exist/);
  });
});

test("runCheckSteps: a different guard behind the hook path fails, a missing target guard fails, node off PATH fails", () => {
  withSandbox((sandbox) => {
    const hookGuard = join(sandbox.home, ".claude", "skills", "overseer", "hooks", "guard.mjs");
    const otherTarget = join(sandbox.home, ".claude-personal", "skills");
    const targetGuard = join(otherTarget, "overseer", "hooks", "guard.mjs");
    for (const file of [hookGuard, targetGuard]) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, "");
    }
    const setup = loadSetup("overseer");
    const different = runCheckSteps({ setup, target: otherTarget, home: sandbox.home, env: { PATH: "" } });
    assert.equal(different[0].ok, false);
    assert.match(different[0].detail, /different file/);
    assert.equal(different[1].ok, false);
    assert.match(different[1].detail, /not found on PATH/);
    const missing = runCheckSteps({ setup, target: join(sandbox.root, "nowhere"), home: sandbox.home, env: { PATH: "" } });
    assert.equal(missing[0].ok, false);
  });
});

test("runCheckSteps ignores external steps", () => {
  const setup = loadSetup("orchestrate");
  assert.deepEqual(runCheckSteps({ setup, target: "t", home: "h", env: {} }), []);
});
