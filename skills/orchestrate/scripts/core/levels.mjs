// Level resolution per alias or pool: the strictest of the ceiling (the session's own override, else the preset Level), global overrides, trip and measured usage.
// Also owns the stored inputs that feed it: overrides, trips and approvals.

import { readEstimates } from "./estimates.mjs";
import { bindsModel } from "./discovery.mjs";
import { listLeases } from "./leases.mjs";
import {
  HOUR_MS,
  MINUTE_MS,
  isValidDate,
  readStateFile,
  registryOf,
  settingsOf,
  removeStateFile,
  stateFilePath,
  toIso,
  warn,
  writeStateFile,
} from "./state.mjs";
import { activeSessionOverrides, readSessionApproval } from "./sessions.mjs";
import { measureUsage, readUsageSources, roundForDisplay } from "./usage.mjs";

export const LEVELS = ["ok", "save", "reserve", "off"];
export const SESSION_LEVELS = [...LEVELS, "force"];
export const ROLE_WEIGHTS = {
  light: ["RECON", "RUNNER"],
  core: ["UNIT", "FEATURE", "REVIEW"],
  heavy: ["ARCH", "JUDGE", "ADVISE", "ESCALATE"],
};
export const TRIP_KINDS = ["quota", "rate_limit"];
const OVERRIDE_LEVELS = LEVELS.slice(1);
const RATE_LIMIT_BASE_MINUTES = 15;
const RATE_LIMIT_MAX_MINUTES = 60;
const RATE_LIMIT_MEMORY_MS = 2 * HOUR_MS;
const QUOTA_FALLBACK_MINUTES = 60;
const APPROVAL_FALLBACK_MS = 24 * HOUR_MS;

export const rank = (level) => LEVELS.indexOf(level);

export function allowsRole(level, role, approved = false) {
  if (level === "ok") return true;
  if (level === "save") return !ROLE_WEIGHTS.light.includes(role);
  if (level === "reserve") return approved && ROLE_WEIGHTS.heavy.includes(role);
  return false;
}

// The least permissive level that still serves `role` without an approval.
export function strictestLevelAllowing(role) {
  return [...LEVELS].reverse().find((level) => allowsRole(level, role));
}

export function isKnownRole(role) {
  return Object.values(ROLE_WEIGHTS).some((roles) => roles.includes(role));
}

export function modelKey(pool, model) {
  return `${pool}:${model.toLowerCase()}`;
}

const MODEL_TOKEN_SEPARATORS = /[-/._:]/;
const CONSTRAINT_SEPARATOR = "@";

function isFamilyAlias(model) {
  return !/[/\d]/.test(model);
}

// An unresolved Model cell may carry a constraint (`opus@>=5.5`); only its family takes part in the comparison.
function withoutConstraint(model) {
  return model.toLowerCase().split(CONSTRAINT_SEPARATOR)[0];
}

export function isSameModel(first, second) {
  const left = withoutConstraint(first);
  const right = withoutConstraint(second);
  if (left === right) return true;
  if (isFamilyAlias(left)) return right.split(MODEL_TOKEN_SEPARATORS).includes(left);
  if (isFamilyAlias(right)) return left.split(MODEL_TOKEN_SEPARATORS).includes(right);
  return false;
}

// ---- usage loading ----

export async function loadUsage(context, poolIds = null) {
  const registry = registryOf(context);
  const wanted = (pool) => poolIds === null || poolIds.includes(pool);
  const usages = [
    ...registry.pools.filter(({ pool }) => wanted(pool)).map(({ usage }) => usage),
    ...registry.modelWindows.filter(({ pool }) => wanted(pool)).map(({ usage }) => usage),
  ];
  await readUsageSources(context, usages);
}

export function poolRow(context, pool) {
  return registryOf(context).pools.find((row) => row.pool === pool);
}

export function poolWindows(context, pool, options = {}) {
  const liveLeases = options.liveLeases ?? listLeases(context, pool);
  return measureUsage(context, poolRow(context, pool)?.usage ?? null, { liveLeases, claim: options.claim ?? null });
}

