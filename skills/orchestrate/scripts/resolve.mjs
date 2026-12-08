// Resolves /orchestrate arguments to a validated preset.
// Usage: node resolve.mjs [preset] [mode] [--provider <id>] [--model <id>]
// Leading words that name a preset or mode are arguments; every later word is task text.
// Exit 0: header line + ARGS line + preset tables + the registry rows the preset uses.
// Exit 2: "ASK: <question>" for the user. Exit 1: any other error.

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { filterOptions, parseModelSpec, resolveModelRow } from "./core/discovery.mjs";

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA_FILE = join(SKILL_DIR, "schemas", "delegation.schema.json");
const PRESET_EXTENSION = ".md";
const REGISTRY_FILE = "pools.md";
const MODES = ["fast", "balanced", "cheap"];
const DEFAULT_MODE = "balanced";
const DEFAULT_PRESET = "default";
const LEVELS = ["ok", "save", "reserve", "off"];
const ROLE_ENUM = JSON.parse(readFileSync(SCHEMA_FILE, "utf8")).properties.role.enum;
const OPTIONAL_ROLES = ["ADVISE", "ESCALATE"];
const REGISTRY_SECTIONS = ["POOLS", "MODEL WINDOWS", "COSTS", "SETTINGS"];
const PRESET_SECTIONS = ["POOLS", "MODELS", "ROUTES", "SETTINGS"];
const UNSET = "-";
const MACHINE = "machine";
const PRESET = "preset";
const TRIVIAL_PATHS = ["UNIT", "RECON,UNIT", "UNIT,RUNNER", "RECON,UNIT,RUNNER"];
const TRIVIAL_LEDGERS = ["keep", "skip"];
const PACE_ACTIONS = ["ask", "fallback", "wait", "force"];
const RETIRED_SETTINGS = new Set(["reserve_percent", "pace_reserve_gap"]);
const DEFAULT_MODEL_TIER = 3;
const PERCENT_CEILING = 100;
const NUMBER_PATTERN = /^\d+(\.\d+)?$/;
const INTEGER_PATTERN = /^\d+$/;
const EXIT_ASK = 2;
const NO_USAGE_SOURCE = "-";
const ADAPTERS_DIR = join(SKILL_DIR, "adapters");
const USAGE_SOURCE_PATTERN = /^([a-z0-9-]+):([^/,\s]+)\/([^/,\s]+(?:,[^/,\s]+)*)$/;
const CAP_PATTERN = /^[1-9]\d*$/;
const MINUTE_MS = 60_000;
const STRICT_TABLES = {
  SETTINGS: { header: "| Setting | Value | Notes |", cells: ["Setting", "Value", "Notes"] },
  COSTS: { header: "| Key | Window | Points |", cells: ["Key", "Window", "Points"] },
};

export class AskUser extends Error {}

