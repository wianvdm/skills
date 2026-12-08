// Host-neutral delegation validation and supervision.
// Usage: node supervise.mjs <validate|init|record|check|status> [arguments]

import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, posix as posixPath, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { checkAlias, presetAliasModels, renameWithRetry, renewLease } from "./budget.mjs";
import { sessionAliasModels, sessionSnapshot } from "./core/commands.mjs";
import { readLease } from "./core/leases.mjs";
import { isSameModel } from "./core/levels.mjs";
import { registerSessionLedger } from "./core/sessions.mjs";
import { Ask, createContext } from "./core/state.mjs";

const MINUTE_MS = 60_000;
const REJECT_WINDOW_MINUTES = 2;
const SCHEMA_FILE = resolve(dirname(fileURLToPath(import.meta.url)), "..", "schemas", "delegation.schema.json");
const ROLE_ENUM = JSON.parse(readFileSync(SCHEMA_FILE, "utf8")).properties.role.enum;
const ROLES = new Set(ROLE_ENUM);
const LEVELS = new Set(["low", "medium", "high"]);
const READ_ONLY_ROLES = new Set(["RECON", "RUNNER", "REVIEW", "JUDGE", "ADVISE", "ESCALATE"]);
const REVIEWING_ROLES = new Set(["REVIEW", "JUDGE", "ESCALATE"]);
const DEPENDENCY_TOLERANT_ROLES = new Set(["JUDGE", "ADVISE", "ESCALATE"]);
// An adviser's direct dependencies are its askers: it may start while an asker is blocked waiting for it,
// and it must differ from each asker whether or not the asker writes.
const ADVISING_ROLES = new Set(["ADVISE"]);
const RESTARTABLE_STATES = new Set(["pending", "failed", "timed_out"]);
const PRE_START_FIELDS = [
  "state", "alias", "lease", "started_at", "finished_at", "stop_confirmed_at",
  "active_ms", "total_active_ms", "last_activity_at", "checkpoint_requested_at",
  "checkpoint_received_at", "expected_exceeded_at", "stall_noticed_at", "attention",
];
const PACKET_KEYS = [
  "id", "role", "goal", "context", "readable", "writable", "depends_on",
  "contract", "constraints", "done_when", "risk", "difficulty", "ambiguity", "time",
];
const CHECKPOINT_FIELDS = [
  "understanding", "files_and_contract", "approach", "progress",
  "unknowns", "remaining", "revised_active_minutes",
];
const INLINE_JSON_PREFIX = "{";
const USAGE = `Usage:
  node supervise.mjs validate <packet.json>
  node supervise.mjs init <ledger.json> [--preset <name>] [--session <id>] <packet.json...>
  node supervise.mjs add <ledger.json> [--preset <name>] [--session <id>] <packet.json...>
  node supervise.mjs record <ledger.json> <event.json | inline JSON>
  node supervise.mjs check <ledger.json> [--now <ISO timestamp>]
  node supervise.mjs status <ledger.json> [--now <ISO timestamp>]`;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function normalizePath(path) {
  return posixPath.normalize(path.replace(/\\/g, "/"));
}

function pathKey(path) {
  return normalizePath(path).toLowerCase();
}

function validatePathList(values, path, errors, options = {}) {
  if (!Array.isArray(values)) return;
  values.forEach((raw, index) => {
    if (!isNonEmptyString(raw)) return;
    if (raw !== raw.trim()) {
      errors.push(`${path}[${index}] must not have leading or trailing whitespace`);
      return;
    }
    if (!options.writable) return;
    const normalized = normalizePath(raw);
    if (posixPath.isAbsolute(normalized) || /^[A-Za-z]:\//.test(normalized)) {
      errors.push(`${path}[${index}] must be a relative path`);
    }
    if (normalized === "." || normalized.endsWith("/")) {
      errors.push(`${path}[${index}]: writable entries must name a file`);
    }
    if (normalized === ".." || normalized.startsWith("../")) {
      errors.push(`${path}[${index}] must not escape the repository root`);
    }
  });
}

function normalizedPaths(paths) {
  if (!Array.isArray(paths)) return paths;
  return paths.map((path) => (typeof path === "string" ? normalizePath(path) : path));
}

function isPositiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function validateShape(value, keys, path, errors) {
  if (!isObject(value)) {
    errors.push(`${path} must be an object`);
    return false;
  }
  for (const key of keys) {
    if (!(key in value)) errors.push(`${path}.${key} is required`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) errors.push(`${path}.${key} is not allowed`);
  }
  return true;
}

function validateString(value, path, errors) {
  if (!isNonEmptyString(value)) errors.push(`${path} must be a non-empty string`);
}

function validateStringArray(value, path, errors, options = {}) {
  if (!Array.isArray(value)) {
    errors.push(`${path} must be an array of non-empty strings`);
    return;
  }
  if (options.minItems && value.length < options.minItems) {
    errors.push(`${path} must contain at least ${options.minItems} item(s)`);
  }
  if (options.unique && new Set(value).size !== value.length) {
    errors.push(`${path} must not contain duplicates`);
  }
  value.forEach((item, index) => validateString(item, `${path}[${index}]`, errors));
}

