// Shared state directory: schema-checked JSON files, atomic writes, the per-command context.
// Layout (all under the state dir): overrides/, trips/, approvals/, leases/<pool>/, sessions/, heartbeats/.

import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { loadRegistry } from "../resolve.mjs";

export const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const SCHEMA_VERSION = 1;
const STATE_SUBDIR = "v2";
const STATE_FILE_SUFFIX = ".json";
const RENAME_ATTEMPTS = 50;
const RENAME_BACKOFF_MS = 1;
const RENAME_MAX_BACKOFF_MS = 20;
const REMOVE_ATTEMPTS = 5;
const REMOVE_BACKOFF_MS = 20;
export const BUSY_CODES = ["EPERM", "EBUSY", "EACCES"];

// An ASK is a question for the user: exit 2, JSON on stdout.
export class Ask extends Error {
  constructor(question, candidates = []) {
    super(question);
    this.candidates = candidates;
  }
}

export function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isValidDate(value) {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

export function parseTime(value, name) {
  const ms = typeof value === "string" ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(ms)) throw new Error(`${name} must be an ISO 8601 timestamp`);
  return ms;
}

export function toIso(ms) {
  return new Date(ms).toISOString();
}

export function createContext(options = {}) {
  const stateDir = options.stateDir ?? process.env.ORCHESTRATE_STATE_DIR ?? join(homedir(), ".orchestrate-state", STATE_SUBDIR);
  return {
    now: options.now ? parseTime(options.now, "--now") : Date.now(),
    stateDir,
    historyDir: options.historyDir ?? process.env.ORCHESTRATE_HISTORY_DIR ?? join(dirname(stateDir), "history"),
    adapterDir: options.adapterDir ?? join(SKILL_DIR, "adapters"),
    adapterTimeoutMs: options.adapterTimeoutMs,
    warnings: [],
    readings: new Map(),
    registry: null,
  };
}

export function warn(context, message) {
  if (!context.warnings.includes(message)) context.warnings.push(message);
}

export function registryOf(context) {
  context.registry ??= loadRegistry();
  for (const warning of context.registry.warnings ?? []) warn(context, warning);
  return context.registry;
}

export function settingsOf(context) {
  return registryOf(context).settings;
}

export function stateFileName(key) {
  return `${encodeURIComponent(key.toLowerCase())}${STATE_FILE_SUFFIX}`;
}

export function stateFilePath(context, folder, key) {
  return join(context.stateDir, folder, stateFileName(key));
}

// Missing files are absent; malformed ones are ignored with a warning; a newer schema is an error.
export function readStateFile(context, path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    warn(context, `ignored unreadable ${path}: ${error.message}`);
    return null;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    warn(context, `ignored unreadable ${path}: ${error.message}`);
    return null;
  }
  if (!isObject(value) || !Number.isInteger(value.schema)) {
    warn(context, `ignored malformed ${path}`);
    return null;
  }
  if (value.schema > SCHEMA_VERSION) throw new Error(`${path} has schema ${value.schema}, newer than the supported ${SCHEMA_VERSION}`);
  return value;
}

export function decodeStateFileKey(context, folder, name) {
  try {
    return decodeURIComponent(name.slice(0, -STATE_FILE_SUFFIX.length));
  } catch (error) {
    warn(context, `ignored invalid state file name ${join(context.stateDir, folder, name)}: ${error.message}`);
    return null;
  }
}

export function listStateKeys(context, folder) {
  let names;
  try {
    names = readdirSync(join(context.stateDir, folder));
  } catch {
    return [];
  }
  return names.filter((name) => name.endsWith(STATE_FILE_SUFFIX))
    .flatMap((name) => decodeStateFileKey(context, folder, name) ?? []);
}

export function pauseMs(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

// Windows refuses to replace a file another process has open, so a rename can fail transiently.
export function renameWithRetry(temporary, path, rename = renameSync) {
  for (let attempt = 1; ; attempt++) {
    try {
      rename(temporary, path);
      return;
    } catch (error) {
      if (attempt >= RENAME_ATTEMPTS || !BUSY_CODES.includes(error.code)) {
        rmSync(temporary, { force: true });
        throw error;
      }
      pauseMs(Math.min(RENAME_BACKOFF_MS * attempt, RENAME_MAX_BACKOFF_MS));
    }
  }
}

export function writeStateFile(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ schema: SCHEMA_VERSION, ...value }, null, 2)}\n`, "utf8");
  renameWithRetry(temporary, path);
}

// Returns whether the file existed.
export function removeStateFile(path) {
  for (let attempt = 1; ; attempt++) {
    try {
      unlinkSync(path);
      return true;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      if (attempt >= REMOVE_ATTEMPTS || !BUSY_CODES.includes(error.code)) throw error;
      pauseMs(REMOVE_BACKOFF_MS * attempt);
    }
  }
}
