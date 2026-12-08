// Budget commands. Each takes a context and an input object and returns { result, notDispatchable? }.
// Not dispatchable (wait, blocked, paused, not allowed) maps to exit 3; an Ask maps to exit 2.

import { AskUser, listPresets, loadBasePreset, loadPreset, machineSettingsOf, nonDefaultSettings, parseArguments, presetHash, resolvePresetName, resolvedSnapshot } from "../resolve.mjs";
import { BUSY, claimLease, listLeases, readLease, releaseLease } from "./leases.mjs";
import { cleanupState } from "./cleanup.mjs";
import { discoverCatalogue } from "./discovery.mjs";
import { detectHarness, loadAdapters } from "./harness.mjs";
import { boundWindowIdsFor, estimateOf, maxClaimEstimate, poolCostsSummary } from "./estimates.mjs";
import { appendHistory } from "./history.mjs";
import { classifyHeartbeat, describeHeartbeat, readHeartbeat } from "./heartbeat.mjs";
import {
  LEVELS,
  SESSION_LEVELS,
  ROLE_WEIGHTS,
  TRIP_KINDS,
  isFallbackEligible,
  isKnownRole,
  isSameModel,
  judgeRole,
  latestReset,
  loadUsage,
  modelKey,
  modelWindows,
  poolRow,
  poolWindows,
  quotaTripKey,
  rank,
  readApproval,
  readGlobalOverride,
  readTrip,
  removeGlobalOverride,
  removeTrip,
  resolveLevel,
  newApproval,
  sessionOverridesFor,
  strictestLevelAllowing,
  writeApproval,
  writeGlobalOverride,
  writeTrip,
} from "./levels.mjs";
import { ledgerSummary, readSessionUsage, sessionForRelease, terminalLeaseOutcome } from "./report.mjs";
import { DEFAULT_MODE, MODES, SESSION_PACE_ACTIONS, activeSessionApprovals, createSession, deleteSession, listSessions, readSessionApproval, requireSession, updateSession, writeSessionApproval } from "./sessions.mjs";
import {
  Ask,
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  createContext,
  isValidDate,
  listStateKeys,
  SKILL_DIR,
  parseTime,
  registryOf,
  settingsOf,
  toIso,
  warn,
} from "./state.mjs";
import { describeWindow, measureUsage } from "./usage.mjs";

const OVERRIDE_LEVELS = LEVELS.slice(1);
const RELEASE_OUTCOMES = ["done", "failed", "cancelled", "rate_limit", "quota"];
const DURATION_UNIT_MS = { m: MINUTE_MS, h: HOUR_MS, d: DAY_MS };
const DURATION_PATTERN = /^(\d+)([mhd])$/i;
const GRAMMAR = [
  "!budget <target> <ok|save|reserve|off|force> [here] [for <n><m|h|d> | until reset | until cleared] (ok needs here; global force needs a duration)",
  "!budget <target> clear [here]",
  "!budget <target> untrip",
  "!mode <fast|balanced|cheap>",
  "!preset <name>",
  "!pace <ask|fallback|wait|force|default>",
  "!resume [keep-original|start-new]",
  "!status [all]",
];
const DURATION_FORMS = "--for <n>m|h|d, --until reset, or --until cleared";
const USER_DURATION_FORMS = "for 2h, until reset, or until cleared";
const BASE_WARNING = "base preset: budget enforcement, leases and route independence are unavailable; dispatch host-native and check model independence manually";
const KEEP_ORIGINAL = "keep-original";
const START_NEW = "start-new";
const RESUME_CHOICES = [KEEP_ORIGINAL, START_NEW];
const KEEP_ORIGINAL_HASH = "keep-original";
const UNDISCOVERED_MODEL_REASON = "model not discovered";

const done = (result) => ({ result });

// ---- shared lookups ----

function findAlias(preset, name) {
  const row = preset.models.find((model) => model.alias.toLowerCase() === String(name).toLowerCase());
  if (!row) throw new Error(`unknown alias ${name}`);
  return row;
}

function ceilingOf(preset, pool) {
  return preset.pools.find((row) => row.pool === pool)?.level ?? null;
}

function loadPresetWithWarnings(context, name) {
  const preset = loadPreset(name);
  for (const warning of preset.warnings ?? []) warn(context, warning);
  return preset;
}

function loadCurrentSessionPreset(context, session) {
  if (session.preset === "base") {
    warn(context, BASE_WARNING);
    return loadBasePreset();
  }
  if (!listPresets().includes(session.preset)) {
    if (session.snapshot) throw resumeAsk(session, false);
    throw new Error(`unknown preset ${session.preset}`);
  }
  return loadPresetWithWarnings(context, session.preset);
}

function presetFromSnapshot(context, snapshot, warnings = []) {
  if (snapshot.preset === "base") warn(context, BASE_WARNING);
  return {
    name: snapshot.preset,
    description: "",
    pools: snapshot.pools ?? [],
    models: snapshot.models ?? [],
    settings: snapshot.settings,
    pace_ahead_source: snapshot.pace_ahead_source ?? "default",
    warnings,
    routes: snapshot.routes ?? {},
  };
}

function resumeAsk(session, legacy) {
  const reason = legacy ? "has no resolved snapshot" : `preset or registry changed (stored ${session.preset_hash})`;
  return new Ask(
    `Session ${session.id} ${reason}. Answer "!resume ${KEEP_ORIGINAL}" to use the stored routes/settings, or "!resume ${START_NEW}" to resolve the current bytes.`,
    RESUME_CHOICES,
  );
}

function loadSessionPreset(context, session) {
  if (session.preset_hash === KEEP_ORIGINAL_HASH && session.snapshot) return presetFromSnapshot(context, session.snapshot);
  const current = loadCurrentSessionPreset(context, session);
  if (!session.preset_hash || !session.snapshot) throw resumeAsk(session, true);
  if (session.preset_hash !== presetHash(current)) throw resumeAsk(session, false);
  return presetFromSnapshot(context, session.snapshot, current.warnings ?? []);
}

async function openSession(context, sessionId) {
  const session = requireSession(context, sessionId);
  const preset = loadSessionPreset(context, session);
  await loadUsage(context, preset.pools.map(({ pool }) => pool));
  return { session, preset };
}

async function openPreset(context, presetName) {
  if (!listPresets().includes(presetName)) throw new Error(`unknown preset ${presetName}`);
  const preset = loadPresetWithWarnings(context, presetName);
  await loadUsage(context, preset.pools.map(({ pool }) => pool));
  return { session: null, preset };
}

function decideAlias(context, { session, preset }, row, { ignorePace = false } = {}) {
  if (row.unavailable) return unavailableDecision();
  const claim = { pool: row.pool, model: row.model, model_spec: row.model_spec, options: row.options ?? "" };
  return resolveLevel(context, { pool: row.pool, model: row.model, spec: row.model_spec, ceiling: ceilingOf(preset, row.pool), session, claim, ignorePace });
}

// A model the provider no longer offers is off, so a route falls through to its next alias like a tripped pool.
function unavailableDecision() {
  return { level: "off", source: "discovery", reason: UNDISCOVERED_MODEL_REASON, resets_at: null, binding: [], windows: [] };
}

function decidePool(context, { session, preset }, pool) {
  return resolveLevel(context, { pool, ceiling: ceilingOf(preset, pool), session });
}

function describePoolDecision(context, state, pool) {
  const { level, source, reason, resets_at, projected_percent, pace_ahead } = decidePool(context, state, pool);
  return { pool, level, source, reason, resets_at, ...(projected_percent !== undefined ? { projected_percent } : {}), ...(pace_ahead ? { pace_ahead: true } : {}), cap: poolRow(context, pool).cap };
}

function parseDuration(text) {
  const match = DURATION_PATTERN.exec(text ?? "");
  if (!match) throw new Error(`--for must look like 30m, 2h or 1d, got ${text}`);
  return Number(match[1]) * DURATION_UNIT_MS[match[2].toLowerCase()];
}

function futureTime(context, ms, flag) {
  if (!Number.isFinite(new Date(ms).getTime())) throw new Error(`${flag} is out of range`);
  if (ms <= context.now) throw new Error(`${flag} must be in the future`);
  return ms;
}

function normalizeRole(role) {
  const text = String(role ?? "");
  const bracketed = /^\[([a-z]+)\]$/i.exec(text);
  return (bracketed ? bracketed[1] : text).toUpperCase();
}

function roleWeight(role) {
  return Object.keys(ROLE_WEIGHTS).find((weight) => ROLE_WEIGHTS[weight].includes(role));
}

function leaseTtlMinutes(preset, input) {
  return input.ttl ?? preset.settings[`ttl_${roleWeight(input.role)}_min`];
}

// ---- sessions ----

function describeModelResolution({ spec, model, source, kind, note, unavailable }) {
  const detail = [source, note].filter(Boolean).join("; ");
  if (unavailable) return `${spec} -> unavailable: ${unavailable} (${detail})`;
  if (spec !== model) return `${spec} -> ${model} (${detail})`;
  return `${model} (${kind === "pin" ? "pinned, " : ""}${detail})`;
}

// Rows whose cell already is the resolved id and carry no note add nothing to the header.
function modelsLine(resolutions) {
  const listed = resolutions.filter(({ spec, model, note, unavailable }) => spec !== model || note || unavailable);
  return listed.length > 0 ? `models: ${listed.map(describeModelResolution).join(", ")}` : null;
}

