import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { readHistory } from "./core/history.mjs";
import { executeSample } from "./sample.mjs";
import { assertSafeTestPath, tempStateDir } from "./test-support.mjs";

const SAMPLE_SCRIPT = fileURLToPath(new URL("./sample.mjs", import.meta.url));
const NOW = "2026-11-14T12:00:00Z";
const NOW_MS = Date.parse(NOW);
const MINUTE_MS = 60_000;
const FIRST_RESET = "2026-11-15T00:00:00Z";
const SECOND_RESET = "2026-11-15T02:00:00Z";
const REGISTRY = `# pools
Sampler fixture.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | 4 | t3:inst/five_hour | |

MODEL WINDOWS
| Pool | Model | Usage |
| :--- | :--- | :--- |
| main | model-a | t3:inst/model_window |
`;

function iso(ms) {
  return new Date(ms).toISOString();
}

function fresh() {
  const { root, stateDir, historyDir } = tempStateDir("sample-");
  const presets = join(root, "presets");
  const cache = join(root, "cache");
  mkdirSync(presets);
  mkdirSync(cache);
  writeFileSync(join(presets, "pools.md"), REGISTRY, "utf8");
  process.env.ORCHESTRATE_PRESETS_DIR = presets;
  process.env.ORCHESTRATE_REGISTRY = join(presets, "pools.md");
  assertSafeTestPath(process.env.ORCHESTRATE_PRESETS_DIR, "ORCHESTRATE_PRESETS_DIR");
  assertSafeTestPath(process.env.ORCHESTRATE_REGISTRY, "ORCHESTRATE_REGISTRY");
  process.env.ORCHESTRATE_T3_CACHE_DIR = cache;
  return { root, stateDir, historyDir, cache };
}

function writeCache(env, { checkedAt = NOW_MS, used = 20, resetsAt = FIRST_RESET } = {}) {
  const usageLimits = {
    checkedAt: iso(checkedAt),
    windows: [
      { id: "five_hour", usedPercent: used, resetsAt, windowDurationMins: 300 },
      { id: "model_window", usedPercent: 30, resetsAt, windowDurationMins: 300 },
    ],
  };
  writeFileSync(join(env.cache, "inst.json"), JSON.stringify({ usageLimits }), "utf8");
}

async function run(args = []) {
  try {
    return { exit: 0, ...await executeSample(["--now", NOW, ...args]) };
  } catch (error) {
    return { exit: 1, error: error.message };
  }
}

function snapshot(directory, root = directory) {
  if (!existsSync(directory)) return {};
  const result = {};
  for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(directory, entry.name);
    const key = relative(root, path);
    if (entry.isDirectory()) Object.assign(result, snapshot(path, root));
    else result[key] = { size: readFileSync(path).length, contents: readFileSync(path).toString("base64") };
  }
  return result;
}

function writeLease(env, name, { model = "model-a", expiresAt = iso(NOW_MS + MINUTE_MS) } = {}) {
  const directory = join(env.stateDir, "leases", "main");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, name), JSON.stringify({
    schema: 1,
    lease_id: `main.0.${name}`,
    pool: "main",
    slot: 0,
    session: "session",
    alias: "m1",
    model,
    role: "UNIT",
    task: null,
    acquired_at: NOW,
    expires_at: expiresAt,
  }), "utf8");
}

test("sampler: records only when checked_at advances", async () => {
  const env = fresh();
  writeCache(env);
  const first = await run();
  assert.equal(first.exit, 0, first.error);
  assert.deepEqual(first.summary.sampled, ["t3:inst"]);
  assert.equal(first.summary.records, 2);
  const path = join(env.historyDir, "samples-2026-11.jsonl");
  const afterFirst = readFileSync(path, "utf8");

  writeCache(env, { used: 90 });
  const unchanged = await run();
  assert.equal(unchanged.summary.records, 0);
  assert.deepEqual(unchanged.summary.skipped, [{ source: "t3:inst", reason: "checked_at did not advance" }]);
  assert.equal(readFileSync(path, "utf8"), afterFirst);

  writeCache(env, { checkedAt: NOW_MS - MINUTE_MS });
  assert.equal((await run()).summary.records, 0);
  writeCache(env, { checkedAt: NOW_MS + MINUTE_MS, used: 25 });
  const advanced = await run();
  assert.equal(advanced.summary.records, 2);
  const records = readHistory(env.historyDir, "samples").records;
  assert.equal(records.length, 4);
  assert.equal(records.at(-2).used_percent, 25);
  assert.equal(records.at(-2).sampled_at, iso(NOW_MS));
});

