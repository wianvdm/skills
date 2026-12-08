import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { tempStateDir } from "../test-support.mjs";
import { ESTIMATES_FILE, boundWindowIdsFor, estimateKey, estimateOf, learnEstimates, readEstimates, sameResetsAt } from "./estimates.mjs";
import { appendHistory } from "./history.mjs";
import { createContext } from "./state.mjs";

const NOW = "2026-11-14T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const RESET = "2026-11-15T00:00:00.000Z";
const OTHER_RESET = "2026-11-16T00:00:00.000Z";

function iso(ms) {
  return new Date(ms).toISOString();
}

function setupEnv(registryBody = "", registryModel = "model-a") {
  const { root, stateDir, historyDir } = tempStateDir("estimates-");
  const presets = join(root, "presets");
  mkdirSync(presets);
  writeFileSync(join(presets, "pools.md"), `# pools\n\nPOOLS\n| Pool | Cap | Usage | Notes |\n| :--- | :--- | :--- | :--- |\n| main | 4 | t3:inst/w1 | |\n\nMODEL WINDOWS\n| Pool | Model | Usage |\n| :--- | :--- | :--- |\n| main | ${registryModel} | t3:inst/mw1 |\n${registryBody}`, "utf8");
  process.env.ORCHESTRATE_PRESETS_DIR = presets;
  process.env.ORCHESTRATE_REGISTRY = join(presets, "pools.md");
  return { root, stateDir, historyDir, presets };
}

test("R38 estimates: priority is declared pool:model > declared pool > learned exact > learned model max > 0", () => {
  const env = setupEnv("\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n| main | w1 | 10 |\n| main:model-a | w1 | 22 |\n");
  mkdirSync(env.historyDir, { recursive: true });
  writeFileSync(join(env.historyDir, ESTIMATES_FILE), JSON.stringify({
    v: 1,
    updated_at: NOW,
    entries: {
      "main:model-a|high": { w1: { samples: [4], estimate: 4 }, mw1: { samples: [6], estimate: 6 } },
      "main:model-b|fast": { w1: { samples: [5], estimate: 5 } },
      "main:model-b|deep": { w1: { samples: [14], estimate: 14 } },
    },
  }), "utf8");

  const context = createContext({ now: NOW });
  assert.equal(estimateOf(context, { pool: "main", model: "model-a", options: "high" }, "w1"), 22);
  assert.equal(estimateOf(context, { pool: "main", model: "model-b", options: "fast" }, "w1"), 10);
  assert.equal(estimateOf(context, { pool: "main", model: "model-a", options: "high" }, "mw1"), 6);
  assert.equal(estimateOf(context, { pool: "main", model: "model-a", options: "other" }, "mw1"), 6);

  // Without declared pool cost on w1, model-b uses exact option estimate, else max across its variants, else 0.
  const noCosts = setupEnv();
  mkdirSync(noCosts.historyDir, { recursive: true });
  writeFileSync(join(noCosts.historyDir, ESTIMATES_FILE), readFileSync(join(env.historyDir, ESTIMATES_FILE), "utf8"), "utf8");
  const context2 = createContext({ now: NOW });
  assert.equal(estimateOf(context2, { pool: "main", model: "model-b", options: "fast" }, "w1"), 5);
  assert.equal(estimateOf(context2, { pool: "main", model: "model-b", options: "unknown" }, "w1"), 14);
  assert.equal(estimateOf(context2, { pool: "main", model: "model-c", options: "" }, "w1"), 0);
  assert.deepEqual(context2.warnings, []);
});

test("discovery-resolved models bind declared costs and windows by Model cell or family", () => {
  setupEnv("\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n| main:fable | mw1 | 22 |\n", "fable");
  const context = createContext({ now: NOW });
  const claim = { pool: "main", model: "claude-fable-5-2", model_spec: "fable", options: "" };
  assert.equal(estimateOf(context, claim, "mw1"), 22);
  assert.equal(estimateOf(context, { ...claim, model_spec: undefined }, "mw1"), 22);
  assert.equal(estimateOf(context, { ...claim, model: "unrelated-id" }, "mw1"), 22);
  assert.deepEqual(boundWindowIdsFor(context, "main", claim.model, claim.model_spec), ["w1", "mw1"]);
  assert.deepEqual(boundWindowIdsFor(context, "main", claim.model), ["w1", "mw1"]);
});