async function describeSession(context, session, preset, sources) {
  const state = { session, preset };
  await loadUsage(context, preset.pools.map(({ pool }) => pool));
  const firstLine = `orchestrate: preset ${preset.name} (${sources.preset}), mode ${session.mode} (${sources.mode}), session ${session.id}`;
  const models = modelsLine(session.snapshot?.discovery?.resolutions ?? []);
  const header = models ? `${firstLine}\n${models}` : firstLine;
  return {
    session: session.id,
    header,
    args: sources.args,
    preset: preset.name,
    preset_source: sources.preset,
    mode: session.mode,
    mode_source: sources.mode,
    aliases: preset.models.map((row) => {
      const decision = decideAlias(context, state, row);
      return {
        alias: row.alias,
        pool: row.pool,
        provider: row.provider,
        model: row.model,
        options: row.options,
        level: decision.level,
        ...(row.resolution ? { spec: row.model_spec, resolution: row.resolution } : {}),
        ...(row.unavailable ? { reason: decision.reason } : {}),
      };
    }),
    routes: preset.routes,
    settings: preset.settings,
    pools: preset.pools.map(({ pool }) => describePoolDecision(context, state, pool)),
    warnings: context.warnings,
  };
}

function relayAsk(error) {
  if (!(error instanceof AskUser)) throw error;
  return new Ask(error.message, listPresets());
}

function resolveStartArguments(input) {
  const flags = [["--provider", input.provider], ["--model", input.model]].filter(([, value]) => value).flat();
  try {
    const parsed = parseArguments([...(input.words ?? []), ...flags]);
    return { parsed, named: resolvePresetName(parsed) };
  } catch (error) {
    throw relayAsk(error);
  }
}

// The preset is loaded unresolved only to learn its providers; the snapshot stores the resolved ids.
async function snapshotWithDiscovery(context, name, source) {
  const unresolved = name === "base" ? loadBasePreset() : loadPreset(name);
  const catalogue = await discoverCatalogue(context, unresolved.models.map(({ provider }) => provider));
  const snapshot = resolvedSnapshot(name, source, catalogue);
  for (const warning of snapshot.discovery?.warnings ?? []) warn(context, warning);
  return snapshot;
}

export async function sessionStart(context, input) {
  cleanupState(context);
  const { parsed, named } = resolveStartArguments(input);
  if (named.name !== "base" && !listPresets().includes(named.name)) {
    throw new Ask(`detect.json maps to "${named.name}", but presets/${named.name}.md does not exist. Pick a preset.`, listPresets());
  }
  const sessionStub = { preset: named.name };
  const current = loadCurrentSessionPreset(context, sessionStub);
  const snapshot = await snapshotWithDiscovery(context, named.name, named.source);
  const preset = presetFromSnapshot(context, snapshot, current.warnings);
  const harness = detectHarness({ env: process.env, adapters: loadAdapters(SKILL_DIR) }).surface;
  const thread = harness.session.keyEnv ? process.env[harness.session.keyEnv] || null : null;
  const identity = { id: harness.id, ...(thread ? { key: thread } : {}), host_thread: thread };
  const session = createSession(context, { preset: preset.name, mode: parsed.mode ?? DEFAULT_MODE, snapshot, harness: identity });
  const sources = { preset: named.source, mode: parsed.mode ? "argument" : "default", args: parsed.argsCount };
  return done(await describeSession(context, session, preset, sources));
}

export async function sessionSet(context, input) {
  const { mode, preset: presetName } = input;
  if (!mode && !presetName) throw new Error("session set needs --mode or --preset");
  if (mode && !MODES.includes(mode)) throw new Error(`--mode must be one of ${MODES.join(", ")}`);
  if (presetName && !listPresets().includes(presetName)) throw new Error(`unknown preset ${presetName}`);
  const snapshot = presetName ? await snapshotWithDiscovery(context, presetName, "argument") : null;
  const preset = snapshot ? presetFromSnapshot(context, snapshot) : null;
  const session = updateSession(context, input.sessionId, (entry) => {
    if (mode) entry.mode = mode;
    if (snapshot) {
      entry.preset = snapshot.preset;
      entry.snapshot = snapshot;
      entry.preset_hash = snapshot.hash;
      entry.paused = null;
    }
  });
  const header = `orchestrate: preset ${session.preset} (${presetName ? "argument" : "session"}), mode ${session.mode} (${mode ? "argument" : "session"}), session ${session.id}`;
  return done({
    session: session.id,
    header,
    preset: session.preset,
    mode: session.mode,
    ...(preset ? { settings: preset.settings } : {}),
    ...(context.warnings.length > 0 ? { warnings: context.warnings } : {}),
  });
}

// Choosing an option that changes what the blocked role would get lifts the session's pause; nothing else does.
function liftPause(context, sessionId) {
  if (!sessionId) return false;
  const wasPaused = Boolean(requireSession(context, sessionId).paused);
  if (wasPaused) {
    updateSession(context, sessionId, (entry) => {
      entry.paused = null;
    });
  }
  return wasPaused;
}

export async function sessionResume(context, input) {
  let session = requireSession(context, input.sessionId);
  if (input.decision !== undefined && !RESUME_CHOICES.includes(input.decision)) {
    throw new Error(`resume decision must be one of ${RESUME_CHOICES.join(", ")}`);
  }
  if (!input.decision) loadSessionPreset(context, session);
  if (input.decision) {
    const source = session.snapshot?.source ?? "argument";
    let snapshot;
    try {
      // keep-original reads only the hash; its stored ids stay, so nothing is rediscovered.
      snapshot = input.decision === KEEP_ORIGINAL
        ? resolvedSnapshot(session.preset, source)
        : await snapshotWithDiscovery(context, session.preset, source);
    } catch (error) {
      if (input.decision !== KEEP_ORIGINAL || !session.snapshot) throw error;
    }
    session = updateSession(context, session.id, (entry) => {
      if (input.decision === KEEP_ORIGINAL && entry.snapshot) {
        entry.preset_hash = snapshot?.hash ?? KEEP_ORIGINAL_HASH;
      } else {
        entry.snapshot = snapshot;
        entry.preset_hash = snapshot.hash;
      }
    });
  }
  return done({
    session: session.id,
    resumed: liftPause(context, session.id),
    ...(context.warnings.length > 0 ? { warnings: context.warnings } : {}),
  });
}

export function sessionPace(context, input) {
  requireSession(context, input.sessionId);
  const session = updateSession(context, input.sessionId, (entry) => {
    if (input.action === "default") delete entry.pace_ahead;
    else entry.pace_ahead = input.action;
    if (entry.paused?.pace) entry.paused = null;
  });
  return done({ session: session.id, pace_ahead: session.pace_ahead ?? "default" });
}

async function closeoutLeases(context, session, summary) {
  const released = [];
  const held = [];
  const leases = registryOf(context).pools.flatMap(({ pool }) => listLeases(context, pool))
    .filter((lease) => lease.session === session.id);
  for (const lease of leases) {
    const outcome = terminalLeaseOutcome(summary, lease);
    if (!outcome) {
      held.push(lease.lease_id);
      warn(context, `session ${session.id} still holds lease ${lease.lease_id}${lease.task ? ` for non-terminal or unknown task ${lease.task}` : " without a task"}`);
      continue;
    }
    try {
      const outcomeResult = await release(context, { leaseId: lease.lease_id, outcome });
      if (outcomeResult.result.released) released.push(lease.lease_id);
      else held.push(lease.lease_id);
    } catch (error) {
      held.push(lease.lease_id);
      warn(context, `could not release lease ${lease.lease_id} at session end: ${error.message}`);
      continue;
    }
    if (held.includes(lease.lease_id)) warn(context, `session ${session.id} still holds lease ${lease.lease_id}`);
  }
  return { released, held };
}

export async function sessionEnd(context, input) {
  const session = requireSession(context, input.sessionId);
  const summary = ledgerSummary(context, session);
  for (const id of summary.pending) warn(context, `session ${session.id} ended with pending task ${id}`);
  for (const id of summary.running) warn(context, `session ${session.id} ended with running or blocked task ${id}`);
  const leases = await closeoutLeases(context, session, summary);
  const invariant = { pending: summary.pending, running: summary.running, ...leases };
  const ended = deleteSession(context, session.id);
  appendHistory(context, "runs", {
    event: "run",
    session: session.id,
    preset: session.preset,
    mode: session.mode,
    harness: session.harness?.id ?? null,
    surface: session.harness?.surface ?? null,
    host_thread: session.harness?.host_thread ?? session.harness?.key ?? null,
    started_at: session.created_at,
    ended_at: toIso(context.now),
    ledgers: session.ledgers ?? [],
    tasks: summary.tasks,
    attempts: summary.attempts,
    invariant,
  });
  const result = { session: session.id, ended };
  if (Object.values(invariant).some((ids) => ids.length > 0)) {
    result.invariant = Object.fromEntries(Object.entries(invariant).filter(([, ids]) => ids.length > 0));
  }
  if (context.warnings.length > 0) result.warnings = context.warnings;
  return done(result);
}

// ---- acquire ----

function routeCandidates(preset, role, alias) {
  if (alias) return [findAlias(preset, alias).alias];
  const route = preset.routes[role];
  if (!route) throw new Error(`preset ${preset.name} has no route for ${role}`);
  return route;
}

function isExcluded(row, notModels) {
  return notModels.some((model) => isSameModel(model, row.model));
}

function snapshotOf(windows) {
  return windows.map((window) => ({
    window: window.id,
    used: window.usedPercent,
    checked_at: window.checkedAt,
    resets_at: window.resetsAtMs === null ? null : toIso(window.resetsAtMs),
  }));
}

function claimEstimateMap(context, row) {
  const claim = { pool: row.pool, model: row.model, model_spec: row.model_spec, options: row.options ?? "" };
  return Object.fromEntries(boundWindowIdsFor(context, row.pool, row.model, row.model_spec).map((id) => [id, estimateOf(context, claim, id)]));
}