// options.spec is the Model cell the alias was written with, when discovery resolved it to `model`.
export function modelWindows(context, pool, model, options = {}) {
  const liveLeases = options.liveLeases ?? listLeases(context, pool);
  return registryOf(context).modelWindows
    .filter((row) => row.pool === pool && bindsModel(row.model, model, options.spec ?? null))
    .flatMap((row) => measureUsage(context, row.usage, { liveLeases, claim: options.claim ?? null }));
}

// Pool windows, plus the MODEL WINDOWS bound to `model` when given.
export function targetWindows(context, pool, model = null, { claim = null, spec = null } = {}) {
  const liveLeases = listLeases(context, pool);
  const options = { liveLeases, claim, spec };
  return model ? [...poolWindows(context, pool, options), ...modelWindows(context, pool, model, options)] : poolWindows(context, pool, options);
}

function isBinding(candidate, current) {
  if (rank(candidate.level) !== rank(current.level)) return rank(candidate.level) > rank(current.level);
  return (candidate.levelCloseMs ?? candidate.resetsAtMs ?? -Infinity) > (current.levelCloseMs ?? current.resetsAtMs ?? -Infinity);
}

function strictestWindow(windows) {
  return windows.length === 0 ? null : windows.reduce((best, window) => (isBinding(window, best) ? window : best));
}

export function latestReset(windows, minimumLevel) {
  const resets = windows.filter((window) => rank(window.level) >= rank(minimumLevel) && window.resetsAtMs !== null).map((window) => window.resetsAtMs);
  return resets.length > 0 ? Math.max(...resets) : null;
}

export function latestLevelUntil(windows, minimumLevel) {
  const times = windows.filter((window) => rank(window.level) >= rank(minimumLevel) && window.levelCloseMs !== null).map((window) => window.levelCloseMs);
  return times.length > 0 ? Math.max(...times) : null;
}

// ---- stored overrides, trips, approvals ----

function normalizeOverride(context, entry, location, scope, key) {
  const hasExpiry = entry.expires_at !== undefined && entry.expires_at !== null;
  const levels = scope === "session" ? SESSION_LEVELS : [...OVERRIDE_LEVELS, "force"];
  if (!levels.includes(entry.level) || !isValidDate(entry.set_at) || (hasExpiry && !isValidDate(entry.expires_at))) {
    warn(context, `ignored malformed ${scope} override for ${key} in ${location}`);
    return null;
  }
  const expiresMs = hasExpiry ? Date.parse(entry.expires_at) : null;
  if (expiresMs !== null && expiresMs <= context.now) return null;
  return { key, scope, level: entry.level, setAt: entry.set_at, expiresMs, duration: entry.duration ?? null, reason: entry.reason ?? "" };
}

export function readGlobalOverride(context, key) {
  const path = stateFilePath(context, "overrides", key);
  const entry = readStateFile(context, path);
  return entry ? normalizeOverride(context, entry, path, "global", key) : null;
}

export function sessionOverridesFor(context, session, keys) {
  return activeSessionOverrides(context, session)
    .filter(({ key }) => keys.some((candidate) => candidate.toLowerCase() === key.toLowerCase()))
    .map(({ key, level, setAt, expiresMs, duration, reason }) => normalizeOverride(context, {
      level,
      set_at: setAt,
      expires_at: expiresMs === null ? null : toIso(expiresMs),
      duration,
      reason,
    }, `session ${session.id}`, "session", key))
    .filter(Boolean);
}

export function writeGlobalOverride(context, key, entry) {
  writeStateFile(stateFilePath(context, "overrides", key), { target: key, ...entry });
}

export function removeGlobalOverride(context, key) {
  return removeStateFile(stateFilePath(context, "overrides", key));
}