const readNumber = (text) => {
  if (!NUMBER_PATTERN.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};
const readInteger = (text) => {
  if (!INTEGER_PATTERN.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
};
const readPositiveInteger = (text) => {
  const value = readInteger(text);
  return value > 0 ? value : null;
};
const readPositiveNumber = (text) => (readNumber(text) > 0 ? Number(text) : null);
const ttlInRange = (minutes) => Number.isFinite(new Date(Date.now() + minutes * MINUTE_MS).getTime());
const readOneOf = (choices) => (text) => (choices.includes(text) ? text : null);

// Defaults are today's constants. wait_budget_s null means the harness adapter decides.
const SETTING_SPECS = {
  off_percent: { scope: MACHINE, default: 95, rule: "number", read: readNumber },
  save_percent: { scope: MACHINE, default: 70, rule: "number > 0", read: readPositiveNumber },
  pace_floor_percent: { scope: MACHINE, default: 10, rule: "number", read: readNumber },
  pace_save_gap: { scope: MACHINE, default: 5, rule: "number", read: readNumber },
  stale_minutes: { scope: MACHINE, default: 15, rule: "positive integer", read: readPositiveInteger },
  ttl_light_min: { scope: PRESET, default: 30, rule: "positive integer", read: readPositiveInteger, inRange: ttlInRange },
  ttl_core_min: { scope: PRESET, default: 90, rule: "positive integer", read: readPositiveInteger, inRange: ttlInRange },
  ttl_heavy_min: { scope: PRESET, default: 120, rule: "positive integer", read: readPositiveInteger, inRange: ttlInRange },
  cheap_share: { scope: PRESET, default: 2, rule: "positive integer", read: readPositiveInteger },
  wait_budget_s: { scope: PRESET, default: null, rule: "non-negative number", read: readNumber },
  trivial_max_files: { scope: PRESET, default: 1, rule: "non-negative integer", read: readInteger },
  trivial_path: { scope: PRESET, default: "UNIT", rule: `one of ${TRIVIAL_PATHS.join(", ")}`, read: readOneOf(TRIVIAL_PATHS) },
  trivial_ledger: { scope: PRESET, default: "keep", rule: "keep or skip", read: readOneOf(TRIVIAL_LEDGERS) },
  pace_ahead: { scope: PRESET, default: "ask", rule: PACE_ACTIONS.join(", "), read: readOneOf(PACE_ACTIONS) },
};
const MACHINE_RULES = [
  { rule: "save_percent < off_percent <= 100", holds: (s) => s.save_percent < s.off_percent && s.off_percent <= PERCENT_CEILING },
  { rule: "0 <= pace_floor_percent < off_percent", holds: (s) => s.pace_floor_percent < s.off_percent },
  { rule: "0 <= pace_save_gap < 100", holds: (s) => s.pace_save_gap < PERCENT_CEILING },
];

export const DEFAULT_SETTINGS = Object.fromEntries(Object.entries(SETTING_SPECS).map(([key, spec]) => [key, spec.default]));

function settingsOfScope(scope, values) {
  return Object.fromEntries(Object.entries(values).filter(([key]) => SETTING_SPECS[key].scope === scope));
}

export const presetSettingsOf = (values) => settingsOfScope(PRESET, values);
export const machineSettingsOf = (values) => settingsOfScope(MACHINE, values);

// Only values that differ from the built-in defaults, for status.
export function nonDefaultSettings(values) {
  return Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== DEFAULT_SETTINGS[key]));
}

// Rows are [key, value, notes]. Returns the values read and one problem per bad row; scope limits the allowed keys.
function readSettingRows(rows, scope) {
  const values = {};
  const seen = new Set();
  const problems = [];
  const warnings = [];
  for (const [key, text = ""] of rows) {
    const spec = SETTING_SPECS[key];
    const where = `SETTINGS row "${key}"`;
    if (!spec && !RETIRED_SETTINGS.has(key)) {
      problems.push(`${where}: unknown setting`);
      continue;
    }
    if (seen.has(key)) {
      problems.push(`${where}: duplicate`);
      continue;
    }
    seen.add(key);
    if (RETIRED_SETTINGS.has(key)) {
      warnings.push(`${where}: retired; ignored`);
      continue;
    }
    if (scope === PRESET && spec.scope === MACHINE) {
      problems.push(`${where}: machine-wide, set it in ${REGISTRY_FILE}`);
      continue;
    }
    if (text === UNSET) continue;
    const value = spec.read(text);
    if (value === null) {
      problems.push(`${where}: "${text}" breaks rule "${spec.rule}"`);
      continue;
    }
    if (spec.inRange && !spec.inRange(value)) {
      problems.push(`${where}: out of range`);
      continue;
    }
    values[key] = value;
  }
  return { values, problems, warnings };
}

function machineRuleProblems(settings) {
  return MACHINE_RULES.filter(({ holds }) => !holds(settings)).map(({ rule }) => `SETTINGS: breaks rule "${rule}"`);
}

