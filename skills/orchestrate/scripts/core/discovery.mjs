// Model discovery: parses model ids, resolves preset Model cells against adapter catalogues and filters options.
// A Model cell is a pinned id, a family (`opus`), or a family with a constraint (`opus@latest`, `opus@>=5.5`, `opus@5.5`).

import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const VENDOR_PREFIXES = ["claude", "gemini", "gpt", "kimi"];
// Harness priority order: the first adapter that answers for a provider wins.
const DISCOVERY_ADAPTERS = ["t3", "claude-code"];
// Same limit as usage reads (usage.mjs); not imported because resolve.mjs loads this module and usage.mjs loads resolve.mjs.
const ADAPTER_TIMEOUT_MS = 3000;
const CATALOGUE = "catalogue";
const ALIASES = "aliases";
const NOT_DISCOVERED = "not discovered";
const MIN_PREFIX = ">=";
const NAMESPACE_SEPARATOR = "/";
const CONSTRAINT_SEPARATOR = "@";
const SNAPSHOT_TOKEN = /^\d{8}$/;
const VERSION_TOKEN = /^\d+(\.\d+)*$/;
const PREFIXED_VERSION_TOKEN = /^([a-z]+)(\d+(?:\.\d+)*)$/;
const CONSTRAINT_PATTERN = /^(latest|>=\d+(\.\d+)*|\d+(\.\d+)*)$/;
const BOOLEAN_VALUES = ["true", "false"];
const UNSET = "-";

// ---- parsing ----

function readNamedToken(token, parsed) {
  const prefixed = PREFIXED_VERSION_TOKEN.exec(token);
  parsed.familyTokens.push(prefixed ? prefixed[1] : token);
  if (prefixed) parsed.versionParts.push(prefixed[2]);
}

function readToken(token, parsed) {
  if (SNAPSHOT_TOKEN.test(token)) parsed.snapshot = token;
  else if (VERSION_TOKEN.test(token)) parsed.versionParts.push(token);
  else readNamedToken(token, parsed);
}

// Splits an id into family, version and snapshot with the same rules for every adapter.
export function parseModelId(id) {
  const lower = String(id).toLowerCase();
  const tokens = lower.slice(lower.lastIndexOf(NAMESPACE_SEPARATOR) + 1).split("-").filter(Boolean);
  const meaningful = VENDOR_PREFIXES.includes(tokens[0]) && tokens.length > 1 ? tokens.slice(1) : tokens;
  const parsed = { familyTokens: [], versionParts: [], snapshot: null };
  for (const token of meaningful) readToken(token, parsed);
  return {
    family: parsed.familyTokens.join("-"),
    version: parsed.versionParts.length > 0 ? parsed.versionParts.join(".") : null,
    snapshot: parsed.snapshot,
  };
}

function versionParts(version) {
  return version === null ? [] : version.split(".").map(Number);
}

function compareVersionNumbers(left, right) {
  const leftParts = versionParts(left);
  const rightParts = versionParts(right);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index++) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

// The undated id is the moving alias, so it outranks a dated snapshot of the same version.
function compareSnapshots(left, right) {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return left > right ? 1 : -1;
}

// Both arguments are parseModelId results; positive means `left` is newer.
export function compareVersions(left, right) {
  return compareVersionNumbers(left.version, right.version) || compareSnapshots(left.snapshot, right.snapshot);
}

function rejectSpec(cell, reason) {
  return new Error(`model "${cell}": ${reason}`);
}

function readConstraint(rule) {
  if (rule === "latest") return { type: "latest" };
  if (rule.startsWith(MIN_PREFIX)) return { type: "min", version: rule.slice(MIN_PREFIX.length) };
  return { type: "exact", version: rule };
}

