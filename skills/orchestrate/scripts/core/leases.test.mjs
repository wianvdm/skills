import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, linkSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";

import { executeCommand } from "../budget.mjs";
import { tempStateDir } from "../test-support.mjs";
import { cleanupState } from "./cleanup.mjs";
import { claimLease, listLeases, parseLeaseId, readLease, releaseLease, renewLease, takeAside } from "./leases.mjs";
import { updateSession } from "./sessions.mjs";
import { createContext } from "./state.mjs";

const BUDGET_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "..", "budget.mjs");
const MAIN_CAP = 3;
const RACERS = 8;
const ROUNDS = 3;
const RECLAIM_ROUNDS = 6;
const RECLAIM_RACE_ROUNDS = 6;
const CLEANUP_RACERS = 3;
const ACQUIRE_RACERS = 5;
const EXPIRED_AT = "2020-01-01T00:00:00.000Z";
const LONG_AGO_MS = Date.parse(EXPIRED_AT);

const REGISTRY = `# pools
Fixture registry.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | ${MAIN_CAP} | - | |
| solo | 1 | - | |
`;

const PRESET = `# default
Fixture preset.

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| main | ok | |
| solo | ok | |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
| m1 | main | prov | model-a | | |
| s1 | solo | prov | model-b | | |

ROUTES
| Role | Order |
| :--- | :--- |
${["RECON", "RUNNER", "UNIT", "FEATURE", "REVIEW", "ARCH", "JUDGE"].map((role) => `| [${role}] | m1, s1 |`).join("\n")}
`;

function fresh() {
  const { root, stateDir } = tempStateDir("leases-");
  const presets = join(root, "presets");
  mkdirSync(presets);
  writeFileSync(join(presets, "pools.md"), REGISTRY, "utf8");
  writeFileSync(join(presets, "default.md"), PRESET, "utf8");
  writeFileSync(join(presets, "detect.json"), "[]", "utf8");
  process.env.ORCHESTRATE_PRESETS_DIR = presets;
  process.env.ORCHESTRATE_REGISTRY = join(presets, "pools.md");
  process.env.ORCHESTRATE_T3_CACHE_DIR = join(root, "cache");
  return { stateDir };
}

async function startSessions(count) {
  const sessions = [];
  for (let index = 0; index < count; index++) {
    const { result } = await executeCommand(["session", "start"]);
    sessions.push(result.session);
  }
  return sessions;
}

// Child processes inherit the ORCHESTRATE_* directories set by fresh().
function runChild(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BUDGET_SCRIPT, ...args], { env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

function acquireInChild(session, alias) {
  return runChild(["acquire", "UNIT", "--session", session, "--alias", alias]);
}

function leaseFiles(stateDir, pool) {
  return readdirSync(join(stateDir, "leases", pool)).filter((name) => name.endsWith(".json")).sort();
}

function writeSlot(stateDir, pool, slot, content) {
  const path = join(stateDir, "leases", pool, `${slot}.json`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content, "utf8");
  return path;
}

function expiredLease(pool, slot) {
  return JSON.stringify({
    schema: 1,
    lease_id: `${pool}.${slot}.0badc0de`,
    pool,
    slot,
    session: "gone",
    alias: "x",
    model: "x",
    role: "UNIT",
    task: null,
    acquired_at: EXPIRED_AT,
    expires_at: EXPIRED_AT,
  });
}

test("more racing processes than the cap: exactly cap leases win, the rest wait", async () => {
  for (let round = 0; round < ROUNDS; round++) {
    const env = fresh();
    const sessions = await startSessions(RACERS);
    const outcomes = await Promise.all(sessions.map((session) => acquireInChild(session, "m1")));
    const parsed = outcomes.map(({ status, stdout, stderr }) => ({ status, stderr, body: JSON.parse(stdout) }));
    parsed.forEach(({ stderr }) => assert.equal(stderr, ""));
    const winners = parsed.filter(({ body }) => body.status === "ok");
    const waiting = parsed.filter(({ body }) => body.status === "wait");
    assert.equal(winners.length, MAIN_CAP, `round ${round}`);
    assert.equal(waiting.length, RACERS - MAIN_CAP, `round ${round}`);
    assert.ok(winners.every(({ status }) => status === 0));
    assert.ok(waiting.every(({ status }) => status === 3));
    assert.equal(new Set(winners.map(({ body }) => body.lease_id)).size, MAIN_CAP);
    assert.deepEqual(leaseFiles(env.stateDir, "main"), ["0.json", "1.json", "2.json"]);
  }
});

test("an expired lease is reclaimed by exactly one of two racing processes", async () => {
  for (let round = 0; round < RECLAIM_ROUNDS; round++) {
    const env = fresh();
    const sessions = await startSessions(2);
    writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
    const outcomes = await Promise.all(sessions.map((session) => acquireInChild(session, "s1")));
    const statuses = outcomes.map(({ stdout }) => JSON.parse(stdout).status).sort();
    assert.deepEqual(statuses, ["ok", "wait"], `round ${round}`);
    assert.deepEqual(leaseFiles(env.stateDir, "solo"), ["0.json"]);
    assert.equal(readdirSync(join(env.stateDir, "leases", "solo")).filter((name) => name.endsWith(".reclaim")).length, 0);
  }
});

test("R11 N1: a fresh reclaim marker blocks reclaim and a stale one is taken aside", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const marker = `${path}.reclaiming`;
  writeFileSync(marker, "", "utf8");
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  assert.match(claimLease(context, request).full, /pool solo at cap/);
  assert.equal(readFileSync(path, "utf8"), expiredLease("solo", 0));

  const longAgo = new Date(LONG_AGO_MS);
  utimesSync(marker, longAgo, longAgo);
  const renames = [];
  context.renameFile = (from, to) => {
    renames.push(from);
    renameSync(from, to);
  };
  assert.equal(claimLease(context, request).lease.slot, 0);
  assert.ok(renames.includes(marker));
  assert.deepEqual(readdirSync(dirname(path)), ["0.json"]);
});