function loadRegistrySettings(rows) {
  const { values, problems, warnings } = readSettingRows(rows, MACHINE);
  const settings = { ...DEFAULT_SETTINGS, ...values };
  const all = problems.length ? problems : machineRuleProblems(settings);
  if (all.length) throw new Error(all.map((problem) => `${REGISTRY_FILE}: ${problem}`).join("\n"));
  return { settings, explicitSettings: values, warnings: warnings.map((warning) => `${REGISTRY_FILE}: ${warning}`) };
}

function presetsDir() {
  return process.env.ORCHESTRATE_PRESETS_DIR ?? join(SKILL_DIR, "presets");
}

function registryPath() {
  return process.env.ORCHESTRATE_REGISTRY ?? join(SKILL_DIR, REGISTRY_FILE);
}

function presetNameMap() {
  let files;
  try {
    files = readdirSync(presetsDir());
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (process.env.ORCHESTRATE_PRESETS_DIR) {
      throw new Error(`ORCHESTRATE_PRESETS_DIR does not exist: ${presetsDir()}`);
    }
    return new Map();
  }
  return new Map(files
    .filter((file) => file.toLowerCase().endsWith(PRESET_EXTENSION) && file !== REGISTRY_FILE)
    .map((file) => file.slice(0, -PRESET_EXTENSION.length))
    .sort((left, right) => left.toLowerCase().localeCompare(right.toLowerCase()))
    .map((name) => [name.toLowerCase(), name]));
}

export function listPresets() {
  return [...presetNameMap().values()];
}

function presetFile(name) {
  const canonicalName = presetNameMap().get(name.toLowerCase());
  return canonicalName ? join(presetsDir(), canonicalName + PRESET_EXTENSION) : null;
}

function describePresets() {
  return listPresets()
    .map((name) => `  ${name}: ${readPresetDescription(name)}`)
    .join("\n");
}

function readPresetDescription(name) {
  const lines = readFileSync(presetFile(name), "utf8").split(/\r?\n/);
  return lines[1]?.trim() ?? "";
}

export function parseArguments(argv) {
  const parsed = { preset: null, mode: null, provider: null, model: null, argsCount: 0 };
  const presets = presetNameMap();
  let consuming = true;
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--provider" || token === "--model") {
      parsed[token.slice(2)] = argv[++index] ?? null;
      continue;
    }
    if (!consuming) continue;
    if (/\s/.test(token)) {
      const words = token.trim().split(/\s+/);
      const first = words[0].toLowerCase();
      if (MODES.includes(first) || presets.has(first)) {
        throw new AskUser(`Pass each word as its own argument: ${words.join(" ")}.`);
      }
      consuming = false;
      continue;
    }
    const word = token.toLowerCase();
    if (MODES.includes(word)) {
      assignPositional(parsed, "mode", word);
    } else if (presets.has(word)) {
      assignPositional(parsed, "preset", presets.get(word));
    } else {
      consuming = false;
      continue;
    }
    parsed.argsCount += 1;
  }
  return parsed;
}

function assignPositional(parsed, field, token) {
  if (parsed[field]) {
    throw new AskUser(`Two ${field}s given ("${parsed[field]}", "${token}"). Which one?`);
  }
  parsed[field] = token;
}

export function resolvePresetName({ preset, provider, model }) {
  if (preset) return { name: preset, source: "argument" };
  const detected = detectPreset(provider, model);
  if (detected) return detected;
  const defaultName = presetNameMap().get(DEFAULT_PRESET);
  if (defaultName) return { name: defaultName, source: "default" };
  return { name: "base", source: "base" };
}

export function detectPreset(provider, model) {
  const presets = presetNameMap();
  if (!provider && !model) return null;
  const path = join(presetsDir(), "detect.json");
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  let rules;
  try {
    rules = JSON.parse(text);
  } catch (error) {
    throw new Error(`${path}: ${error.message}`);
  }
  if (!Array.isArray(rules)) throw new Error(`${path}: expected an array of detection rules`);
  const match = rules.find((rule) => matchesRule(rule, provider, model));
  if (!match) return null;
  const name = presets.get(match.preset?.toLowerCase());
  if (!name) {
    throw new AskUser(`detect.json maps to "${match.preset}", but presets/${match.preset}.md does not exist. Pick a preset:\n${describePresets()}`);
  }
  return { name, source: `detected ${[provider, model].filter(Boolean).join("/")}` };
}