test("learned estimates fall back to the resolved model's original spec", () => {
  const env = setupEnv();
  mkdirSync(env.historyDir, { recursive: true });
  writeFileSync(join(env.historyDir, ESTIMATES_FILE), JSON.stringify({
    v: 1,
    updated_at: NOW,
    entries: { "main:opus|effort=high": { w1: { samples: [4], estimate: 4 } } },
  }), "utf8");
  const context = createContext({ now: NOW });
  const claim = { pool: "main", model: "claude-opus-5-5", model_spec: "opus", options: "effort=high" };
  assert.equal(estimateOf(context, claim, "w1"), 4);
  assert.equal(estimateOf(context, { ...claim, model_spec: "opus@>=5.5" }, "w1"), 4);
});

test("R38 estimates: missing estimates.json stays silent; malformed or unreadable warns once", () => {
  setupEnv();
  const missingCtx = createContext({ now: NOW });
  assert.deepEqual(readEstimates(missingCtx), {});
  assert.equal(estimateOf(missingCtx, { pool: "main", model: "model-a", options: "" }, "w1"), 0);
  assert.deepEqual(missingCtx.warnings, []);

  const env = setupEnv();
  mkdirSync(env.historyDir, { recursive: true });
  writeFileSync(join(env.historyDir, ESTIMATES_FILE), "{broken json", "utf8");
  const corruptCtx = createContext({ now: NOW });
  assert.equal(estimateOf(corruptCtx, { pool: "main", model: "model-a", options: "" }, "w1"), 0);
  assert.equal(estimateOf(corruptCtx, { pool: "main", model: "model-b", options: "" }, "w1"), 0);
  assert.equal(corruptCtx.warnings.length, 1);
  assert.match(corruptCtx.warnings[0], /estimates\.json/);

  const badShapeEnv = setupEnv();
  mkdirSync(badShapeEnv.historyDir, { recursive: true });
  writeFileSync(join(badShapeEnv.historyDir, ESTIMATES_FILE), JSON.stringify({ v: 1, entries: { "main:model-a|": { w1: { samples: [-1], estimate: 1 } } } }), "utf8");
  const badShapeCtx = createContext({ now: NOW });
  assert.equal(estimateOf(badShapeCtx, { pool: "main", model: "model-a", options: "" }, "w1"), 0);
  assert.equal(badShapeCtx.warnings.length, 1);
  assert.match(badShapeCtx.warnings[0], /ignored malformed/);
});

test("R38 estimates: sameResetsAt tolerates sub-minute provider jitter", () => {
  assert.equal(sameResetsAt(null, null), true);
  assert.equal(sameResetsAt(null, RESET), false);
  assert.equal(sameResetsAt("2026-11-15T00:00:00.105Z", "2026-11-15T00:00:00.878Z"), true);
  assert.equal(sameResetsAt("2026-11-15T00:00:00.000Z", "2026-11-15T00:02:00.000Z"), false);
});

function addAcquire(historyDir, { leaseId, at, pool = "main", model = "main:model-a", modelSpec = null, options = "", used = 10, resetsAt = RESET, window = "w1" }) {
  appendHistory(createContext({ now: at, historyDir }), "leases", {
    at,
    event: "acquire",
    lease_id: leaseId,
    pool,
    model,
    ...(modelSpec ? { model_spec: modelSpec } : {}),
    options,
    ttl_min: 30,
    usage_at_acquire: [{ window, used, checked_at: at, resets_at: resetsAt }],
  });
}

function addRelease(historyDir, { leaseId, at, pool = "main", model = "main:model-a" }) {
  appendHistory(createContext({ now: at, historyDir }), "leases", {
    at,
    event: "release",
    lease_id: leaseId,
    pool,
    model,
    held_min: 10,
    outcome: "done",
  });
}

function addWindowSample(historyDir, { at, pool = "main", model = null, window = "w1", used, resetsAt = RESET, windowMinutes = null }) {
  appendHistory(createContext({ now: at, historyDir }), "samples", {
    at,
    sampled_at: at,
    kind: "window",
    pool,
    model,
    window,
    used_percent: used,
    resets_at: resetsAt,
    window_minutes: windowMinutes,
  });
}