// A cell without @ stays bare: whether it is a pin or a family depends on the catalogue.
export function parseModelSpec(cell) {
  const text = String(cell).trim();
  const at = text.indexOf(CONSTRAINT_SEPARATOR);
  if (at === -1) return { kind: "bare", text };
  const family = text.slice(0, at).toLowerCase();
  const rule = text.slice(at + 1);
  if (!family || /\d/.test(family)) throw rejectSpec(text, "the family before @ must be non-empty and have no digits");
  if (!CONSTRAINT_PATTERN.test(rule)) throw rejectSpec(text, "the part after @ must be latest, >=<version> or <version>");
  return { kind: "constraint", family, constraint: readConstraint(rule) };
}

// A registry model cell names a resolved id, its original Model cell or constraint family, or the id's family.
export function bindsModel(registryModel, model, spec = null) {
  const registry = registryModel.toLowerCase();
  if (registry === model.toLowerCase() || registry === parseModelId(model).family) return true;
  if (!spec) return false;
  const requested = spec.toLowerCase();
  return registry === requested || registry === requested.split(CONSTRAINT_SEPARATOR)[0];
}

// ---- resolution ----

function describeEntry(model) {
  return { ...model, ...parseModelId(model.id), aliases: (model.aliases ?? []).map((alias) => alias.toLowerCase()) };
}

const newestOf = (entries) => entries.reduce((best, entry) => (compareVersions(entry, best) > 0 ? entry : best));
const membersOf = (entries, family) => entries.filter((entry) => entry.family === family);
const isFamilyShaped = (text, parsed) => !text.includes(NAMESPACE_SEPARATOR) && parsed.version === null;

function satisfies(entry, { type, version }) {
  if (type === "latest") return true;
  const order = compareVersionNumbers(entry.version, version);
  return type === "min" ? order >= 0 : order === 0;
}

function pinned(entry, entries) {
  const newest = newestOf(membersOf(entries, entry.family));
  const isOutdated = entry.version !== null && compareVersions(newest, entry) > 0;
  return { entry, kind: "pin", ...(isOutdated ? { note: `newer ${newest.id} available` } : {}) };
}

function fallbackFromPin(text, entries, provider) {
  const family = parseModelId(text).family;
  const members = membersOf(entries, family);
  if (members.length === 0) return { entry: null, kind: "pin" };
  const entry = newestOf(members);
  return { entry, kind: "pin", note: `pinned ${text} not offered by ${provider}; using ${entry.id} (family ${family})` };
}

function selectBare(text, entries, provider) {
  const lower = text.toLowerCase();
  const exact = entries.find((entry) => entry.id.toLowerCase() === lower);
  if (exact) return pinned(exact, entries);
  const parsed = parseModelId(lower);
  const members = isFamilyShaped(lower, parsed) ? membersOf(entries, parsed.family) : [];
  if (members.length > 0) return { entry: newestOf(members), kind: "family" };
  const aliased = entries.find((entry) => entry.aliases.includes(lower));
  return aliased ? pinned(aliased, entries) : fallbackFromPin(lower, entries, provider);
}

function selectFromCatalogue(spec, entries, provider) {
  if (spec.kind === "bare") return selectBare(spec.text, entries, provider);
  const matches = membersOf(entries, spec.family).filter((entry) => satisfies(entry, spec.constraint));
  return { entry: matches.length > 0 ? newestOf(matches) : null, kind: "family" };
}

const inAliasFamily = (entry, family) => entry.family === family || entry.aliases.includes(family);

// An alias catalogue names families only; the harness picks the version, so a constraint cannot be checked here.
function selectFromAliases(spec, entries) {
  if (spec.kind === "constraint") {
    const entry = entries.find((candidate) => inAliasFamily(candidate, spec.family)) ?? null;
    return { entry, kind: "family", ...(entry ? { note: `constraint unchecked: harness resolves ${spec.family}` } : {}) };
  }
  const lower = spec.text.toLowerCase();
  if (/\d/.test(lower) || lower.includes(NAMESPACE_SEPARATOR)) return null;
  const family = entries.find((entry) => inAliasFamily(entry, lower));
  return { entry: family ?? null, kind: "family" };
}

