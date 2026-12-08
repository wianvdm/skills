import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { discover, readThreadUsage, readUsage } from "./t3.mjs";

function withCacheDir(files, run) {
  const dir = mkdtempSync(join(tmpdir(), "t3-adapter-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, `${name}.json`), content, "utf8");
  const previous = process.env.ORCHESTRATE_T3_CACHE_DIR;
  process.env.ORCHESTRATE_T3_CACHE_DIR = dir;
  return run().finally(() => {
    if (previous === undefined) delete process.env.ORCHESTRATE_T3_CACHE_DIR;
    else process.env.ORCHESTRATE_T3_CACHE_DIR = previous;
  });
}

test("a missing or unreadable cache file reads as null", () => withCacheDir({ broken: "{nope" }, async () => {
  assert.equal(await readUsage("absent"), null);
  assert.equal(await readUsage("broken"), null);
}));

test("absent or unavailable usageLimits read as null", () => withCacheDir({
  bare: JSON.stringify({}),
  down: JSON.stringify({ usageLimits: { windows: [], unavailable: { reason: "unsupported" } } }),
}, async () => {
  assert.equal(await readUsage("bare"), null);
  assert.equal(await readUsage("down"), null);
}));

function createUsageDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_provider_turns (
      provider_turn_id TEXT PRIMARY KEY, thread_id TEXT, provider_thread_id TEXT, node_id TEXT,
      run_attempt_id TEXT, ordinal INTEGER, status TEXT, started_at TEXT, completed_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT, node_id TEXT, provider_thread_id TEXT,
      provider_turn_id TEXT, parent_item_id TEXT, ordinal INTEGER, type TEXT, status TEXT,
      updated_at TEXT, payload_json TEXT, inline_work_output TEXT
    );
  `);
  return db;
}

function insertTurn(db, id, threadId, startedAt, completedAt, usage) {
  db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns
    (provider_turn_id, thread_id, status, started_at, completed_at, payload_json) VALUES (?, ?, ?, ?, ?, ?)`)
    .run(id, threadId, completedAt ? "completed" : "running", startedAt, completedAt, JSON.stringify(usage ? { turnTokenUsage: usage } : {}));
}

function insertItem(db, id, turnId, threadId, type, ordinal) {
  db.prepare(`INSERT INTO orchestration_v2_projection_turn_items
    (turn_item_id, thread_id, provider_turn_id, ordinal, type) VALUES (?, ?, ?, ?, ?)`)
    .run(id, threadId, turnId, ordinal, type);
}

function withUsageDb(run) {
  const dir = mkdtempSync(join(tmpdir(), "t3-thread-usage-"));
  const path = join(dir, "state.sqlite");
  const previous = process.env.ORCHESTRATE_T3_STATE_DB;
  process.env.ORCHESTRATE_T3_STATE_DB = path;
  return run(path).finally(() => {
    if (previous === undefined) delete process.env.ORCHESTRATE_T3_STATE_DB;
    else process.env.ORCHESTRATE_T3_STATE_DB = previous;
    rmSync(dir, { recursive: true, force: true });
  });
}

test("thread usage sums tokens, uncached input, tools and incomplete turns in its window", () => withUsageDb(async (path) => {
  const db = createUsageDb(path);
  insertTurn(db, "t1", "child", "2026-01-01T12:00:00Z", "2026-01-01T12:01:00Z", { inputTokens: 1000, cachedInputTokens: 600, cacheCreationTokens: 100, outputTokens: 50 });
  insertTurn(db, "t2", "child", "2026-01-01T12:02:00Z", "2026-01-01T12:04:00Z", { inputTokens: 100, cachedInputTokens: 150, cacheCreationTokens: 20, outputTokens: 25 });
  insertTurn(db, "t3", "child", "2026-01-01T12:05:00Z", null, null);
  insertTurn(db, "other", "other-thread", "2026-01-01T12:00:00Z", "2026-01-01T12:01:00Z", { inputTokens: 9999, outputTokens: 9999 });
  insertItem(db, "i1", "t1", "child", "command_execution", 1);
  insertItem(db, "i2", "t1", "child", "assistant_message", 2);
  insertItem(db, "i3", "t1", "child", "dynamic_tool", 3);
  insertItem(db, "i4", "t2", "child", "reasoning", 1);
  insertItem(db, "i5", "t2", "child", "user_message", 2);
  insertItem(db, "i6", "t2", "child", "dynamic_tool", 3);
  db.close();

  assert.deepEqual(await readThreadUsage("child"), {
    turns: 3,
    tool_calls: 3,
    cache_read: 750,
    cache_write: 120,
    input: 300,
    output: 75,
    started_at: "2026-01-01T12:00:00Z",
    completed_at: "2026-01-01T12:04:00Z",
    wall_s: 240,
    incomplete: 1,
  });
  const window = await readThreadUsage("child", { since: "2026-01-01T12:01:00Z", until: "2026-01-01T12:04:00Z" });
  assert.deepEqual([window.turns, window.tool_calls, window.input, window.output], [2, 3, 300, 75]);
}));