test("sampler: reset detection writes unused_percent before the new window", async () => {
  const env = fresh();
  writeCache(env, { used: 72 });
  await run();
  writeCache(env, { checkedAt: NOW_MS + 5 * MINUTE_MS, used: 70, resetsAt: SECOND_RESET });
  const second = await run();
  assert.equal(second.exit, 0, second.error);
  const records = readHistory(env.historyDir, "samples").records;
  const resetIndex = records.findIndex(({ kind }) => kind === "reset");
  assert.ok(resetIndex >= 0);
  assert.deepEqual(records[resetIndex], {
    v: 1,
    at: iso(NOW_MS + 5 * MINUTE_MS),
    sampled_at: iso(NOW_MS),
    kind: "reset",
    pool: "main",
    model: null,
    window: "five_hour",
    previous_resets_at: iso(Date.parse(FIRST_RESET)),
    last_used_percent: 72,
    unused_percent: 28,
  });
  assert.equal(records[resetIndex + 1].kind, "window");
  assert.equal(records[resetIndex + 1].resets_at, iso(Date.parse(SECOND_RESET)));
});

test("sampler: live_leases counts models and state stays byte-identical", async () => {
  const env = fresh();
  writeCache(env);
  writeLease(env, "0.json");
  writeLease(env, "1.json");
  writeLease(env, "2.json", { model: "model-b" });
  writeLease(env, "3.json", { expiresAt: iso(NOW_MS - MINUTE_MS) });
  writeLease(env, "4.json.abcd.reclaim", { expiresAt: iso(NOW_MS - MINUTE_MS) });
  const before = snapshot(env.stateDir);
  mkdirSync(env.historyDir);
  writeFileSync(join(env.historyDir, "samples-2026-07.jsonl"), "old\n", "utf8");

  const outcome = await run();
  assert.equal(outcome.exit, 0, outcome.error);
  assert.deepEqual(snapshot(env.stateDir), before);
  const window = readHistory(env.historyDir, "samples").records.find(({ model }) => model === null);
  assert.deepEqual(window.live_leases, { "main:model-a": 2, "main:model-b": 1 });
  assert.equal(existsSync(join(env.stateDir, "leases", "main", "4.json.abcd.reclaim")), true);
  assert.equal(existsSync(join(env.stateDir, "leases", "main", "3.json")), true);
  assert.equal(existsSync(join(env.historyDir, "samples-2026-07.jsonl")), false);
});

test("sampler: --dry-run prints records and writes neither history nor state", async () => {
  const env = fresh();
  writeCache(env);
  const before = snapshot(env.stateDir);
  const dry = await run(["--dry-run"]);
  assert.equal(dry.exit, 0, dry.error);
  assert.equal(existsSync(env.historyDir), false);
  assert.deepEqual(snapshot(env.stateDir), before);
  const lines = dry.output.split("\n").map((line) => JSON.parse(line));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].kind, "window");
  assert.equal(lines.at(-1).records, 2);

  await run();
  const historyBefore = snapshot(env.historyDir);
  writeCache(env, { checkedAt: NOW_MS + MINUTE_MS, used: 80 });
  const secondDry = await run(["--dry-run"]);
  assert.equal(secondDry.summary.records, 2);
  assert.deepEqual(snapshot(env.historyDir), historyBefore);
});

test("sampler: malformed sampler state starts fresh and missing usage only warns", async () => {
  const env = fresh();
  mkdirSync(env.historyDir);
  writeFileSync(join(env.historyDir, "sampler-state.json"), "not json", "utf8");
  writeCache(env);
  const sampled = await run();
  assert.equal(sampled.summary.records, 2);
  const missing = await run(["--now", iso(NOW_MS + MINUTE_MS)]);
  assert.equal(missing.summary.records, 0);
  corruptCache(env);
  const unavailable = await run(["--now", iso(NOW_MS + 2 * MINUTE_MS)]);
  assert.equal(unavailable.exit, 0);
  assert.equal(unavailable.summary.warnings, 1);
  assert.match(unavailable.warnings[0], /adapter t3 source inst/);
});

test("sampler: a failed append does not advance the source and the summary counts written records only", async () => {
  const env = fresh();
  writeCache(env);
  const first = await run();
  assert.equal(first.summary.records, 2);

  const blocker = join(env.root, "history-blocker");
  writeFileSync(blocker, "file", "utf8");
  process.env.ORCHESTRATE_HISTORY_DIR = blocker;
  writeCache(env, { checkedAt: NOW_MS + MINUTE_MS, used: 40 });
  const failed = await run();
  assert.equal(failed.exit, 0, failed.error);
  assert.equal(failed.summary.records, 0);
  assert.ok(failed.summary.warnings > 0);
  const state = JSON.parse(readFileSync(join(env.historyDir, "sampler-state.json"), "utf8"));
  assert.equal(state.sources["t3:inst"].checked_at, iso(NOW_MS));
  assert.equal(readHistory(env.historyDir, "samples").records.length, 2);

  process.env.ORCHESTRATE_HISTORY_DIR = env.historyDir;
  writeCache(env, { checkedAt: NOW_MS + 2 * MINUTE_MS, used: 60 });
  const recovered = await run();
  assert.equal(recovered.summary.records, 2);
  assert.equal(readHistory(env.historyDir, "samples").records.length, 4);
});

