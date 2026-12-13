import { readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { makeDirectory, removeFile, writeFileAtomic, writeFileExclusive } from "./fsops.mjs";

export class LockError extends Error {
  constructor(holder) {
    super(`lock held by pid ${holder.pid} on ${holder.host}`);
    this.name = "LockError";
    this.code = "LOCK_HELD";
    this.holder = holder;
  }
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "EPERM") return true;
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

function lockData({ command, host, pid, now }) {
  return { pid, host, started_at: now.toISOString(), command };
}

function holderFrom(value, now) {
  const startedAt = typeof value.started_at === "string" ? value.started_at : null;
  const startedMs = startedAt === null ? Number.NaN : Date.parse(startedAt);
  return {
    pid: Number.isInteger(value.pid) ? value.pid : null,
    host: typeof value.host === "string" ? value.host : "unknown",
    started_at: startedAt,
    age_ms: Number.isFinite(startedMs) ? Math.max(0, now.getTime() - startedMs) : null,
  };
}

function readHolder(lockPath, now) {
  try {
    const value = JSON.parse(readFileSync(lockPath, "utf8"));
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("lock is not an object");
    const holder = holderFrom(value, now);
    if (holder.pid === null || startedAtIsInvalid(holder)) throw new Error("lock is incomplete");
    return holder;
  } catch {
    const holder = { pid: null, host: "unknown", started_at: null, age_ms: null };
    throw new LockError(holder);
  }
}

function startedAtIsInvalid(holder) {
  return holder.started_at === null || holder.age_ms === null;
}

function sameHolder(left, right) {
  return left !== null && typeof left === "object"
    && left.pid === right.pid
    && left.host === right.host
    && left.started_at === right.started_at;
}

function lockHandle({ lockPath, data, takenOver = false, broken = false }) {
  let released = false;
  return {
    takenOver,
    broken,
    release() {
      if (released) return;
      let current;
      try {
        current = JSON.parse(readFileSync(lockPath, "utf8"));
      } catch (error) {
        if (error.code === "ENOENT") {
          released = true;
          return;
        }
        throw error;
      }
      if (sameHolder(current, data)) removeFile(lockPath);
      released = true;
    },
  };
}

function replaceLock(lockPath, data, now) {
  writeFileAtomic(lockPath, `${JSON.stringify(data, null, 2)}\n`);
  const current = readHolder(lockPath, now);
  if (!sameHolder(current, data)) throw new LockError(current);
}

export function acquireLock({
  stateDir,
  command,
  breakLock = false,
  now = new Date(),
  host = os.hostname(),
  pid = process.pid,
  isAlive = pidAlive,
}) {
  makeDirectory(stateDir, { recursive: true });
  const lockPath = path.join(stateDir, "lock");
  const data = lockData({ command, host, pid, now });
  try {
    writeFileExclusive(lockPath, `${JSON.stringify(data, null, 2)}\n`);
    return lockHandle({ lockPath, data });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }

  if (breakLock) {
    replaceLock(lockPath, data, now);
    return lockHandle({ lockPath, data, broken: true });
  }

  const holder = readHolder(lockPath, now);
  if (holder.host !== host || isAlive(holder.pid)) throw new LockError(holder);
  replaceLock(lockPath, data, now);
  return lockHandle({ lockPath, data, takenOver: true });
}