function readRawTrip(context, pool) {
  const path = stateFilePath(context, "trips", pool);
  const trip = readStateFile(context, path);
  if (!trip) return null;
  if (!isValidDate(trip.until) || !isValidDate(trip.at) || !TRIP_KINDS.includes(trip.kind)) {
    warn(context, `ignored malformed ${path}`);
    return null;
  }
  const validStrikes = Number.isInteger(trip.strikes) && trip.strikes >= 0;
  if (!validStrikes) warn(context, `invalid strikes in ${path}; using 0`);
  return { ...trip, strikes: validStrikes ? trip.strikes : 0, atMs: Date.parse(trip.at), untilMs: Date.parse(trip.until) };
}

export function readTrip(context, pool) {
  const trip = readRawTrip(context, pool);
  return trip && trip.untilMs > context.now ? trip : null;
}

export function readApproval(context, pool) {
  const path = stateFilePath(context, "approvals", pool);
  const approval = readStateFile(context, path);
  if (!approval) return null;
  if (!isValidDate(approval.until) || !isValidDate(approval.at)) {
    warn(context, `ignored malformed ${path}`);
    return null;
  }
  const untilMs = Date.parse(approval.until);
  return untilMs > context.now ? { ...approval, untilMs } : null;
}

// The session's own approval first, then the machine-wide one.
export function readEffectiveApproval(context, pool, session) {
  return readSessionApproval(context, session, pool) ?? readApproval(context, pool);
}

// ---- resolution ----

function tripInput(context, keys) {
  return keys.flatMap((key) => {
    const trip = readTrip(context, key);
    return trip ? [{ level: "off", source: "trip", resetsAtMs: trip.untilMs, reason: `${trip.kind} limit hit on ${key} until ${trip.until}`, tripTarget: key }] : [];
  });
}

function measuredReason(binding) {
  const projected = roundForDisplay(binding.projectedPercent);
  if (binding.paceAhead) {
    const gap = binding.gap === null ? "no clock" : `${roundForDisplay(binding.gap)} points`;
    return `pace ahead: projected ${projected}% of ${binding.id}, gap ${gap}`;
  }
  const used = roundForDisplay(binding.usedPercent);
  const projectedNote = binding.level !== "off" && projected !== used ? `, projected ${projected}%` : "";
  const paceNote = binding.level === "off" && Number.isFinite(binding.gap) && binding.gap > 0 ? `, ${roundForDisplay(binding.gap)} points ahead of pace` : "";
  return `${used}% of ${binding.id} used${projectedNote}${paceNote}`;
}

function measuredInput(windows) {
  const hardOff = windows.filter((window) => window.level === "off" && !window.paceAhead);
  const binding = strictestWindow(hardOff.length > 0 ? hardOff : windows);
  if (!binding) return [];
  return [{
    level: binding.level,
    source: binding.paceAhead ? "pace" : binding.stale ? "stale" : "measured",
    resetsAtMs: binding.levelResetsAtMs,
    reason: measuredReason(binding),
    ...(binding.paceAhead ? { paceAhead: true } : {}),
  }];
}

function overrideInput(override) {
  const until = override.expiresMs === null ? "" : ` until ${toIso(override.expiresMs)}`;
  const label = override.scope === "session" ? "session override" : "override";
  return {
    level: override.level,
    source: override.scope === "session" ? "session" : "override",
    resetsAtMs: override.expiresMs,
    reason: `${label} ${override.level} on ${override.key}${until}`,
    target: override.key,
    scope: override.scope,
  };
}

// A session override replaces the preset Level as the ceiling; the model key's wins over the pool's.
function sessionCeiling(context, session, keys) {
  if (!session) return null;
  const active = sessionOverridesFor(context, session, keys);
  const mostSpecificFirst = [...keys].reverse().map((key) => active.find((override) => override.key === key.toLowerCase()));
  return mostSpecificFirst.find(Boolean) ?? null;
}

function ceilingInput(ceiling) {
  return ceiling ? [{ level: ceiling, source: "preset", resetsAtMs: null, reason: `preset level ${ceiling}` }] : [];
}

function forcedInput(override) {
  const scope = override.scope === "session" ? "in this session" : "globally";
  return {
    ...overrideInput({ ...override, level: "ok" }),
    reason: `forced ${scope}; pace ahead ignored`,
    forced: true,
  };
}