test("thread usage includes a turn that overlaps the start of its window", () => withUsageDb(async (path) => {
  const db = createUsageDb(path);
  insertTurn(db, "overlap", "child", "2026-01-01T11:59:55Z", "2026-01-01T12:01:00Z", { inputTokens: 10, outputTokens: 2 });
  insertItem(db, "o1", "overlap", "child", "command_execution", 1);
  insertItem(db, "o2", "overlap", "child", "dynamic_tool", 2);
  db.close();

  const usage = await readThreadUsage("child", { since: "2026-01-01T12:00:00Z" });
  assert.ok(usage);
  assert.deepEqual([usage.turns, usage.tool_calls], [1, 2]);
}));

test("thread usage counts only tool item types", () => withUsageDb(async (path) => {
  const db = createUsageDb(path);
  insertTurn(db, "tools", "child", "2026-01-01T12:00:00Z", "2026-01-01T12:01:00Z", null);
  insertItem(db, "tool", "tools", "child", "command_execution", 1);
  insertItem(db, "checkpoint", "tools", "child", "checkpoint", 2);
  insertItem(db, "notification", "tools", "child", "notification", 3);
  db.close();

  assert.equal((await readThreadUsage("child")).tool_calls, 1);
}));

test("thread usage reports null tokens when no turn carried usage and sums only known turns otherwise", () => withUsageDb(async (path) => {
  const db = createUsageDb(path);
  insertTurn(db, "k1", "kimi", "2026-01-01T12:00:00Z", "2026-01-01T12:01:00Z", null);
  insertTurn(db, "k2", "kimi", "2026-01-01T12:02:00Z", "2026-01-01T12:03:00Z", null);
  insertTurn(db, "m1", "mixed", "2026-01-01T12:00:00Z", "2026-01-01T12:01:00Z", { inputTokens: 100, cachedInputTokens: 40, cacheCreationTokens: 10, outputTokens: 5 });
  insertTurn(db, "m2", "mixed", "2026-01-01T12:02:00Z", "2026-01-01T12:03:00Z", null);
  insertItem(db, "ki", "k1", "kimi", "command_execution", 1);
  db.close();

  assert.deepEqual(await readThreadUsage("kimi"), {
    turns: 2,
    tool_calls: 1,
    cache_read: null,
    cache_write: null,
    input: null,
    output: null,
    started_at: "2026-01-01T12:00:00Z",
    completed_at: "2026-01-01T12:03:00Z",
    wall_s: 180,
    incomplete: 2,
  });
  const mixed = await readThreadUsage("mixed");
  assert.deepEqual([mixed.cache_read, mixed.cache_write, mixed.input, mixed.output, mixed.incomplete], [40, 10, 50, 5, 1]);
}));

test("thread usage reports null tokens when turn usage has none of the known token keys", () => withUsageDb(async (path) => {
  const db = createUsageDb(path);
  insertTurn(db, "drift", "child", "2026-01-01T12:00:00Z", "2026-01-01T12:01:00Z", { cacheRead: 5 });
  db.close();

  const usage = await readThreadUsage("child");
  assert.deepEqual([usage.cache_read, usage.cache_write, usage.input, usage.output], [null, null, null, null]);
}));

test("thread usage throws for a missing DB and returns null for an unknown thread", () => withUsageDb(async (path) => {
  await assert.rejects(readThreadUsage("child"));
  const db = createUsageDb(path);
  db.close();
  assert.equal(await readThreadUsage("child"), null);
}));

