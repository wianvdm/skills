// Cost estimates per pool:model|options and window: declared in registry COSTS, else learned in history/estimates.json.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { bindsModel, parseModelSpec } from "./discovery.mjs";
import { readHistory } from "./history.mjs";
import { HOUR_MS, MINUTE_MS, isObject, registryOf, renameWithRetry, settingsOf, toIso, warn } from "./state.mjs";

export const ESTIMATES_FILE = "estimates.json";
const ESTIMATES_VERSION = 1;
const MAX_COST_SAMPLES = 3;
const MAX_SETTLE_WINDOW_MS = 6 * HOUR_MS;
const DISPLAY_DECIMALS = 10;
const DELTA_PRECISION = 1e9;

function roundDisplay(value) {
  const rounded = Math.round(value * DISPLAY_DECIMALS) / DISPLAY_DECIMALS;
  return rounded === 0 ? 0 : rounded;
}

export function normalizeModelName(pool, model) {
  const prefix = `${pool.toLowerCase()}:`;
  const text = String(model ?? "");
  return text.toLowerCase().startsWith(prefix) ? text.slice(prefix.length) : text;
}

export function estimateKey(pool, model, options = "") {
  const shortModel = normalizeModelName(pool, model).toLowerCase();
  return `${pool}:${shortModel}|${options ?? ""}`;
}

export function sameResetsAt(leftIso, rightIso) {
  if (leftIso === null && rightIso === null) return true;
  if (leftIso === null || rightIso === null) return false;
  const leftMs = Date.parse(leftIso);
  const rightMs = Date.parse(rightIso);
  if (!Number.isFinite(leftMs) || !Number.isFinite(rightMs)) return false;
  return Math.abs(leftMs - rightMs) <= MINUTE_MS;
}

export function snapshotMatchesWindow(snapshot, current, acquiredMs) {
  const snapshotReset = snapshot?.resets_at ?? null;
  const currentReset = current?.resets_at ?? null;
  if (sameResetsAt(snapshotReset, currentReset)) return true;
  if (snapshotReset !== null || currentReset === null || !Number.isFinite(acquiredMs)) return false;
  const resetMs = Date.parse(currentReset);
  const windowMinutes = current?.window_minutes;
  if (!Number.isFinite(resetMs) || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return false;
  const windowStartMs = resetMs - windowMinutes * MINUTE_MS;
  return windowStartMs >= acquiredMs - MINUTE_MS;
}

function isValidStat(stat) {
  return isObject(stat)
    && Array.isArray(stat.samples)
    && stat.samples.every((sample) => typeof sample === "number" && Number.isFinite(sample) && sample >= 0)
    && typeof stat.estimate === "number"
    && Number.isFinite(stat.estimate)
    && stat.estimate >= 0;
}

function isValidEstimatesDoc(value) {
  if (!isObject(value) || value.v !== ESTIMATES_VERSION || !isObject(value.entries)) return false;
  return Object.values(value.entries).every((windows) => (
    isObject(windows) && Object.values(windows).every(isValidStat)
  ));
}

export function readEstimates(context) {
  if (context.estimates !== undefined) return context.estimates;
  const path = join(context.historyDir, ESTIMATES_FILE);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") warn(context, `ignored unreadable ${path}: ${error.message}`);
    context.estimates = {};
    return context.estimates;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    warn(context, `ignored malformed ${path}: ${error.message}`);
    context.estimates = {};
    return context.estimates;
  }
  if (!isValidEstimatesDoc(parsed)) {
    warn(context, `ignored malformed ${path}`);
    context.estimates = {};
    return context.estimates;
  }
  context.estimates = parsed.entries;
  return context.estimates;
}

function declaredCost(context, { pool, model, model_spec = null }, windowId) {
  const costs = registryOf(context).costs ?? [];
  if (model) {
    const shortModel = normalizeModelName(pool, model);
    const byModel = costs.find((row) => row.pool === pool && row.model && bindsModel(row.model, shortModel, model_spec) && row.window === windowId);
    if (byModel) return byModel.points;
  }
  const byPool = costs.find((row) => row.pool === pool && row.model === null && row.window === windowId);
  return byPool ? byPool.points : null;
}

function learnedEstimate(context, { pool, model, model_spec = null, options = "" }, windowId) {
  const entries = readEstimates(context);
  if (!model) return null;
  const exactKey = estimateKey(pool, model, options);
  const exact = entries[exactKey]?.[windowId];
  if (exact && Number.isFinite(exact.estimate)) return exact.estimate;
  if (model_spec) {
    const parsedSpec = parseModelSpec(model_spec);
    const specModel = parsedSpec.kind === "constraint" ? parsedSpec.family : parsedSpec.text;
    const bySpec = entries[estimateKey(pool, specModel, options)]?.[windowId];
    if (bySpec && Number.isFinite(bySpec.estimate)) return bySpec.estimate;
  }
  const prefix = `${pool}:${normalizeModelName(pool, model).toLowerCase()}|`;
  const variants = Object.entries(entries)
    .filter(([key]) => key.startsWith(prefix))
    .map(([, windows]) => windows?.[windowId]?.estimate)
    .filter((value) => typeof value === "number" && Number.isFinite(value));
  return variants.length > 0 ? Math.max(...variants) : null;
}