function claimFor(context, state, row, { input, decision }) {
  return claimLease(context, {
    pool: row.pool,
    cap: poolRow(context, row.pool).cap,
    session: state.session.id,
    alias: row.alias,
    model: row.model,
    model_spec: row.model_spec,
    options: row.options ?? "",
    role: input.role,
    task: input.task,
    ttlMinutes: leaseTtlMinutes(state.preset, input),
    sessionLimit: state.session.mode === "cheap" ? state.preset.settings.cheap_share : null,
    usageAtAcquire: snapshotOf(decision.windows),
  });
}

function okResult(row, decision, lease, { fallback, skipped, pace = null }) {
  const paceDetails = pace ? {
    pace: { ...pace, ...(fallback ? { substituted_by: row.alias } : {}) },
    next: paceNext(pace, "ok", row.alias, skipped),
  } : {};
  return {
    status: "ok",
    lease_id: lease.lease_id,
    alias: row.alias,
    pool: row.pool,
    provider: row.provider,
    model: row.model,
    options: row.options,
    level: decision.level,
    source: decision.source,
    ...(decision.projected_percent !== undefined ? { projected_percent: decision.projected_percent } : {}),
    expires_at: lease.expires_at,
    ...(fallback ? { fallback: true } : {}),
    ...(skipped.length > 0 ? { skipped } : {}),
    ...(decision.forced ? { forced: true } : {}),
    ...paceDetails,
  };
}

function blockerOf(row, decision, judged) {
  return {
    entry: {
      alias: row.alias,
      pool: row.pool,
      level: decision.level,
      source: decision.source,
      ...(decision.projected_percent !== undefined ? { projected_percent: decision.projected_percent } : {}),
      reason: judged.reason,
      resets_at: decision.resets_at,
    },
    binding: decision.binding,
    needsApproval: judged.needsApproval,
  };
}

function skippedBlocker(row, decision, judged) {
  return { alias: row.alias, pool: row.pool, level: decision.level, source: decision.source, reason: judged.reason };
}

function shouldGuardOverflow(context, waiting, row) {
  return waiting && maxClaimEstimate(context, row) >= settingsOf(context).pace_save_gap;
}

function paceActionFor(state, row, input) {
  if (input.pace) return { action: input.pace, action_source: "session" };
  if (state.session.pace_ahead) return { action: state.session.pace_ahead, action_source: "session" };
  const pool = state.preset.pools.find((entry) => entry.pool === row.pool);
  if (pool?.ahead && pool.ahead !== "-") return { action: pool.ahead, action_source: "pool" };
  return { action: state.preset.settings.pace_ahead, action_source: state.preset.pace_ahead_source };
}

function paceSourceLabel(source) {
  if (source === "session") return "session choice";
  if (source === "pool") return "pool default";
  if (source === "preset") return "preset default";
  if (source === "registry") return "registry default";
  return "default";
}

function paceNext(pace, status, claimedAlias = null, skipped = [], blockers = []) {
  const prefix = `relay to user: ${pace.pool} pace ahead`;
  if (status === "ok" && pace.action === "fallback") {
    return `${prefix}: fell back from ${pace.alias} to ${claimedAlias} (${paceSourceLabel(pace.action_source)})`;
  }
  if (status === "ok" && pace.action === "force") {
    if (claimedAlias !== pace.alias) {
      const reason = skipped.find(({ alias }) => alias === pace.alias)?.reason ?? "not allowed";
      return `${prefix}: ${pace.alias} refused: ${reason}; continued to ${claimedAlias}`;
    }
    return `${prefix}: forced ${pace.alias} for this claim only`;
  }
  if (status === "blocked") {
    const blocker = blockers.find(({ entry }) => entry.alias.toLowerCase() === pace.alias.toLowerCase());
    const reason = blocker?.entry.reason ?? skipped.find(({ alias }) => alias === pace.alias)?.reason ?? "not allowed";
    return `${prefix} on ${pace.alias}: refused: ${reason}; ask the user to choose an option`;
  }
  if (status === "wait") return `${prefix} on ${pace.alias}: wait until the pace level lifts`;
  if (status === "cap_wait") return `${prefix} on ${pace.alias}: waiting for a pool slot`;
  if (pace.action === "fallback") return `${prefix} on ${pace.alias}: no same-or-better-tier fallback is allowed; ask the user to choose an option`;
  return `${prefix} on ${pace.alias}; ask the user to choose an option`;
}

function isPaceOnlyRefusal(decision, judged) {
  return !judged.allowed
    && decision.source === "pace"
    && decision.pace_ahead === true
    && decision.binding.every((input) => input.source === "pace");
}

function nextPaceFallback(context, state, input, candidates, refusedRow) {
  for (const aliasName of candidates) {
    const row = findAlias(state.preset, aliasName);
    if (row.tier > refusedRow.tier || isExcluded(row, input.notModels)) continue;
    const decision = decideAlias(context, state, row);
    const judged = judgeRole(context, decision, { pool: row.pool, role: input.role, session: state.session });
    if (judged.allowed) return row.alias;
  }
  return null;
}

function paceAheadOutcome(context, state, input, walk, row, decision, pace, remaining) {
  const levelUntil = decision.resets_at;
  const hours = levelUntil ? Math.max(1, Math.ceil((Date.parse(levelUntil) - context.now) / HOUR_MS)) : 1;
  const fallback = nextPaceFallback(context, state, input, remaining, row);
  const options = [
    `!budget ${row.pool} force here for ${hours}h`,
    ...(levelUntil ? [`wait until ${levelUntil}`] : []),
    ...(fallback ? [`fallback to ${fallback}`] : []),
    `!resume (continue without ${input.role})`,
  ];
  const result = {
    status: "pace_ahead",
    role: input.role,
    alias: row.alias,
    pool: row.pool,
    level: "off",
    source: "pace",
    pace_ahead: true,
    ...(decision.projected_percent !== undefined ? { projected_percent: decision.projected_percent } : {}),
    reason: decision.reason,
    level_until: levelUntil,
    waited_s: 0,
    options,
    pace,
    next: paceNext(pace, "pace_ahead"),
  };
  const pause = {
    at: toIso(context.now),
    role: input.role,
    ...(input.alias ? { alias: input.alias } : {}),
    reason: decision.reason,
    resume_at: levelUntil,
    pace,
    options,
  };
  return { result, pause };
}

function paceWaitOutcome(context, state, walk, decision, pace) {
  const capWait = waitResult(context, state.session.id, walk).result;
  const retryTimes = [decision.resets_at, capWait.retry_at].filter(Boolean).map((time) => Date.parse(time));
  const retryAt = retryTimes.length === 0 ? null : toIso(Math.min(...retryTimes));
  const result = {
    status: "wait",
    retry_at: retryAt,
    reason: decision.reason,
    holders: capWait.holders,
    skipped: walk.skipped,
    waited_s: 0,
    pace,
    next: paceNext(pace, "wait"),
  };
  return { result, fullPools: [] };
}

function recordFullPool(walk, row, claim) {
  const fullEntry = { alias: row.alias, reason: claim.full };
  walk.skipped.push(fullEntry);
  walk.okSkipped.push(fullEntry);
  walk.fullPools.push(row.pool);
  if (claim.sessionLimited) walk.sessionLimitedPools.push(row.pool);
  walk.waiting = true;
}

function walkPaceFallback(context, state, input, candidates, walk, refusedRow, pace) {
  walk.pace = pace;
  for (const aliasName of candidates) {
    const row = findAlias(state.preset, aliasName);
    if (isExcluded(row, input.notModels)) {
      const excluded = { alias: row.alias, reason: `model ${row.model} excluded` };
      walk.skipped.push(excluded);
      walk.okSkipped.push(excluded);
      continue;
    }
    if (row.tier > refusedRow.tier) {
      const weaker = { alias: row.alias, reason: `tier ${row.tier} is weaker than ${refusedRow.alias} tier ${refusedRow.tier}` };
      walk.skipped.push(weaker);
      walk.okSkipped.push(weaker);
      continue;
    }
    const decision = decideAlias(context, state, row);
    const judged = judgeRole(context, decision, { pool: row.pool, role: input.role, session: state.session });
    if (!judged.allowed) {
      walk.blockers.push(blockerOf(row, decision, judged));
      walk.okSkipped.push(skippedBlocker(row, decision, judged));
      continue;
    }
    if (shouldGuardOverflow(context, walk.waiting, row)) return walk;
    const claim = claimFor(context, state, row, { input, decision });
    if (claim.lease) {
      return {
        ...walk,
        claimed: okResult(row, decision, claim.lease, { fallback: true, skipped: walk.okSkipped, pace }),
        lease: claim.lease,
        claimEstimate: claimEstimateMap(context, row),
      };
    }
    recordFullPool(walk, row, claim);
  }
  walk.terminal = paceAheadOutcome(context, state, input, walk, refusedRow, decideAlias(context, state, refusedRow), pace, candidates);
  return walk;
}