function validateAssessment(value, path, errors) {
  if (!validateShape(value, ["level", "reason"], path, errors)) return;
  if (!LEVELS.has(value.level)) errors.push(`${path}.level must be low, medium, or high`);
  validateString(value.reason, `${path}.reason`, errors);
}

function validateTime(value, errors) {
  const keys = [
    "expected_active_minutes", "checkpoint_after_minutes", "max_active_minutes",
    "max_inactivity_minutes", "max_attempts",
  ];
  if (!validateShape(value, keys, "time", errors)) return;
  for (const key of keys.filter((name) => name !== "max_attempts")) {
    if (!isPositiveNumber(value[key])) errors.push(`time.${key} must be a positive number`);
  }
  if (!Number.isInteger(value.max_attempts) || value.max_attempts < 1 || value.max_attempts > 2) {
    errors.push("time.max_attempts must be 1 or 2");
  }
  if (!keys.every((key) => key === "max_attempts" || isPositiveNumber(value[key]))) return;
  if (value.checkpoint_after_minutes > value.expected_active_minutes) {
    errors.push("time.checkpoint_after_minutes must not exceed expected_active_minutes");
  }
  if (value.expected_active_minutes > value.max_active_minutes) {
    errors.push("time.expected_active_minutes must not exceed max_active_minutes");
  }
}

export function validatePacket(packet) {
  const errors = [];
  if (!validateShape(packet, PACKET_KEYS, "packet", errors)) return errors;
  validateString(packet.id, "id", errors);
  if (isNonEmptyString(packet.id) && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(packet.id)) {
    errors.push("id must start with a letter and contain only letters, numbers, underscores, or hyphens");
  }
  if (!ROLES.has(packet.role)) errors.push("role is invalid");
  validateString(packet.goal, "goal", errors);
  if (validateShape(packet.context, ["facts", "files", "prior_failures"], "context", errors)) {
    validateStringArray(packet.context.facts, "context.facts", errors);
    validateStringArray(packet.context.files, "context.files", errors);
    validateStringArray(packet.context.prior_failures, "context.prior_failures", errors);
  }
  validateStringArray(packet.readable, "readable", errors);
  validateStringArray(packet.writable, "writable", errors);
  validatePathList(packet.readable, "readable", errors);
  validatePathList(packet.writable, "writable", errors, { writable: true });
  validateStringArray(packet.depends_on, "depends_on", errors, { unique: true });
  validateString(packet.contract, "contract", errors);
  validateStringArray(packet.constraints, "constraints", errors);
  validateStringArray(packet.done_when, "done_when", errors, { minItems: 1 });
  validateAssessment(packet.risk, "risk", errors);
  validateAssessment(packet.difficulty, "difficulty", errors);
  if (!LEVELS.has(packet.ambiguity)) errors.push("ambiguity must be low, medium, or high");
  validateTime(packet.time, errors);
  if (Array.isArray(packet.writable)) {
    packet.writable.forEach((path, index) => {
      if (typeof path !== "string") return;
      if (/[*?[\]]/.test(path)) {
        errors.push(`writable[${index}] must be an explicit file path, not a glob`);
      }
    });
    if (READ_ONLY_ROLES.has(packet.role) && packet.writable.length > 0) {
      errors.push(`${packet.role} must have an empty writable list`);
    }
  }
  return errors;
}

function dependsTransitively(packetsById, sourceId, targetId, visited = new Set()) {
  if (visited.has(sourceId)) return false;
  visited.add(sourceId);
  const packet = packetsById.get(sourceId);
  if (!packet || !Array.isArray(packet.depends_on)) return false;
  if (packet.depends_on.includes(targetId)) return true;
  return packet.depends_on.some((id) => dependsTransitively(packetsById, id, targetId, visited));
}

function detectCycle(packet, packetsById, visiting, visited, errors) {
  if (visiting.has(packet.id)) {
    errors.push(`${packet.id}: dependency cycle detected`);
    return;
  }
  if (visited.has(packet.id)) return;
  visiting.add(packet.id);
  for (const dependency of packet.depends_on) {
    const parent = packetsById.get(dependency);
    if (parent) detectCycle(parent, packetsById, visiting, visited, errors);
  }
  visiting.delete(packet.id);
  visited.add(packet.id);
}

function validateWriteOrdering(packets, packetsById, errors) {
  for (let left = 0; left < packets.length; left++) {
    for (let right = left + 1; right < packets.length; right++) {
      const first = packets[left];
      const second = packets[right];
      const firstPaths = first.writable.map(pathKey);
      const secondPaths = second.writable.map(pathKey);
      const overlap = firstPaths.filter((path) => secondPaths.includes(path));
      if (overlap.length === 0) continue;
      const ordered = dependsTransitively(packetsById, first.id, second.id)
        || dependsTransitively(packetsById, second.id, first.id);
      if (!ordered) {
        errors.push(`${first.id}/${second.id}: overlapping writable files need a dependency: ${overlap.join(", ")}`);
      }
    }
  }
}