test("a malformed lease file is reclaimed once it is old, and left alone while it is young", async () => {
  const env = fresh();
  const [session] = await startSessions(1);
  const path = writeSlot(env.stateDir, "solo", 0, "{half a lease");
  const young = await executeCommand(["acquire", "UNIT", "--session", session, "--alias", "s1"]);
  assert.equal(young.result.status, "wait");

  const longAgo = new Date(LONG_AGO_MS);
  utimesSync(path, longAgo, longAgo);
  const old = await executeCommand(["acquire", "UNIT", "--session", session, "--alias", "s1"]);
  assert.equal(old.result.status, "ok");
});

test("a live lease is never reclaimed and release deletes only the matching id", () => {
  const env = fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const first = claimLease(context, request);
  assert.match(first.lease.lease_id, /^solo\.0\.[0-9a-f]{8}$/);
  const second = claimLease(context, { ...request, session: "b" });
  assert.match(second.full, /pool solo at cap \(1\/1\)/);
  assert.equal(releaseLease(context, "solo.0.00000000").released, false);
  assert.equal(listLeases(context, "solo").length, 1);
  assert.deepEqual(releaseLease(context, first.lease.lease_id), { released: true, pool: "solo" });
  assert.equal(listLeases(context, "solo").length, 0);
  assert.deepEqual(leaseFiles(env.stateDir, "solo"), []);
});

test("a live stranded reclaim lease occupies its cap-1 slot", async () => {
  const env = fresh();
  const [session] = await startSessions(1);
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  const path = join(env.stateDir, "leases", "solo", "0.json");
  const tombstone = `${path}.deadbeef.reclaim`;
  renameSync(path, tombstone);
  assert.equal(listLeases(context, "solo")[0].lease_id, holder.lease_id);
  const outcome = await executeCommand(["acquire", "UNIT", "--session", session, "--alias", "s1"]);
  assert.equal(outcome.result.status, "wait");
  assert.equal(readFileSync(tombstone, "utf8"), JSON.stringify(holder, null, 2) + "\n");
  assert.deepEqual(leaseFiles(env.stateDir, "solo"), []);
});

test("an expired stranded reclaim lease is deleted on sight and its slot can be claimed", async () => {
  const env = fresh();
  const [session] = await startSessions(1);
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const tombstone = `${path}.deadbeef.reclaim`;
  renameSync(path, tombstone);
  const outcome = await executeCommand(["acquire", "UNIT", "--session", session, "--alias", "s1"]);
  assert.equal(outcome.result.status, "ok");
  assert.deepEqual(leaseFiles(env.stateDir, "solo"), ["0.json"]);
  assert.equal(readdirSync(dirname(tombstone)).some((name) => name.endsWith(".reclaim")), false);
});

test("a release that finds a reclaimed slot puts the new holder back", () => {
  fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  assert.equal(releaseLease(context, "solo.0.cafebabe").released, false);
  assert.equal(listLeases(context, "solo")[0].lease_id, holder.lease_id);
});

test("a stale release with a mismatched id moves nothing and leaves the current holder's file as it was", () => {
  const env = fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  const path = join(env.stateDir, "leases", "solo", "0.json");
  const before = readFileSync(path, "utf8");
  const renames = [];
  context.renameFile = (from, to) => renames.push([from, to]);
  assert.deepEqual(releaseLease(context, "solo.0.cafebabe"), { released: false, pool: "solo", reason: "not found" });
  assert.deepEqual(renames, []);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(JSON.parse(before).lease_id, holder.lease_id);
  assert.deepEqual(leaseFiles(env.stateDir, "solo"), ["0.json"]);
});

