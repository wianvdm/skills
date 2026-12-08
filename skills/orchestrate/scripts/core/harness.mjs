import { readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const HARNESS_ID_PATTERN = /^[a-z0-9-]+$/;
const DISPATCH_FIELDS = ["when", "model", "options", "isolation", "stop", "continue", "timeout"];
const REPORT_PROFILES = new Set(["completion-only", "activity"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function validateStringArray(value, path) {
  requireCondition(Array.isArray(value) && value.every((entry) => typeof entry === "string"), `${path} must be a string array`);
}

function validateEnvironmentRule(rule, path) {
  requireCondition(isPlainObject(rule), `${path} must be an object`);
  requireCondition(typeof rule.name === "string" && rule.name.length > 0, `${path}.name must be a non-empty string`);
  const equals = typeof rule.equals === "string";
  const present = rule.present === true;
  requireCondition(equals !== present, `${path} requires exactly one of equals or present:true`);
}

function validateAdapter(adapter, folder, path) {
  requireCondition(isPlainObject(adapter), `${path} must contain an object`);
  requireCondition(HARNESS_ID_PATTERN.test(adapter.id) && adapter.id === folder, `${path}: id must equal folder ${folder}`);
  requireCondition(Number.isInteger(adapter.priority), `${path}: priority must be an integer`);
  requireCondition(isPlainObject(adapter.identify), `${path}: identify must be an object`);
  validateStringArray(adapter.identify.clientNames, `${path}: identify.clientNames`);
  validateStringArray(adapter.identify.tools, `${path}: identify.tools`);
  requireCondition(Array.isArray(adapter.identify.env), `${path}: identify.env must be an array`);
  adapter.identify.env.forEach((rule, index) => validateEnvironmentRule(rule, `${path}: identify.env[${index}]`));

  requireCondition(isPlainObject(adapter.session), `${path}: session must be an object`);
  requireCondition(adapter.session.keyEnv === null || typeof adapter.session.keyEnv === "string", `${path}: session.keyEnv must be a string or null`);
  for (const name of ["toolTimeoutMs", "waitBudgetMs"]) {
    const value = adapter.session[name];
    requireCondition(value === null || (typeof value === "number" && Number.isFinite(value) && value >= 0), `${path}: session.${name} must be a non-negative number or null`);
  }
  requireCondition(typeof adapter.session.waitBudgetMs === "number", `${path}: session.waitBudgetMs is required`);

  requireCondition(isPlainObject(adapter.dispatch), `${path}: dispatch must be an object`);
  requireCondition(typeof adapter.dispatch.selection === "string", `${path}: dispatch.selection must be a string`);
  requireCondition(Array.isArray(adapter.dispatch.paths) && adapter.dispatch.paths.length > 0, `${path}: dispatch.paths must be a non-empty array`);
  adapter.dispatch.paths.forEach((dispatchPath, index) => {
    const dispatchPathName = `${path}: dispatch.paths[${index}]`;
    requireCondition(isPlainObject(dispatchPath), `${dispatchPathName} must be an object`);
    requireCondition(dispatchPath.tool === null || typeof dispatchPath.tool === "string", `${dispatchPathName}.tool must be a string or null`);
    for (const field of DISPATCH_FIELDS) {
      requireCondition(typeof dispatchPath[field] === "string", `${dispatchPathName}.${field} must be a string`);
    }
  });

  requireCondition(isPlainObject(adapter.report), `${path}: report must be an object`);
  requireCondition(REPORT_PROFILES.has(adapter.report.profile), `${path}: report.profile is invalid`);
  requireCondition(typeof adapter.report.wakeup === "string", `${path}: report.wakeup must be a string`);
  requireCondition(isPlainObject(adapter.usage), `${path}: usage must be an object`);
  requireCondition(adapter.usage.reader === null || (typeof adapter.usage.reader === "string" && /^[a-z0-9-]+$/.test(adapter.usage.reader)), `${path}: usage.reader must be an adapter id or null`);
  requireCondition(adapter.usage.reader !== null || typeof adapter.usage.reason === "string", `${path}: usage.reason is required without a reader`);
  requireCondition(typeof adapter.modelIdentity === "string", `${path}: modelIdentity must be a string`);
}

export function loadAdapters(skillDir) {
  const harnessDir = resolve(skillDir, "adapters", "harness");
  const folders = readdirSync(harnessDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const adapters = folders.map((folder) => {
    const directory = join(harnessDir, folder);
    const path = join(directory, "adapter.json");
    let adapter;
    try {
      adapter = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
      throw new Error(`${path}: ${error.message}`);
    }
    validateAdapter(adapter, folder, path);
    return { ...adapter, directory, notePath: join(directory, "note.md") };
  });
  requireCondition(adapters.some((adapter) => adapter.id === "generic"), `${harnessDir}: generic adapter is required`);
  const priorities = new Set(adapters.map((adapter) => adapter.priority));
  requireCondition(priorities.size === adapters.length, `${harnessDir}: adapter priorities must be unique`);
  return adapters;
}

function matchesEnvironmentRule(rule, env) {
  if (rule.present === true) return env?.[rule.name] !== undefined;
  return env?.[rule.name] === rule.equals;
}

export function detectHarness({ argvHarness = null, clientName = null, env = {}, adapters }) {
  const generic = adapters.find((adapter) => adapter.id === "generic");
  requireCondition(generic, "generic harness adapter is required");
  const warnings = [];
  let session;
  let source;
  if (argvHarness !== null) {
    session = adapters.find((adapter) => adapter.id === argvHarness);
    if (!session) {
      warnings.push(`unknown harness ${argvHarness || "(empty)"}, falling back to generic`);
      session = generic;
    }
    source = "argv";
  } else {
    session = adapters.find((adapter) => adapter.identify.clientNames.includes(clientName)) ?? generic;
    source = session === generic ? "generic" : "client";
  }

  // Environment entries are alternative surface signatures; all fields within the matched rule must agree.
  const surfaceMatch = [...adapters]
    .filter((adapter) => adapter.identify.env.some((rule) => matchesEnvironmentRule(rule, env)))
    .sort((left, right) => right.priority - left.priority)[0];
  const surface = surfaceMatch ?? session;
  const surfaceSource = surfaceMatch ? "env" : source;
  return { session, surface, source, surfaceSource, warnings };
}