export function validatePlan(packets) {
  if (!Array.isArray(packets)) return ["plan must be an array of packets"];
  const errors = [];
  const packetsById = new Map();
  packets.forEach((packet, index) => {
    const packetErrors = validatePacket(packet);
    errors.push(...packetErrors.map((error) => `packet[${index}]: ${error}`));
    if (!isObject(packet) || !isNonEmptyString(packet.id)) return;
    if (packetsById.has(packet.id)) errors.push(`${packet.id}: duplicate id`);
    packetsById.set(packet.id, packet);
  });
  for (const packet of packetsById.values()) {
    for (const dependency of packet.depends_on) {
      if (dependency === packet.id) errors.push(`${packet.id}: cannot depend on itself`);
      if (!packetsById.has(dependency)) errors.push(`${packet.id}: unknown dependency ${dependency}`);
    }
  }
  if (errors.length > 0) return errors;
  for (const packet of packets) detectCycle(packet, packetsById, new Set(), new Set(), errors);
  validateWriteOrdering(packets, packetsById, errors);
  return errors;
}

function createTask(packet) {
  const stored = clone(packet);
  stored.readable = normalizedPaths(stored.readable);
  stored.writable = normalizedPaths(stored.writable);
  return {
    packet: stored,
    state: "pending",
    attempt: 0,
    alias: null,
    lease: null,
    started_at: null,
    finished_at: null,
    stop_confirmed_at: null,
    last_transition_at: null,
    running_since: null,
    last_activity_at: null,
    active_ms: 0,
    total_active_ms: 0,
    checkpoint_requested_at: null,
    checkpoint_received_at: null,
    expected_exceeded_at: null,
    stall_noticed_at: null,
    pre_start: null,
    attention: [],
    history: [],
  };
}

function budgetFields({ preset, session, snapshot, preset_hash }) {
  const fields = { preset, session: session ?? null };
  if (preset !== "base" && snapshot) Object.assign(fields, { snapshot, preset_hash });
  return fields;
}

function hasManagedBudget(ledger) {
  return Boolean(ledger.preset && ledger.preset !== "base" && ledger.snapshot?.pools?.length !== 0);
}

export function createLedger(packets, options = {}) {
  const errors = validatePlan(packets);
  if (errors.length > 0) throw new Error(errors.join("\n"));
  const ledger = { version: 1, tasks: packets.map(createTask) };
  if (options.preset) Object.assign(ledger, budgetFields(options));
  return ledger;
}

// Budget checks measure usage asynchronously, so callers run checkStartBudget and pass the result in.
export async function checkStartBudget(ledger, event) {
  if (!hasManagedBudget(ledger) || event.type !== "start" || !isNonEmptyString(event.alias)) return undefined;
  const task = findTask(ledger, event.task_id);
  const sessionId = ledger.session ?? undefined;
  const aliasModels = sessionId ? sessionAliasModels(sessionId) : presetAliasModels(ledger.preset);
  if (event.lease !== undefined) return leaseAliasCheck(ledger, task, event, aliasModels);
  const aliasCheck = await checkAlias({
    presetName: sessionId ? undefined : ledger.preset,
    sessionId,
    alias: event.alias,
    role: task.packet.role,
  });
  return { ...aliasCheck, aliasModels };
}

function leaseAliasCheck(ledger, task, event, aliasModels) {
  const context = createContext();
  const lease = readLease(context, event.lease);
  if (!lease || Date.parse(lease.expires_at) <= context.now) {
    throw new Error(`${task.packet.id}: lease ${event.lease} is missing or expired`);
  }
  const holder = ledger.tasks.find((candidate) => candidate !== task
    && ["running", "blocked"].includes(candidate.state)
    && candidate.lease === event.lease);
  if (holder) throw new Error(`${task.packet.id}: lease ${event.lease} is already held by ${holder.packet.id}`);
  const mismatches = [
    [Boolean(ledger.session) && lease.session !== ledger.session, `session ${lease.session}, expected ${ledger.session}`],
    [lease.alias.toLowerCase() !== event.alias.toLowerCase(), `alias ${lease.alias}, expected ${event.alias}`],
    [lease.role !== task.packet.role, `role ${lease.role}, expected ${task.packet.role}`],
    [lease.task && lease.task !== event.task_id, `task ${lease.task}, expected ${event.task_id}`],
  ].filter(([mismatch]) => mismatch).map(([, message]) => message);
  if (mismatches.length > 0) {
    throw new Error(`${task.packet.id}: lease ${event.lease} mismatch: ${mismatches.join("; ")}`);
  }
  return {
    allowed: true,
    approved: true,
    fallback_eligible: true,
    alias: lease.alias,
    model: lease.model,
    pool: lease.pool,
    level: "ok",
    source: "lease",
    resets_at: null,
    aliasModels,
  };
}

