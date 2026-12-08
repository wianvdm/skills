// Usage readings from adapters and the per-window level: absolute thresholds plus pace on projected usage against the window clock.

import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { estimateOf, snapshotMatchesWindow } from "./estimates.mjs";
import { MINUTE_MS, settingsOf, toIso, warn } from "./state.mjs";

export const ADAPTER_TIMEOUT_MS = 3000;
const PERCENT = 100;
const DISPLAY_DECIMALS = 10;

function sourceKey({ adapter, source }) {
  return `${adapter}:${source}`;
}

function isValidReading(reading) {
  return Boolean(reading) && typeof reading.checked_at === "string" && Array.isArray(reading.windows);
}

async function withTimeout(run, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function callAdapter(context, { adapter, source }, signal) {
  const module = await import(pathToFileURL(join(context.adapterDir, `${adapter}.mjs`)).href);
  return module.readUsage(source, { now: toIso(context.now), signal });
}

async function readOneSource(context, usage) {
  const label = `adapter ${usage.adapter} source ${usage.source}`;
  try {
    const reading = await withTimeout((signal) => callAdapter(context, usage, signal), context.adapterTimeoutMs ?? ADAPTER_TIMEOUT_MS);
    if (reading === null || reading === undefined) warn(context, `${label}: no usage reported`);
    else if (!isValidReading(reading)) warn(context, `${label}: invalid usage shape`);
    else context.readings.set(sourceKey(usage), reading);
  } catch (error) {
    warn(context, `${label}: ${error.message}`);
  }
}

// Each adapter and source pair is read once per command, however many pools share it.
export async function readUsageSources(context, usages) {
  const unique = new Map(usages.filter(Boolean).map((usage) => [sourceKey(usage), usage]));
  await Promise.all([...unique.values()].map((usage) => readOneSource(context, usage)));
}

function parseResetsAt(value) {
  if (value === undefined || value === null) return null;
  return Date.parse(value);
}

function isUnopenedWindow(resetsAtMs, found, settings) {
  return resetsAtMs === null
    && Number.isFinite(found.window_minutes)
    && found.window_minutes > 0
    && found.used_percent < settings.pace_floor_percent;
}

// A reading drifts for at most stale_minutes; after that its elapsed share stays capped.
function elapsedFraction(resetsAtMs, windowMinutes, { checkedMs, elapsedAtMs }) {
  const hasClock = resetsAtMs !== null && Number.isFinite(checkedMs) && Number.isFinite(windowMinutes) && windowMinutes > 0;
  if (!hasClock || resetsAtMs <= checkedMs) return null;
  const lengthMs = windowMinutes * MINUTE_MS;
  return Math.min(1, Math.max(0, (lengthMs - (resetsAtMs - elapsedAtMs)) / lengthMs));
}

function projectedWindowUsage(context, { windowId, usedPercent, resetsAtIso, windowMinutes, liveLeases, claim }) {
  let sameResetSum = 0;
  let baseline = Infinity;
  let earlierSum = 0;
  for (const lease of liveLeases) {
    const estimate = estimateOf(context, { pool: lease.pool, model: lease.model, model_spec: lease.model_spec, options: lease.options ?? "" }, windowId);
    if (estimate <= 0) continue;
    const snap = Array.isArray(lease.usage_at_acquire)
      ? lease.usage_at_acquire.find((entry) => entry?.window === windowId)
      : null;
    const current = { resets_at: resetsAtIso, window_minutes: windowMinutes };
    if (snap && Number.isFinite(snap.used) && snapshotMatchesWindow(snap, current, Date.parse(lease.acquired_at))) {
      sameResetSum += estimate;
      baseline = Math.min(baseline, snap.used);
    } else {
      earlierSum += estimate;
    }
  }
  const own = claim ? estimateOf(context, claim, windowId) : 0;
  const base = baseline === Infinity ? usedPercent : Math.max(usedPercent, baseline + sameResetSum);
  return base + earlierSum + own;
}

function paceAhead(projectedPercent, gap, settings) {
  if (projectedPercent > PERCENT) return true;
  if (gap === null) return projectedPercent >= settings.save_percent;
  if (projectedPercent < settings.pace_floor_percent) return false;
  return gap > settings.pace_save_gap;
}

function windowLevel(usedPercent, projectedPercent, gap, settings) {
  if (usedPercent >= settings.off_percent) return "off";
  return paceAhead(projectedPercent, gap, settings) ? "off" : "ok";
}

function paceLabel(projectedPercent, gap, settings) {
  if (gap !== null && projectedPercent < settings.pace_floor_percent) return "below_floor";
  return paceAhead(projectedPercent, gap, settings) ? "ahead" : "on_pace";
}

function paceCloseTime(context, window, level) {
  const settings = settingsOf(context);
  if (window.usedPercent >= settings.off_percent) return window.resetsAtMs;
  const lengthMs = window.windowMinutes * MINUTE_MS;
  if (window.overrun) {
    if (window.resetsAtMs !== null) return window.resetsAtMs;
    return window.unopened ? context.now + lengthMs : null;
  }
  if (window.elapsedPercent === null || level !== "off") return window.resetsAtMs;
  const edge = settings.pace_save_gap;
  if (window.unopened) {
    return context.now + Math.min(1, Math.max(0, (window.projectedPercent - edge) / PERCENT)) * lengthMs;
  }
  const closeMs = window.resetsAtMs - lengthMs * (1 - (window.projectedPercent - edge) / PERCENT);
  if (closeMs <= context.now) return window.resetsAtMs;
  return Math.min(window.resetsAtMs, closeMs);
}

function knownWindow(context, usage, { reading, spec, stale, liveLeases, claim }) {
  const settings = settingsOf(context);
  const key = sourceKey(usage);
  const found = reading.windows.find((candidate) => candidate?.id === spec.id);
  if (!found) {
    if (!spec.optional) warn(context, `${key} window ${spec.id} absent`);
    return [];
  }
  if (!Number.isFinite(found.used_percent)) return [];
  const resetsAtMs = parseResetsAt(found.resets_at);
  if (Number.isNaN(resetsAtMs)) {
    warn(context, `${key} window ${spec.id}: invalid resets_at`);
    return [];
  }
  if (resetsAtMs !== null && resetsAtMs <= context.now) return [];
  const checkedMs = Date.parse(reading.checked_at);
  const elapsedAtMs = Math.min(context.now, checkedMs + settings.stale_minutes * MINUTE_MS);
  const unopened = isUnopenedWindow(resetsAtMs, found, settings);
  const elapsed = unopened ? 0 : elapsedFraction(resetsAtMs, found.window_minutes, { checkedMs, elapsedAtMs });
  const resetsAtIso = resetsAtMs === null ? null : toIso(resetsAtMs);
  const projectedPercent = liveLeases.length > 0 || claim
    ? projectedWindowUsage(context, { windowId: spec.id, usedPercent: found.used_percent, resetsAtIso, windowMinutes: found.window_minutes, liveLeases, claim })
    : found.used_percent;
  const gap = elapsed === null ? null : projectedPercent - elapsed * PERCENT;
  const overrun = found.used_percent < settings.off_percent && projectedPercent > PERCENT;
  const level = windowLevel(found.used_percent, projectedPercent, gap, settings);
  const window = {
    id: spec.id,
    source: key,
    usedPercent: found.used_percent,
    projectedPercent,
    overrun,
    unopened,
    resetsAtMs,
    windowMinutes: found.window_minutes,
    elapsedPercent: elapsed === null ? null : elapsed * PERCENT,
    gap,
    pace: paceLabel(projectedPercent, gap, settings),
    paceAhead: found.used_percent < settings.off_percent && paceAhead(projectedPercent, gap, settings),
    level,
    stale,
    checkedAt: reading.checked_at,
  };
  const levelCloseMs = paceCloseTime(context, window, level);
  const levelResetsAtMs = unopened && !overrun ? null : levelCloseMs;
  return [{ ...window, levelCloseMs, levelResetsAtMs }];
}

// Known windows of one usage binding; windows that are unknown (absent, unreadable, over) are left out.
export function measureUsage(context, usage, { liveLeases = [], claim = null } = {}) {
  if (!usage) return [];
  const reading = context.readings.get(sourceKey(usage));
  if (!reading) return [];
  const checkedMs = Date.parse(reading.checked_at);
  const stale = !Number.isFinite(checkedMs) || context.now - checkedMs > settingsOf(context).stale_minutes * MINUTE_MS;
  return usage.windows.flatMap((spec) => knownWindow(context, usage, { reading, spec, stale, liveLeases, claim }));
}

export function roundForDisplay(value) {
  if (value === null) return null;
  const rounded = Math.round(value * DISPLAY_DECIMALS) / DISPLAY_DECIMALS;
  return rounded === 0 ? 0 : rounded;
}

export function describeWindow(window) {
  return {
    id: window.id,
    used_percent: roundForDisplay(window.usedPercent),
    projected_percent: roundForDisplay(window.projectedPercent),
    elapsed_percent: roundForDisplay(window.elapsedPercent),
    gap: roundForDisplay(window.gap),
    pace: window.pace,
    level: window.level,
    ...(window.paceAhead ? { source: "pace", pace_ahead: true } : {}),
    level_until: window.levelResetsAtMs === null ? null : toIso(window.levelResetsAtMs),
    resets_at: window.resetsAtMs === null ? null : toIso(window.resetsAtMs),
    stale: window.stale,
  };
}
