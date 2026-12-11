// Lazy state maintenance run before a new session is created.

import { readdirSync, readFileSync, rmdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

import { takeReclaimableAside, withReclaimLock } from "./leases.mjs";
import { cleanupHistory } from "./history.mjs";
import { HEARTBEAT_STALE_FACTOR, classifyHeartbeat, heartbeatFolderPath, heartbeatIntervalMs, readHeartbeat } from "./heartbeat.mjs";
import { BUSY_CODES, DAY_MS, HOUR_MS, SCHEMA_VERSION, STATE_FOLDERS, decodeStateFileKey, isObject, isValidDate, removeStateFile, stateFilePath, warn } from "./state.mjs";

export const SESSION_IDLE_DAYS = 3;
const TEMP_FILE_SUFFIX = ".tmp";
const RECLAIM_SUFFIX = ".reclaim";
const JSON_SUFFIX = ".json";
const RATE_LIMIT_MEMORY_MS = 2 * HOUR_MS;

function readJson(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function deleteFile(context, path, ignoredCodes = []) {
  try {
    (context.removeFile ?? removeStateFile)(path);
  } catch (error) {
    if (error.code === "ENOENT" || ignoredCodes.includes(error.code)) return;
    warn(context, `could not delete ${path}: ${error.message}`);
  }
}

function entries(path) {
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

function deleteExpiredEntries(context, folder, field) {
  for (const entry of entries(join(context.stateDir, folder))) {
    if (!entry.isFile() || !entry.name.endsWith(JSON_SUFFIX)) continue;
    const path = join(context.stateDir, folder, entry.name);
    if (decodeStateFileKey(context, folder, entry.name) === null) continue;
    const value = readJson(path);
    if (value && isValidDate(value[field]) && Date.parse(value[field]) <= context.now) deleteFile(context, path);
  }
}

function deleteExpiredTrips(context) {
  for (const entry of entries(join(context.stateDir, "trips"))) {
    if (!entry.isFile() || !entry.name.endsWith(JSON_SUFFIX)) continue;
    const path = join(context.stateDir, "trips", entry.name);
    if (decodeStateFileKey(context, "trips", entry.name) === null) continue;
    const trip = readJson(path);
    if (!trip || !isValidDate(trip.until) || Date.parse(trip.until) > context.now) continue;
    const remembering = trip.kind === "rate_limit" && isValidDate(trip.at) && Date.parse(trip.at) + RATE_LIMIT_MEMORY_MS > context.now;
    if (!remembering) deleteFile(context, path);
  }
}

function leaseFiles(context) {
  const root = join(context.stateDir, "leases");
  return entries(root).flatMap((pool) => {
    if (!pool.isDirectory()) return [];
    return entries(join(root, pool.name)).flatMap((entry) => {
      const isLease = entry.isFile() && (entry.name.endsWith(JSON_SUFFIX) || entry.name.endsWith(RECLAIM_SUFFIX));
      return isLease ? [join(root, pool.name, entry.name)] : [];
    });
  });
}

function deleteExpiredLease(context, path) {
  try {
    if (!path.endsWith(JSON_SUFFIX)) {
      deleteFile(context, path, BUSY_CODES);
      return;
    }
    withReclaimLock(context, path, () => takeReclaimableAside(context, path));
  } catch (error) {
    if (error.code === "ENOENT" || BUSY_CODES.includes(error.code)) return;
    warn(context, `could not delete ${error.statePath ?? path}: ${error.message}`);
  }
}

function deleteExpiredLeases(context) {
  const liveSessions = new Set();
  for (const path of leaseFiles(context)) {
    const lease = readJson(path);
    if (!lease || !isValidDate(lease.expires_at)) continue;
    if (Date.parse(lease.expires_at) <= context.now) deleteExpiredLease(context, path);
    else if (typeof lease.session === "string") liveSessions.add(lease.session);
  }
  return liveSessions;
}

function deleteOldTemporaryFiles(context, directory) {
  for (const entry of entries(directory)) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      deleteOldTemporaryFiles(context, path);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(TEMP_FILE_SUFFIX)) continue;
    try {
      // context.statFile replaces the stat in tests.
      if (context.now - (context.statFile ?? statSync)(path).mtimeMs > HOUR_MS) deleteFile(context, path);
    } catch (error) {
      if (error.code === "ENOENT") continue;
      warn(context, `could not delete ${path}: ${error.message}`);
    }
  }
}

function deleteIdleSessions(context, liveSessions) {
  const cutoff = SESSION_IDLE_DAYS * DAY_MS;
  for (const entry of entries(join(context.stateDir, "sessions"))) {
    if (!entry.isFile() || !entry.name.endsWith(JSON_SUFFIX)) continue;
    const path = join(context.stateDir, "sessions", entry.name);
    if (decodeStateFileKey(context, "sessions", entry.name) === null) continue;
    const session = readJson(path);
    if (!session || !isValidDate(session.updated_at) || typeof session.id !== "string") continue;
    const heartbeat = readHeartbeat(context, session.id);
    const serverLive = classifyHeartbeat(heartbeat, context.now) === "live";
    if (context.now - Date.parse(session.updated_at) > cutoff && !liveSessions.has(session.id) && !serverLive) deleteFile(context, path);
  }
}

function decodeHeartbeatFolder(context, name) {
  try {
    return decodeURIComponent(name);
  } catch (error) {
    warn(context, `ignored invalid state file name ${join(context.stateDir, "heartbeats", name)}: ${error.message}`);
    return null;
  }
}

function deleteEmptyHeartbeatFolder(context, path) {
  try {
    rmdirSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") warn(context, `could not delete ${path}: ${error.message}`);
  }
}

function deleteOrphanHeartbeats(context) {
  const idleCutoff = SESSION_IDLE_DAYS * DAY_MS;
  const staleCutoff = heartbeatIntervalMs() * HEARTBEAT_STALE_FACTOR;
  for (const folderEntry of entries(join(context.stateDir, "heartbeats"))) {
    if (!folderEntry.isDirectory()) continue;
    const sessionId = decodeHeartbeatFolder(context, folderEntry.name);
    if (sessionId === null) continue;
    const folder = heartbeatFolderPath(context, sessionId);
    const sessionExists = existsSync(stateFilePath(context, "sessions", sessionId));
    const owner = sessionExists ? readHeartbeat(context, sessionId) : null;
    for (const entry of entries(folder)) {
      if (!entry.isFile() || !entry.name.endsWith(JSON_SUFFIX)) continue;
      const path = join(folder, entry.name);
      const heartbeat = readJson(path);
      if (heartbeat?.schema > SCHEMA_VERSION) continue;
      const age = heartbeat && isValidDate(heartbeat.at) ? context.now - Date.parse(heartbeat.at) : null;
      const endedStale = heartbeat?.ended === true && age !== null && age > staleCutoff;
      const idle = age !== null && age > idleCutoff;
      const isOwner = sessionExists && owner?.instance === heartbeat?.instance;
      if (!sessionExists || (!isOwner && (endedStale || idle))) deleteFile(context, path);
    }
    if (entries(folder).length === 0) deleteEmptyHeartbeatFolder(context, folder);
  }
}

export function cleanupState(context) {
  deleteExpiredEntries(context, "overrides", "expires_at");
  deleteExpiredTrips(context);
  deleteExpiredEntries(context, "approvals", "until");
  const liveSessions = deleteExpiredLeases(context);
  for (const folder of STATE_FOLDERS) deleteOldTemporaryFiles(context, join(context.stateDir, folder));
  deleteIdleSessions(context, liveSessions);
  deleteOrphanHeartbeats(context);
  cleanupHistory(context);
}