test("a slot taken again while a file is moved aside keeps its new holder; the moved file is dropped with a warning", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const newHolder = JSON.stringify({ ...JSON.parse(expiredLease("solo", 0)), lease_id: "solo.0.0ddba11", expires_at: "2999-01-01T00:00:00.000Z" });
  const outcome = takeAside(context, path, () => {
    writeFileSync(path, newHolder, "utf8");
    return false;
  });
  assert.deepEqual(outcome, { taken: false, busy: false });
  assert.equal(readFileSync(path, "utf8"), newHolder);
  assert.deepEqual(readdirSync(join(env.stateDir, "leases", "solo")), ["0.json"]);
  assert.match(context.warnings[0], /slot .*0.json was taken again/);
});

// Windows lets two racing renames of one file both succeed; the file ends at the later racer's tombstone.
function renameThenLoseToRacer(from, to) {
  renameSync(from, to);
  renameSync(to, `${to}.racer`);
}

test("a racer whose rename was overtaken by another racer leaves the file to it, without an error", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  context.renameFile = renameThenLoseToRacer;
  let accepted = false;
  assert.deepEqual(takeAside(context, path, () => (accepted = true)), { taken: false, busy: false });
  assert.equal(accepted, false);
  assert.equal(readdirSync(join(env.stateDir, "leases", "solo")).filter((name) => name.endsWith(".racer")).length, 1);
  assert.deepEqual(context.warnings, []);
});

test("a restore whose tombstone was moved on by a racer does nothing and does not throw", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const directory = join(env.stateDir, "leases", "solo");
  const outcome = takeAside(context, path, () => {
    const tombstone = readdirSync(directory).find((name) => name.endsWith(".reclaim"));
    renameSync(join(directory, tombstone), join(directory, `${tombstone}.racer`));
    return false;
  });
  assert.deepEqual(outcome, { taken: false, busy: false });
  assert.equal(readdirSync(directory).some((name) => name === "0.json"), false);
  assert.deepEqual(context.warnings, []);
});

function busyUntilCalls(failures) {
  const calls = { count: 0 };
  calls.link = (from, to) => {
    calls.count += 1;
    if (calls.count <= failures) throw Object.assign(new Error("locked"), { code: "EBUSY" });
    return linkSync(from, to);
  };
  return calls;
}

// Takes an expired slot aside and refuses it, which sends the moved file through restore.
function refuseExpiredSlot(context, path, beforeRestore = () => {}) {
  return takeAside(context, path, () => {
    beforeRestore();
    return false;
  });
}

test("restore retries a busy link and puts the file back", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const calls = busyUntilCalls(2);
  context.linkFile = calls.link;
  assert.deepEqual(refuseExpiredSlot(context, path), { taken: false, busy: false });
  assert.equal(calls.count, 3);
  assert.equal(readFileSync(path, "utf8"), expiredLease("solo", 0));
  assert.deepEqual(readdirSync(join(env.stateDir, "leases", "solo")), ["0.json"]);
  assert.deepEqual(context.warnings, []);
});

test("restore falls back to an exclusive create when the link stays busy, and never overwrites", () => {
  const env = fresh();
  const context = createContext();
  const directory = join(env.stateDir, "leases", "solo");
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  context.linkFile = busyUntilCalls(Infinity).link;
  assert.deepEqual(refuseExpiredSlot(context, path), { taken: false, busy: false });
  assert.equal(readFileSync(path, "utf8"), expiredLease("solo", 0));
  assert.deepEqual(readdirSync(directory), ["0.json"]);
  assert.deepEqual(context.warnings, []);

  const newHolder = JSON.stringify({ ...JSON.parse(expiredLease("solo", 0)), lease_id: "solo.0.0ddba11", expires_at: "2999-01-01T00:00:00.000Z" });
  refuseExpiredSlot(context, path, () => writeFileSync(path, newHolder, "utf8"));
  assert.equal(readFileSync(path, "utf8"), newHolder);
  assert.deepEqual(readdirSync(directory), ["0.json"]);
  assert.match(context.warnings[0], /slot .*0.json was taken again/);
});

function failingLink(code) {
  return () => {
    throw Object.assign(new Error(code), { code });
  };
}