export function estimateOf(context, claim, windowId) {
  if (!claim?.pool) return 0;
  const declared = declaredCost(context, claim, windowId);
  const learned = learnedEstimate(context, claim, windowId);
  return declared ?? learned ?? 0;
}

export function boundWindowIdsFor(context, pool, model = null, modelSpec = null) {
  const registry = registryOf(context);
  const poolRow = registry.pools.find((row) => row.pool === pool);
  const poolIds = (poolRow?.usage?.windows ?? []).map((entry) => entry.id);
  if (!model) return poolIds;
  const shortModel = normalizeModelName(pool, model);
  const modelIds = registry.modelWindows
    .filter((entry) => entry.pool === pool && bindsModel(entry.model, shortModel, modelSpec))
    .flatMap((entry) => entry.usage?.windows.map((window) => window.id) ?? []);
  return [...new Set([...poolIds, ...modelIds])];
}

export function maxClaimEstimate(context, row) {
  if (!row?.pool) return 0;
  const ids = boundWindowIdsFor(context, row.pool, row.model, row.model_spec);
  if (ids.length === 0) {
    readEstimates(context);
    return 0;
  }
  const claim = { pool: row.pool, model: row.model, model_spec: row.model_spec, options: row.options ?? "" };
  return Math.max(0, ...ids.map((id) => estimateOf(context, claim, id)));
}

export function poolCostsSummary(context, pool) {
  const declared = (registryOf(context).costs ?? [])
    .filter((row) => row.pool === pool)
    .map(({ key, window, points }) => ({ key, window, points }));
  const prefix = `${pool.toLowerCase()}:`;
  const learned = Object.entries(readEstimates(context))
    .filter(([key]) => key.toLowerCase().startsWith(prefix))
    .flatMap(([key, windows]) => Object.entries(windows).map(([window, stat]) => ({
      key,
      window,
      estimate: roundDisplay(stat.estimate),
      samples: stat.samples.map(roundDisplay),
    })));
  return { declared, learned };
}

// ---- sampler cost learning ----

function buildLeaseIntervals(leases) {
  const acquires = new Map();
  const releases = new Map();
  for (const record of leases) {
    if (typeof record.lease_id !== "string") continue;
    if (record.event === "acquire") acquires.set(record.lease_id, record);
    else if (record.event === "release") releases.set(record.lease_id, record);
  }
  const byPool = new Map();
  const pushInterval = (pool, entry) => {
    const key = String(pool).toLowerCase();
    if (!byPool.has(key)) byPool.set(key, []);
    byPool.get(key).push(entry);
  };
  for (const [leaseId, acq] of acquires) {
    const startMs = Date.parse(acq.at);
    if (!Number.isFinite(startMs) || typeof acq.pool !== "string") continue;
    const rel = releases.get(leaseId);
    const relMs = rel ? Date.parse(rel.at) : Number.NaN;
    const endMs = Number.isFinite(relMs) ? relMs : (Number.isFinite(acq.ttl_min) ? startMs + acq.ttl_min * MINUTE_MS : Infinity);
    pushInterval(acq.pool, { leaseId, startMs, endMs });
  }
  for (const [leaseId, rel] of releases) {
    if (acquires.has(leaseId) || typeof rel.pool !== "string") continue;
    const endMs = Date.parse(rel.at);
    if (!Number.isFinite(endMs)) continue;
    const heldMs = Number.isFinite(rel.held_min) ? rel.held_min * MINUTE_MS : 0;
    pushInterval(rel.pool, { leaseId, startMs: endMs - heldMs, endMs });
  }
  return { acquires, releases, byPool };
}

function matchesWindowSample(sample, { pool, shortModel, spec, windowId }) {
  if (sample.pool !== pool || sample.window !== windowId) return false;
  return sample.model === null || bindsModel(String(sample.model), shortModel, spec);
}

function hasResetBetween(samples, match, fromMs, toMs) {
  return samples.some((sample) => {
    if (sample.kind !== "reset" || !matchesWindowSample(sample, match)) return false;
    const atMs = Date.parse(sample.at);
    return Number.isFinite(atMs) && atMs > fromMs && atMs <= toMs;
  });
}

