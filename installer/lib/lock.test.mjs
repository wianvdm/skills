import test from "node:test";
import assert from "node:assert/strict";
import fs, { readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";

import { makeSandbox } from "../test-support.mjs";
import { writeFileAtomic } from "./fsops.mjs";
import { acquireLock, LockError } from "./lock.mjs";

const NOW = new Date("2026-01-02T03:04:05.006Z");

function sandbox(t) {
  const value = makeSandbox("lock-test-");
  t.after(value.cleanup);
  return value;
}

function options(stateDir, overrides = {}) {
  return { stateDir, command: "install", now: NOW, host: "test-host", pid: 123, ...overrides };
}

test("create writes holder details and release removes the lock", (t) => {
  const { stateDir } = sandbox(t);
  const lock = acquireLock(options(stateDir));
  assert.equal(lock.takenOver, false);
  assert.equal(lock.broken, false);
  assert.deepEqual(JSON.parse(readFileSync(path.join(stateDir, "lock"), "utf8")), {
    pid: 123,
    host: "test-host",
    started_at: NOW.toISOString(),
    command: "install",
  });
  lock.release();
  lock.release();
  assert.equal(acquireLock(options(stateDir)).broken, false);
});

test("a live holder on the same host refuses acquisition with its age", (t) => {
  const { stateDir } = sandbox(t);
  acquireLock(options(stateDir, { now: new Date(NOW.getTime() - 5000) }));
  assert.throws(
    () => acquireLock(options(stateDir, { isAlive: () => true })),
    (error) => {
      assert.ok(error instanceof LockError);
      assert.equal(error.code, "LOCK_HELD");
      assert.equal(error.holder.age_ms, 5000);
      assert.equal(error.holder.host, "test-host");
      return true;
    },
  );
});

test("a dead pid on the same host is taken over", (t) => {
  const { stateDir } = sandbox(t);
  acquireLock(options(stateDir, { pid: 55 }));
  const lock = acquireLock(options(stateDir, { pid: 56, isAlive: (pid) => {
    assert.equal(pid, 55);
    return false;
  } }));
  assert.equal(lock.takenOver, true);
  assert.equal(lock.broken, false);
  assert.equal(JSON.parse(readFileSync(path.join(stateDir, "lock"), "utf8")).pid, 56);
});

test("another host refuses even when its pid is dead", (t) => {
  const { stateDir } = sandbox(t);
  acquireLock(options(stateDir, { host: "other-host" }));
  assert.throws(() => acquireLock(options(stateDir, { isAlive: () => false })), { code: "LOCK_HELD" });
});

test("an unreadable holder refuses unless breakLock replaces it", (t) => {
  const { stateDir } = sandbox(t);
  writeFileSync(path.join(stateDir, "lock"), "not json");
  assert.throws(() => acquireLock(options(stateDir)), { code: "LOCK_HELD" });
  const broken = acquireLock(options(stateDir, { breakLock: true }));
  assert.equal(broken.broken, true);
  assert.equal(broken.takenOver, false);
  assert.equal(JSON.parse(readFileSync(path.join(stateDir, "lock"), "utf8")).pid, 123);
});

test("breakLock replaces a live holder", (t) => {
  const { stateDir } = sandbox(t);
  acquireLock(options(stateDir, { pid: 99 }));
  const lock = acquireLock(options(stateDir, { breakLock: true, isAlive: () => true }));
  assert.equal(lock.broken, true);
  assert.equal(JSON.parse(readFileSync(path.join(stateDir, "lock"), "utf8")).pid, 123);
});

test("dead-pid takeover rejects a competing lock write", (t) => {
  const { stateDir } = sandbox(t);
  acquireLock(options(stateDir, { pid: 55 }));
  const lockPath = path.join(stateDir, "lock");
  const competitor = {pid: 999, host: "test-host", started_at: NOW.toISOString(), command: "remove"};
  const originalRenameSync = fs.renameSync;
  let competitorWritten = false;
  t.after(() => {
    fs.renameSync = originalRenameSync;
    syncBuiltinESMExports();
  });
  fs.renameSync = (from, to) => {
    originalRenameSync(from, to);
    if (to !== lockPath || competitorWritten) return;
    competitorWritten = true;
    writeFileAtomic(lockPath, `${JSON.stringify(competitor, null, 2)}\n`);
  };
  syncBuiltinESMExports();

  assert.throws(
    () => acquireLock(options(stateDir, {pid: 56, isAlive: () => false})),
    (error) => {
      assert.equal(error.code, "LOCK_HELD");
      assert.equal(error.holder.pid, competitor.pid);
      return true;
    },
  );
});

test("release preserves a lock replaced by another holder", (t) => {
  const { stateDir } = sandbox(t);
  const lock = acquireLock(options(stateDir));
  const competitor = {pid: 999, host: "test-host", started_at: NOW.toISOString(), command: "remove"};
  writeFileSync(path.join(stateDir, "lock"), `${JSON.stringify(competitor, null, 2)}\n`);

  lock.release();

  assert.deepEqual(JSON.parse(readFileSync(path.join(stateDir, "lock"), "utf8")), competitor);
});