function assertBudgetAllows(ledger, task, event, aliasCheck) {
  const { alias } = event;
  if (!hasManagedBudget(ledger)) return;
  if (!aliasCheck) throw new Error(`${task.packet.id}: ledger has a preset, so start needs an aliasCheck from checkStartBudget`);
  if (aliasCheck.alias.toLowerCase() !== alias.toLowerCase()) {
    throw new Error(`${task.packet.id}: alias check is for ${aliasCheck.alias}, start is for ${alias}`);
  }
  const { allowed, approved, fallback_eligible, pool, level, source, resets_at } = aliasCheck;
  if (event.fallback === true ? fallback_eligible === true : allowed) return;
  const until = resets_at ? `, until ${resets_at}` : "";
  const approvalNote = level === "reserve" && approved !== true ? "; needs approval" : "";
  throw new Error(`${task.packet.id}: alias ${alias} not allowed for ${task.packet.role}: pool ${pool} is ${level} (${source}${until})${approvalNote}`);
}

function timestamp(value, name = "at") {
  if (!isNonEmptyString(value) || !Number.isFinite(Date.parse(value))) {
    throw new Error(`${name} must be a valid ISO 8601 timestamp`);
  }
  return new Date(value).toISOString();
}

function milliseconds(value) {
  return Date.parse(value);
}

function findTask(ledger, id) {
  const task = ledger.tasks.find((candidate) => candidate.packet.id === id);
  if (!task) throw new Error(`Unknown task ${id}`);
  return task;
}

function requireState(task, states, eventType) {
  if (!states.includes(task.state)) {
    throw new Error(`${task.packet.id}: ${eventType} requires state ${states.join(" or ")}, got ${task.state}`);
  }
}

function requireOrdered(task, at) {
  if (task.last_transition_at && milliseconds(at) < milliseconds(task.last_transition_at)) {
    throw new Error(`${task.packet.id}: event timestamp precedes its last transition`);
  }
}

function appendHistory(task, event) {
  task.history.push(clone(event));
}

function removeAttention(task, action) {
  task.attention = task.attention.filter((item) => item !== action);
}

function addAttention(task, action) {
  if (!task.attention.includes(action)) task.attention.push(action);
}

function currentActiveMs(task, now) {
  if (task.state !== "running") return task.active_ms;
  const delta = milliseconds(now) - milliseconds(task.running_since);
  if (delta < 0) throw new Error(`${task.packet.id}: check time precedes its running interval`);
  return task.active_ms + delta;
}

function pauseActive(task, at) {
  const elapsed = currentActiveMs(task, at);
  task.total_active_ms += elapsed - task.active_ms;
  task.active_ms = elapsed;
  task.running_since = null;
}

function resetAttemptTimers(task, at) {
  task.active_ms = 0;
  task.running_since = at;
  task.last_activity_at = at;
  task.checkpoint_requested_at = null;
  task.checkpoint_received_at = null;
  task.expected_exceeded_at = null;
  task.stall_noticed_at = null;
  task.attention = [];
}

function dependencyComplete(task, parent) {
  if (parent.state === "succeeded") return true;
  if (!DEPENDENCY_TOLERANT_ROLES.has(task.packet.role)) return false;
  if (parent.state === "failed" || parent.state === "cancelled") return true;
  if (parent.state === "blocked") return ADVISING_ROLES.has(task.packet.role);
  return parent.state === "timed_out" && Boolean(parent.stop_confirmed_at);
}

function expectedDependencyStates(role) {
  if (ADVISING_ROLES.has(role)) return "succeeded, failed, cancelled, stopped, or blocked";
  if (DEPENDENCY_TOLERANT_ROLES.has(role)) return "succeeded, failed, cancelled, or stopped";
  return "succeeded";
}

function assertDependenciesComplete(ledger, task) {
  for (const dependency of task.packet.depends_on) {
    const parent = findTask(ledger, dependency);
    if (dependencyComplete(task, parent)) continue;
    throw new Error(`${task.packet.id}: dependency ${dependency} is ${parent.state}, not ${expectedDependencyStates(task.packet.role)}`);
  }
}

function ownsWrites(task) {
  return task.state === "running" || (task.state === "timed_out" && !task.stop_confirmed_at);
}

function assertWriteAvailable(ledger, task) {
  const owners = ledger.tasks.filter((candidate) => ownsWrites(candidate) && candidate !== task);
  for (const other of owners) {
    const owned = new Set(other.packet.writable.map(pathKey));
    const overlap = task.packet.writable.filter((path) => owned.has(pathKey(path)));
    if (overlap.length > 0) {
      throw new Error(`${task.packet.id}: files owned by ${other.packet.id}: ${overlap.join(", ")}`);
    }
  }
}

function ledgerAliasModels(ledger, aliasCheck) {
  return ledger.preset ? aliasCheck?.aliasModels : undefined;
}

function assertReviewerAlias(ledger, task, alias, aliasCheck) {
  if (!REVIEWING_ROLES.has(task.packet.role)) return;
  assertNotWriter(ledger, { taskId: task.packet.id, dependsOn: task.packet.depends_on, alias, label: "reviewer" }, aliasCheck);
}

