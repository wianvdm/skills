// One-way, repeatable import of v1 files. The source directory is only ever read.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { listPresets, loadPreset } from "../resolve.mjs";
import {
  latestReset,
  loadUsage,
  modelKey,
  modelWindows,
  poolWindows,
  writeGlobalOverride,
} from "./levels.mjs";
import { isObject, isValidDate, stateFilePath, toIso, warn, writeStateFile } from "./state.mjs";

const JSON_SUFFIX = ".json";
const TRIP_KINDS = ["quota", "rate_limit"];
const OVERRIDE_LEVELS = ["save", "reserve", "off"];

function sourceFiles(from, folder) {
  try {
    return readdirSync(join(from, folder)).filter((name) => name.endsWith(JSON_SUFFIX));
  } catch {
    return [];
  }
}

function readSource(path) {
  try {
    const value = JSON.parse(readFileSync(path, "utf8"));
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function aliasModelKeys() {
  const aliases = new Map();
  for (const presetName of listPresets()) {
    for (const row of loadPreset(presetName).models) {
      const alias = row.alias.toLowerCase();
      if (!aliases.has(alias)) aliases.set(alias, new Set());
      aliases.get(alias).add(modelKey(row.pool, row.model).toLowerCase());
    }
  }
  return aliases;
}

function overrideTarget(context, name, aliases) {
  const pool = context.registry.pools.find((row) => row.pool.toLowerCase() === name);
  if (pool) return { key: pool.pool.toLowerCase(), pool: pool.pool, model: null };
  const keys = [...(aliases.get(name) ?? [])];
  if (keys.length !== 1) return { skip: keys.length > 1 ? "ambiguous alias" : "unknown" };
  const [keyPool, ...modelParts] = keys[0].split(":");
  return { key: keys[0], pool: keyPool, model: modelParts.join(":") };
}

function overrideExpiry(context, { target, source, file }) {
  if (source.expires_at !== null && source.expires_at !== undefined) {
    return { expiresMs: Date.parse(source.expires_at), duration: "for" };
  }
  const own = target.model ? modelWindows(context, target.pool, target.model) : [];
  const windows = own.length > 0 ? own : poolWindows(context, target.pool);
  const reset = latestReset(windows, "ok");
  if (reset !== null) return { expiresMs: reset, duration: "reset" };
  warn(context, `${file}: no known reset; kept until cleared`);
  return { expiresMs: null, duration: "cleared" };
}

function migrateOverride({ context, from, name, aliases, dryRun, report }) {
  const file = `overrides/${name}`;
  const source = readSource(join(from, file));
  if (!source || !isValidDate(source.set_at) || (source.expires_at != null && !isValidDate(source.expires_at))) {
    report.skipped.push({ file, reason: "malformed" });
    return;
  }
  const target = overrideTarget(context, name.slice(0, -JSON_SUFFIX.length).toLowerCase(), aliases);
  if (target.skip) {
    report.skipped.push({ file, reason: target.skip });
    return;
  }
  if (source.level === "ok") {
    report.skipped.push({ file, reason: "would loosen" });
    return;
  }
  if (!OVERRIDE_LEVELS.includes(source.level)) {
    report.skipped.push({ file, reason: "malformed" });
    return;
  }
  if (source.expires_at != null && Date.parse(source.expires_at) <= context.now) {
    report.skipped.push({ file, reason: "expired" });
    return;
  }
  if (existsSync(stateFilePath(context, "overrides", target.key))) {
    report.skipped.push({ file, reason: "exists" });
    return;
  }
  const { expiresMs, duration } = overrideExpiry(context, { target, source, file });
  const entry = {
    level: source.level,
    set_at: source.set_at,
    expires_at: expiresMs === null ? null : toIso(expiresMs),
    duration,
    reason: typeof source.reason === "string" ? source.reason : "",
  };
  if (!dryRun) writeGlobalOverride(context, target.key, entry);
  report.migrated.push({ file, key: target.key, level: entry.level, expires_at: entry.expires_at });
}

function migrateTrip({ context, from, name, dryRun, report }) {
  const file = `trips/${name}`;
  const source = readSource(join(from, file));
  const key = name.slice(0, -JSON_SUFFIX.length).toLowerCase();
  if (!source || !isValidDate(source.at) || !isValidDate(source.until) || !TRIP_KINDS.includes(source.kind)) {
    report.skipped.push({ file, reason: "malformed" });
    return;
  }
  if (!context.registry.pools.some(({ pool }) => pool.toLowerCase() === key)) {
    report.skipped.push({ file, reason: "unknown" });
    return;
  }
  if (Date.parse(source.until) <= context.now) {
    report.skipped.push({ file, reason: "expired" });
    return;
  }
  const path = stateFilePath(context, "trips", key);
  if (existsSync(path)) {
    report.skipped.push({ file, reason: "exists" });
    return;
  }
  const entry = {
    level: "off",
    at: source.at,
    until: source.until,
    kind: source.kind,
    strikes: source.kind === "rate_limit" ? 1 : 0,
    reason: typeof source.reason === "string" ? source.reason : "",
  };
  if (!dryRun) writeStateFile(path, entry);
  report.migrated.push({ file, key, level: "off", expires_at: entry.until });
}

function migrateApproval({ context, from, name, dryRun, report }) {
  const file = `approvals/${name}`;
  const source = readSource(join(from, file));
  const key = name.slice(0, -JSON_SUFFIX.length).toLowerCase();
  if (!source || !isValidDate(source.at) || !isValidDate(source.until)) {
    report.skipped.push({ file, reason: "malformed" });
    return;
  }
  if (!context.registry.pools.some(({ pool }) => pool.toLowerCase() === key)) {
    report.skipped.push({ file, reason: "unknown" });
    return;
  }
  if (Date.parse(source.until) <= context.now) {
    report.skipped.push({ file, reason: "expired" });
    return;
  }
  const path = stateFilePath(context, "approvals", key);
  if (existsSync(path)) {
    report.skipped.push({ file, reason: "exists" });
    return;
  }
  if (!dryRun) writeStateFile(path, { at: source.at, until: source.until });
  report.migrated.push({ file, key, level: "reserve", expires_at: source.until });
}

export async function migrateState(context, input = {}) {
  const from = input.from ?? join(homedir(), ".orchestrate-state");
  if (!existsSync(from)) throw new Error(`migration source does not exist: ${from}`);
  const report = { migrated: [], skipped: [] };
  await loadUsage(context);
  const aliases = aliasModelKeys();
  const dryRun = input.dryRun === true;
  for (const name of sourceFiles(from, "overrides")) migrateOverride({ context, from, name, aliases, dryRun, report });
  for (const name of sourceFiles(from, "trips")) migrateTrip({ context, from, name, dryRun, report });
  for (const name of sourceFiles(from, "approvals")) migrateApproval({ context, from, name, dryRun, report });
  return { ...report, warnings: context.warnings };
}
