// One read-only usage sampling run. State lease files are read directly; only the history dir is written.

import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { learnEstimates } from "./core/estimates.mjs";
import { appendHistory, cleanupHistory } from "./core/history.mjs";
import { modelKey } from "./core/levels.mjs";
import { MINUTE_MS, createContext, isObject, registryOf, renameWithRetry, toIso, warn } from "./core/state.mjs";
import { measureUsage, readUsageSources } from "./core/usage.mjs";

const RESET_ADVANCE_MS = MINUTE_MS;
const SAMPLER_STATE_FILE = "sampler-state.json";

function sourceKey(usage) {
  return `${usage.adapter}:${usage.source}`;
}

function sourceBindings(registry) {
  const sources = new Map();
  const add = (usage, binding) => {
    if (!usage) return;
    const key = sourceKey(usage);
    if (!sources.has(key)) sources.set(key, { usage, bindings: [] });
    sources.get(key).bindings.push({ ...binding, usage });
  };
  for (const row of registry.pools) add(row.usage, { pool: row.pool, model: null });
  for (const row of registry.modelWindows) add(row.usage, { pool: row.pool, model: row.model });
  return sources;
}

function readSamplerState(context) {
  try {
    const value = JSON.parse(readFileSync(join(context.historyDir, SAMPLER_STATE_FILE), "utf8"));
    return isObject(value) && isObject(value.sources) ? value : { sources: {} };
  } catch {
    return { sources: {} };
  }
}

function writeSamplerState(context, state) {
  const path = join(context.historyDir, SAMPLER_STATE_FILE);
  const temporary = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(context.historyDir, { recursive: true });
    writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    renameWithRetry(temporary, path);
  } catch (error) {
    warn(context, `could not write sampler state ${path}: ${error.message}`);
  }
}