// target: { pool, model?, spec?, ceiling?, session?, claim?, ignorePace? }. Inputs are in tie-break order: trip, measured, session, override, preset.
export function resolveLevel(context, target) {
  const { pool, model = null, spec = null, ceiling = null, session = null, claim = null, ignorePace = false } = target;
  readEstimates(context);
  const keys = [...new Set([pool, ...(model ? [modelKey(pool, model)] : []), ...(spec ? [modelKey(pool, withoutConstraint(spec))] : [])])];
  const windows = targetWindows(context, pool, model, { claim, spec });
  const replacement = sessionCeiling(context, session, keys);
  const sessionForced = replacement?.level === "force";
  const globalOverrides = keys.map((key) => readGlobalOverride(context, key)).filter(Boolean);
  const globalForced = globalOverrides.some((override) => override.level === "force");
  const strictest = strictestWindow(windows);
  // Force lifts pace only. Hard-off windows remain in the measured inputs.
  const forceApplies = (sessionForced || globalForced || ignorePace) && strictest?.paceAhead === true;
  const measuredWindows = forceApplies ? windows.filter((window) => window.usedPercent >= settingsOf(context).off_percent) : windows;
  const sessionInputs = replacement
    ? [sessionForced && forceApplies ? forcedInput(replacement) : overrideInput(sessionForced ? { ...replacement, level: "ok" } : replacement)]
    : [];
  const globalInputs = globalOverrides.flatMap((override) => {
    if (override.level !== "force") return [overrideInput(override)];
    return forceApplies ? [forcedInput(override)] : [];
  });
  const inputs = [...tripInput(context, keys), ...measuredInput(measuredWindows), ...sessionInputs, ...globalInputs, ...(replacement ? [] : ceilingInput(ceiling))];
  const claimForced = ignorePace && forceApplies;
  if (inputs.length === 0) {
    return {
      level: "ok",
      source: "none",
      reason: claimForced ? "forced for this claim; pace ahead ignored" : "no limit applies",
      resets_at: null,
      binding: [],
      windows,
      ...(strictest ? { projected_percent: roundForDisplay(strictest.projectedPercent) } : {}),
      ...(claimForced ? { forced: true } : {}),
    };
  }
  const chosen = inputs.reduce((best, input) => {
    if (rank(input.level) > rank(best.level)) return input;
    if (rank(input.level) === rank(best.level) && best.source === "pace" && input.source !== "pace") return input;
    return best;
  });
  const forced = Boolean(chosen.forced) || claimForced;
  const showProjected = strictest !== null && (["measured", "stale", "pace"].includes(chosen.source) || forced);
  return {
    level: chosen.level,
    source: chosen.source,
    reason: chosen.reason,
    resets_at: chosen.resetsAtMs ? toIso(chosen.resetsAtMs) : null,
    binding: inputs.filter((input) => input.level === chosen.level),
    windows,
    ...(showProjected ? { projected_percent: roundForDisplay(strictest.projectedPercent) } : {}),
    ...(chosen.paceAhead ? { pace_ahead: true } : {}),
    ...(forced ? { forced: true } : {}),
  };
}

// Whether `role` may run at the resolved level, and the reason a refusal gives.
export function judgeRole(context, decision, { pool, role, session }) {
  const approved = decision.level === "reserve" && Boolean(readEffectiveApproval(context, pool, session));
  const allowed = allowsRole(decision.level, role, approved);
  const needsApproval = decision.level === "reserve" && !approved && allowsRole("reserve", role, true);
  const blockedReason = `pool ${pool} is ${decision.level} (${decision.source}): ${decision.reason}`;
  const reason = allowed ? decision.reason : needsApproval ? `needs approval: ${blockedReason}` : blockedReason;
  return { allowed, approved, needsApproval, reason };
}

export function isFallbackEligible(decision, approved) {
  return decision.level !== "off" && (decision.level !== "reserve" || approved);
}

// ---- trips and approvals ----