function noteOf(choice, discovery) {
  if (choice.note) return choice.note;
  const offersNothing = !choice.entry && discovery.models.length === 0 && discovery.reason;
  return offersNothing ? `provider ${discovery.reason}` : undefined;
}

// discovery is the adapter's answer for row.provider, or null when nobody answered; such a row stays literal.
export function resolveModelRow(row, discovery) {
  if (!discovery) return row;
  const spec = parseModelSpec(row.model);
  const entries = discovery.models.map(describeEntry);
  const choice = discovery.kind === ALIASES ? selectFromAliases(spec, entries) : selectFromCatalogue(spec, entries, row.provider);
  if (choice === null) return row;
  const note = noteOf(choice, discovery);
  const resolution = { source: discovery.source, kind: choice.kind, ...(note ? { note } : {}) };
  const base = { ...row, model_spec: row.model, resolution };
  return choice.entry ? { ...base, model: choice.entry.id } : { ...base, unavailable: NOT_DISCOVERED };
}

// ---- options ----

function isOffered(offered, value) {
  if (offered === undefined) return false;
  if (offered === "boolean") return BOOLEAN_VALUES.includes(value);
  return offered.includes(value);
}

// offered maps an option id to its allowed values or "boolean". Without any, the cell is returned untouched.
export function filterOptions(optionsCell, offered) {
  const cell = optionsCell ?? "";
  const hasDescriptors = Boolean(offered) && Object.keys(offered).length > 0;
  if (!cell || cell === UNSET || !hasDescriptors) return { options: cell, dropped: [] };
  const pairs = cell.split(",").map((pair) => pair.trim()).filter(Boolean);
  const dropped = pairs.filter((pair) => {
    const [key, ...rest] = pair.split("=");
    return !isOffered(offered[key], rest.join("="));
  });
  if (dropped.length === 0) return { options: cell, dropped };
  return { options: pairs.filter((pair) => !dropped.includes(pair)).join(", "), dropped };
}

// ---- gathering ----

async function withTimeout(run, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

function isValidDiscovery(result) {
  return Boolean(result) && Array.isArray(result.models) && [CATALOGUE, ALIASES].includes(result.kind)
    && typeof result.source === "string" && result.models.every((model) => typeof model?.id === "string");
}

// state.mjs `warn` is not imported: it sits in an import cycle with resolve.mjs, which loads this module.
function warnOnce(context, message) {
  if (!context.warnings.includes(message)) context.warnings.push(message);
}

async function askAdapter(context, adapter, provider) {
  const path = join(context.adapterDir, `${adapter}.mjs`);
  if (!existsSync(path)) return null;
  const label = `adapter ${adapter} discovery for ${provider}`;
  try {
    const module = await import(pathToFileURL(path).href);
    if (typeof module.discover !== "function") return null;
    const result = await withTimeout((signal) => module.discover(provider, { signal }), context.adapterTimeoutMs ?? ADAPTER_TIMEOUT_MS);
    if (result === null || result === undefined) return null;
    if (isValidDiscovery(result)) return result;
    warnOnce(context, `${label}: invalid discovery shape`);
  } catch (error) {
    warnOnce(context, `${label}: ${error.message}`);
  }
  return null;
}

async function discoverProvider(context, provider) {
  for (const adapter of DISCOVERY_ADAPTERS) {
    const result = await askAdapter(context, adapter, provider);
    if (result) return result;
  }
  return null;
}

// Map of provider to the first adapter answer; providers nobody answers are left out and keep their literal cells.
export async function discoverCatalogue(context, providers) {
  const distinct = [...new Set(providers.filter(Boolean))];
  const answers = await Promise.all(distinct.map(async (provider) => [provider, await discoverProvider(context, provider)]));
  return new Map(answers.filter(([, result]) => result !== null));
}