function walkRoute(context, state, input, candidates) {
  const walk = { skipped: [], okSkipped: [], blockers: [], fullPools: [], sessionLimitedPools: [], waiting: false, fallbackPossible: false, claimed: null, pace: null, terminal: null };
  for (let index = 0; index < candidates.length; index++) {
    const row = findAlias(state.preset, candidates[index]);
    if (isExcluded(row, input.notModels)) {
      const excluded = { alias: row.alias, reason: `model ${row.model} excluded` };
      walk.skipped.push(excluded);
      walk.okSkipped.push(excluded);
      continue;
    }
    const decision = decideAlias(context, state, row);
    const judged = judgeRole(context, decision, { pool: row.pool, role: input.role, session: state.session });
    walk.fallbackPossible ||= isFallbackEligible(decision, judged.approved);
    if (!walk.pace && isPaceOnlyRefusal(decision, judged)) {
      const remaining = candidates.slice(index + 1);
      const configured = paceActionFor(state, row, input);
      const pace = { pool: row.pool, alias: row.alias, ...configured };
      if (configured.action === "wait") {
        walk.pace = pace;
        walk.terminal = paceWaitOutcome(context, state, walk, decision, pace);
        return walk;
      }
      if (configured.action === "ask") {
        walk.pace = pace;
        walk.terminal = paceAheadOutcome(context, state, input, walk, row, decision, pace, remaining);
        return walk;
      }
      if (configured.action === "fallback") return walkPaceFallback(context, state, input, remaining, walk, row, pace);
      const forcedDecision = decideAlias(context, state, row, { ignorePace: true });
      const forcedJudged = judgeRole(context, forcedDecision, { pool: row.pool, role: input.role, session: state.session });
      walk.pace = pace;
      if (!forcedJudged.allowed) {
        walk.blockers.push({ ...blockerOf(row, forcedDecision, forcedJudged), paceAhead: true });
        walk.okSkipped.push(skippedBlocker(row, forcedDecision, forcedJudged));
        continue;
      }
      if (shouldGuardOverflow(context, walk.waiting, row)) return walk;
      const claim = claimFor(context, state, row, { input, decision: forcedDecision });
      if (claim.lease) {
        return {
          ...walk,
          claimed: okResult(row, forcedDecision, claim.lease, { fallback: false, skipped: walk.okSkipped, pace }),
          lease: claim.lease,
          claimEstimate: claimEstimateMap(context, row),
        };
      }
      recordFullPool(walk, row, claim);
      continue;
    }
    if (!judged.allowed) {
      walk.blockers.push(blockerOf(row, decision, judged));
      walk.okSkipped.push(skippedBlocker(row, decision, judged));
      continue;
    }
    if (shouldGuardOverflow(context, walk.waiting, row)) return walk;
    const claim = claimFor(context, state, row, { input, decision });
    if (claim.lease) {
      return {
        ...walk,
        claimed: okResult(row, decision, claim.lease, { fallback: false, skipped: walk.okSkipped, pace: walk.pace }),
        lease: claim.lease,
        claimEstimate: claimEstimateMap(context, row),
      };
    }
    recordFullPool(walk, row, claim);
  }
  return walk;
}

// The last route alias that is not off (and approved when reserve), not excluded, with a free slot.
function claimFallback(context, state, input, candidates, walk) {
  const fullPools = [];
  const sessionLimitedPools = [];
  const skipped = walk.skipped;
  const okSkipped = [...walk.okSkipped];
  for (const aliasName of [...candidates].reverse()) {
    const row = findAlias(state.preset, aliasName);
    if (isExcluded(row, input.notModels)) continue;
    const decision = decideAlias(context, state, row);
    const judged = judgeRole(context, decision, { pool: row.pool, role: input.role, session: state.session });
    if (!isFallbackEligible(decision, judged.approved)) continue;
    if (shouldGuardOverflow(context, fullPools.length > 0, row)) return { claimed: null, fullPools, sessionLimitedPools };
    const claim = claimFor(context, state, row, { input, decision });
    if (claim.lease) {
      return {
        claimed: okResult(row, decision, claim.lease, { fallback: true, skipped: okSkipped }),
        lease: claim.lease,
        claimEstimate: claimEstimateMap(context, row),
        fullPools,
        sessionLimitedPools,
      };
    }
    const fullEntry = { alias: row.alias, reason: claim.full };
    skipped.push(fullEntry);
    okSkipped.push(fullEntry);
    fullPools.push(row.pool);
    if (claim.sessionLimited) sessionLimitedPools.push(row.pool);
  }
  return { claimed: null, fullPools, sessionLimitedPools };
}

function waitResult(context, sessionId, walk) {
  const fullPools = [...new Set(walk.fullPools)];
  const sessionLimitedPools = new Set(walk.sessionLimitedPools);
  const holders = fullPools.flatMap((pool) => listLeases(context, pool)
    .filter((lease) => !sessionLimitedPools.has(pool) || lease.session === sessionId)
    .map((lease) => ({
      pool,
      session: lease.session,
      alias: lease.alias,
      role: lease.role,
      expires_at: lease.expires_at,
    })));
  const expiryTimes = holders.map(({ expires_at }) => Date.parse(expires_at));
  const retryAt = expiryTimes.length === 0 ? null : toIso(Math.min(...expiryTimes));
  return { result: { status: "wait", retry_at: retryAt, holders, skipped: walk.skipped, ...(walk.pace ? { pace: walk.pace, next: paceNext(walk.pace, "cap_wait") } : {}) }, fullPools };
}

function earliestReset(blockers) {
  const times = blockers.map(({ entry }) => entry.resets_at).filter(Boolean);
  return times.length === 0 ? null : times.reduce((first, time) => (Date.parse(time) < Date.parse(first) ? time : first));
}

function clearOption({ target, scope }) {
  return `!budget ${target} clear${scope === "session" ? " here" : ""}`;
}

// Only the preset ceiling binds: this session can raise it for itself.
function raiseOption(role, { entry, binding }) {
  if (!binding.every((input) => input.source === "preset")) return [];
  return [`!budget ${entry.pool} ${strictestLevelAllowing(role)} here`];
}

function blockedOptions(walk, input, resumeAt) {
  const overrides = walk.blockers.flatMap(({ binding }) => binding.filter((entry) => entry.target));
  const trips = walk.blockers.flatMap(({ binding }) => binding.filter((entry) => entry.source === "trip").map((entry) => `!budget ${entry.tripTarget} untrip`));
  const approvals = walk.blockers.filter(({ needsApproval, paceAhead }) => needsApproval && !paceAhead).map(({ entry }) => `approve ${entry.pool}`);
  const options = [
    ...(resumeAt ? [`wait until ${resumeAt}`] : []),
    ...overrides.map(clearOption),
    ...trips,
    ...walk.blockers.flatMap((blocker) => raiseOption(input.role, blocker)),
    ...approvals,
    "!preset <name>",
    ...(walk.fallbackPossible && !input.allowFallback ? ["acquire --allow-fallback"] : []),
    `!resume (continue without ${input.role})`,
  ];
  return [...new Set(options)];
}

function blockedResult(input, walk, at) {
  const blocked = walk.blockers.map(({ entry }) => entry);
  const resumeAt = earliestReset(walk.blockers);
  const allExcluded = blocked.length === 0 && walk.skipped.length > 0;
  const result = {
    status: "blocked",
    role: input.role,
    blocked,
    skipped: walk.skipped,
    ...(allExcluded ? { reason: "every alias excluded by --not-model" } : {}),
    resume_at: resumeAt,
    options: blockedOptions(walk, input, resumeAt),
    ...(walk.pace ? { pace: walk.pace, next: paceNext(walk.pace, "blocked", null, [], walk.blockers) } : {}),
  };
  const pause = blocked.length === 0 ? null : {
    at,
    role: input.role,
    ...(input.alias ? { alias: input.alias } : {}),
    reason: `no alias allowed for ${input.role}`,
    resume_at: resumeAt,
    blocked,
    options: result.options,
  };
  return { result, pause };
}

function roleIsAllowed(context, state, { role, alias }) {
  if (alias && !state.preset.models.some((row) => row.alias.toLowerCase() === String(alias).toLowerCase())) return false;
  if (!alias && !state.preset.routes[role]) return false;
  return routeCandidates(state.preset, role, alias).some((aliasName) => {
    const row = findAlias(state.preset, aliasName);
    const decision = decideAlias(context, state, row);
    return judgeRole(context, decision, { pool: row.pool, role, session: state.session }).allowed;
  });
}

// --allow-fallback is the user's consent, so it gets past a pause that still applies.
function decideAcquire(context, state, input) {
  const { paused } = state.session;
  let rechecked = false;
  if (paused) {
    const recheck = paused.pace ? { ...paused, alias: paused.pace.alias } : paused;
    rechecked = roleIsAllowed(context, state, recheck);
    if (rechecked) state.session.paused = null;
    else if (!input.allowFallback && !(input.pace && paused.pace)) return { result: { status: "paused", paused } };
  }
  const candidates = routeCandidates(state.preset, input.role, input.alias);
  const walk = walkRoute(context, state, input, candidates);
  if (walk.claimed) return { result: walk.claimed, lease: walk.lease, claimEstimate: walk.claimEstimate, dispatched: true, rechecked };
  if (walk.terminal?.result.status === "wait") return { ...walk.terminal, rechecked };
  if (walk.waiting) return { ...waitResult(context, state.session.id, walk), rechecked };
  if (walk.terminal) return { ...walk.terminal, rechecked };
  const fallback = input.allowFallback ? claimFallback(context, state, input, candidates, walk) : null;
  if (fallback?.claimed) return { result: fallback.claimed, lease: fallback.lease, claimEstimate: fallback.claimEstimate, dispatched: true, rechecked };
  if (fallback?.fullPools.length) {
    const fullPools = [...walk.fullPools, ...fallback.fullPools];
    const sessionLimitedPools = [...walk.sessionLimitedPools, ...fallback.sessionLimitedPools];
    return { ...waitResult(context, state.session.id, { ...walk, fullPools, sessionLimitedPools }), rechecked };
  }
  return { ...blockedResult(input, walk, toIso(context.now)), rechecked };
}

function recordAcquire(context, state, input, outcome) {
  try {
    appendAcquireHistory(context, state, input, outcome);
  } catch (error) {
    warn(context, `could not record acquire history: ${error.message}`);
  }
}

