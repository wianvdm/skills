// Server-owned session heartbeats: per-instance atomic files, ownership and liveness.

import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { isObject, isValidDate, readStateFile, stateFileName, warn, writeStateFile } from "./state.mjs";

export const HEARTBEAT_MS = 30000;
export const HEARTBEAT_STALE_FACTOR = 4;
const FOLDER = "heartbeats";
const JSON_SUFFIX = ".json";

export function heartbeatIntervalMs(env = process.env) {
  const configured = env.ORCHESTRATE_HEARTBEAT_MS;
  return /^\d+$/.test(configured ?? "") && Number(configured) > 0 ? Number(configured) : HEARTBEAT_MS;
}

export function heartbeatFolderPath(context, sessionId) {
  return join(context.stateDir, FOLDER, stateFileName(sessionId).slice(0, -JSON_SUFFIX.length));
}

export function heartbeatPath(context, sessionId, instance) {
  return join(heartbeatFolderPath(context, sessionId), `${instance}${JSON_SUFFIX}`);
}

function validHeartbeat(heartbeat, sessionId) {
  return heartbeat.session === sessionId && typeof heartbeat.instance === "string" && heartbeat.instance.length > 0
    && Number.isInteger(heartbeat.pid) && typeof heartbeat.harness === "string"
    && isValidDate(heartbeat.started_at) && isValidDate(heartbeat.at) && typeof heartbeat.ended === "boolean";
}

function readHeartbeatFile(context, path, sessionId) {
  let heartbeat;
  try {
    heartbeat = readStateFile(context, path);
  } catch (error) {
    warn(context, error.message);
    return null;
  }
  if (!heartbeat) return null;
  if (!isObject(heartbeat) || !validHeartbeat(heartbeat, sessionId)) {
    warn(context, `ignored malformed ${path}`);
    return null;
  }
  return heartbeat;
}

function readHeartbeats(context, sessionId) {
  const folder = heartbeatFolderPath(context, sessionId);
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code !== "ENOENT") warn(context, `ignored unreadable ${folder}: ${error.message}`);
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(JSON_SUFFIX))
    .map((entry) => readHeartbeatFile(context, join(folder, entry.name), sessionId))
    .filter(Boolean);
}

export function readHeartbeat(context, sessionId) {
  const active = readHeartbeats(context, sessionId).filter((heartbeat) => !heartbeat.ended);
  active.sort((left, right) => Date.parse(right.started_at) - Date.parse(left.started_at)
    || right.instance.localeCompare(left.instance));
  return active[0] ?? null;
}

export function nextBindStartedAt(context, sessionId, instance) {
  const startedAt = readHeartbeats(context, sessionId).reduce(
    (latest, heartbeat) => heartbeat.instance === instance
      ? latest
      : Math.max(latest, Date.parse(heartbeat.started_at) + 1),
    Date.now(),
  );
  return new Date(startedAt).toISOString();
}

export function classifyHeartbeat(heartbeat, now, env = process.env) {
  if (!heartbeat || heartbeat.ended) return "unmanaged";
  const age = now - Date.parse(heartbeat.at);
  return age > heartbeatIntervalMs(env) * HEARTBEAT_STALE_FACTOR ? "orphaned" : "live";
}

export function describeHeartbeat(heartbeat, now, env = process.env) {
  const liveness = classifyHeartbeat(heartbeat, now, env);
  const server = liveness === "unmanaged" ? null : {
    instance: heartbeat.instance,
    pid: heartbeat.pid,
    harness: heartbeat.harness,
    at: heartbeat.at,
  };
  return { liveness, server };
}

export function writeHeartbeat(context, heartbeat) {
  writeStateFile(heartbeatPath(context, heartbeat.session, heartbeat.instance), heartbeat);
}

export function deleteHeartbeat(context, sessionId) {
  const path = heartbeatFolderPath(context, sessionId);
  let existed = false;
  try {
    rmSync(path, { recursive: true });
    existed = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return existed;
}