function matchesRule(rule, provider, model) {
  if (rule.provider && rule.provider !== provider) return false;
  if (rule.modelPrefix && !model?.startsWith(rule.modelPrefix)) return false;
  return true;
}

function strictShapeError(file, line, section, message) {
  return new Error(`${file}: line ${line}: ${section} ${message}`);
}

function isStrictHeader(line, expectedCells) {
  const cells = splitRow(line);
  return cells.length === expectedCells.length && cells.every((cell, index) => cell === expectedCells[index]);
}

function isStrictSeparator(line, columnCount) {
  if (!line.startsWith("|") || !line.endsWith("|")) return false;
  const cells = splitRow(line);
  return cells.length === columnCount && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function validateStrictSection(file, section, state) {
  if (state.headingLine === null) return;
  const spec = STRICT_TABLES[section];
  const [header, separator] = state.lines;
  if (!header || !isStrictHeader(header.text, spec.cells)) {
    throw strictShapeError(file, header?.line ?? state.headingLine, section, `must start with ${spec.header}`);
  }
  if (!separator || !isStrictSeparator(separator.text, spec.cells.length)) {
    throw strictShapeError(file, separator?.line ?? header.line, section, "needs a separator row after the header");
  }
}

function startStrictSection(strict, line, lineNumber, file) {
  const entry = strict[line];
  if (!entry) return;
  if (entry.headingLine !== null) throw strictShapeError(file, lineNumber, line, "heading is repeated");
  entry.headingLine = lineNumber;
}

function parseSections(text, sections, file) {
  const tables = {};
  const rowLines = {};
  const strict = Object.fromEntries(
    sections.filter((name) => name in STRICT_TABLES).map((name) => [name, { headingLine: null, lines: [] }]),
  );
  let current = null;
  let currentName = null;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index].trim();
    const lineNumber = index + 1;
    if (file !== REGISTRY_FILE && line === "COSTS") {
      throw strictShapeError(file, lineNumber, "COSTS", `is machine-wide, set it in ${REGISTRY_FILE}`);
    }
    if (sections.includes(line)) {
      startStrictSection(strict, line, lineNumber, file);
      current = tables[line] = [];
      rowLines[line] = [];
      currentName = line;
      continue;
    }
    if (strict[currentName] && line) {
      strict[currentName].lines.push({ line: lineNumber, text: line });
      if (!line.startsWith("|") || !line.endsWith("|")) {
        throw strictShapeError(file, lineNumber, currentName, "rows must start and end with |");
      }
    }
    if (current && line.startsWith("|")) {
      current.push(splitRow(line));
      rowLines[currentName].push(lineNumber);
    }
  }
  for (const [section, state] of Object.entries(strict)) validateStrictSection(file, section, state);
  const declared = new Set(Object.keys(tables));
  const headers = {};
  for (const name of sections) {
    headers[name] = (tables[name] ?? [])[0] ?? [];
    tables[name] = (tables[name] ?? []).slice(2);
    rowLines[name] = (rowLines[name] ?? []).slice(2);
  }
  tables._lines = rowLines;
  tables._headers = headers;
  tables._declared = declared;
  return tables;
}

function splitRow(line) {
  return line.slice(1, -1).split("|").map((cell) => cell.trim());
}

export function parseUsageSource(usage) {
  if (usage === NO_USAGE_SOURCE) return null;
  const match = USAGE_SOURCE_PATTERN.exec(usage ?? "");
  if (!match) throw new Error(`unknown Usage "${usage}"`);
  return { adapter: match[1], source: match[2], windows: match[3].split(",").map(parseWindow) };
}

function parseWindow(token) {
  const optional = token.endsWith("?");
  const id = optional ? token.slice(0, -1) : token;
  if (!id) throw new Error(`unknown window "${token}"`);
  return { id, optional };
}