// Walks every dependency upstream and refuses an alias or Model that wrote any of them.
function assertNotWriter(ledger, { taskId, dependsOn, alias, label }, aliasCheck) {
  const aliasModels = ledgerAliasModels(ledger, aliasCheck);
  const checkedModel = aliasModels?.[alias.toLowerCase()];
  const tasksById = new Map(ledger.tasks.map((candidate) => [candidate.packet.id, candidate]));
  const visited = new Set();
  const queue = [...dependsOn];
  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);
    const dependency = tasksById.get(id);
    if (!dependency) continue;
    queue.push(...dependency.packet.depends_on);
    if (dependency.packet.writable.length === 0) continue;
    const writerAliases = dependency.history
      .filter((past) => past.type === "start" && !past.rejected)
      .map((past) => past.alias);
    if (writerAliases.some((writer) => writer.toLowerCase() === alias.toLowerCase())) {
      throw new Error(`${taskId}: alias ${alias} wrote dependency ${id}; ${label}s must use another alias`);
    }
    const sameModelWriter = writerAliases.find((writer) => {
      const writerModel = aliasModels?.[writer.toLowerCase()];
      return checkedModel && writerModel && isSameModel(writerModel, checkedModel);
    });
    if (sameModelWriter) {
      throw new Error(`${taskId}: ${label} alias ${alias} uses model ${checkedModel}, same as writer ${sameModelWriter} of ${id}`);
    }
  }
}

// An adviser differs from each asker's current attempt and, when the asker reviews, from the work it reviews.
function assertAdviserAlias(ledger, task, alias, aliasCheck) {
  if (!ADVISING_ROLES.has(task.packet.role)) return;
  for (const id of task.packet.depends_on) {
    const asker = findTask(ledger, id);
    assertNotAsker(ledger, { taskId: task.packet.id, asker, alias }, aliasCheck);
    if (!REVIEWING_ROLES.has(asker.packet.role)) continue;
    assertNotWriter(ledger, { taskId: task.packet.id, dependsOn: asker.packet.depends_on, alias, label: "adviser" }, aliasCheck);
  }
}

function assertNotAsker(ledger, { taskId, asker, alias }, aliasCheck) {
  const latest = asker.history.findLast((past) => past.type === "start" && !past.rejected);
  if (!latest) return;
  if (latest.alias.toLowerCase() === alias.toLowerCase()) {
    throw new Error(`${taskId}: alias ${alias} ran dependency ${asker.packet.id}; advisers must use another alias`);
  }
  const aliasModels = ledgerAliasModels(ledger, aliasCheck);
  const adviserModel = aliasModels?.[alias.toLowerCase()];
  const askerModel = aliasModels?.[latest.alias.toLowerCase()];
  if (adviserModel && askerModel && isSameModel(askerModel, adviserModel)) {
    throw new Error(`${taskId}: adviser alias ${alias} uses model ${adviserModel}, same as asker ${latest.alias} of ${asker.packet.id}`);
  }
}

function startTask(ledger, task, event, at, aliasCheck) {
  requireState(task, [...RESTARTABLE_STATES], "start");
  if (task.attempt >= task.packet.time.max_attempts) {
    throw new Error(`${task.packet.id}: maximum attempts exhausted`);
  }
  if (task.state === "timed_out" && !task.stop_confirmed_at) {
    throw new Error(`${task.packet.id}: host has not confirmed that the timed-out agent stopped`);
  }
  if (!isNonEmptyString(event.alias)) throw new Error("start.alias is required");
  if (event.lease !== undefined && !isNonEmptyString(event.lease)) throw new Error("start.lease must be a non-empty string");
  requireOrdered(task, at);
  assertDependenciesComplete(ledger, task);
  assertWriteAvailable(ledger, task);
  assertReviewerAlias(ledger, task, event.alias, aliasCheck);
  assertAdviserAlias(ledger, task, event.alias, aliasCheck);
  assertBudgetAllows(ledger, task, event, aliasCheck);
  task.pre_start = Object.fromEntries(PRE_START_FIELDS.map((field) => [field, clone(task[field])]));
  task.attempt += 1;
  task.state = "running";
  task.alias = event.alias;
  task.lease = event.lease ?? null;
  task.started_at ??= at;
  task.finished_at = null;
  task.stop_confirmed_at = null;
  task.last_transition_at = at;
  resetAttemptTimers(task, at);
}

function validateCheckpoint(checkpoint) {
  if (!isObject(checkpoint)) throw new Error("checkpoint must be an object");
  for (const field of CHECKPOINT_FIELDS) {
    if (!(field in checkpoint)) throw new Error(`checkpoint.${field} is required`);
  }
  for (const field of CHECKPOINT_FIELDS.filter((name) => !["unknowns", "revised_active_minutes"].includes(name))) {
    if (!isNonEmptyString(checkpoint[field])) throw new Error(`checkpoint.${field} must be a non-empty string`);
  }
  if (!Array.isArray(checkpoint.unknowns) || !checkpoint.unknowns.every(isNonEmptyString)) {
    throw new Error("checkpoint.unknowns must be an array of non-empty strings");
  }
  if (typeof checkpoint.revised_active_minutes !== "number" || checkpoint.revised_active_minutes < 0) {
    throw new Error("checkpoint.revised_active_minutes must be a non-negative number");
  }
}