function evaluateSnapshot(snap, { acquire, acquiredMs, releasedMs, settleMs, samples, now }) {
  if (!Number.isFinite(snap?.used)) return { status: "skip" };
  const shortModel = normalizeModelName(acquire.pool, acquire.model).toLowerCase();
  const match = { pool: acquire.pool, shortModel, spec: acquire.model_spec ?? null, windowId: snap.window };
  const windowSamples = samples
    .filter((sample) => sample.kind === "window" && matchesWindowSample(sample, match) && Number.isFinite(sample.used_percent))
    .map((sample) => ({ sample, atMs: Date.parse(sample.at) }))
    .filter(({ atMs }) => Number.isFinite(atMs))
    .sort((left, right) => left.atMs - right.atMs);
  const settleAt = releasedMs + settleMs;
  const deadline = releasedMs + MAX_SETTLE_WINDOW_MS;
  const first = windowSamples.find(({ atMs }) => atMs >= settleAt && atMs <= deadline);
  if (!first) {
    const expired = now >= deadline || windowSamples.some(({ atMs }) => atMs > deadline);
    return { status: expired ? "skip" : "pending" };
  }
  const settledMs = first.atMs;
  if (!snapshotMatchesWindow(snap, first.sample, acquiredMs)) return { status: "skip", settledMs };
  if (hasResetBetween(samples, match, acquiredMs, settledMs)) return { status: "skip", settledMs };
  const delta = Math.round((first.sample.used_percent - snap.used) * DELTA_PRECISION) / DELTA_PRECISION;
  if (!Number.isFinite(delta) || delta < 0) return { status: "skip", settledMs };
  return { status: "sample", delta, settledMs };
}

function recordLearnedSample(entries, { key, windowId, delta }) {
  const nextEntries = { ...entries };
  const byKey = isObject(nextEntries[key]) ? { ...nextEntries[key] } : {};
  const previous = isValidStat(byKey[windowId]) ? byKey[windowId] : { samples: [], estimate: 0 };
  const samples = [...previous.samples, delta].slice(-MAX_COST_SAMPLES);
  byKey[windowId] = { samples, estimate: Math.max(...samples) };
  nextEntries[key] = byKey;
  return nextEntries;
}

function writeEstimates(context, entries) {
  const path = join(context.historyDir, ESTIMATES_FILE);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(context.historyDir, { recursive: true });
    const payload = { v: ESTIMATES_VERSION, updated_at: toIso(context.now), entries };
    writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameWithRetry(temporary, path);
    context.estimates = entries;
  } catch (error) {
    warn(context, `could not write estimates ${path}: ${error.message}`);
  }
}

function safeReadStream(context, stream) {
  try {
    return readHistory(context.historyDir, stream).records;
  } catch (error) {
    warn(context, `could not read ${stream} history in ${context.historyDir}: ${error.message}`);
    return null;
  }
}

export function learnEstimates(context, samplerState = {}) {
  const storedProcessed = Array.isArray(samplerState.processed_releases) ? samplerState.processed_releases : [];
  const leases = safeReadStream(context, "leases");
  const samples = safeReadStream(context, "samples");
  if (!leases || !samples) {
    return { processedReleases: storedProcessed, stateChanged: false, entriesChanged: false };
  }
  const { acquires, releases, byPool } = buildLeaseIntervals(leases);
  const processed = new Set(storedProcessed);
  const settleMs = settingsOf(context).stale_minutes * MINUTE_MS;
  let entries = readEstimates(context);
  let entriesChanged = false;
  let stateChanged = storedProcessed.some((id) => !releases.has(id));

  for (const [leaseId, release] of releases) {
    if (processed.has(leaseId)) continue;
    const acquire = acquires.get(leaseId);
    if (!acquire || !Array.isArray(acquire.usage_at_acquire) || acquire.usage_at_acquire.length === 0 || typeof acquire.model !== "string") {
      processed.add(leaseId);
      stateChanged = true;
      continue;
    }
    const acquiredMs = Date.parse(acquire.at);
    const releasedMs = Date.parse(release.at);
    if (!Number.isFinite(acquiredMs) || !Number.isFinite(releasedMs)) {
      processed.add(leaseId);
      stateChanged = true;
      continue;
    }
    const poolIntervals = byPool.get(String(acquire.pool).toLowerCase()) ?? [];
    const outcomes = acquire.usage_at_acquire.map((snap) => ({
      windowId: snap.window,
      outcome: evaluateSnapshot(snap, { acquire, acquiredMs, releasedMs, settleMs, samples, now: context.now }),
    }));
    if (outcomes.some(({ outcome }) => outcome.status === "pending")) continue;
    const overlapped = outcomes.some(({ outcome }) => Number.isFinite(outcome.settledMs) && poolIntervals.some((other) => (
      other.leaseId !== leaseId && other.startMs < outcome.settledMs && acquiredMs < other.endMs
    )));
    if (overlapped) {
      processed.add(leaseId);
      stateChanged = true;
      continue;
    }
    const key = estimateKey(acquire.pool, acquire.model, acquire.options ?? "");
    for (const { windowId, outcome } of outcomes) {
      if (outcome.status !== "sample") continue;
      entries = recordLearnedSample(entries, { key, windowId, delta: outcome.delta });
      entriesChanged = true;
    }
    processed.add(leaseId);
    stateChanged = true;
  }

  if (entriesChanged) writeEstimates(context, entries);
  const nextProcessed = [...processed].filter((id) => releases.has(id));
  return { processedReleases: nextProcessed, stateChanged, entriesChanged };
}
