import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { executeCommand } from "../budget.mjs";
import { sessionEnd } from "./commands.mjs";
import { readHistory } from "./history.mjs";
import { updateSession } from "./sessions.mjs";
import { createContext } from "./state.mjs";
import { tempStateDir } from "../test-support.mjs";

const NOW = "2026-11-14T12:00:00Z";
const BUDGET_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "budget.mjs");
const GENERIC_REASON = "generic exposes no per-thread usage to this skill";

function fixture() {
  const env = tempStateDir("report-");
  const presets = join(env.root, "presets");
  mkdirSync(presets);
  writeFileSync(join(presets, "pools.md"), "# pools\n\nPOOLS\n| Pool | Cap | Usage | Notes |\n| :--- | :--- | :--- | :--- |\n| main | 1 | - | |\n", "utf8");
  writeFileSync(join(presets, "default.md"), `# default

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| main | ok | |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
| m1 | main | prov | model-a | | |

ROUTES
| Role | Order |
| :--- | :--- |
| [RECON] | m1 |
| [RUNNER] | m1 |
| [UNIT] | m1 |
| [FEATURE] | m1 |
| [REVIEW] | m1 |
| [ARCH] | m1 |
| [JUDGE] | m1 |
`, "utf8");
  writeFileSync(join(presets, "detect.json"), "[]", "utf8");
  process.env.ORCHESTRATE_PRESETS_DIR = presets;
  process.env.ORCHESTRATE_REGISTRY = join(presets, "pools.md");
  return { ...env, presets, dbPath: join(env.root, "state.sqlite") };
}

async function run(args, now = NOW) {
  return executeCommand([...args, "--now", now]);
}

async function startSession(env, harness) {
  const started = await run(["session", "start"]);
  const session = started.result.session;
  updateSession(createContext({ now: NOW }), session, (current) => {
    current.harness = harness;
  });
  return session;
}

function createUsageDb(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE orchestration_v2_projection_provider_turns (
      provider_turn_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT,
      started_at TEXT, completed_at TEXT, payload_json TEXT
    );
    CREATE TABLE orchestration_v2_projection_turn_items (
      turn_item_id TEXT PRIMARY KEY, thread_id TEXT, provider_turn_id TEXT,
      ordinal INTEGER, type TEXT
    );
  `);
  const turn = db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns
    (provider_turn_id, thread_id, status, started_at, completed_at, payload_json) VALUES (?, ?, 'completed', ?, ?, ?)`);
  turn.run("host-turn", "host", "2026-11-14T12:00:30Z", "2026-11-14T12:01:00Z", JSON.stringify({ turnTokenUsage: { inputTokens: 100, cachedInputTokens: 60, cacheCreationTokens: 10, outputTokens: 20 } }));
  turn.run("child-turn", "child", "2026-11-14T12:00:40Z", "2026-11-14T12:01:30Z", JSON.stringify({ turnTokenUsage: { inputTokens: 500, cachedInputTokens: 200, cacheCreationTokens: 50, outputTokens: 40 } }));
  const item = db.prepare(`INSERT INTO orchestration_v2_projection_turn_items
    (turn_item_id, thread_id, provider_turn_id, ordinal, type) VALUES (?, ?, ?, ?, ?)`);
  item.run("h1", "host", "host-turn", 1, "dynamic_tool");
  item.run("h2", "host", "host-turn", 2, "command_execution");
  item.run("h3", "host", "host-turn", 3, "assistant_message");
  item.run("c1", "child", "child-turn", 1, "command_execution");
  db.close();
}

function cliReport(env, session, now) {
  return spawnSync(process.execPath, [BUDGET_PATH, "report", "--session", session, "--now", now], {
    encoding: "utf8",
    env: {
      ...process.env,
      ORCHESTRATE_STATE_DIR: env.stateDir,
      ORCHESTRATE_HISTORY_DIR: env.historyDir,
      ORCHESTRATE_PRESETS_DIR: env.presets,
      ORCHESTRATE_REGISTRY: join(env.presets, "pools.md"),
      ORCHESTRATE_T3_STATE_DB: env.dbPath,
    },
  });
}