// Deliberately independent of listLeases: even expired slots and tombstones must remain untouched.
function liveLeaseCounts(context, pool) {
  const directory = join(context.stateDir, "leases", encodeURIComponent(pool.toLowerCase()));
  let names;
  try {
    names = readdirSync(directory);
  } catch {
    return {};
  }
  const counts = {};
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    let lease;
    try {
      lease = JSON.parse(readFileSync(join(directory, name), "utf8"));
    } catch {
      continue;
    }
    if (!isObject(lease) || typeof lease.model !== "string" || !(Date.parse(lease.expires_at) > context.now)) continue;
    const key = modelKey(pool, lease.model);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

function windowKey(pool, model, window) {
  return JSON.stringify([pool, model?.toLowerCase() ?? null, window]);
}

function resetsAt(window) {
  return window.resetsAtMs === null ? null : toIso(window.resetsAtMs);
}

function resetRecord(previous, current, binding, at, sampledAt) {
  if (!previous || current.resetsAtMs === null || !Number.isFinite(Date.parse(previous.resets_at))) return null;
  if (current.resetsAtMs - Date.parse(previous.resets_at) <= RESET_ADVANCE_MS) return null;
  return {
    v: 1,
    at,
    sampled_at: sampledAt,
    kind: "reset",
    pool: binding.pool,
    model: binding.model,
    window: current.id,
    previous_resets_at: previous.resets_at,
    last_used_percent: previous.used_percent,
    unused_percent: 100 - previous.used_percent,
  };
}

function windowRecord(current, binding, reading, sampledAt, liveLeases) {
  return {
    v: 1,
    at: reading.checked_at,
    sampled_at: sampledAt,
    kind: "window",
    pool: binding.pool,
    model: binding.model,
    window: current.id,
    used_percent: current.usedPercent,
    resets_at: resetsAt(current),
    window_minutes: current.windowMinutes ?? null,
    live_leases: liveLeases,
  };
}

function sampleSource(context, source, previous, sampledAt, leaseCounts) {
  const reading = context.readings.get(sourceKey(source.usage));
  const checkedMs = Date.parse(reading?.checked_at);
  if (!reading || !Number.isFinite(checkedMs)) return { skipped: "no valid checked_at reading", records: [], state: previous };
  if (Number.isFinite(Date.parse(previous?.checked_at)) && checkedMs <= Date.parse(previous.checked_at)) {
    return { skipped: "checked_at did not advance", records: [], state: previous };
  }
  const next = { checked_at: reading.checked_at, windows: { ...(previous?.windows ?? {}) } };
  const records = [];
  for (const binding of source.bindings) {
    if (!leaseCounts.has(binding.pool)) leaseCounts.set(binding.pool, liveLeaseCounts(context, binding.pool));
    const liveLeases = leaseCounts.get(binding.pool);
    for (const current of measureUsage(context, binding.usage)) {
      const key = windowKey(binding.pool, binding.model, current.id);
      const old = previous?.windows?.[key];
      const reset = resetRecord(old, current, binding, reading.checked_at, sampledAt);
      if (reset) records.push(reset);
      records.push(windowRecord(current, binding, reading, sampledAt, liveLeases));
      next.windows[key] = { used_percent: current.usedPercent, resets_at: resetsAt(current) };
    }
  }
  return { records, state: next };
}

export async function runSample(context, { dryRun = false } = {}) {
  const sources = sourceBindings(registryOf(context));
  if (sources.size === 0) {
    return {
      summary: { sampled: [], skipped: [], records: 0, warnings: context.warnings.length },
      records: [],
      warnings: context.warnings,
    };
  }
  await readUsageSources(context, [...sources.values()].map(({ usage }) => usage));
  const stored = readSamplerState(context);
  const nextSources = { ...stored.sources };
  const sampled = [];
  const skipped = [];
  const records = [];
  const sampledAt = toIso(context.now);
  const leaseCounts = new Map();
  const pending = [];
  for (const [key, source] of sources) {
    const previous = isObject(stored.sources[key]) ? stored.sources[key] : null;
    const result = sampleSource(context, source, previous, sampledAt, leaseCounts);
    if (result.skipped) {
      skipped.push({ source: key, reason: result.skipped });
      continue;
    }
    sampled.push(key);
    records.push(...result.records);
    pending.push({ key, records: result.records, state: result.state });
  }
  let written = records.length;
  if (!dryRun) {
    written = 0;
    for (const entry of pending) {
      if (appendHistory(context, "samples", entry.records)) {
        nextSources[entry.key] = entry.state;
        written += entry.records.length;
      }
    }
    const learned = learnEstimates(context, stored);
    if (sampled.length > 0 || learned.stateChanged) {
      writeSamplerState(context, { ...stored, sources: nextSources, processed_releases: learned.processedReleases });
    }
    cleanupHistory(context);
  }
  const summary = { sampled, skipped, records: written, warnings: context.warnings.length };
  return { summary, records, warnings: context.warnings };
}

function parseArguments(argv) {
  const options = { dryRun: false };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--dry-run") {
      options.dryRun = true;
      continue;
    }
    if (token !== "--now") throw new Error(`unknown argument ${token}`);
    const value = argv[++index];
    if (value === undefined) throw new Error("--now needs a value");
    options.now = value;
  }
  return options;
}

export async function executeSample(argv, contextOptions = {}) {
  const options = parseArguments(argv);
  const context = createContext({ now: options.now, ...contextOptions });
  const outcome = await runSample(context, options);
  const lines = options.dryRun ? outcome.records.map((record) => JSON.stringify(record)) : [];
  return { ...outcome, output: [...lines, JSON.stringify(outcome.summary)].join("\n") };
}

function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isCliEntry()) {
  try {
    const { output, warnings } = await executeSample(process.argv.slice(2));
    if (warnings.length > 0) process.stderr.write(`${warnings.join("\n")}\n`);
    process.stdout.write(`${output}\n`, () => process.exit(0));
  } catch (error) {
    process.stderr.write(`ERROR: ${error.message}\n`, () => process.exit(1));
  }
}
