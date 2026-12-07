import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";

import { cleanupState } from "./cleanup.mjs";
import {
  HEARTBEAT_MS,
  HEARTBEAT_STALE_FACTOR,
  classifyHeartbeat,
  deleteHeartbeat,
  describeHeartbeat,
  heartbeatFolderPath,
  heartbeatIntervalMs,
  heartbeatPath,
  nextBindStartedAt,
  readHeartbeat,
  writeHeartbeat,
} from "./heartbeat.mjs";
import { createContext, toIso, writeStateFile } from "./state.mjs";
import { tempStateDir } from "../test-support.mjs";

const SESSION = "session-a";
const INSTANCE = "0123456789abcdef";

function heartbeat(at, overrides = {}) {
  return {
    session: SESSION,
    instance: INSTANCE,
    pid: 123,
    harness: "generic",
    started_at: at,
    at,
    ended: false,
    ...overrides,
  };
}

test("heartbeat intervals and liveness use the configured stale window", () => {
  const now = Date.parse("2026-11-17T12:00:00.000Z");
  const fresh = heartbeat(toIso(now - HEARTBEAT_MS * HEARTBEAT_STALE_FACTOR));
  assert.equal(HEARTBEAT_MS, 30000);
  assert.equal(heartbeatIntervalMs({}), HEARTBEAT_MS);
  assert.equal(heartbeatIntervalMs({ ORCHESTRATE_HEARTBEAT_MS: "100" }), 100);
  assert.equal(heartbeatIntervalMs({ ORCHESTRATE_HEARTBEAT_MS: "0" }), HEARTBEAT_MS);
  assert.equal(classifyHeartbeat(fresh, now), "live");
  assert.equal(classifyHeartbeat(heartbeat(toIso(now - 401), {}), now, { ORCHESTRATE_HEARTBEAT_MS: "100" }), "orphaned");
  assert.equal(classifyHeartbeat(heartbeat(toIso(now), { ended: true }), now), "unmanaged");
  assert.equal(classifyHeartbeat(null, now), "unmanaged");
  assert.deepEqual(describeHeartbeat(null, now), { liveness: "unmanaged", server: null });
});

test("R28: instance heartbeat files round trip and session deletion removes their folder", () => {
  const fixture = tempStateDir("heartbeat-round-trip-");
  try {
    const context = createContext();
    const value = heartbeat(new Date().toISOString());
    writeHeartbeat(context, value);
    assert.equal(existsSync(heartbeatPath(context, SESSION, INSTANCE)), true);
    assert.deepEqual(readHeartbeat(context, SESSION), { schema: 1, ...value });
    assert.equal(deleteHeartbeat(context, SESSION), true);
    assert.equal(existsSync(heartbeatFolderPath(context, SESSION)), false);
    assert.equal(readHeartbeat(context, SESSION), null);
    assert.equal(deleteHeartbeat(context, SESSION), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R28: the latest unended started_at owns, with larger instance id breaking ties", () => {
  const fixture = tempStateDir("heartbeat-owner-");
  try {
    const context = createContext();
    const at = "2026-11-17T12:00:00.000Z";
    const lower = heartbeat(at, { instance: "aaaa" });
    const larger = heartbeat(at, { instance: "bbbb" });
    writeHeartbeat(context, lower);
    writeHeartbeat(context, larger);
    assert.equal(readHeartbeat(context, SESSION).instance, "bbbb");
    writeHeartbeat(context, heartbeat(toIso(Date.parse(at) + 1), { instance: "0000" }));
    assert.equal(readHeartbeat(context, SESSION).instance, "0000");
    writeHeartbeat(context, heartbeat(toIso(Date.parse(at) + 1), { instance: "0000", ended: true }));
    assert.equal(readHeartbeat(context, SESSION).instance, "bbbb");
    writeHeartbeat(context, { ...larger, ended: true });
    writeHeartbeat(context, { ...lower, ended: true });
    assert.equal(readHeartbeat(context, SESSION), null);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R35-5: bind time advances past every other instance, including ended files", () => {
  const fixture = tempStateDir("heartbeat-monotonic-bind-");
  try {
    const context = createContext();
    const latest = "2030-01-02T03:04:05.006Z";
    writeHeartbeat(context, heartbeat("2026-11-17T12:00:00.000Z", { instance: "own" }));
    writeHeartbeat(context, heartbeat(latest, { instance: "other", started_at: latest, ended: true }));
    assert.equal(nextBindStartedAt(context, SESSION, "own"), "2030-01-02T03:04:05.007Z");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R28: cleanup preserves the owner and removes ended, idle and orphan instance files", () => {
  const fixture = tempStateDir("heartbeat-cleanup-");
  try {
    const now = Date.parse("2026-11-17T12:00:00.000Z");
    const context = createContext({ now: toIso(now) });
    const old = toIso(now - 4 * 24 * 60 * 60 * 1000);
    writeStateFile(join(fixture.stateDir, "sessions", `${SESSION}.json`), {
      id: SESSION,
      preset: "default",
      mode: "balanced",
      created_at: old,
      updated_at: old,
      overrides: {},
      paused: null,
    });
    const owner = heartbeat(toIso(now), { started_at: toIso(now) });
    const ended = heartbeat(old, { instance: "ended", started_at: old, ended: true });
    const idle = heartbeat(old, { instance: "idle", started_at: old });
    writeHeartbeat(context, owner);
    writeHeartbeat(context, ended);
    writeHeartbeat(context, idle);
    writeHeartbeat(context, heartbeat(toIso(now), { session: "missing", instance: "fedcba9876543210" }));
    cleanupState(context);
    assert.equal(existsSync(join(fixture.stateDir, "sessions", `${SESSION}.json`)), true);
    assert.equal(existsSync(heartbeatPath(context, SESSION, owner.instance)), true);
    assert.equal(existsSync(heartbeatPath(context, SESSION, ended.instance)), false);
    assert.equal(existsSync(heartbeatPath(context, SESSION, idle.instance)), false);
    assert.equal(existsSync(heartbeatFolderPath(context, "missing")), false);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