function rateLimitMinutes(strikes) {
  return Math.min(RATE_LIMIT_BASE_MINUTES * 2 ** (strikes - 1), RATE_LIMIT_MAX_MINUTES);
}

function nextStrikes(previous, now) {
  if (previous?.kind !== "rate_limit" || now - previous.atMs > RATE_LIMIT_MEMORY_MS) return 1;
  return (previous.strikes ?? 0) + 1;
}

export function quotaTripKey(context, row, model, spec = null) {
  const models = model ? [model] : registryOf(context).modelWindows.filter((entry) => entry.pool === row.pool).map((entry) => entry.model);
  const offPercent = settingsOf(context).off_percent;
  const pool = poolWindows(context, row.pool).filter((window) => window.usedPercent >= offPercent);
  const byModel = models.map((name) => ({
    model: name,
    windows: modelWindows(context, row.pool, name, { spec }).filter((window) => window.usedPercent >= offPercent),
  }));
  const candidates = [
    ...pool.map((window) => ({ key: row.pool, window })),
    ...byModel.flatMap(({ model: name, windows }) => windows.map((window) => ({ key: modelKey(row.pool, name), window }))),
  ];
  return candidates.reduce((best, candidate) => !best || isBinding(candidate.window, best.window) ? candidate : best, null)?.key ?? row.pool;
}

// A rate limit on a pool already at the off threshold is a quota. Pool targets never look at model
// windows: they set the default until only for a model-key target.
function tripTerms(context, row, { kind, untilMs, model, spec = null }, previous) {
  const windows = kind === "rate_limit" || !model ? poolWindows(context, row.pool) : targetWindows(context, row.pool, model, { spec });
  const exhausted = windows.filter((window) => window.usedPercent >= settingsOf(context).off_percent);
  const asQuota = kind === "quota" || exhausted.length > 0;
  const strikes = kind === "rate_limit" ? nextStrikes(previous, context.now) : 0;
  const defaultUntil = asQuota
    ? latestReset(exhausted, "off") ?? context.now + QUOTA_FALLBACK_MINUTES * MINUTE_MS
    : context.now + rateLimitMinutes(strikes) * MINUTE_MS;
  return { kind: asQuota ? "quota" : "rate_limit", strikes, untilMs: untilMs ?? defaultUntil };
}

export function writeTrip(context, row, request) {
  const key = request.key ?? row.pool;
  const previous = readRawTrip(context, key);
  const explicitUntil = request.untilMs !== undefined && request.untilMs !== null;
  if (explicitUntil && request.untilMs <= context.now) throw new Error("--until must be in the future; use untrip to clear a trip");
  const terms = tripTerms(context, row, request, previous);
  const active = previous && previous.untilMs > context.now ? previous : null;
  const untilMs = explicitUntil ? terms.untilMs : Math.max(terms.untilMs, active?.untilMs ?? 0);
  const entry = {
    level: "off",
    at: toIso(context.now),
    until: toIso(untilMs),
    kind: active?.kind === "quota" ? "quota" : terms.kind,
    strikes: terms.strikes === 0 ? active?.strikes ?? 0 : terms.strikes,
    reason: request.reason ?? "",
  };
  writeStateFile(stateFilePath(context, "trips", key), entry);
  return { key, ...entry };
}

export function removeTrip(context, pool) {
  return removeStateFile(stateFilePath(context, "trips", pool));
}

// windows: those of the pool and its aliases' models, so the approval lasts until the reserve level lifts.
export function newApproval(context, untilMs, windows) {
  const reserved = windows.filter((window) => rank(window.level) >= rank("reserve"));
  const until = untilMs ?? latestLevelUntil(reserved, "reserve") ?? context.now + APPROVAL_FALLBACK_MS;
  return { at: toIso(context.now), until: toIso(until) };
}

export function writeApproval(context, pool, approval) {
  writeStateFile(stateFilePath(context, "approvals", pool), approval);
}

export function removeApproval(context, pool) {
  return removeStateFile(stateFilePath(context, "approvals", pool));
}