test("restore falls back to an exclusive create after a link error that is not busy, without overwriting", () => {
  const env = fresh();
  const context = createContext();
  const directory = join(env.stateDir, "leases", "solo");
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  let linkCalls = 0;
  context.linkFile = (...paths) => {
    linkCalls += 1;
    return failingLink("EXDEV")(...paths);
  };
  assert.deepEqual(refuseExpiredSlot(context, path), { taken: false, busy: false });
  assert.equal(linkCalls, 1);
  assert.equal(readFileSync(path, "utf8"), expiredLease("solo", 0));
  assert.deepEqual(readdirSync(directory), ["0.json"]);
  assert.deepEqual(context.warnings, []);

  const newHolder = JSON.stringify({ ...JSON.parse(expiredLease("solo", 0)), lease_id: "solo.0.0ddba11", expires_at: "2999-01-01T00:00:00.000Z" });
  context.linkFile = failingLink("EIO");
  refuseExpiredSlot(context, path, () => writeFileSync(path, newHolder, "utf8"));
  assert.equal(readFileSync(path, "utf8"), newHolder);
  assert.deepEqual(readdirSync(directory), ["0.json"]);
  assert.match(context.warnings[0], /slot .*0.json was taken again/);
});

test("a slot the exclusive create made but could not fill is removed; the moved file stays and the warning names it", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  context.linkFile = failingLink("EXDEV");
  context.writeSlot = () => {
    throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
  };
  assert.doesNotThrow(() => refuseExpiredSlot(context, path));
  const names = readdirSync(join(env.stateDir, "leases", "solo"));
  const leftover = names.filter((name) => name.endsWith(".reclaim"));
  assert.deepEqual(names, leftover);
  assert.equal(leftover.length, 1);
  assert.equal(readFileSync(join(env.stateDir, "leases", "solo", leftover[0]), "utf8"), expiredLease("solo", 0));
  assert.match(context.warnings[0], new RegExp(`could not put slot .*0.json back; the moved lease is still at .*${leftover[0]}`));
});

test("a moved file that cannot be read is put back and reported busy; release says busy, not not found", () => {
  const env = fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  // The slot reads fine before the move; what lands at the tombstone is a young, half-written file.
  context.renameFile = (from, to) => {
    renameSync(from, to);
    writeFileSync(to, "{half a lease", "utf8");
  };
  assert.deepEqual(releaseLease(context, holder.lease_id), { released: false, pool: "solo", reason: "busy" });
  assert.equal(readFileSync(join(env.stateDir, "leases", "solo", "0.json"), "utf8"), "{half a lease");
});

test("release tells a locked slot (busy) from a missing one (not found)", () => {
  const env = fresh();
  const context = createContext();
  assert.deepEqual(releaseLease(context, "solo.0.cafebabe"), { released: false, pool: "solo", reason: "not found" });
  mkdirSync(join(env.stateDir, "leases", "solo", "0.json"), { recursive: true });
  assert.deepEqual(releaseLease(context, "solo.0.cafebabe"), { released: false, pool: "solo", reason: "busy" });
});

test("release reports busy when the matching slot stays locked through every rename retry", () => {
  fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  let attempts = 0;
  context.renameFile = () => {
    attempts += 1;
    throw Object.assign(new Error("locked"), { code: "EBUSY" });
  };
  assert.deepEqual(releaseLease(context, holder.lease_id), { released: false, pool: "solo", reason: "busy" });
  assert.ok(attempts > 1);
  assert.equal(listLeases(context, "solo")[0].lease_id, holder.lease_id);
});

test("lease ids parse to pool and slot, including pools with dots", () => {
  assert.deepEqual(parseLeaseId("main.2.0123abcd"), { pool: "main", slot: 2 });
  assert.deepEqual(parseLeaseId("odd.pool.1.0123abcd"), { pool: "odd.pool", slot: 1 });
  assert.equal(parseLeaseId("main.2.xyz"), null);
  assert.equal(parseLeaseId(undefined), null);
});

test("CB1 B1: renewal re-reads under the reclaim lock and excludes a reclaim", () => {
  const env = fresh();
  const now = Date.parse("2026-11-18T12:00:00Z");
  const original = JSON.parse(expiredLease("solo", 0));
  const path = writeSlot(env.stateDir, "solo", 0, JSON.stringify(original));
  const base = createContext({ now: new Date(now).toISOString() });
  const request = { pool: "solo", cap: 1, session: "rival", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 90 };
  let rival = null;
  let fired = false;
  const context = createContext();
  Object.defineProperty(context, "now", {
    get() {
      if (!fired) {
        fired = true;
        rival = claimLease(base, request).lease ?? null;
      }
      return now;
    },
  });

  const renewed = renewLease(context, original.lease_id, now + 60 * 60_000);
  assert.equal(fired, true);
  assert.equal(rival, null, "the renewal marker excludes a reclaim between its read and write");
  assert.deepEqual(listLeases(base, "solo").map(({ lease_id }) => lease_id), [renewed.lease_id]);
  assert.equal(readLease(base, original.lease_id).expires_at, renewed.expires_at);
});