function recordActivity(task, event, at) {
  requireState(task, ["running"], event.type);
  if (milliseconds(at) < milliseconds(task.last_activity_at)) {
    throw new Error(`${task.packet.id}: activity timestamp precedes the last activity`);
  }
  task.last_activity_at = at;
  task.stall_noticed_at = null;
  removeAttention(task, "request_activity");
  if (event.type === "checkpoint") {
    validateCheckpoint(event.checkpoint);
    task.checkpoint_received_at = at;
    removeAttention(task, "request_checkpoint");
  }
}

function blockTask(task, event, at) {
  requireState(task, ["running"], "block");
  if (!isNonEmptyString(event.reason)) throw new Error("block.reason is required");
  requireOrdered(task, at);
  pauseActive(task, at);
  task.state = "blocked";
  task.last_transition_at = at;
}

function resumeTask(task, at) {
  requireState(task, ["blocked"], "resume");
  requireOrdered(task, at);
  task.state = "running";
  task.running_since = at;
  task.last_activity_at = at;
  task.last_transition_at = at;
  task.stall_noticed_at = null;
  removeAttention(task, "request_activity");
}

function rejectTask(task, event, at) {
  requireState(task, ["running"], "reject");
  if (!isNonEmptyString(event.reason)) throw new Error("reject.reason is required");
  if (!task.pre_start) {
    throw new Error(`${task.packet.id}: no start snapshot; the ledger predates reject support`);
  }
  requireOrdered(task, at);
  const sawActivity = milliseconds(task.last_activity_at) > milliseconds(task.running_since);
  if (task.checkpoint_received_at || sawActivity
    || currentActiveMs(task, at) > REJECT_WINDOW_MINUTES * MINUTE_MS) {
    throw new Error(`${task.packet.id}: reject only applies before the agent ran; record fail`);
  }
  for (const field of PRE_START_FIELDS) task[field] = clone(task.pre_start[field]);
  task.pre_start = null;
  task.attempt -= 1;
  task.last_transition_at = at;
  const startEntry = task.history.findLast((entry) => entry.type === "start");
  if (startEntry) startEntry.rejected = true;
}

function finishTask(task, event, at) {
  const stoppedTimeout = event.type === "cancel" && task.state === "timed_out" && Boolean(task.stop_confirmed_at);
  if (!stoppedTimeout) {
    const allowed = event.type === "cancel" ? ["pending", "running", "blocked"] : ["running"];
    requireState(task, allowed, event.type);
  }
  requireOrdered(task, at);
  if (task.state === "running") pauseActive(task, at);
  task.state = { succeed: "succeeded", fail: "failed", cancel: "cancelled" }[event.type];
  task.finished_at = at;
  task.last_transition_at = at;
  task.attention = [];
}

function confirmStop(task, at) {
  requireState(task, ["timed_out"], "confirm_stop");
  if (task.stop_confirmed_at) throw new Error(`${task.packet.id}: stop is already confirmed`);
  requireOrdered(task, at);
  task.stop_confirmed_at = at;
  task.last_transition_at = at;
}

function extendTask(task, event) {
  requireState(task, ["running", "blocked"], "extend");
  if (!isPositiveNumber(event.max_active_minutes)) {
    throw new Error("extend.max_active_minutes must be a positive number");
  }
  if (event.max_active_minutes <= task.packet.time.max_active_minutes) {
    throw new Error("extend.max_active_minutes must exceed the current maximum");
  }
  if (!isNonEmptyString(event.reason)) throw new Error("extend.reason is required");
  requireOrdered(task, event.at);
  const activeMs = currentActiveMs(task, event.at);
  if (activeMs >= task.packet.time.max_active_minutes * MINUTE_MS) {
    throw new Error(`${task.packet.id}: maximum active time was already reached`);
  }
  if (task.lease) {
    try {
      renewLease(task.lease, {
        now: event.at,
        maxActiveMinutes: event.max_active_minutes,
        activeMinutes: activeMs / MINUTE_MS,
      });
    } catch (error) {
      const unknown = `unknown lease ${task.lease}`;
      const busy = `lease ${task.lease} slot busy; extend recorded without renewing`;
      if (error.message !== unknown && error.message !== busy) throw error;
      event.warning = error.message;
    }
  }
  task.packet.time.max_active_minutes = event.max_active_minutes;
}

function recordDecision(task, event) {
  requireState(task, ["running", "blocked"], "decision");
  if (!isNonEmptyString(event.action) || !task.attention.includes(event.action)) {
    throw new Error("decision.action must name a pending attention item");
  }
  if (!isNonEmptyString(event.decision) || !isNonEmptyString(event.reason)) {
    throw new Error("decision.decision and decision.reason are required");
  }
  removeAttention(task, event.action);
}