function parseRegistryUsage(context, text) {
  try {
    return parseUsageSource(text);
  } catch {
    throw new Error(`${REGISTRY_FILE}: ${context}: unknown Usage "${text}"`);
  }
}

function assertAdapterExists(context, usage) {
  if (!usage) return;
  if (!existsSync(join(ADAPTERS_DIR, `${usage.adapter}.mjs`))) {
    throw new Error(`${REGISTRY_FILE}: ${context}: unknown adapter ${usage.adapter}`);
  }
}

function parseCostKey(keyText, pools) {
  const colon = keyText.indexOf(":");
  const poolPart = colon === -1 ? keyText : keyText.slice(0, colon);
  const model = colon === -1 ? null : keyText.slice(colon + 1);
  if (!poolPart || (colon !== -1 && !model)) return null;
  const poolRow = pools.find((entry) => entry.pool.toLowerCase() === poolPart.toLowerCase());
  if (!poolRow) return null;
  return { poolRow, model: model ? model.toLowerCase() : null };
}

function boundWindowIds(poolRow, model, modelWindows) {
  const poolIds = (poolRow.usage?.windows ?? []).map((entry) => entry.id);
  if (!model) return poolIds;
  const modelIds = modelWindows
    .filter((entry) => entry.pool === poolRow.pool && entry.model.toLowerCase() === model)
    .flatMap((entry) => entry.usage?.windows.map((window) => window.id) ?? []);
  return [...new Set([...poolIds, ...modelIds])];
}

function parseCostRow({ row, line }, { pools, modelWindows, seen }) {
  if (row.length !== STRICT_TABLES.COSTS.cells.length) {
    throw strictShapeError(REGISTRY_FILE, line, "COSTS", "row must have 3 columns");
  }
  const [keyText = "", windowText = "", pointsText = ""] = row;
  const parsed = parseCostKey(keyText, pools);
  if (!parsed) throw strictShapeError(REGISTRY_FILE, line, "COSTS", `unknown key "${keyText}"`);
  const { poolRow, model } = parsed;
  if (!windowText || !boundWindowIds(poolRow, model, modelWindows).includes(windowText)) {
    throw strictShapeError(REGISTRY_FILE, line, "COSTS", `unknown window "${windowText}" for "${keyText}"`);
  }
  const points = readPositiveNumber(pointsText);
  if (points === null || points >= PERCENT_CEILING) {
    throw strictShapeError(REGISTRY_FILE, line, "COSTS", `row "${keyText}" window "${windowText}": points "${pointsText}" must be a positive number < ${PERCENT_CEILING}`);
  }
  const canonicalKey = model ? `${poolRow.pool}:${model}` : poolRow.pool;
  const dedupeKey = `${canonicalKey.toLowerCase()}|${windowText}`;
  if (seen.has(dedupeKey)) {
    throw strictShapeError(REGISTRY_FILE, line, "COSTS", `duplicate "${keyText}" window "${windowText}"`);
  }
  seen.add(dedupeKey);
  return { key: canonicalKey, pool: poolRow.pool, model, window: windowText, points };
}

function readRegistryText() {
  try {
    return readFileSync(registryPath(), "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    if (process.env.ORCHESTRATE_REGISTRY) {
      throw new Error(`ORCHESTRATE_REGISTRY does not exist: ${registryPath()}`);
    }
    return "";
  }
}

export function loadRegistry() {
  const tables = parseSections(readRegistryText(), REGISTRY_SECTIONS, REGISTRY_FILE);
  const pools = tables.POOLS.map(parsePoolRow);
  const ids = new Set();
  for (const { pool } of pools) {
    if (ids.has(pool)) throw new Error(`${REGISTRY_FILE}: duplicate pool "${pool}"`);
    ids.add(pool);
  }
  const modelWindows = tables["MODEL WINDOWS"].map((row) => parseModelWindowRow(row, ids));
  const seen = new Set();
  const costs = tables.COSTS.map((row, index) => parseCostRow({ row, line: tables._lines.COSTS[index] }, { pools, modelWindows, seen }));
  const { settings, explicitSettings, warnings } = loadRegistrySettings(tables.SETTINGS);
  return { pools, modelWindows, costs, settings, explicitSettings, warnings };
}