test("R31: a release forced between renewal read and write waits, then leaves the slot empty", async () => {
  const env = fresh();
  const now = Date.parse("2026-11-18T12:00:00Z");
  const original = JSON.parse(expiredLease("solo", 0));
  writeSlot(env.stateDir, "solo", 0, JSON.stringify(original));
  const shared = new SharedArrayBuffer(4);
  const signals = new Int32Array(shared);
  let worker;
  let exited;
  let releaseResult;
  let fired = false;
  const context = createContext();
  Object.defineProperty(context, "now", {
    get() {
      if (fired) return now;
      fired = true;
      const source = `
        const { parentPort, workerData } = require("node:worker_threads");
        const signals = new Int32Array(workerData.shared);
        function signal(value) { Atomics.store(signals, 0, value); Atomics.notify(signals, 0); }
        (async () => {
          const { createContext } = await import(workerData.stateModule);
          const { releaseLease } = await import(workerData.leasesModule);
          const context = createContext({ stateDir: workerData.stateDir, now: workerData.now });
          context.slotLockBusy = () => signal(1);
          parentPort.postMessage(releaseLease(context, workerData.leaseId));
          signal(2);
        })().catch((error) => { parentPort.postMessage({ error: error.message }); signal(2); });
      `;
      worker = new Worker(source, {
        eval: true,
        workerData: {
          shared,
          stateDir: env.stateDir,
          now: new Date(now).toISOString(),
          leaseId: original.lease_id,
          stateModule: new URL("./state.mjs", import.meta.url).href,
          leasesModule: new URL("./leases.mjs", import.meta.url).href,
        },
      });
      worker.on("message", (message) => (releaseResult = message));
      exited = new Promise((resolve, reject) => {
        worker.on("error", reject);
        worker.on("exit", resolve);
      });
      const waited = Atomics.wait(signals, 0, 0, 5000);
      if (waited === "timed-out") throw new Error("release worker did not reach the slot lock");
      return now;
    },
  });
  renewLease(context, original.lease_id, now + 60 * 60_000);
  await exited;
  assert.deepEqual(releaseResult, { released: true, pool: "solo" });
  assert.equal(readLease(createContext(), original.lease_id), null);
  assert.deepEqual(leaseFiles(env.stateDir, "solo"), []);
});

test("R31: renewal retries a marker held for 300 ms and then renews", async () => {
  const env = fresh();
  const now = Date.parse("2026-11-18T12:00:00Z");
  const original = { ...JSON.parse(expiredLease("solo", 0)), expires_at: new Date(now + 60_000).toISOString() };
  const path = writeSlot(env.stateDir, "solo", 0, JSON.stringify(original));
  const marker = `${path}.reclaiming`;
  writeFileSync(marker, "", "utf8");
  const worker = new Worker(`
    const { workerData } = require("node:worker_threads");
    setTimeout(() => require("node:fs").rmSync(workerData.marker, { force: true }), 300);
  `, { eval: true, workerData: { marker } });
  const exited = new Promise((resolve, reject) => {
    worker.on("error", reject);
    worker.on("exit", resolve);
  });
  const context = createContext({ now: new Date(now).toISOString() });
  let blocked = 0;
  context.slotLockBusy = () => blocked++;
  try {
    const startedAt = Date.now();
    const renewed = renewLease(context, original.lease_id, now + 60 * 60_000);
    assert.ok(Date.now() - startedAt >= 300);
    assert.ok(blocked > 0);
    assert.equal(renewed.expires_at, new Date(now + 60 * 60_000).toISOString());
    assert.equal(readLease(context, original.lease_id).expires_at, renewed.expires_at);
    assert.equal(existsSync(marker), false);
  } finally {
    await exited;
  }
});

test("R31: release returns busy after a fresh marker stays held past the wait budget", () => {
  const env = fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  const path = join(env.stateDir, "leases", "solo", "0.json");
  writeFileSync(`${path}.reclaiming`, "", "utf8");
  let blocked = 0;
  context.slotLockBusy = () => blocked++;
  const startedAt = Date.now();
  assert.deepEqual(releaseLease(context, holder.lease_id), { released: false, pool: "solo", reason: "busy" });
  assert.ok(Date.now() - startedAt >= 1900);
  assert.ok(blocked > 1);
  assert.equal(readLease(context, holder.lease_id).lease_id, holder.lease_id);
});

