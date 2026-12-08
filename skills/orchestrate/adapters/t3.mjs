// Usage adapter for T3 provider caches. Source = instance id, read from <cache dir>/<source>.json.
// Cache dir: env ORCHESTRATE_T3_CACHE_DIR, else <home>/.t3/caches.
// Reads usageLimits: checkedAt -> checked_at, windows[].id -> id, usedPercent -> used_percent, resetsAt -> resets_at, windowDurationMins -> window_minutes.
// Returns null when the file is missing or unreadable, usageLimits is absent, or usageLimits.unavailable is set.
// discover(provider) reads the same file for the model catalogue: instanceId, enabled, status, auth.status, checkedAt, models[].slug, models[].aliases, models[].capabilities.optionDescriptors. Nothing else is read, so auth.email and usageLimits never leave this module through it.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

function cacheDir() {
  return process.env.ORCHESTRATE_T3_CACHE_DIR ?? join(homedir(), ".t3", "caches");
}

async function readCache(instanceId) {
  try {
    return JSON.parse(await readFile(join(cacheDir(), `${instanceId}.json`), "utf8"));
  } catch {
    return null;
  }
}

function stateDbPath() {
  return process.env.ORCHESTRATE_T3_STATE_DB ?? join(homedir(), ".t3", "userdata", "statev2.sqlite");
}

const TOOL_TYPES = new Set(["command_execution", "dynamic_tool", "file_change", "subagent", "web_search", "user_input_request"]);
const TOKEN_FIELDS = ["cache_read", "cache_write", "input", "output"];
const TOKEN_USAGE_KEYS = ["cachedInputTokens", "cacheCreationTokens", "inputTokens", "outputTokens"];

function tokenCount(usage, key) {
  const value = usage?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function turnUsage(payload) {
  try {
    return JSON.parse(payload)?.turnTokenUsage ?? null;
  } catch {
    return null;
  }
}

function usageRows(db, threadId, since, until) {
  const conditions = ["t.thread_id = ?"];
  const parameters = [threadId];
  if (since !== undefined) {
    conditions.push("(t.completed_at IS NULL OR t.completed_at >= ?)");
    parameters.push(since);
  }
  if (until !== undefined) {
    conditions.push("t.started_at <= ?");
    parameters.push(until);
  }
  return db.prepare(`
    SELECT t.provider_turn_id, t.status, t.started_at, t.completed_at,
      t.payload_json AS turn_payload, i.type AS item_type
    FROM orchestration_v2_projection_provider_turns t
    LEFT JOIN orchestration_v2_projection_turn_items i
      ON i.thread_id = t.thread_id AND i.provider_turn_id = t.provider_turn_id
    WHERE ${conditions.join(" AND ")}
    ORDER BY t.started_at, t.provider_turn_id, i.ordinal
  `).all(...parameters);
}

function emptyUsage() {
  return { turns: 0, tool_calls: 0, cache_read: 0, cache_write: 0, input: 0, output: 0, started_at: null, completed_at: null, wall_s: 0, incomplete: 0 };
}

function summarizeUsage(rows) {
  if (rows.length === 0) return null;
  const result = emptyUsage();
  const seen = new Set();
  let hasUsage = false;
  for (const row of rows) {
    if (!seen.has(row.provider_turn_id)) {
      seen.add(row.provider_turn_id);
      result.turns++;
      const usage = turnUsage(row.turn_payload);
      if (usage && TOKEN_USAGE_KEYS.some((key) => Object.hasOwn(usage, key))) hasUsage = true;
      const cacheRead = tokenCount(usage, "cachedInputTokens");
      const cacheWrite = tokenCount(usage, "cacheCreationTokens");
      result.cache_read += cacheRead;
      result.cache_write += cacheWrite;
      result.input += Math.max(0, tokenCount(usage, "inputTokens") - cacheRead - cacheWrite);
      result.output += tokenCount(usage, "outputTokens");
      if (!usage || row.status !== "completed" || !row.completed_at) result.incomplete++;
      if (!result.started_at || row.started_at < result.started_at) result.started_at = row.started_at;
      if (row.completed_at && (!result.completed_at || row.completed_at > result.completed_at)) result.completed_at = row.completed_at;
    }
    if (row.item_type && TOOL_TYPES.has(row.item_type)) result.tool_calls++;
  }
  // Providers such as pi record no turnTokenUsage: unknown tokens, not zero.
  if (!hasUsage) for (const field of TOKEN_FIELDS) result[field] = null;
  result.wall_s = Math.max(0, (Date.parse(result.completed_at) - Date.parse(result.started_at)) / 1000);
  if (!Number.isFinite(result.wall_s)) result.wall_s = 0;
  return result;
}

// Reads child or orchestrator token usage from a private, read-only host DB connection.
export async function readThreadUsage(threadId, { since, until } = {}) {
  let db;
  try {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(stateDbPath(), { readOnly: true });
    return summarizeUsage(usageRows(db, threadId, since, until));
  } finally {
    try {
      db?.close();
    } catch {
      // A close failure cannot turn a best-effort metrics read into a failed release.
    }
  }
}

export async function readUsage(source) {
  const limits = (await readCache(source))?.usageLimits;
  if (!limits || limits.unavailable || !Array.isArray(limits.windows)) return null;
  return {
    checked_at: limits.checkedAt,
    windows: limits.windows.map((window) => ({
      id: window.id,
      used_percent: window.usedPercent,
      resets_at: window.resetsAt,
      window_minutes: window.windowDurationMins,
    })),
  };
}

const INSTANCE_ID_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const CATALOGUE = "catalogue";
const SELECT_OPTION = "select";
const BOOLEAN_OPTION = "boolean";

function unusableReason(cache) {
  if (cache.enabled !== true || cache.status !== "ready") return "disabled";
  return cache.auth?.status === "authenticated" ? null : "not authenticated";
}

// select descriptors list their option ids; boolean ones are true or false.
function offeredOptions(descriptors) {
  const entries = (Array.isArray(descriptors) ? descriptors : []).flatMap((descriptor) => {
    if (typeof descriptor?.id !== "string") return [];
    if (descriptor.type === BOOLEAN_OPTION) return [[descriptor.id, BOOLEAN_OPTION]];
    if (descriptor.type !== SELECT_OPTION || !Array.isArray(descriptor.options)) return [];
    return [[descriptor.id, descriptor.options.map((option) => option?.id).filter((id) => typeof id === "string")]];
  });
  return Object.fromEntries(entries);
}

function discoveredModel(model) {
  if (typeof model?.slug !== "string") return [];
  return [{
    id: model.slug,
    aliases: (Array.isArray(model.aliases) ? model.aliases : []).filter((alias) => typeof alias === "string"),
    options: offeredOptions(model.capabilities?.optionDescriptors),
  }];
}

// Returns null when no cache file answers for this provider or the file has no catalogue; an unusable instance offers no models.
export async function discover(provider) {
  if (!INSTANCE_ID_PATTERN.test(provider)) return null;
  const cache = await readCache(provider);
  if (!Array.isArray(cache?.models)) return null;
  const answer = { source: "t3", checked_at: typeof cache.checkedAt === "string" ? cache.checkedAt : null, kind: CATALOGUE };
  const reason = unusableReason(cache);
  if (reason) return { ...answer, models: [], reason };
  return { ...answer, models: cache.models.flatMap(discoveredModel) };
}