test("R38 learner: clean samples keep max of last 3; rejects overlap, reset, negative delta and > 6h gaps", () => {
  const env = setupEnv();

  // Pending before stale_minutes (15m) -> remains unprocessed until settled sample arrives.
  addAcquire(env.historyDir, { leaseId: "L1", at: iso(NOW_MS), used: 10, options: "opt1" });
  addRelease(env.historyDir, { leaseId: "L1", at: iso(NOW_MS + 10 * MINUTE_MS) });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 20 * MINUTE_MS), used: 16 });
  let state = { sources: {}, processed_releases: [] };
  let step = learnEstimates(createContext({ now: iso(NOW_MS + 20 * MINUTE_MS) }), state);
  assert.deepEqual(step.processedReleases, []);
  assert.equal(existsSync(join(env.historyDir, ESTIMATES_FILE)), false);

  // Settled sample arrives 15m after release (at +25m): delta = 18 - 10 = 8.
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 25 * MINUTE_MS), used: 18 });
  step = learnEstimates(createContext({ now: iso(NOW_MS + 25 * MINUTE_MS) }), { ...state, processed_releases: step.processedReleases });
  assert.deepEqual(step.processedReleases, ["L1"]);
  assert.equal(step.entriesChanged, true);

  // Overlapped lease on same pool -> ignored.
  addAcquire(env.historyDir, { leaseId: "L2a", at: iso(NOW_MS + HOUR_MS), used: 18, options: "opt1" });
  addAcquire(env.historyDir, { leaseId: "L2b", at: iso(NOW_MS + HOUR_MS + 5 * MINUTE_MS), used: 20, options: "opt1" });
  addRelease(env.historyDir, { leaseId: "L2a", at: iso(NOW_MS + HOUR_MS + 10 * MINUTE_MS) });
  addRelease(env.historyDir, { leaseId: "L2b", at: iso(NOW_MS + HOUR_MS + 12 * MINUTE_MS) });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + HOUR_MS + 40 * MINUTE_MS), used: 40 });

  // Crossed reset sample -> ignored.
  addAcquire(env.historyDir, { leaseId: "L3", at: iso(NOW_MS + 2 * HOUR_MS), used: 40, options: "opt1" });
  addRelease(env.historyDir, { leaseId: "L3", at: iso(NOW_MS + 2 * HOUR_MS + 5 * MINUTE_MS) });
  appendHistory(createContext({ now: iso(NOW_MS + 2 * HOUR_MS + 10 * MINUTE_MS), historyDir: env.historyDir }), "samples", {
    at: iso(NOW_MS + 2 * HOUR_MS + 10 * MINUTE_MS),
    kind: "reset",
    pool: "main",
    model: null,
    window: "w1",
  });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 2 * HOUR_MS + 25 * MINUTE_MS), used: 50 });

  // Negative delta -> ignored.
  addAcquire(env.historyDir, { leaseId: "L4", at: iso(NOW_MS + 3 * HOUR_MS), used: 50, options: "opt1" });
  addRelease(env.historyDir, { leaseId: "L4", at: iso(NOW_MS + 3 * HOUR_MS + 5 * MINUTE_MS) });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 3 * HOUR_MS + 25 * MINUTE_MS), used: 49 });

  // Reset mismatch -> ignored.
  addAcquire(env.historyDir, { leaseId: "L5", at: iso(NOW_MS + 4 * HOUR_MS), used: 49, options: "opt1" });
  addRelease(env.historyDir, { leaseId: "L5", at: iso(NOW_MS + 4 * HOUR_MS + 5 * MINUTE_MS) });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 4 * HOUR_MS + 25 * MINUTE_MS), used: 60, resetsAt: OTHER_RESET });

  // No sample within 6h -> expired and ignored.
  addAcquire(env.historyDir, { leaseId: "L6", at: iso(NOW_MS + 5 * HOUR_MS), used: 60, options: "opt1" });
  addRelease(env.historyDir, { leaseId: "L6", at: iso(NOW_MS + 5 * HOUR_MS + 5 * MINUTE_MS) });

  // Three more clean leases with deltas 15, 4, 6 -> last 3 [15, 4, 6] => max 15 (drops initial 8).
  const cleanTimes = [12, 14, 16];
  const deltas = [15, 4, 6];
  let runningUsed = 60;
  for (let i = 0; i < 3; i++) {
    const start = NOW_MS + cleanTimes[i] * HOUR_MS;
    addAcquire(env.historyDir, { leaseId: `C${i}`, at: iso(start), used: runningUsed, options: "opt1", resetsAt: OTHER_RESET });
    addRelease(env.historyDir, { leaseId: `C${i}`, at: iso(start + 5 * MINUTE_MS) });
    runningUsed += deltas[i];
    addWindowSample(env.historyDir, { at: iso(start + 25 * MINUTE_MS), used: runningUsed, resetsAt: OTHER_RESET });
  }

  const finalNow = iso(NOW_MS + 20 * HOUR_MS);
  const done = learnEstimates(createContext({ now: finalNow }), { ...state, processed_releases: step.processedReleases });
  assert.equal(done.processedReleases.includes("L6"), true);
  const stored = JSON.parse(readFileSync(join(env.historyDir, ESTIMATES_FILE), "utf8"));
  const stat = stored.entries[estimateKey("main", "model-a", "opt1")].w1;
  assert.deepEqual(stat, { samples: [15, 4, 6], estimate: 15 });
});