export function applyEvent(ledger, event, { aliasCheck } = {}) {
  if (!isObject(event) || !isNonEmptyString(event.type) || !isNonEmptyString(event.task_id)) {
    throw new Error("event.type and event.task_id are required");
  }
  const task = findTask(ledger, event.task_id);
  const at = timestamp(event.at ?? new Date().toISOString());
  const normalized = { ...clone(event), at };
  if (event.type === "start") startTask(ledger, task, normalized, at, aliasCheck);
  else if (["activity", "checkpoint"].includes(event.type)) recordActivity(task, normalized, at);
  else if (event.type === "block") blockTask(task, normalized, at);
  else if (event.type === "reject") rejectTask(task, normalized, at);
  else if (event.type === "resume") resumeTask(task, at);
  else if (["succeed", "fail", "cancel"].includes(event.type)) finishTask(task, normalized, at);
  else if (event.type === "confirm_stop") confirmStop(task, at);
  else if (event.type === "extend") extendTask(task, normalized);
  else if (event.type === "decision") recordDecision(task, normalized);
  else throw new Error(`Unknown event type ${event.type}`);
  if (event.type !== "activity") appendHistory(task, normalized);
  return ledger;
}

function action(type, task, at, activeMs) {
  return {
    type,
    task_id: task.packet.id,
    at,
    attempt: task.attempt,
    active_minutes: Number((activeMs / MINUTE_MS).toFixed(3)),
  };
}

function emitAction(actions, task, type, at, activeMs) {
  addAttention(task, type);
  appendHistory(task, { type, task_id: task.packet.id, at, attempt: task.attempt });
  actions.push(action(type, task, at, activeMs));
}

function superviseTask(task, now, actions) {
  if (task.state !== "running") return;
  const activeMs = currentActiveMs(task, now);
  const time = task.packet.time;
  if (activeMs >= time.max_active_minutes * MINUTE_MS) {
    pauseActive(task, now);
    task.state = "timed_out";
    task.finished_at = now;
    task.stop_confirmed_at = null;
    task.last_transition_at = now;
    task.attention = [];
    appendHistory(task, { type: "stop_task", task_id: task.packet.id, at: now, attempt: task.attempt });
    actions.push(action("stop_task", task, now, task.active_ms));
    return;
  }
  if (!task.checkpoint_received_at && !task.checkpoint_requested_at
    && activeMs >= time.checkpoint_after_minutes * MINUTE_MS) {
    task.checkpoint_requested_at = now;
    emitAction(actions, task, "request_checkpoint", now, activeMs);
    return;
  }
  if (!task.expected_exceeded_at && activeMs >= time.expected_active_minutes * MINUTE_MS) {
    task.expected_exceeded_at = now;
    emitAction(actions, task, "budget_exceeded", now, activeMs);
    return;
  }
  const inactiveMs = milliseconds(now) - milliseconds(task.last_activity_at);
  if (inactiveMs < 0) throw new Error(`${task.packet.id}: check time precedes its last activity`);
  if (!task.stall_noticed_at && inactiveMs >= time.max_inactivity_minutes * MINUTE_MS) {
    task.stall_noticed_at = now;
    emitAction(actions, task, "request_activity", now, activeMs);
  }
}

export function supervise(ledger, nowValue = new Date().toISOString()) {
  const now = timestamp(nowValue, "now");
  const actions = [];
  for (const task of ledger.tasks) superviseTask(task, now, actions);
  return actions;
}

function statusAttention(task) {
  const attention = [...task.attention];
  if (task.state === "timed_out" && !task.stop_confirmed_at && !attention.includes("confirm_stop")) {
    attention.push("confirm_stop");
  }
  return attention;
}

export function ledgerStatus(ledger, nowValue = new Date().toISOString()) {
  const now = timestamp(nowValue, "now");
  return {
    version: ledger.version,
    tasks: ledger.tasks.map((task) => ({
      id: task.packet.id,
      state: task.state,
      attempt: task.attempt,
      alias: task.alias,
      active_minutes: Number((currentActiveMs(task, now) / MINUTE_MS).toFixed(3)),
      total_active_minutes: Number(((task.total_active_ms + currentActiveMs(task, now) - task.active_ms) / MINUTE_MS).toFixed(3)),
      attention: statusAttention(task),
      writable: ownsWrites(task) ? [...task.packet.writable] : [],
    })),
  };
}

function readJson(path, originalPath = path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.path) error.message = error.message.split(path).join(originalPath);
    throw error;
  }
}