test("release reads child usage and CLI reports active and ended run metrics", async () => {
  const env = fixture();
  try {
    process.env.ORCHESTRATE_T3_STATE_DB = env.dbPath;
    createUsageDb(env.dbPath);
    const session = await startSession(env, { id: "claude-code", surface: "t3", key: "claude-session", host_thread: "host" });
    const ledgerPath = join(env.root, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify({ tasks: [{ packet: { id: "T1" }, state: "succeeded", attempt: 1 }] }), "utf8");
    updateSession(createContext({ now: NOW }), session, (current) => {
      current.ledgers = [ledgerPath];
    });
    const acquired = await run(["acquire", "UNIT", "--session", session, "--task", "T1"]);
    assert.equal(acquired.exit, 0);
    const released = await run(["release", acquired.result.lease_id, "--outcome", "done", "--thread", "child"], "2026-11-14T12:02:00Z");
    assert.equal(released.exit, 0);
    const releaseRow = readHistory(env.historyDir, "leases").records.find((record) => record.event === "release");
    assert.equal(releaseRow.thread, "child");
    assert.equal(releaseRow.usage_source, "t3");
    assert.deepEqual(
      Object.fromEntries(["turns", "cache_read", "cache_write", "input", "output"].map((field) => [field, releaseRow.usage[field]])),
      { turns: 1, cache_read: 200, cache_write: 50, input: 250, output: 40 },
    );

    const active = cliReport(env, session, "2026-11-14T12:02:30Z");
    assert.equal(active.status, 0, active.stderr);
    assert.equal(active.stdout.trim().includes("\n"), false);
    const activeReport = JSON.parse(active.stdout);
    assert.equal(activeReport.wall_s, 150);
    assert.deepEqual(activeReport.orchestrator, { round_trips: 2, turns: 1, cache_write: 10, cache_read: 60, input: 30, output: 20, incomplete: 0 });
    assert.deepEqual(activeReport.children, { dispatches: 1, releases: 1, waits: 0, attempts: 1, turns: 1, cache_write: 50, cache_read: 200, input: 250, output: 40, with_usage: 1, without_usage: 0 });
    assert.deepEqual(activeReport.tasks, { succeeded: 1 });

    const ended = await run(["session", "end", "--session", session], "2026-11-14T12:03:00Z");
    assert.equal(ended.exit, 0);
    const runRow = readHistory(env.historyDir, "runs").records[0];
    assert.deepEqual([runRow.event, runRow.session, runRow.harness, runRow.surface, runRow.host_thread, runRow.tasks, runRow.attempts], ["run", session, "claude-code", "t3", "host", { succeeded: 1 }, 1]);
    const endedResult = cliReport(env, session, "2026-11-14T12:04:00Z");
    assert.equal(endedResult.status, 0, endedResult.stderr);
    const endedReport = JSON.parse(endedResult.stdout);
    assert.equal(endedReport.wall_s, 180);
    assert.deepEqual(endedReport.orchestrator, activeReport.orchestrator);
    assert.deepEqual(endedReport.children, activeReport.children);
    assert.deepEqual(endedReport.invariant, { pending: [], running: [], released: [], held: [] });
  } finally {
    delete process.env.ORCHESTRATE_T3_STATE_DB;
    rmSync(env.root, { recursive: true, force: true });
  }
});