test("R47-1 learner: a lease acquired after release but before the settled sample blocks attribution", () => {
  const env = setupEnv();
  addAcquire(env.historyDir, { leaseId: "A", at: iso(NOW_MS), used: 10 });
  addRelease(env.historyDir, { leaseId: "A", at: iso(NOW_MS + 10 * MINUTE_MS) });
  addAcquire(env.historyDir, { leaseId: "B", at: iso(NOW_MS + 11 * MINUTE_MS), used: 12 });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 25 * MINUTE_MS), used: 18 });

  const step = learnEstimates(createContext({ now: iso(NOW_MS + 25 * MINUTE_MS) }), { sources: {}, processed_releases: [] });
  assert.deepEqual(step.processedReleases, ["A"]);
  assert.equal(step.entriesChanged, false);
  assert.equal(existsSync(join(env.historyDir, ESTIMATES_FILE)), false);
});

test("R47-2 learner: a null-reset snapshot that opened the current window yields a sample", () => {
  const env = setupEnv();
  const windowMinutes = 7 * 24 * 60;
  const openedReset = iso(NOW_MS + windowMinutes * MINUTE_MS);
  addAcquire(env.historyDir, { leaseId: "OPEN", at: iso(NOW_MS), used: 0, resetsAt: null });
  addRelease(env.historyDir, { leaseId: "OPEN", at: iso(NOW_MS + 10 * MINUTE_MS) });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 25 * MINUTE_MS), used: 27, resetsAt: openedReset, windowMinutes });

  const step = learnEstimates(createContext({ now: iso(NOW_MS + 25 * MINUTE_MS) }), { sources: {}, processed_releases: [] });
  assert.deepEqual(step.processedReleases, ["OPEN"]);
  assert.equal(step.entriesChanged, true);
  const stored = JSON.parse(readFileSync(join(env.historyDir, ESTIMATES_FILE), "utf8"));
  assert.deepEqual(stored.entries[estimateKey("main", "model-a", "")].w1, { samples: [27], estimate: 27 });
});

test("learner binds a registry family window to a resolved acquire model", () => {
  const env = setupEnv("", "fable");
  addAcquire(env.historyDir, {
    leaseId: "FABLE",
    at: iso(NOW_MS),
    model: "main:claude-fable-5-2",
    modelSpec: "fable",
    window: "mw1",
  });
  addRelease(env.historyDir, { leaseId: "FABLE", at: iso(NOW_MS + 10 * MINUTE_MS) });
  addWindowSample(env.historyDir, { at: iso(NOW_MS + 25 * MINUTE_MS), model: "fable", window: "mw1", used: 16 });

  const step = learnEstimates(createContext({ now: iso(NOW_MS + 25 * MINUTE_MS) }), { sources: {}, processed_releases: [] });
  assert.deepEqual(step.processedReleases, ["FABLE"]);
  assert.equal(step.entriesChanged, true);
  const stored = JSON.parse(readFileSync(join(env.historyDir, ESTIMATES_FILE), "utf8"));
  assert.deepEqual(stored.entries[estimateKey("main", "claude-fable-5-2", "")].mw1, { samples: [6], estimate: 6 });
});