function acquireWaitedSeconds(context) {
  return Math.round((context.historyAcquire?.waitedMs ?? 0) / 100) / 10;
}

function appendAcquireHistory(context, state, input, outcome) {
  const result = outcome.result;
  if (result.status === "paused") return;
  if (result.status === "wait") {
    if (context.historyAcquire?.recordWait === false && result.pace?.action !== "wait") return;
    appendHistory(context, "leases", {
      event: "wait",
      session: state.session.id,
      role: input.role,
      task: input.task ?? null,
      pools: outcome.fullPools.length > 0 ? outcome.fullPools : [...new Set(result.holders.map(({ pool }) => pool))],
      retry_at: result.retry_at,
      waited_s: result.pace?.action === "wait" ? 0 : acquireWaitedSeconds(context),
      ...(result.pace ? { pace_action: result.pace.action, action_source: result.pace.action_source } : {}),
    });
    return;
  }
  if (result.status === "pace_ahead") {
    appendHistory(context, "leases", {
      event: "pace_ahead",
      session: state.session.id,
      role: input.role,
      task: input.task ?? null,
      alias: result.alias,
      pool: result.pool,
      level_until: result.level_until,
      waited_s: 0,
      pace_action: result.pace.action,
      action_source: result.pace.action_source,
    });
    return;
  }
  if (result.status === "blocked") {
    appendHistory(context, "leases", {
      event: "blocked",
      session: state.session.id,
      role: input.role,
      task: input.task ?? null,
      blockers: result.blocked.map(({ alias, pool, level, source }) => ({ alias, pool, level, source })),
      resume_at: result.resume_at,
    });
    return;
  }
  const routeIndex = state.preset.routes[input.role]?.findIndex((alias) => alias.toLowerCase() === result.alias.toLowerCase()) ?? -1;
  appendHistory(context, "leases", {
    event: "acquire",
    session: state.session.id,
    preset: state.preset.name,
    mode: state.session.mode,
    role: input.role,
    task: input.task ?? null,
    alias: result.alias,
    pool: result.pool,
    model: modelKey(result.pool, result.model),
    ...(outcome.lease?.model_spec ? { model_spec: outcome.lease.model_spec } : {}),
    ...(result.options ? { options: result.options } : {}),
    route_index: routeIndex < 0 ? null : routeIndex,
    ttl_min: leaseTtlMinutes(state.preset, input),
    lease_id: result.lease_id,
    fallback: result.fallback ?? false,
    waited_s: acquireWaitedSeconds(context),
    usage_at_acquire: outcome.lease?.usage_at_acquire ?? [],
    estimate: outcome.claimEstimate ?? {},
    ...(result.forced ? { forced: true } : {}),
    ...(result.pace ? { pace_action: result.pace.action, action_source: result.pace.action_source } : {}),
  });
}

export async function acquire(context, input) {
  if (!input.role) throw new Error("ROLE is required");
  if (input.pace && !["fallback", "force"].includes(input.pace)) throw new Error("pace must be fallback or force");
  const role = normalizeRole(input.role);
  if (!isKnownRole(role)) throw new Error(`unknown role ${input.role}`);
  const state = await openSession(context, input.sessionId);
  if (state.preset.pools.length === 0) {
    return done({
      status: "unmanaged",
      session: state.session.id,
      message: "base routing is unmanaged; dispatch host-native without acquire/release",
      next: "dispatch host-native without acquire/release",
    });
  }
  const pausedAt = state.session.paused?.at ?? null;
  const outcome = decideAcquire(context, state, { ...input, role, notModels: input.notModels ?? [] });
  if (outcome.result.status === "wait") {
    recordAcquire(context, state, { ...input, role }, outcome);
    return { result: outcome.result, notDispatchable: true };
  }
  try {
    updateSession(context, input.sessionId, (session) => {
      if (outcome.pause) session.paused = outcome.pause;
      else if ((outcome.dispatched || outcome.rechecked) && pausedAt !== null && session.paused?.at === pausedAt) session.paused = null;
    });
  } catch (error) {
    if (outcome.dispatched) releaseLease(context, outcome.result.lease_id);
    throw error;
  }
  recordAcquire(context, state, { ...input, role }, outcome);
  return { result: outcome.result, notDispatchable: !outcome.dispatched };
}

// ---- release ----

async function recordRelease(context, lease, input) {
  try {
    await appendReleaseHistory(context, lease, input);
  } catch (error) {
    warn(context, `could not record release history for ${lease.lease_id}: ${error.message}`);
  }
}

async function appendReleaseHistory(context, lease, input) {
  const heldMinutes = (context.now - Date.parse(lease.acquired_at)) / MINUTE_MS;
  const session = sessionForRelease(context, lease.session);
  const { usage, usage_source } = await readSessionUsage(session, input.thread, { since: lease.acquired_at });
  appendHistory(context, "leases", {
    event: "release",
    lease_id: lease.lease_id,
    pool: lease.pool,
    model: typeof lease.model === "string" ? modelKey(lease.pool, lease.model) : null,
    role: lease.role,
    task: lease.task ?? null,
    alias: lease.alias,
    session: lease.session,
    outcome: input.outcome,
    held_min: Math.round(heldMinutes * 10) / 10,
    thread: input.thread ?? null,
    usage,
    usage_source,
  });
}

export async function release(context, input) {
  if (!input.leaseId) throw new Error("lease id is required");
  if (!RELEASE_OUTCOMES.includes(input.outcome)) throw new Error(`--outcome must be one of ${RELEASE_OUTCOMES.join(", ")}`);
  const untilMs = input.until ? futureTime(context, parseTime(input.until, "--until"), "--until") : undefined;
  const lease = readLease(context, input.leaseId);
  const { released, pool, reason } = releaseLease(context, input.leaseId);
  const result = { released, lease_id: input.leaseId, ...(released ? {} : { reason }) };
  if (reason === BUSY) warn(context, `lease ${input.leaseId} is locked by another process: retry the release`);
  else if (!released) {
    const hint = TRIP_KINDS.includes(input.outcome) ? `; if the provider really refused, run trip ${pool ?? "<pool>"} --kind ${input.outcome}` : "";
    warn(context, `lease ${input.leaseId} not found: already released, expired or reclaimed${hint}`);
  }
  const row = registryOf(context).pools.find((entry) => entry.pool.toLowerCase() === String(pool).toLowerCase());
  if (released && TRIP_KINDS.includes(input.outcome) && row) {
    await loadUsage(context, [row.pool]);
    const modelSpec = lease?.model_spec ?? null;
    const key = input.outcome === "quota" ? quotaTripKey(context, row, lease?.model, modelSpec) : row.pool;
    result.trip = { pool: row.pool, ...writeTrip(context, row, { key, kind: input.outcome, untilMs, reason: input.reason, model: lease?.model, spec: modelSpec }) };
  }
  if (released && lease) await recordRelease(context, lease, input);
  return done({ ...result, warnings: context.warnings });
}

// ---- check ----

export async function check(context, input) {
  if (!input.alias) throw new Error("alias is required");
  if (!input.role) throw new Error("ROLE is required");
  const role = normalizeRole(input.role);
  if (!isKnownRole(role)) throw new Error(`unknown role ${input.role}`);
  if (Boolean(input.sessionId) === Boolean(input.presetName)) throw new Error("check needs exactly one of --session or --preset");
  const state = input.sessionId ? await openSession(context, input.sessionId) : await openPreset(context, input.presetName);
  const row = findAlias(state.preset, input.alias);
  const decision = decideAlias(context, state, row);
  const judged = judgeRole(context, decision, { pool: row.pool, role, session: state.session });
  return {
    result: {
      allowed: judged.allowed,
      approved: judged.approved,
      fallback_eligible: isFallbackEligible(decision, judged.approved),
      alias: row.alias,
      model: row.model,
      pool: row.pool,
      level: decision.level,
      source: decision.source,
      ...(decision.projected_percent !== undefined ? { projected_percent: decision.projected_percent } : {}),
      ...(decision.pace_ahead ? { pace_ahead: true } : {}),
      reason: judged.reason,
      resets_at: decision.resets_at,
      warnings: context.warnings,
    },
    notDispatchable: !judged.allowed,
  };
}

// ---- exports kept for supervise.mjs ----

export async function checkAlias({ presetName, sessionId, alias, role, now, ...contextOptions }) {
  const context = createContext({ now, ...contextOptions });
  const { result } = await check(context, { presetName, sessionId, alias, role });
  return result;
}

export function presetAliasModels(presetName) {
  return Object.fromEntries(loadPreset(presetName).models.map(({ alias, model }) => [alias.toLowerCase(), model]));
}

export function sessionAliasModels(sessionId, contextOptions = {}) {
  const context = createContext(contextOptions);
  const preset = loadSessionPreset(context, requireSession(context, sessionId));
  return Object.fromEntries(preset.models.map(({ alias, model }) => [alias.toLowerCase(), model]));
}

export function sessionSnapshot(sessionId, contextOptions = {}) {
  const context = createContext(contextOptions);
  const session = requireSession(context, sessionId);
  loadSessionPreset(context, session);
  return {
    preset: session.preset,
    session: session.id,
    ...(session.snapshot ? { snapshot: session.snapshot, preset_hash: session.preset_hash } : {}),
  };
}

export function sessionSettings(sessionId, contextOptions = {}) {
  const context = createContext(contextOptions);
  return loadSessionPreset(context, requireSession(context, sessionId)).settings;
}

export function sessionPresetName(sessionId, contextOptions = {}) {
  return requireSession(createContext(contextOptions), sessionId).preset;
}

// ---- targets and overrides ----