test("report shows unknown for null child tokens and totals sum only known children", async () => {
  const env = fixture();
  try {
    process.env.ORCHESTRATE_T3_STATE_DB = env.dbPath;
    createUsageDb(env.dbPath);
    const db = new DatabaseSync(env.dbPath);
    db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns
      (provider_turn_id, thread_id, status, started_at, completed_at, payload_json) VALUES ('kimi-turn', 'kimi', 'completed', ?, ?, '{}')`)
      .run("2026-11-14T12:00:40Z", "2026-11-14T12:01:30Z");
    db.close();
    const session = await startSession(env, { id: "t3", key: "host", host_thread: "host" });
    const kimiLease = (await run(["acquire", "UNIT", "--session", session])).result.lease_id;
    await run(["release", kimiLease, "--outcome", "done", "--thread", "kimi"], "2026-11-14T12:02:00Z");
    const onlyUnknown = await run(["report", "--session", session], "2026-11-14T12:02:30Z");
    assert.deepEqual(
      ["cache_write", "cache_read", "input", "output"].map((field) => onlyUnknown.result.children[field]),
      ["unknown", "unknown", "unknown", "unknown"],
    );
    assert.equal(onlyUnknown.result.children.turns, 1);

    const knownLease = (await run(["acquire", "UNIT", "--session", session])).result.lease_id;
    await run(["release", knownLease, "--outcome", "done", "--thread", "child"], "2026-11-14T12:02:10Z");
    const mixed = await run(["report", "--session", session], "2026-11-14T12:02:30Z");
    assert.deepEqual(
      ["cache_write", "cache_read", "input", "output"].map((field) => mixed.result.children[field]),
      [50, 200, 250, 40],
    );
  } finally {
    delete process.env.ORCHESTRATE_T3_STATE_DB;
    rmSync(env.root, { recursive: true, force: true });
  }
});

test("active report names terminal-task leases releasable instead of released", async () => {
  const env = fixture();
  try {
    const session = await startSession(env, { id: "generic", host_thread: null });
    const acquired = await run(["acquire", "UNIT", "--session", session, "--task", "T1"]);
    assert.equal(acquired.exit, 0);
    const ledgerPath = join(env.root, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify({ tasks: [{ packet: { id: "T1" }, state: "succeeded", attempt: 1, lease: acquired.result.lease_id }] }), "utf8");
    updateSession(createContext({ now: NOW }), session, (current) => {
      current.ledgers = [ledgerPath];
    });
    const report = await run(["report", "--session", session]);
    assert.equal(report.exit, 0);
    assert.deepEqual(report.result.invariant, { pending: [], running: [], releasable: [acquired.result.lease_id], held: [] });
    assert.equal(report.result.invariant.released, undefined);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test("session end warns once when releasing a terminal-task lease throws", async () => {
  const env = fixture();
  try {
    const session = await startSession(env, { id: "generic", host_thread: null });
    const acquired = await run(["acquire", "UNIT", "--session", session, "--task", "T1"]);
    assert.equal(acquired.exit, 0);
    const ledgerPath = join(env.root, "ledger.json");
    writeFileSync(ledgerPath, JSON.stringify({ tasks: [{ packet: { id: "T1" }, state: "succeeded", attempt: 1, lease: acquired.result.lease_id }] }), "utf8");
    updateSession(createContext({ now: NOW }), session, (current) => {
      current.ledgers = [ledgerPath];
    });
    const context = createContext({ now: NOW });
    context.renameFile = () => { throw new Error("closeout failed"); };
    const { result: ended } = await sessionEnd(context, { sessionId: session });
    assert.deepEqual(ended.invariant.held, [acquired.result.lease_id]);
    assert.deepEqual(ended.warnings.filter((warning) => warning.includes(acquired.result.lease_id)), [
      `could not release lease ${acquired.result.lease_id} at session end: closeout failed`,
    ]);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});

test("report names the T3 reader SQL error", async () => {
  const env = fixture();
  try {
    process.env.ORCHESTRATE_T3_STATE_DB = env.dbPath;
    createUsageDb(env.dbPath);
    const db = new DatabaseSync(env.dbPath);
    db.exec("ALTER TABLE orchestration_v2_projection_provider_turns RENAME TO moved_turns");
    db.close();
    const session = await startSession(env, { id: "t3", key: "host", host_thread: "host" });

    const report = await run(["report", "--session", session]);
    assert.equal(report.exit, 0);
    assert.match(report.result.usage_source, /no such table: orchestration_v2_projection_provider_turns/);
  } finally {
    delete process.env.ORCHESTRATE_T3_STATE_DB;
    rmSync(env.root, { recursive: true, force: true });
  }
});

test("generic release records no usage and the adapter reason", async () => {
  const env = fixture();
  try {
    const session = await startSession(env, { id: "generic", host_thread: null });
    const acquired = await run(["acquire", "UNIT", "--session", session]);
    const released = await run(["release", acquired.result.lease_id, "--outcome", "done", "--thread", "child"]);
    assert.equal(released.exit, 0);
    const row = readHistory(env.historyDir, "leases").records.find((record) => record.event === "release");
    assert.deepEqual([row.thread, row.usage, row.usage_source], ["child", null, GENERIC_REASON]);
    const report = await run(["report", "--session", session]);
    assert.equal(report.result.orchestrator, null);
    assert.equal(report.result.usage_source, GENERIC_REASON);
    assert.equal(report.result.children.without_usage, 1);
  } finally {
    rmSync(env.root, { recursive: true, force: true });
  }
});