test("usageLimits fields map to the neutral shape", () => withCacheDir({
  inst: JSON.stringify({
    usageLimits: {
      checkedAt: "2026-11-14T11:55:00Z",
      windows: [
        { id: "five_hour", usedPercent: 42, resetsAt: "2026-11-15T00:00:00Z", windowDurationMins: 300 },
        { id: "seven_day", usedPercent: 10 },
      ],
    },
  }),
}, async () => {
  assert.deepEqual(JSON.parse(JSON.stringify(await readUsage("inst"))), {
    checked_at: "2026-11-14T11:55:00Z",
    windows: [
      { id: "five_hour", used_percent: 42, resets_at: "2026-11-15T00:00:00Z", window_minutes: 300 },
      { id: "seven_day", used_percent: 10 },
    ],
  });
}));

const SECRET_EMAIL = "someone@example.invalid";

function readyCache(models, overrides = {}) {
  return JSON.stringify({
    instanceId: "claudeAgent",
    enabled: true,
    status: "ready",
    auth: { status: "authenticated", email: SECRET_EMAIL, workspaceId: "ws-secret" },
    checkedAt: "2026-12-07T10:00:00.000Z",
    usageLimits: { credentialFingerprint: "fp-secret", windows: [] },
    models,
    ...overrides,
  });
}

const CLAUDE_MODELS = [
  {
    slug: "claude-opus-5-5",
    name: "Opus 5.5",
    aliases: ["opus", "opus-5.5"],
    capabilities: {
      optionDescriptors: [
        { id: "effort", label: "Effort", type: "select", options: [{ id: "low" }, { id: "high", isDefault: true }] },
        { id: "fastMode", label: "Fast", type: "boolean" },
      ],
    },
  },
  { slug: "claude-haiku-4-5", name: "Haiku" },
  { name: "no slug" },
];

test("discover maps a ready, authenticated cache to a catalogue", () => withCacheDir({ claudeAgent: readyCache(CLAUDE_MODELS) }, async () => {
  assert.deepEqual(await discover("claudeAgent"), {
    source: "t3",
    checked_at: "2026-12-07T10:00:00.000Z",
    kind: "catalogue",
    models: [
      { id: "claude-opus-5-5", aliases: ["opus", "opus-5.5"], options: { effort: ["low", "high"], fastMode: "boolean" } },
      { id: "claude-haiku-4-5", aliases: [], options: {} },
    ],
  });
}));

test("discover never returns account fields or usage limits", () => withCacheDir({ claudeAgent: readyCache(CLAUDE_MODELS) }, async () => {
  const text = JSON.stringify(await discover("claudeAgent"));
  for (const secret of [SECRET_EMAIL, "ws-secret", "fp-secret", "credentialFingerprint", "usageLimits"]) {
    assert.equal(text.includes(secret), false, secret);
  }
}));

test("discover reports a disabled or unauthenticated instance as offering no models", () => withCacheDir({
  off: readyCache(CLAUDE_MODELS, { enabled: false, status: "disabled" }),
  unready: readyCache(CLAUDE_MODELS, { status: "installing" }),
  anonymous: readyCache(CLAUDE_MODELS, { auth: { status: "unknown", email: SECRET_EMAIL } }),
}, async () => {
  assert.deepEqual(await discover("off"), { source: "t3", checked_at: "2026-12-07T10:00:00.000Z", kind: "catalogue", models: [], reason: "disabled" });
  assert.equal((await discover("unready")).reason, "disabled");
  const anonymous = await discover("anonymous");
  assert.equal(anonymous.reason, "not authenticated");
  assert.deepEqual(anonymous.models, []);
  assert.equal(JSON.stringify(anonymous).includes(SECRET_EMAIL), false);
}));

test("discover answers null for a missing, malformed or catalogue-less cache", () => withCacheDir({
  broken: "{nope",
  usageOnly: JSON.stringify({ usageLimits: { windows: [] } }),
}, async () => {
  assert.equal(await discover("absent"), null);
  assert.equal(await discover("broken"), null);
  assert.equal(await discover("usageOnly"), null);
}));

test("discover refuses a provider name that could leave the cache directory", () => withCacheDir({ claudeAgent: readyCache(CLAUDE_MODELS) }, async () => {
  for (const provider of ["../claudeAgent", "a/b", "a\\b", "..", "", ".hidden/x"]) {
    assert.equal(await discover(provider), null, provider);
  }
}));