function knownModelKeys(context, preset) {
  const presets = preset ? [preset] : listPresets().map((name) => loadPresetWithWarnings(context, name));
  const fromPreset = presets.flatMap((entry) => entry.models).map((row) => modelKey(row.pool, row.model));
  const fromWindows = registryOf(context).modelWindows.map((row) => modelKey(row.pool, row.model));
  return [...new Set([...fromPreset, ...fromWindows])];
}

function partialCandidates(context, text, preset) {
  const needle = text.toLowerCase();
  const matches = (name) => name.toLowerCase().includes(needle);
  const pools = (preset?.pools ?? registryOf(context).pools).map(({ pool }) => pool);
  const aliases = (preset?.models ?? []).map(({ alias }) => alias);
  const modelKeys = preset ? preset.models.map((row) => modelKey(row.pool, row.model)) : knownModelKeys(context, null);
  return [...new Set([...pools, ...aliases, ...modelKeys].filter(matches))];
}

function rowTarget(row) {
  return { key: modelKey(row.pool, row.model).toLowerCase(), pool: row.pool, model: row.model, spec: row.model_spec ?? null, warnings: [] };
}

function exactTarget(context, text, preset) {
  const lower = text.toLowerCase();
  const pool = registryOf(context).pools.find((row) => row.pool.toLowerCase() === lower);
  if (pool) {
    if (preset && ceilingOf(preset, pool.pool) === null) return null;
    return { key: pool.pool.toLowerCase(), pool: pool.pool, model: null, warnings: [] };
  }
  const alias = preset?.models.find((row) => row.alias.toLowerCase() === lower);
  if (alias) return rowTarget(alias);
  const [poolText, ...modelParts] = lower.split(":");
  const literalPool = registryOf(context).pools.find((row) => row.pool.toLowerCase() === poolText);
  const model = modelParts.join(":");
  if (!literalPool || !model) return null;
  const specified = preset?.models.find((row) => row.pool === literalPool.pool && row.model_spec?.toLowerCase() === model);
  if (specified) return rowTarget(specified);
  const key = modelKey(literalPool.pool, model).toLowerCase();
  const warnings = knownModelKeys(context, preset).map((known) => known.toLowerCase()).includes(key) ? [] : [`model ${model} is not in the session preset or MODEL WINDOWS of pool ${literalPool.pool}`];
  return { key, pool: literalPool.pool, model, warnings };
}

function resolveTarget(context, text, preset) {
  if (!text) throw new Error("target is required");
  const exact = exactTarget(context, text, preset);
  if (exact) return exact;
  const candidates = partialCandidates(context, text, preset);
  if (candidates.length === 0) throw new Error(`unknown target ${text}`);
  throw new Ask(`"${text}" is not an exact pool, alias or pool:model. Which one?`, candidates);
}

async function targetFor(context, input) {
  const session = input.sessionId ? requireSession(context, input.sessionId) : null;
  const preset = session ? loadSessionPreset(context, session) : null;
  const target = resolveTarget(context, input.target, preset);
  return { session, target };
}

function resetOf(context, target) {
  const own = target.model ? modelWindows(context, target.pool, target.model, { spec: target.spec }) : [];
  const windows = own.length > 0 ? own : poolWindows(context, target.pool);
  return latestReset(windows, "ok");
}

// Returns { expiresMs, duration } for the override being set.
function overrideDuration(context, input, target) {
  if (input.for && input.until) throw new Error("use --for or --until, not both");
  if (input.for) return { expiresMs: futureTime(context, context.now + parseDuration(input.for), "--for"), duration: "for" };
  if (input.until === "cleared") return { expiresMs: null, duration: "cleared" };
  if (input.until && input.until !== "reset") {
    return { expiresMs: futureTime(context, parseTime(input.until, "--until"), "--until"), duration: "until" };
  }
  const resetMs = resetOf(context, target);
  if (resetMs !== null) return { expiresMs: resetMs, duration: "reset" };
  const forms = input.user ? USER_DURATION_FORMS : DURATION_FORMS;
  if (input.until === "reset") {
    if (input.level === "force" && !input.here) throw new Error(`${input.target} has no measured reset: use for <n>m|h|d`);
    throw new Error(`${input.target} has no measured reset: use for <n>m|h|d or until cleared`);
  }
  const candidates = input.user ? ["for 2h", "until reset", "until cleared"] : ["--for <n>m|h|d", "--until reset", "--until cleared"];
  throw new Ask(`${input.target} has no known reset time. Say how long: ${forms}.`, candidates);
}

// null expiry means never, so it is later than any time.
function endsEarlier(expiresMs, otherMs) {
  if (otherMs === null) return expiresMs !== null;
  return expiresMs !== null && expiresMs < otherMs;
}

// A new global override may only tighten the level or extend the expiry; shortening either would loosen through the back door.
// Session overrides are not checked: they replace the session's own ceiling and never touch anyone else's.
function assertNotLoosening(existing, entry, key) {
  if (!existing) return;
  if (existing.level === "force" && entry.level !== "force") return;
  if (entry.level === "force" && existing.level !== "force") {
    throw new Error(`${key} already has a stricter ${existing.scope} override (${existing.level}); clear it first`);
  }
  if (rank(existing.level) > rank(entry.level)) {
    throw new Error(`${key} already has a stricter ${existing.scope} override (${existing.level}); clear it first`);
  }
  if (endsEarlier(entry.expiresMs, existing.expiresMs)) {
    throw new Error(`${key} already has a ${existing.scope} override that lasts longer (until ${existing.expiresMs === null ? "cleared" : toIso(existing.expiresMs)}); clear it first`);
  }
}

export async function setOverride(context, input) {
  const { session, target } = await targetFor(context, input);
  if (!input.level) throw new Error("level is required");
  if (input.level === "ok" && !input.here) throw new Error("level ok would loosen: use clear");
  if (input.level === "force" && !input.here && !input.for && !input.until) {
    if (input.user) throw new Ask(`${input.target} global force requires a duration: for 2h or until reset`, ["for 2h", "until reset"]);
    throw new Error("global force requires a duration: use --for or --until reset");
  }
  if (input.level === "force" && !input.here && !input.for && input.until !== "reset") {
    if (input.user) throw new Ask(`${input.target} global force requires a duration: for 2h or until reset`, ["for 2h", "until reset"]);
    throw new Error("global force requires --for or --until reset");
  }
  const levels = input.here ? SESSION_LEVELS : [...OVERRIDE_LEVELS, "force"];
  if (!levels.includes(input.level)) throw new Error(`level must be one of ${levels.join(", ")}`);
  if (input.here && !input.sessionId) throw new Error("--here needs --session");
  await loadUsage(context, [target.pool]);
  const { expiresMs, duration } = overrideDuration(context, input, target);
  const entry = {
    level: input.level,
    set_at: toIso(context.now),
    expires_at: expiresMs === null ? null : toIso(expiresMs),
    duration,
    reason: input.reason ?? "",
  };
  const scope = input.here ? "session" : "global";
  if (input.here) {
    updateSession(context, session.id, (current) => {
      current.overrides[target.key] = entry;
      current.paused = null;
    });
  } else {
    assertNotLoosening(readGlobalOverride(context, target.key), { level: input.level, expiresMs }, target.key);
    writeGlobalOverride(context, target.key, entry);
  }
  if (input.here) {
    const current = requireSession(context, session.id);
    const preset = loadSessionPreset(context, current);
    const decision = resolveLevel(context, { pool: target.pool, model: target.model, spec: target.spec, ceiling: ceilingOf(preset, target.pool), session: current });
    const requestedLevel = input.level === "force" ? "ok" : input.level;
    if (rank(decision.level) > rank(requestedLevel) && decision.source !== "preset" && decision.source !== "session") {
      warn(context, `${target.key} requested ${input.level}, but ${decision.source} keeps it at ${decision.level}`);
    }
  }
  const warnings = [...context.warnings, ...target.warnings];
  return done({ target: target.key, scope, ...entry, duration, reason: input.reason ?? "", ...(session ? { session: session.id } : {}), warnings });
}

export async function clearOverride(context, input) {
  if (input.here && !input.sessionId) throw new Error("--here needs --session");
  const { session, target } = await targetFor(context, input);
  const scope = input.here ? "session" : "global";
  let existed;
  if (input.here) {
    existed = Object.hasOwn(session.overrides, target.key);
    updateSession(context, session.id, (current) => {
      delete current.overrides[target.key];
    });
  } else {
    existed = removeGlobalOverride(context, target.key);
  }
  liftPause(context, input.sessionId);
  return done({ cleared: target.key, scope, existed, warnings: [...context.warnings, ...target.warnings] });
}

// ---- trips and approvals ----

function requirePool(context, name) {
  if (!name) throw new Error("pool is required");
  const row = registryOf(context).pools.find((entry) => entry.pool.toLowerCase() === String(name).toLowerCase());
  if (!row) throw new Error(`unknown pool ${name}`);
  return row;
}

export async function tripPool(context, input) {
  if (!input.pool) throw new Error("pool is required");
  if (!TRIP_KINDS.includes(input.kind)) throw new Error(`--kind must be one of ${TRIP_KINDS.join(", ")}`);
  const [poolName, ...modelParts] = String(input.pool ?? "").toLowerCase().split(":");
  const row = requirePool(context, poolName);
  const model = modelParts.join(":");
  if (modelParts.length > 0 && !model) throw new Error(`unknown model key ${input.pool}`);
  const key = model ? modelKey(row.pool, model) : row.pool;
  if (model) {
    const known = knownModelKeys(context, null).map((entry) => entry.toLowerCase());
    if (!known.includes(key.toLowerCase())) {
      warn(context, `model key ${key} is not used by any preset alias or MODEL WINDOWS entry`);
    }
  }
  const untilMs = input.until ? parseTime(input.until, "--until") : undefined;
  await loadUsage(context, [row.pool]);
  return done({ pool: row.pool, ...writeTrip(context, row, { key, kind: input.kind, untilMs, reason: input.reason, model: model || null }), warnings: context.warnings });
}