function parsePoolRow([pool, capText, usageText, notes]) {
  const context = `pool "${pool}"`;
  if (!pool) throw new Error(`${REGISTRY_FILE}: POOLS row with no pool id`);
  if (!CAP_PATTERN.test(capText ?? "")) throw new Error(`${REGISTRY_FILE}: ${context}: cap "${capText}" is not a positive integer`);
  const usage = parseRegistryUsage(context, usageText ?? NO_USAGE_SOURCE);
  assertAdapterExists(context, usage);
  return { pool, cap: Number(capText), usage, notes: notes ?? "" };
}

function parseModelWindowRow([pool, model, usageText], poolIds) {
  const context = `MODEL WINDOWS pool "${pool}"`;
  if (!poolIds.has(pool)) throw new Error(`${REGISTRY_FILE}: ${context} not in POOLS`);
  if (!model) throw new Error(`${REGISTRY_FILE}: ${context}: no model`);
  const usage = parseRegistryUsage(context, usageText ?? "");
  assertAdapterExists(context, usage);
  return { pool, model, usage };
}

export function loadBasePreset() {
  const registry = loadRegistry();
  return {
    name: "base",
    description: "Host-native advisory dispatch.",
    pools: [],
    models: [],
    settings: presetSettingsOf({ ...DEFAULT_SETTINGS, ...registry.settings }),
    pace_ahead_source: "default",
    warnings: [],
    routes: {},
  };
}

export function loadPreset(name) {
  const canonicalName = presetNameMap().get(name.toLowerCase());
  if (!canonicalName) throw new Error(`Preset "${name}" does not exist`);
  const path = join(presetsDir(), canonicalName + PRESET_EXTENSION);
  const text = readFileSync(path, "utf8");
  const registry = loadRegistry();
  let tables;
  try {
    tables = parseSections(text, PRESET_SECTIONS, canonicalName + PRESET_EXTENSION);
  } catch (error) {
    throw new Error(`Preset "${canonicalName}" is invalid:\n  ${error.message}`);
  }
  const { values: overrides, problems: settingProblems, warnings: settingWarnings } = readSettingRows(tables.SETTINGS, PRESET);
  const problems = [...validatePreset(tables, registry), ...settingProblems];
  if (problems.length) throw new Error(`Preset "${canonicalName}" is invalid:\n  ${problems.join("\n  ")}`);
  const aheadIndex = tables._headers.POOLS.indexOf("Ahead");
  const tierIndex = tables._headers.MODELS.indexOf("Tier");
  const paceAheadSource = Object.hasOwn(overrides, "pace_ahead")
    ? "preset"
    : Object.hasOwn(registry.explicitSettings, "pace_ahead") ? "registry" : "default";
  return {
    name: canonicalName,
    description: text.split(/\r?\n/)[1]?.trim() ?? "",
    pools: tables.POOLS.map((row) => ({
      pool: row[0],
      level: row[1],
      ahead: aheadIndex < 0 ? UNSET : row[aheadIndex] || UNSET,
    })),
    models: tables.MODELS.map((row) => ({
      alias: row[0],
      pool: row[1],
      provider: row[2],
      model: row[3],
      options: row[4],
      tier: tierIndex < 0 || !row[tierIndex] ? DEFAULT_MODEL_TIER : Number(row[tierIndex]),
    })),
    settings: presetSettingsOf({ ...registry.settings, ...overrides }),
    pace_ahead_source: paceAheadSource,
    warnings: [...registry.warnings, ...settingWarnings.map((warning) => `${canonicalName}${PRESET_EXTENSION}: ${warning}`)],
    routes: Object.fromEntries(tables.ROUTES.map(([role, order]) => [role.replace(/^\[|\]$/g, ""), order.split(",").map((alias) => alias.trim())])),
  };
}