test("R32: release of a gone or foreign lease answers not found without waiting out a held marker", () => {
  const env = fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  const path = join(env.stateDir, "leases", "solo", "0.json");
  writeFileSync(`${path}.reclaiming`, "", "utf8");

  const foreign = { ...holder, lease_id: "solo.0.0ddba11" };
  writeFileSync(path, `${JSON.stringify(foreign, null, 2)}\n`, "utf8");
  let startedAt = Date.now();
  assert.deepEqual(releaseLease(context, "solo.0.cafebabe"), { released: false, pool: "solo", reason: "not found" });
  assert.ok(Date.now() - startedAt < 50);

  rmSync(path);
  startedAt = Date.now();
  assert.deepEqual(releaseLease(context, "solo.0.cafebabe"), { released: false, pool: "solo", reason: "not found" });
  assert.ok(Date.now() - startedAt < 50);
  assert.equal(existsSync(`${path}.reclaiming`), true, "the fast answer never touches the marker");
});

test("R32: renew of a gone or foreign lease answers unknown lease without waiting out a held marker", () => {
  const env = fresh();
  const context = createContext();
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const holder = claimLease(context, request).lease;
  const path = join(env.stateDir, "leases", "solo", "0.json");
  const marker = `${path}.reclaiming`;
  writeFileSync(marker, "", "utf8");

  const foreign = { ...holder, lease_id: "solo.0.0ddba11" };
  writeFileSync(path, `${JSON.stringify(foreign, null, 2)}\n`, "utf8");
  let startedAt = Date.now();
  assert.throws(() => renewLease(context, "solo.0.cafebabe", Date.now() + 60_000), /unknown lease solo\.0\.cafebabe/);
  assert.ok(Date.now() - startedAt < 50);

  rmSync(path);
  startedAt = Date.now();
  assert.throws(() => renewLease(context, "solo.0.cafebabe", Date.now() + 60_000), /unknown lease solo\.0\.cafebabe/);
  assert.ok(Date.now() - startedAt < 50);
  assert.equal(existsSync(marker), true, "the fast answer never touches the marker");
});

test("R8 cheap share: two parallel acquires check after claiming and never leave more than two leases", async () => {
  const env = fresh();
  const [session] = await startSessions(1);
  await executeCommand(["session", "set", "--session", session, "--mode", "cheap"]);
  const first = await executeCommand(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
  assert.equal(first.result.status, "ok");
  const outcomes = await Promise.all([acquireInChild(session, "m1"), acquireInChild(session, "m1")]);
  outcomes.forEach(({ stderr }) => assert.equal(stderr, ""));
  const context = createContext();
  const leases = listLeases(context, "main").filter((lease) => lease.session === session);
  assert.ok(leases.length <= 2, `left ${leases.length} leases`);
  assert.deepEqual(leaseFiles(env.stateDir, "main").length, leases.length);
});

test("R8 session lock: concurrent child-process writes lose no session override", async () => {
  const env = fresh();
  const [session] = await startSessions(1);
  const writes = [
    ["set", "m1", "save", "--here", "--session", session, "--until", "cleared"],
    ["set", "s1", "reserve", "--here", "--session", session, "--until", "cleared"],
  ];
  const outcomes = await Promise.all(writes.map(runChild));
  outcomes.forEach(({ status, stderr }) => assert.equal(status, 0, stderr));
  const stored = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.equal(stored.overrides["main:model-a"].level, "save");
  assert.equal(stored.overrides["solo:model-b"].level, "reserve");
});

test("R9 FD8: cleanup takes an expired slot aside so a reclaimed live lease survives", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const newHolder = JSON.stringify({ ...JSON.parse(expiredLease("solo", 0)), lease_id: "solo.0.0ddba11", expires_at: "2999-01-01T00:00:00.000Z" });
  context.renameFile = (from, to) => {
    renameSync(from, to);
    writeFileSync(from, newHolder, "utf8");
  };
  cleanupState(context);
  assert.equal(readFileSync(path, "utf8"), newHolder);
  assert.equal(readdirSync(dirname(path)).some((name) => name.endsWith(".reclaim")), false);
});