export function untripPool(context, input) {
  if (input.sessionId) requireSession(context, input.sessionId);
  const [poolName, ...modelParts] = String(input.pool ?? "").toLowerCase().split(":");
  const row = requirePool(context, poolName);
  const model = modelParts.join(":");
  if (modelParts.length > 0 && !model) throw new Error(`unknown model key ${input.pool}`);
  const key = model ? modelKey(row.pool, model) : row.pool;
  const existed = removeTrip(context, key);
  liftPause(context, input.sessionId);
  return done({ untripped: key, existed });
}

export async function approvePool(context, input) {
  const row = requirePool(context, input.pool);
  const untilMs = input.until ? futureTime(context, parseTime(input.until, "--until"), "--until") : undefined;
  const state = await openSession(context, input.sessionId);
  if (!state.preset.pools.some(({ pool }) => pool === row.pool)) throw new Error(`pool ${row.pool} is not in preset ${state.preset.name}`);
  const aliasRows = state.preset.models.filter((model) => model.pool === row.pool);
  const poolDecision = decidePool(context, state, row.pool);
  const decisions = [poolDecision, ...aliasRows.map((model) => decideAlias(context, state, model))];
  if (!decisions.some(({ level }) => level === "reserve")) {
    throw new Error(`pool ${row.pool} is ${poolDecision.level}, not reserve: approvals apply to reserve pools only`);
  }
  const windows = decisions.flatMap((decision) => decision.windows);
  const restrictiveBindings = decisions.filter(({ level }) => rank(level) >= rank("reserve")).flatMap(({ binding }) => binding);
  // Any non-session reserve or stricter binding, on the pool or any alias, makes the approval machine-wide.
  const nonSessionBinding = restrictiveBindings.some(({ source }) => source !== "session");
  const scope = nonSessionBinding ? "machine" : "session";
  const onlyOverrides = restrictiveBindings.length > 0 && restrictiveBindings.every(({ source }) => source === "override" || source === "session");
  const overrideExpiries = onlyOverrides ? restrictiveBindings
    .filter((input) => input.resetsAtMs !== null && (scope === "session" || input.source === "override"))
    .map((input) => input.resetsAtMs) : [];
  const proposed = newApproval(context, untilMs, windows);
  const approval = { ...proposed, until: toIso(Math.min(Date.parse(proposed.until), ...overrideExpiries)) };
  if (scope === "session") writeSessionApproval(context, state.session.id, row.pool, approval);
  else writeApproval(context, row.pool, approval);
  liftPause(context, input.sessionId);
  return done({ pool: row.pool, scope, ...approval, warnings: context.warnings });
}

// ---- status ----

function describeLease(context, lease) {
  const acquiredMs = isValidDate(lease.acquired_at) ? Date.parse(lease.acquired_at) : null;
  const ageMinutes = acquiredMs === null ? null : Math.max(0, Math.round((context.now - acquiredMs) / MINUTE_MS));
  const heartbeat = typeof lease.session === "string" ? readHeartbeat(context, lease.session) : null;
  const orphaned = classifyHeartbeat(heartbeat, context.now) === "orphaned";
  const { lease_id, session, alias, model, role, task, expires_at } = lease;
  return { lease_id, session, alias, model, role, task, age_minutes: ageMinutes, expires_at, orphaned };
}

function describeOverride(override, sessionId) {
  return {
    target: override.key,
    scope: override.scope === "session" ? sessionId : override.scope,
    level: override.level,
    expires_at: override.expiresMs === null ? null : toIso(override.expiresMs),
    duration: override.duration,
    reason: override.reason,
  };
}

function describeStoredOverrides(context, pool, session) {
  const belongs = (key) => key === pool.toLowerCase() || key.startsWith(`${pool.toLowerCase()}:`);
  const globals = listStateKeys(context, "overrides").filter(belongs).map((key) => readGlobalOverride(context, key)).filter(Boolean);
  const sessionKeys = Object.keys(session?.overrides ?? {}).filter(belongs);
  const own = session ? sessionOverridesFor(context, session, sessionKeys) : [];
  return [...globals, ...own].map((override) => describeOverride(override, session?.id));
}

function describePoolStatus(context, state, row) {
  const ceilingState = { session: state.session, preset: state.preset ?? { pools: [] } };
  const decision = decidePool(context, ceilingState, row.pool);
  const trip = readTrip(context, row.pool);
  const belongs = (key) => key === row.pool.toLowerCase() || key.startsWith(`${row.pool.toLowerCase()}:`);
  const trips = listStateKeys(context, "trips").filter(belongs).map((key) => ({ key, trip: readTrip(context, key) }))
    .filter(({ trip: active }) => active)
    .map(({ key, trip: active }) => ({ key, kind: active.kind, until: active.until }));
  const ownApproval = state.session ? readSessionApproval(context, state.session, row.pool) : null;
  const approval = ownApproval ?? readApproval(context, row.pool);
  const liveLeases = listLeases(context, row.pool);
  const modelRows = registryOf(context).modelWindows.filter((entry) => entry.pool === row.pool);
  const windows = [
    ...poolWindows(context, row.pool, { liveLeases }).map(describeWindow),
    ...modelRows.flatMap((entry) => measureUsage(context, entry.usage, { liveLeases }).map((window) => ({ model: entry.model, ...describeWindow(window) }))),
  ];
  return {
    pool: row.pool,
    cap: row.cap,
    level: decision.level,
    source: decision.source,
    reason: decision.reason,
    resets_at: decision.resets_at,
    ...(decision.pace_ahead ? { pace_ahead: true } : {}),
    ...(decision.projected_percent !== undefined ? { projected_percent: decision.projected_percent } : {}),
    windows,
    costs: poolCostsSummary(context, row.pool),
    trip: trip && { kind: trip.kind, at: trip.at, until: trip.until, strikes: trip.strikes, reason: trip.reason },
    trips,
    overrides: describeStoredOverrides(context, row.pool, state.session),
    approval: approval && { scope: ownApproval ? state.session.id : "machine", at: approval.at, until: approval.until },
    leases: liveLeases.map((lease) => describeLease(context, lease)),
  };
}

function loadListedPreset(context, name, cache) {
  if (cache.has(name)) return cache.get(name);
  let preset = null;
  if (!listPresets().includes(name)) {
    warn(context, `listed session preset ${name} is unknown; skipping its settings and levels`);
  } else {
    try {
      preset = loadPresetWithWarnings(context, name);
    } catch (error) {
      warn(context, `listed session preset ${name} cannot be loaded; skipping its settings and levels: ${error.message}`);
    }
  }
  cache.set(name, preset);
  return preset;
}

function describeSessionLevels(context, session, listedPresets) {
  const preset = loadListedPreset(context, session.preset, listedPresets);
  if (!preset) return {};
  return Object.fromEntries(preset.pools.map(({ pool }) => {
    const { level, source } = decidePool(context, { session, preset }, pool);
    return [pool, { level, source }];
  }));
}

function describeSessions(context, includeDetails, listedPresets) {
  const leases = registryOf(context).pools.flatMap(({ pool }) => listLeases(context, pool));
  return listSessions(context)
    .map((session) => ({ session, leaseCount: leases.filter((lease) => lease.session === session.id).length }))
    .filter(({ session, leaseCount }) => leaseCount > 0 || context.now - Date.parse(session.updated_at) <= DAY_MS)
    .map(({ session, leaseCount }) => {
      const heartbeat = describeHeartbeat(readHeartbeat(context, session.id), context.now);
      const base = {
        id: session.id,
        preset: session.preset,
        mode: session.mode,
        paused: session.paused,
        ...heartbeat,
      };
      if (!includeDetails) return { ...base, updated_at: session.updated_at, lease_count: leaseCount };
      const overrides = sessionOverridesFor(context, session, Object.keys(session.overrides ?? {}))
        .map((override) => describeOverride(override, session.id));
      const approvals = activeSessionApprovals(context, session)
        .map((approval) => ({ pool: approval.pool, scope: session.id, at: approval.at, until: approval.until }));
      return {
        ...base,
        overrides,
        approvals,
        levels: describeSessionLevels(context, session, listedPresets),
        lease_count: leaseCount,
        updated_at: session.updated_at,
      };
    });
}

export async function status(context, input) {
  const session = input.sessionId ? requireSession(context, input.sessionId) : null;
  const preset = session ? loadSessionPreset(context, session) : null;
  await loadUsage(context, preset ? preset.pools.map(({ pool }) => pool) : null);
  const state = { session, preset };
  const pools = registryOf(context).pools.filter((row) => !preset || ceilingOf(preset, row.pool) !== null).map((row) => describePoolStatus(context, state, row));
  const listedPresets = new Map();
  const sessions = describeSessions(context, !session, listedPresets);
  const report = {
    now: toIso(context.now),
    session: session?.id ?? null,
    settings: describeNonDefaultSettings(context, sessions, listedPresets),
    pools,
    sessions,
    warnings: context.warnings,
  };
  const forced = pools.flatMap((pool) => pool.overrides).filter((override) => override.scope === "global" && override.level === "force");
  for (const override of forced) {
    const warning = `${override.target} forced globally until ${override.expires_at}`;
    if (!report.warnings.includes(warning)) report.warnings.push(warning);
  }
  return { result: report, text: statusText(report) };
}