function modelCellProblem(cell) {
  try {
    parseModelSpec(cell);
    return null;
  } catch (error) {
    return error.message;
  }
}

function validatePreset(tables, registry) {
  const problems = [];
  const registryPools = new Set(registry.pools.map(({ pool }) => pool));
  const pools = new Set(tables.POOLS.map(([pool]) => pool));
  const aliases = new Set(tables.MODELS.map(([alias]) => alias));
  const aheadIndex = tables._headers.POOLS.indexOf("Ahead");
  const tierIndex = tables._headers.MODELS.indexOf("Tier");
  for (const row of tables.POOLS) {
    const [pool, level] = row;
    const ahead = aheadIndex < 0 ? UNSET : row[aheadIndex] || UNSET;
    if (!LEVELS.includes(level)) problems.push(`pool ${pool}: unknown level "${level}"`);
    if (![UNSET, ...PACE_ACTIONS].includes(ahead)) problems.push(`pool ${pool}: unknown Ahead "${ahead}"`);
    if (!registryPools.has(pool)) problems.push(`pool "${pool}" not in registry`);
  }
  for (const row of tables.MODELS) {
    const [alias, pool] = row;
    const tier = tierIndex < 0 ? null : row[tierIndex];
    if (tier && (readInteger(tier) === null || Number(tier) < 1 || Number(tier) > DEFAULT_MODEL_TIER)) {
      problems.push(`alias ${alias}: Tier "${tier}" must be an integer from 1 to 3`);
    }
    if (!pools.has(pool)) problems.push(`alias ${alias}: pool "${pool}" not in POOLS`);
    const modelProblem = modelCellProblem(row[3] ?? "");
    if (modelProblem) problems.push(`alias ${alias}: ${modelProblem}`);
  }
  const routedRoles = new Set(tables.ROUTES.map(([role]) => role));
  const required = ROLE_ENUM.filter((role) => !OPTIONAL_ROLES.includes(role));
  if (tables._declared.has("ROUTES")) {
    for (const role of required.filter((name) => !routedRoles.has(`[${name}]`))) {
      problems.push(`no route for [${role}]`);
    }
  }
  for (const [role, order] of tables.ROUTES) {
    const missing = order.split(",").map((alias) => alias.trim()).filter((alias) => !aliases.has(alias));
    if (missing.length) problems.push(`${role}: unknown aliases ${missing.join(", ")}`);
  }
  return problems;
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

export function presetHash(resolved) {
  const presetBytes = resolved.name === "base" ? "" : readFileSync(presetFile(resolved.name), "utf8");
  return createHash("sha256").update(JSON.stringify(stableValue(resolved))).update("\0").update(presetBytes).update("\0").update(readRegistryText()).digest("hex");
}

function offeredOptionsOf(discovery, row) {
  return discovery.models.find((model) => model.id === row.model)?.options;
}

function filterRowOptions(row, discovery, warnings) {
  if (row.unavailable) return row;
  const { options, dropped } = filterOptions(row.options, offeredOptionsOf(discovery, row));
  for (const pair of dropped) warnings.push(`alias ${row.alias}: option ${pair} not offered by ${row.provider}/${row.model}; dropped`);
  return dropped.length > 0 ? { ...row, options } : row;
}

function describeResolution(row) {
  const { source, kind, note } = row.resolution;
  return { provider: row.provider, spec: row.model_spec, model: row.model, source, kind, ...(note ? { note } : {}), ...(row.unavailable ? { unavailable: row.unavailable } : {}) };
}

// Rows of providers nobody answered keep their literal cells; discovery is null when no row was touched.
function resolveModels(rows, catalogue) {
  const warnings = [];
  const models = rows.map((row) => {
    const discovery = catalogue?.get(row.provider) ?? null;
    const resolved = resolveModelRow(row, discovery);
    if (resolved.resolution?.note) warnings.push(`alias ${row.alias}: ${resolved.resolution.note}`);
    return discovery && resolved.resolution ? filterRowOptions(resolved, discovery, warnings) : resolved;
  });
  const touched = models.filter((row) => row.resolution);
  if (touched.length === 0) return { models, discovery: null };
  const resolutions = new Map(touched.map((row) => [`${row.provider}:${row.model_spec}`, describeResolution(row)]));
  const checked = touched.map((row) => catalogue.get(row.provider).checked_at).filter(Boolean).sort();
  return {
    models,
    discovery: {
      sources: [...new Set(touched.map((row) => row.resolution.source))],
      checked_at: checked[0] ?? null,
      resolutions: [...resolutions.values()],
      warnings: [...new Set(warnings)],
    },
  };
}

// catalogue is the Map from discoverCatalogue. presetHash covers the unresolved preset, so a new model release never trips the resume ask.
export function resolvedSnapshot(name, source = name === "base" ? "base" : "argument", catalogue = null) {
  const resolved = name === "base" ? loadBasePreset() : loadPreset(name);
  const { models, discovery } = resolveModels(resolved.models, catalogue);
  return {
    preset: resolved.name,
    source,
    routes: resolved.routes,
    models,
    pools: resolved.pools,
    settings: resolved.settings,
    pace_ahead_source: resolved.pace_ahead_source,
    ...(discovery ? { discovery } : {}),
    hash: presetHash(resolved),
  };
}

function formatUsage(usage) {
  if (!usage) return NO_USAGE_SOURCE;
  const windows = usage.windows.map(({ id, optional }) => id + (optional ? "?" : "")).join(",");
  return `${usage.adapter}:${usage.source}/${windows}`;
}

function registryRowsFor(registry, preset) {
  const pools = new Set(preset.pools.map(({ pool }) => pool));
  const lines = ["", "REGISTRY", "| Pool | Cap | Usage |", "| :--- | :--- | :--- |"];
  for (const entry of registry.pools.filter(({ pool }) => pools.has(pool))) {
    lines.push(`| ${entry.pool} | ${entry.cap} | ${formatUsage(entry.usage)} |`);
  }
  const windows = registry.modelWindows.filter(({ pool }) => pools.has(pool));
  if (windows.length) {
    lines.push("", "MODEL WINDOWS", "| Pool | Model | Usage |", "| :--- | :--- | :--- |");
    for (const entry of windows) lines.push(`| ${entry.pool} | ${entry.model} | ${formatUsage(entry.usage)} |`);
  }
  const costs = (registry.costs ?? []).filter(({ pool }) => pools.has(pool));
  if (costs.length) {
    lines.push("", "COSTS", "| Key | Window | Points |", "| :--- | :--- | :--- |");
    for (const entry of costs) lines.push(`| ${entry.key} | ${entry.window} | ${entry.points} |`);
  }
  return lines.join("\n");
}

function main() {
  const args = parseArguments(process.argv.slice(2));
  const { name, source } = resolvePresetName(args);
  const isBase = source === "base";
  const path = isBase ? null : presetFile(name);
  if (!isBase && !path) throw new AskUser(`Preset "${name}" does not exist. Pick a preset:\n${describePresets()}`);
  const text = isBase ? "" : readFileSync(path, "utf8");
  let preset;
  try {
    preset = isBase ? loadBasePreset() : loadPreset(name);
  } catch (error) {
    if (!error.message.startsWith(`Preset "${name}" is invalid:`)) throw error;
    throw new AskUser(`${error.message}\nFix it, or pick another preset.`);
  }
  const mode = args.mode ?? DEFAULT_MODE;
  console.log(`orchestrate: preset ${name} (${source}), mode ${mode}${args.mode ? "" : " (default)"}`);
  console.log(`ARGS: ${args.argsCount}\n`);
  console.log(text.split(/\r?\n/).slice(2).join("\n").trim());
  console.log(registryRowsFor(loadRegistry(), preset));
}

function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isCliEntry()) {
  try {
    main();
  } catch (error) {
    if (!(error instanceof AskUser)) throw error;
    console.log(`ASK: ${error.message}`);
    process.exit(EXIT_ASK);
  }
}