function writeJson(path, value, originalPath = path) {
  try {
    mkdirSync(dirname(resolve(path)), { recursive: true });
    const temporary = `${path}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    renameWithRetry(temporary, path);
  } catch (error) {
    if (error.path) error.message = error.message.split(path).join(originalPath);
    throw error;
  }
}

function nowArgument(args) {
  if (args.length === 0) return new Date().toISOString();
  if (args.length === 2 && args[0] === "--now") return args[1];
  throw new Error(`Invalid --now arguments\n${USAGE}`);
}

function splitBudgetFlags(args) {
  const rest = [];
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === "--routing") throw new Error("--routing was replaced by --session <id>");
    if (flag !== "--preset" && flag !== "--session") {
      rest.push(flag);
      continue;
    }
    if (args[index + 1] === undefined) throw new Error(`${flag} needs a value`);
    options[flag.slice(2)] = args[++index];
  }
  return { rest, options: withSessionPreset(options) };
}

// A session implies its preset; naming a different one would leave the ledger inconsistent.
function withSessionPreset(options) {
  if (!options.session) return options;
  const bound = sessionSnapshot(options.session);
  if (options.preset && options.preset !== bound.preset) {
    throw new Error(`--preset ${options.preset} does not match session ${options.session} preset ${bound.preset}`);
  }
  return { ...options, ...bound };
}

export async function runLedgerCommand(argv, { cwd = process.cwd() } = {}) {
  const [command, ...args] = argv;
  const stdout = [];
  const stderr = [];
  const fromCwd = (path) => resolve(cwd, path);
  const readAtCwd = (path) => readJson(fromCwd(path), path);
  const result = (exit) => ({ exit, stdout: stdout.join("\n"), stderr: stderr.join("\n") });
  try {
    if (command === "validate" && args.length === 1) {
      const errors = validatePacket(readAtCwd(args[0]));
      if (errors.length > 0) throw new Error(errors.join("\n"));
      stdout.push("VALID");
      return result(0);
    }
    if (command === "init" && args.length >= 2) {
      const ledgerPath = fromCwd(args[0]);
      if (existsSync(ledgerPath)) throw new Error(`Ledger already exists: ${args[0]}`);
      const { rest, options } = splitBudgetFlags(args.slice(1));
      if (rest.length === 0) throw new Error(`init needs at least one packet
${USAGE}`);
      writeJson(ledgerPath, createLedger(rest.map(readAtCwd), options), args[0]);
      if (options.session) registerSessionLedger(createContext(), options.session, ledgerPath);
      stdout.push(`Initialized ${rest.length} task(s)`);
      return result(0);
    }
    if (command === "add" && args.length >= 2) {
      const ledgerPath = fromCwd(args[0]);
      if (!existsSync(ledgerPath)) throw new Error(`Ledger does not exist: ${args[0]}`);
      const ledger = readAtCwd(args[0]);
      const { rest, options } = splitBudgetFlags(args.slice(1));
      const packets = rest.map(readAtCwd);
      const existing = ledger.tasks.map((task) => task.packet);
      const errors = validatePlan([...existing, ...packets]);
      if (errors.length > 0) throw new Error(errors.join("\n"));
      ledger.tasks.push(...packets.map(createTask));
      if (options.preset && !ledger.preset) Object.assign(ledger, budgetFields(options));
      writeJson(ledgerPath, ledger, args[0]);
      const sessionId = options.session ?? ledger.session;
      if (sessionId) registerSessionLedger(createContext(), sessionId, ledgerPath);
      stdout.push(`Added ${packets.length} task(s)`);
      return result(0);
    }
    if (command === "record" && args.length === 2) {
      const ledgerPath = fromCwd(args[0]);
      const ledger = readAtCwd(args[0]);
      const event = args[1].startsWith(INLINE_JSON_PREFIX) ? JSON.parse(args[1]) : readAtCwd(args[1]);
      applyEvent(ledger, event, { aliasCheck: await checkStartBudget(ledger, event) });
      writeJson(ledgerPath, ledger, args[0]);
      stdout.push(`Recorded ${event.type}`);
      const recorded = event.type === "activity" ? null : ledger.tasks.find((task) => task.packet.id === event.task_id)?.history.at(-1);
      if (recorded?.warning) stderr.push(`warning: ${recorded.warning}`);
      return result(0);
    }
    if (command === "check" && args.length >= 1) {
      const ledgerPath = fromCwd(args[0]);
      const ledger = readAtCwd(args[0]);
      const actions = supervise(ledger, nowArgument(args.slice(1)));
      writeJson(ledgerPath, ledger, args[0]);
      stdout.push(JSON.stringify(actions));
      return result(0);
    }
    if (command === "status" && args.length >= 1) {
      stdout.push(JSON.stringify(ledgerStatus(readAtCwd(args[0]), nowArgument(args.slice(1)))));
      return result(0);
    }
    throw new Error(USAGE);
  } catch (error) {
    if (error instanceof Ask) {
      stdout.push(JSON.stringify({ ask: error.message, candidates: error.candidates }));
      return result(2);
    }
    stderr.push(`ERROR: ${error.message}`);
    return result(1);
  }
}

async function main() {
  const result = await runLedgerCommand(process.argv.slice(2));
  if (result.stdout) console.log(result.stdout);
  if (result.stderr) console.error(result.stderr);
  // A timed-out usage adapter may still hold handles; exit explicitly.
  process.exit(result.exit);
}

function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isCliEntry()) await main();