function presetSettingDifferences(context, name, listedPresets) {
  const preset = loadListedPreset(context, name, listedPresets);
  return preset ? nonDefaultSettings(preset.settings) : {};
}

// Machine-wide values, plus preset-scoped values for each listed session's preset; defaults are left out.
function describeNonDefaultSettings(context, sessions, listedPresets) {
  const machine = nonDefaultSettings(machineSettingsOf(settingsOf(context)));
  const presets = {};
  for (const name of new Set(sessions.map((entry) => entry.preset))) {
    const differences = presetSettingDifferences(context, name, listedPresets);
    if (Object.keys(differences).length) presets[name] = differences;
  }
  return { machine, presets };
}

function formatSettings({ machine, presets }) {
  const pairs = (values, prefix) => Object.entries(values).map(([key, value]) => `${prefix}${key}=${value}`);
  return [...pairs(machine, ""), ...Object.entries(presets).flatMap(([name, values]) => pairs(values, `${name}.`))].join(" ");
}

function row(cells, widths) {
  return cells.map((cell, index) => String(cell ?? "-").padEnd(widths[index])).join("  ").trimEnd();
}

function table(header, rows) {
  const all = [header, ...rows];
  const widths = header.map((_, index) => Math.max(...all.map((cells) => String(cells[index] ?? "-").length)));
  return all.map((cells) => row(cells, widths));
}

function windowLines(pool) {
  return pool.windows.map((window) => [
    pool.pool,
    window.model ? `${window.model}/${window.id}` : window.id,
    `${window.used_percent}%`,
    `${window.projected_percent}%`,
    window.elapsed_percent === null ? "-" : `${window.elapsed_percent}%`,
    window.gap === null ? "-" : window.gap,
    window.pace,
    window.level,
    window.stale,
    window.level_until,
    window.resets_at,
  ]);
}

function formatPoolCosts(pool) {
  const declared = pool.costs?.declared ?? [];
  const learned = pool.costs?.learned ?? [];
  if (declared.length === 0 && learned.length === 0) return [];
  const parts = [
    ...declared.map((entry) => `${entry.key}/${entry.window}=${entry.points} (declared)`),
    ...learned.map((entry) => `${entry.key}/${entry.window}=${entry.estimate} (learned: ${entry.samples.join(",")})`),
  ];
  return [`  ${pool.pool}: ${parts.join(", ")}`];
}

function formatPaused(paused) {
  if (!paused) return "-";
  return `paused (${paused.role}${paused.resume_at ? `, ${paused.resume_at}` : ""})`;
}

function statusText(report) {
  const poolRows = report.pools.map((pool) => [pool.pool, pool.cap, pool.level, pool.source, pool.leases.length, pool.trip?.until, pool.resets_at]);
  const leaseRows = report.pools.flatMap((pool) => pool.leases.map((lease) => [
    `${lease.lease_id}${lease.orphaned ? " (orphaned)" : ""}`, lease.session, lease.alias, lease.role, lease.task, lease.age_minutes === null ? "-" : `${lease.age_minutes}m`, lease.expires_at,
  ]));
  const sessionOverrides = report.session ? [] : report.sessions.flatMap((entry) => entry.overrides);
  const overrideRows = [...report.pools.flatMap((pool) => pool.overrides), ...sessionOverrides]
    .map((entry) => [entry.target, entry.scope, entry.level, entry.duration, entry.expires_at]);
  const tripRows = report.pools.flatMap((pool) => pool.trips.map((entry) => [entry.key, entry.kind, entry.until]));
  const sessionApprovals = report.session ? [] : report.sessions.flatMap((entry) => entry.approvals);
  const approvalRows = [
    ...report.pools.flatMap((pool) => pool.approval ? [[pool.pool, pool.approval.scope, pool.approval.until]] : []),
    ...sessionApprovals.map((entry) => [entry.pool, entry.scope, entry.until]),
  ];
  const sessionRows = report.sessions.map((entry) => [
    entry.id, entry.preset, entry.mode, formatPaused(entry.paused), entry.updated_at, entry.lease_count,
    entry.server ? `${entry.liveness} (${entry.server.instance})` : entry.liveness,
  ]);
  const matrixPools = report.pools.map(({ pool }) => pool);
  const matrixRows = !report.session && report.sessions.length
    ? [["", "session levels", ...table(["session", ...matrixPools], report.sessions.map((entry) => [entry.id, ...matrixPools.map((pool) => entry.levels?.[pool]?.level ?? "-")]))]]
    : [];
  const costLines = report.pools.flatMap(formatPoolCosts);
  const sections = [
    [`status at ${report.now}${report.session ? `, session ${report.session}` : ""}`],
    ...(formatSettings(report.settings) ? [[`settings: ${formatSettings(report.settings)}`]] : []),
    table(["pool", "cap", "level", "source", "leases", "trip until", "level until"], poolRows),
    ["", "windows", ...table(["pool", "window", "used", "projected", "elapsed", "gap", "pace", "level", "stale", "level until", "resets"], report.pools.flatMap(windowLines))],
    ...(costLines.length ? [["", "costs", ...costLines]] : []),
    ...(overrideRows.length ? [["", "overrides", ...table(["target", "scope", "level", "duration", "expires"], overrideRows)]] : []),
    ...(tripRows.length ? [["", "trips", ...table(["key", "kind", "until"], tripRows)]] : []),
    ...(approvalRows.length ? [["", "approvals", ...table(["pool", "scope", "until"], approvalRows)]] : []),
    ...(leaseRows.length ? [["", "leases", ...table(["lease", "session", "alias", "role", "task", "age", "expires"], leaseRows)]] : []),
    ["", "sessions", ...table(["id", "preset", "mode", "paused", "updated", "leases", "server"], sessionRows)],
    ...matrixRows,
    ...(report.warnings.length ? [["", "warnings", ...report.warnings.map((warning) => `  ${warning}`)]] : []),
  ];
  return sections.flat().join("\n");
}

// ---- user commands ----

const isHere = (word) => word?.toLowerCase() === "here";

// `here` may come before or after the duration clause.
function splitHere(tail) {
  if (isHere(tail[0])) return { here: true, clause: tail.slice(1) };
  if (isHere(tail.at(-1))) return { here: true, clause: tail.slice(0, -1) };
  return { here: false, clause: tail };
}

function parseSetTail(tail) {
  const { here, clause } = splitHere(tail);
  const keyword = clause[0]?.toLowerCase();
  if (clause.length === 0) return { here };
  if (keyword === "for" && clause.length === 2 && DURATION_PATTERN.test(clause[1])) return { here, for: clause[1].toLowerCase() };
  if (keyword === "until" && clause.length === 2 && ["reset", "cleared"].includes(clause[1].toLowerCase())) return { here, until: clause[1].toLowerCase() };
  return null;
}

function parseBudgetCommand(words) {
  const [target, action, ...tail] = words;
  const verb = action?.toLowerCase();
  if (!target || !verb) return null;
  if (verb === "untrip") return tail.length === 0 ? { command: "untrip", input: { pool: target } } : null;
  if (verb === "clear") return tail.length === 0 || (tail.length === 1 && tail[0].toLowerCase() === "here") ? { command: "clear", input: { target, here: tail.length === 1 } } : null;
  if (!SESSION_LEVELS.includes(verb)) return null;
  const options = parseSetTail(tail);
  return options && { command: "set", input: { target, level: verb, ...options } };
}

export function parseUserCommand(text) {
  const [head, ...words] = text.trim().split(/\s+/);
  const keyword = head.toLowerCase();
  if (keyword === "!budget") return parseBudgetCommand(words);
  if (keyword === "!mode" && words.length === 1 && MODES.includes(words[0].toLowerCase())) return { command: "session set", input: { mode: words[0].toLowerCase() } };
  if (keyword === "!preset" && words.length === 1) return { command: "session set", input: { preset: words[0].toLowerCase() } };
  if (keyword === "!pace" && words.length === 1 && [...SESSION_PACE_ACTIONS, "default"].includes(words[0].toLowerCase())) {
    return { command: "pace", input: { action: words[0].toLowerCase() } };
  }
  if (keyword === "!resume" && words.length === 1 && RESUME_CHOICES.includes(words[0].toLowerCase())) {
    return { command: "session resume", input: { decision: words[0].toLowerCase() } };
  }
  if (keyword === "!resume" && (words.length === 0 || /^\(continue without \S+\)$/i.test(words.join(" ")))) return { command: "session resume", input: {} };
  if (keyword === "!status" && words.length === 0) return { command: "status", input: {} };
  if (keyword === "!status" && words.length === 1 && words[0].toLowerCase() === "all") return { command: "status", input: { all: true } };
  return null;
}

const USER_COMMANDS = {
  set: setOverride,
  clear: clearOverride,
  untrip: untripPool,
  "session set": sessionSet,
  pace: sessionPace,
  "session resume": sessionResume,
  status,
};

export async function runUserCommand(context, input) {
  requireSession(context, input.sessionId);
  const parsed = parseUserCommand(input.text ?? "");
  if (!parsed) throw new Ask(`Unrecognised command "${input.text}". Grammar:\n${GRAMMAR.join("\n")}`, GRAMMAR);
  if (parsed.input.preset && !listPresets().includes(parsed.input.preset)) {
    throw new Ask(`Unknown preset "${parsed.input.preset}". Which one?`, listPresets());
  }
  const sessionId = parsed.command === "status" && parsed.input.all ? null : input.sessionId;
  const outcome = await USER_COMMANDS[parsed.command](context, { ...parsed.input, sessionId, user: true });
  const result = parsed.command === "session set" ? outcome.result : { ...outcome.result, command: parsed.command };
  return { ...outcome, result };
}