test("R11 N2: a transient EPERM opening the session lock retries and succeeds", async () => {
  const env = fresh();
  const [session] = await startSessions(1);
  const context = createContext();
  let attempts = 0;
  context.openLock = (path, flags) => {
    attempts += 1;
    if (attempts === 1) throw Object.assign(new Error("locked"), { code: "EPERM" });
    return openSync(path, flags);
  };
  updateSession(context, session, (current) => {
    current.mode = "cheap";
  });
  assert.equal(attempts, 2);
  assert.equal(JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8")).mode, "cheap");
  assert.equal(existsSync(join(env.stateDir, "sessions", `${session}.lock`)), false);
});

test("R11 N1: cleanup and acquire racers preserve every granted lease and the cap", async () => {
  for (let round = 0; round < RECLAIM_RACE_ROUNDS; round++) {
    const env = fresh();
    const sessions = await startSessions(ACQUIRE_RACERS);
    for (let slot = 0; slot < MAIN_CAP; slot++) writeSlot(env.stateDir, "main", slot, expiredLease("main", slot));
    const outcomes = await Promise.all([
      ...Array.from({ length: CLEANUP_RACERS }, () => runChild(["session", "start"])),
      ...sessions.map((session) => acquireInChild(session, "m1")),
    ]);
    const parsed = outcomes.map(({ status, stdout, stderr }) => ({ status, stderr, body: JSON.parse(stdout) }));
    parsed.forEach(({ status, stderr }, index) => {
      assert.equal(stderr, "", `round ${round}`);
      assert.ok(index < CLEANUP_RACERS ? status === 0 : status === 0 || status === 3, `round ${round}, status ${status}`);
    });
    const reported = parsed.slice(CLEANUP_RACERS).filter(({ body }) => body.status === "ok").map(({ body }) => body.lease_id);
    assert.ok(reported.length <= MAIN_CAP, `round ${round}: ${reported.length} winners`);
    assert.equal(new Set(reported).size, reported.length);
    const directory = join(env.stateDir, "leases", "main");
    const names = readdirSync(directory);
    const onDisk = names.filter((name) => name.endsWith(".json")).map((name) => JSON.parse(readFileSync(join(directory, name), "utf8")));
    for (const leaseId of reported) assert.ok(onDisk.some((lease) => lease.lease_id === leaseId), `round ${round}: lost ${leaseId}`);
    assert.deepEqual(names.filter((name) => name.endsWith(".reclaim") || name.endsWith(".reclaiming")), []);
  }
});

test("R10 F5: a temporary file that vanishes before the stat is skipped silently", () => {
  const env = fresh();
  const tmp = join(env.stateDir, "sessions", "gone.123.tmp");
  mkdirSync(dirname(tmp), { recursive: true });
  writeFileSync(tmp, "{}", "utf8");
  utimesSync(tmp, new Date(LONG_AGO_MS), new Date(LONG_AGO_MS));
  const context = createContext();
  context.statFile = (path) => {
    if (path === tmp) throw Object.assign(new Error("no such file or directory"), { code: "ENOENT" });
    return statSync(path);
  };
  cleanupState(context);
  assert.equal(existsSync(tmp), true);
  assert.deepEqual(context.warnings, []);
});

// ---- Revision 12 ----

test("R12 L1: EPERM deleting an expired reclaim file is ignored during claim, recount and cleanup", () => {
  const env = fresh();
  const context = createContext();
  const path = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  renameSync(path, `${path}.deadbeef.reclaim`);
  let deletes = 0;
  context.removeFile = () => {
    deletes += 1;
    throw Object.assign(new Error("locked"), { code: "EPERM" });
  };
  assert.doesNotThrow(() => listLeases(context, "solo"));
  assert.equal(deletes, 1);

  deletes = 0;
  const request = { pool: "solo", cap: 1, session: "a", alias: "s1", model: "model-b", role: "UNIT", ttlMinutes: 10 };
  const claimed = claimLease(context, request);
  assert.ok(claimed.lease);
  assert.equal(deletes, 3, "initial list, pre-claim check and post-claim recount");
  assert.equal(readLease(context, claimed.lease.lease_id).lease_id, claimed.lease.lease_id);

  deletes = 0;
  assert.doesNotThrow(() => cleanupState(context));
  assert.equal(deletes, 1);
  assert.deepEqual(context.warnings, []);
});

test("R12 L1: cleanup ignores a busy delete after moving an expired lease aside", () => {
  const env = fresh();
  const context = createContext();
  writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  let deletes = 0;
  context.removeFile = () => {
    deletes += 1;
    throw Object.assign(new Error("locked"), { code: "EPERM" });
  };
  assert.doesNotThrow(() => cleanupState(context));
  assert.equal(deletes, 1);
  assert.deepEqual(context.warnings, []);
});

test("R12 L2: a marker holder re-inspects the slot and never drops a lease granted meanwhile", () => {
  const env = fresh();
  const now = Date.parse("2026-11-18T12:00:00Z");
  const base = createContext({ now: new Date(now).toISOString() });
  const slot = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const request = (session) => ({ pool: "solo", cap: 1, session, alias: "s1", model: "model-b", role: "UNIT", task: null, ttlMinutes: 90, sessionLimit: null });
  let grantedA = null;
  let grantedD = null;
  let fired = false;
  const context = createContext();
  Object.defineProperty(context, "now", {
    get() {
      const stack = new Error().stack;
      if (!fired && /inspect/.test(stack) && /claimSlot/.test(stack) && !/reclaimBlocksSlot|listLeases/.test(stack)) {
        fired = true;
        grantedA = claimLease(base, request("A")).lease ?? null;
      }
      return now;
    },
  });
  context.renameFile = (from, to) => {
    renameSync(from, to);
    if (from !== slot) return;
    grantedD = {
      ...JSON.parse(expiredLease("solo", 0)),
      lease_id: "solo.0.dddddddd",
      session: "D",
      acquired_at: new Date(now).toISOString(),
      expires_at: new Date(now + 90 * 60_000).toISOString(),
    };
    writeFileSync(slot, `${JSON.stringify(grantedD, null, 2)}\n`, { flag: "wx" });
  };
  const result = claimLease(context, request("C"));
  assert.ok(grantedA);
  assert.ok(result.full);
  assert.equal(grantedD, null, "no second grant can land in a reclaim gap");
  assert.equal(readLease(base, grantedA.lease_id).lease_id, grantedA.lease_id);
  assert.deepEqual(listLeases(base, "solo").map(({ lease_id }) => lease_id), [grantedA.lease_id]);
});

// ---- Revision 13 ----

test("R13 M3: busy deletes of expired non-lease state warn and name every file", () => {
  const env = fresh();
  const paths = [
    join(env.stateDir, "overrides", "main.json"),
    join(env.stateDir, "trips", "main.json"),
    join(env.stateDir, "approvals", "main.json"),
    join(env.stateDir, "sessions", "old.json"),
    join(env.stateDir, "sessions", "old.123.tmp"),
  ];
  for (const path of paths) mkdirSync(dirname(path), { recursive: true });
  writeFileSync(paths[0], JSON.stringify({ schema: 1, expires_at: EXPIRED_AT }), "utf8");
  writeFileSync(paths[1], JSON.stringify({ schema: 1, at: EXPIRED_AT, until: EXPIRED_AT, kind: "quota" }), "utf8");
  writeFileSync(paths[2], JSON.stringify({ schema: 1, at: EXPIRED_AT, until: EXPIRED_AT }), "utf8");
  writeFileSync(paths[3], JSON.stringify({ schema: 1, id: "old", updated_at: EXPIRED_AT }), "utf8");
  writeFileSync(paths[4], "{}", "utf8");
  const longAgo = new Date(LONG_AGO_MS);
  utimesSync(paths[4], longAgo, longAgo);
  const context = createContext();
  context.removeFile = () => {
    throw Object.assign(new Error("locked"), { code: "EBUSY" });
  };
  assert.doesNotThrow(() => cleanupState(context));
  assert.equal(context.warnings.length, paths.length);
  for (const path of paths) assert.ok(context.warnings.some((warning) => warning.includes(path)), path);
});

test("R13 M3: busy deletes of expired lease and reclaim files stay silent", () => {
  const env = fresh();
  const slot = writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const reclaim = writeSlot(env.stateDir, "solo", 1, expiredLease("solo", 1));
  renameSync(reclaim, `${reclaim}.deadbeef.reclaim`);
  const context = createContext();
  context.removeFile = () => {
    throw Object.assign(new Error("locked"), { code: "EPERM" });
  };
  assert.doesNotThrow(() => cleanupState(context));
  assert.deepEqual(context.warnings, []);
  assert.equal(existsSync(slot), false);
});

// ---- Revision 14 ----

test("R14 Q4: an expired slot whose rename stays busy is silent during cleanup", () => {
  const env = fresh();
  writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const context = createContext();
  context.renameFile = () => {
    throw Object.assign(new Error("locked"), { code: "EPERM" });
  };
  assert.doesNotThrow(() => cleanupState(context));
  assert.deepEqual(context.warnings, []);
});

test("R14 Q4: a failed tombstone delete warns with the tombstone path", () => {
  const env = fresh();
  writeSlot(env.stateDir, "solo", 0, expiredLease("solo", 0));
  const context = createContext();
  context.removeFile = () => {
    throw Object.assign(new Error("disk error"), { code: "EIO" });
  };
  assert.doesNotThrow(() => cleanupState(context));
  const tombstones = readdirSync(join(env.stateDir, "leases", "solo")).filter((name) => name.endsWith(".reclaim"));
  assert.equal(tombstones.length, 1);
  const tombstone = join(env.stateDir, "leases", "solo", tombstones[0]);
  assert.deepEqual(context.warnings, [`could not delete ${tombstone}: disk error`]);
});

test("R14 Q4: a busy non-lease delete still warns", () => {
  const env = fresh();
  const path = join(env.stateDir, "overrides", "main.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ schema: 1, expires_at: EXPIRED_AT }), "utf8");
  const context = createContext();
  context.removeFile = () => {
    throw Object.assign(new Error("locked"), { code: "EBUSY" });
  };
  assert.doesNotThrow(() => cleanupState(context));
  assert.deepEqual(context.warnings, [`could not delete ${path}: locked`]);
});