function corruptCache(env) {
  writeFileSync(join(env.cache, "inst.json"), "not json", "utf8");
}

test("sampler: no usage bindings return before touching state or history", async () => {
  const env = fresh();
  writeFileSync(join(env.root, "presets", "pools.md"), `# pools
No bindings.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
`, "utf8");
  mkdirSync(env.stateDir, { recursive: true });
  mkdirSync(env.historyDir, { recursive: true });
  writeFileSync(join(env.stateDir, "sentinel.json"), "state\n", "utf8");
  writeFileSync(join(env.historyDir, "samples-2026-07.jsonl"), "old\n", "utf8");
  const beforeState = snapshot(env.stateDir);
  const beforeHistory = snapshot(env.historyDir);

  const outcome = await run();
  assert.equal(outcome.exit, 0, outcome.error);
  assert.deepEqual(outcome.summary, { sampled: [], skipped: [], records: 0, warnings: 0 });
  assert.deepEqual(outcome.records, []);
  assert.deepEqual(snapshot(env.stateDir), beforeState);
  assert.deepEqual(snapshot(env.historyDir), beforeHistory);
});

test("sampler: CLI prints a one-line summary and an unreadable registry exits 1", () => {
  const env = fresh();
  writeCache(env);
  const options = { encoding: "utf8", env: process.env };
  const sampled = spawnSync(process.execPath, [SAMPLE_SCRIPT, "--now", NOW], options);
  assert.equal(sampled.status, 0, sampled.stderr);
  assert.equal(sampled.stdout.trim().split("\n").length, 1);
  assert.equal(JSON.parse(sampled.stdout).records, 2);
  process.env.ORCHESTRATE_PRESETS_DIR = join(env.root, "missing-presets");
  process.env.ORCHESTRATE_REGISTRY = join(env.root, "missing-presets", "pools.md");
  const failed = spawnSync(process.execPath, [SAMPLE_SCRIPT, "--now", NOW], options);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /^ERROR: /);
});

test("R38 sampler: learns cost estimates from clean settled leases and leaves state dir byte-identical", async () => {
  const env = fresh();
  writeLease(env, "0.json", { expiresAt: iso(NOW_MS + 60 * MINUTE_MS) });
  mkdirSync(env.historyDir, { recursive: true });
  writeFileSync(join(env.historyDir, "leases-2026-11.jsonl"), [
    JSON.stringify({
      v: 1,
      at: iso(NOW_MS),
      event: "acquire",
      lease_id: "main.0.clean1",
      pool: "main",
      model: "main:model-a",
      options: "high",
      ttl_min: 30,
      usage_at_acquire: [
        { window: "five_hour", used: 20, checked_at: NOW, resets_at: FIRST_RESET },
        { window: "model_window", used: 30, checked_at: NOW, resets_at: FIRST_RESET },
      ],
    }),
    JSON.stringify({
      v: 1,
      at: iso(NOW_MS + 10 * MINUTE_MS),
      event: "release",
      lease_id: "main.0.clean1",
      pool: "main",
      model: "main:model-a",
      outcome: "done",
      held_min: 10,
    }),
  ].join("\n") + "\n", "utf8");

  const settledAt = NOW_MS + 25 * MINUTE_MS;
  writeCache(env, { checkedAt: settledAt, used: 38, resetsAt: FIRST_RESET });
  const beforeState = snapshot(env.stateDir);

  const dry = await executeSample(["--now", iso(settledAt), "--dry-run"]);
  assert.equal(dry.summary.records, 2);
  assert.equal(existsSync(join(env.historyDir, "estimates.json")), false);
  assert.deepEqual(snapshot(env.stateDir), beforeState);

  const run1 = await executeSample(["--now", iso(settledAt)]);
  assert.equal(run1.summary.records, 2);
  assert.deepEqual(snapshot(env.stateDir), beforeState);
  const estimates = JSON.parse(readFileSync(join(env.historyDir, "estimates.json"), "utf8"));
  assert.deepEqual(estimates.entries["main:model-a|high"].five_hour, { samples: [18], estimate: 18 });
  assert.deepEqual(estimates.entries["main:model-a|high"].model_window, { samples: [0], estimate: 0 });
  const samplerState = JSON.parse(readFileSync(join(env.historyDir, "sampler-state.json"), "utf8"));
  assert.deepEqual(samplerState.processed_releases, ["main.0.clean1"]);
});
