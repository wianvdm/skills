export const SETUP_SCHEMA = 2;

const TOP_LEVEL_KEYS = ["schema", "protected", "keep", "requires", "companions", "replaces", "externalState", "busy", "steps"];
const SKILL_NAME_PATTERN = /^[a-z0-9-]{1,64}$/;
const STEP_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SENSITIVE_ENV_NAME_PATTERN = /TOKEN|SECRET|PASSWORD|KEY/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
const PLACEHOLDER_PATTERN = /\{([^{}]*)\}/g;
const FORWARD_ENV_PATTERN = /^forwardEnv:-[A-Za-z0-9-]+$/;
const KNOWN_PLACEHOLDERS = new Set(["target", "home", "configDir", "node", "skillDir", "claudeJson"]);
const REQUIRE_KINDS = new Set(["node", "command"]);
const CHECK_KINDS = new Set(["path-exists", "command"]);
const STEP_TYPES = new Set(["check", "external"]);

export function defaultSetup() {
  return {
    schema: SETUP_SCHEMA,
    protected: ["presets/**"],
    keep: [],
    requires: [],
    companions: [],
    replaces: [],
    externalState: [],
    busy: [],
    steps: [],
  };
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(isNonEmptyString);
}

function unknownKeys({ value, allowed, where }) {
  return Object.keys(value).filter((key) => !allowed.includes(key)).map((key) => `${where}: unknown key "${key}"`);
}

function missingStrings({ value, keys, where }) {
  return keys.filter((key) => !isNonEmptyString(value[key])).map((key) => `${where}.${key}: must be a non-empty string`);
}

function relativePathProblem(path) {
  if (path.includes("\\")) return "must use / separators";
  if (path.startsWith("/") || /^[A-Za-z]:/.test(path)) return "must be relative";
  const segments = path.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return "must not contain empty, . or .. segments";
  }
  return null;
}

function exactPathProblem(path) {
  return relativePathProblem(path) ?? (path.includes("*") ? "must be an exact path, no wildcards" : null);
}

function validatePathList({ value, where, pathProblem }) {
  if (!Array.isArray(value)) return [`${where}: must be an array`];
  const errors = [];
  value.forEach((path, index) => {
    const label = `${where}[${index}]`;
    if (!isNonEmptyString(path)) {
      errors.push(`${label}: must be a non-empty string`);
      return;
    }
    const problem = pathProblem(path);
    if (problem) errors.push(`${label}: ${problem}`);
  });
  return errors;
}

function validateNameList({ value, where }) {
  if (!Array.isArray(value)) return [`${where}: must be an array`];
  return value
    .map((name, index) => (typeof name === "string" && SKILL_NAME_PATTERN.test(name) ? null : `${where}[${index}]: must be a skill name`))
    .filter(Boolean);
}

function validateRequire({ item, where }) {
  if (!isPlainObject(item)) return [`${where}: must be an object`];
  if (!REQUIRE_KINDS.has(item.kind)) return [`${where}.kind: must be one of ${[...REQUIRE_KINDS].join(", ")}`];
  if (item.kind === "node") {
    const errors = unknownKeys({ value: item, allowed: ["kind", "min", "hint"], where });
    if (typeof item.min !== "string" || !SEMVER_PATTERN.test(item.min)) errors.push(`${where}.min: must be a x.y.z version`);
    return errors;
  }
  const errors = unknownKeys({ value: item, allowed: ["kind", "name", "hint"], where });
  errors.push(...missingStrings({ value: item, keys: ["name"], where }));
  if (item.hint !== undefined && !isNonEmptyString(item.hint)) errors.push(`${where}.hint: must be a non-empty string`);
  return errors;
}

function validateRequires({ value }) {
  if (!Array.isArray(value)) return ["requires: must be an array"];
  return value.flatMap((item, index) => validateRequire({ item, where: `requires[${index}]` }));
}

function validateGlob({ glob, where }) {
  if (!isNonEmptyString(glob)) return [`${where}: must be a non-empty string`];
  const problem = relativePathProblem(glob);
  if (problem) return [`${where}: ${problem}`];
  if (glob.includes("**")) return [`${where}: ** is not supported, use one * per segment`];
  return [];
}

function validateBusyMatch({ match, where }) {
  if (!isPlainObject(match)) return [`${where}: must be an object`];
  const errors = unknownKeys({ value: match, allowed: ["field", "each", "equals", "notIn"], where });
  errors.push(...missingStrings({ value: match, keys: ["field"], where }));
  if (match.each !== undefined && !isNonEmptyString(match.each)) errors.push(`${where}.each: must be a non-empty string`);
  const operators = ["equals", "notIn"].filter((key) => match[key] !== undefined);
  if (operators.length !== 1) errors.push(`${where}: needs exactly one of equals or notIn`);
  for (const key of operators) {
    if (!Array.isArray(match[key])) errors.push(`${where}.${key}: must be an array`);
  }
  return errors;
}

function validateFresh({ fresh, where }) {
  if (!isPlainObject(fresh)) return [`${where}: must be an object`];
  const errors = unknownKeys({ value: fresh, allowed: ["field", "ms"], where });
  errors.push(...missingStrings({ value: fresh, keys: ["field"], where }));
  if (!Number.isInteger(fresh.ms) || fresh.ms <= 0) errors.push(`${where}.ms: must be a positive integer`);
  return errors;
}

function validateBusyProbe({ probe, where, roots }) {
  if (!isPlainObject(probe)) return [`${where}: must be an object`];
  const errors = unknownKeys({ value: probe, allowed: ["id", "kind", "root", "glob", "match", "fresh", "message"], where });
  errors.push(...missingStrings({ value: probe, keys: ["id", "message"], where }));
  if (probe.kind !== "json-glob") errors.push(`${where}.kind: must be json-glob`);
  if (!roots.has(probe.root)) errors.push(`${where}.root: must be repo or an externalState id`);
  errors.push(...validateGlob({ glob: probe.glob, where: `${where}.glob` }));
  errors.push(...validateBusyMatch({ match: probe.match, where: `${where}.match` }));
  if (probe.fresh !== undefined) errors.push(...validateFresh({ fresh: probe.fresh, where: `${where}.fresh` }));
  return errors;
}

function validateBusy({ value, externalState }) {
  if (!Array.isArray(value)) return ["busy: must be an array"];
  const declarations = Array.isArray(externalState) ? externalState : [];
  const roots = new Set(["repo", ...declarations.map((entry) => entry?.id).filter(isNonEmptyString)]);
  return value.flatMap((probe, index) => validateBusyProbe({ probe, where: `busy[${index}]`, roots }));
}

function validateExternalStateEntry({ entry, where }) {
  if (!isPlainObject(entry)) return [`${where}: must be an object`];
  const errors = unknownKeys({ value: entry, allowed: ["id", "env", "default", "note"], where });
  errors.push(...missingStrings({ value: entry, keys: ["id", "env", "default", "note"], where }));
  if (isNonEmptyString(entry.id) && !STEP_ID_PATTERN.test(entry.id)) errors.push(`${where}.id: must be lower-case letters, digits and hyphens`);
  if (isNonEmptyString(entry.env) && !ENV_NAME_PATTERN.test(entry.env)) errors.push(`${where}.env: must be an environment variable name`);
  if (isNonEmptyString(entry.default) && !entry.default.startsWith("~/")) errors.push(`${where}.default: must start with ~/`);
  if (isNonEmptyString(entry.default) && entry.default.startsWith("~/")) {
    const problem = relativePathProblem(entry.default.slice(2));
    if (problem) errors.push(`${where}.default: ${problem}`);
  }
  return errors;
}

function validateExternalState({ value }) {
  if (!Array.isArray(value)) return ["externalState: must be an array"];
  const errors = value.flatMap((entry, index) => validateExternalStateEntry({ entry, where: `externalState[${index}]` }));
  return [...errors, ...duplicateIds({ items: value, where: "externalState" })];
}

function validatePlaceholders({ text, where, allowForwardEnv = false }) {
  const errors = [];
  for (const match of text.matchAll(PLACEHOLDER_PATTERN)) {
    const name = match[1];
    if (KNOWN_PLACEHOLDERS.has(name)) continue;
    if (allowForwardEnv && FORWARD_ENV_PATTERN.test(name) && match[0] === text) continue;
    errors.push(`${where}: unknown placeholder {${name}}`);
  }
  return errors;
}

function validateTemplateField({ step, key, where }) {
  if (!isNonEmptyString(step[key])) return [`${where}.${key}: must be a non-empty string`];
  return validatePlaceholders({ text: step[key], where: `${where}.${key}` });
}

function validateCheckStep({ step, where }) {
  if (!CHECK_KINDS.has(step.kind)) return [`${where}.kind: must be one of ${[...CHECK_KINDS].join(", ")}`];
  if (step.kind === "command") {
    return [
      ...unknownKeys({ value: step, allowed: ["id", "type", "kind", "name", "description"], where }),
      ...missingStrings({ value: step, keys: ["name"], where }),
    ];
  }
  const errors = [
    ...unknownKeys({ value: step, allowed: ["id", "type", "kind", "path", "expect", "description"], where }),
    ...validateTemplateField({ step, key: "path", where }),
  ];
  if (step.expect !== undefined) errors.push(...validateTemplateField({ step, key: "expect", where }));
  return errors;
}

function validateCommand({ value, where, allowForwardEnv }) {
  if (!isStringArray(value) || value.length === 0) return [`${where}: must be a non-empty array of non-empty strings`];
  return value.flatMap((token, index) => validatePlaceholders({
    text: token, where: `${where}[${index}]`, allowForwardEnv,
  }));
}

function validateProbeExpect({ expect, where }) {
  if (!isPlainObject(expect)) return [`${where}: must be an object`];
  const errors = unknownKeys({ value: expect, allowed: ["command", "args"], where });
  errors.push(...missingStrings({ value: expect, keys: ["command"], where }));
  if (isNonEmptyString(expect.command)) errors.push(...validatePlaceholders({ text: expect.command, where: `${where}.command` }));
  if (!isStringArray(expect.args)) errors.push(`${where}.args: must be an array of non-empty strings`);
  if (isStringArray(expect.args)) {
    errors.push(...expect.args.flatMap((arg, index) => validatePlaceholders({ text: arg, where: `${where}.args[${index}]` })));
  }
  return errors;
}

function validateForwardEnv({ forwardEnv, where }) {
  if (!isPlainObject(forwardEnv)) return [`${where}: must be an object`];
  const errors = unknownKeys({ value: forwardEnv, allowed: ["names"], where });
  if (!isStringArray(forwardEnv.names)) return [...errors, `${where}.names: must be an array of non-empty strings`];
  forwardEnv.names.forEach((name, index) => {
    if (!ENV_NAME_PATTERN.test(name)) errors.push(`${where}.names[${index}]: must be an environment variable name`);
    if (SENSITIVE_ENV_NAME_PATTERN.test(name)) errors.push(`${where}.names[${index}]: sensitive names are not allowed`);
  });
  return errors;
}

function validateJsonKeyProbe({ probe, where }) {
  if (!isPlainObject(probe)) return [`${where}: must be an object`];
  const errors = unknownKeys({ value: probe, allowed: ["kind", "file", "keyPath", "expect", "forwardEnv"], where });
  if (probe.kind !== "json-key") errors.push(`${where}.kind: must be json-key`);
  errors.push(...validateTemplateField({ step: probe, key: "file", where }));
  if (!isStringArray(probe.keyPath) || probe.keyPath.length === 0) errors.push(`${where}.keyPath: must be a non-empty array of strings`);
  errors.push(...validateProbeExpect({ expect: probe.expect, where: `${where}.expect` }));
  if (probe.forwardEnv !== undefined) {
    errors.push(...validateForwardEnv({ forwardEnv: probe.forwardEnv, where: `${where}.forwardEnv` }));
  }
  return errors;
}

function validateExternalStep({ step, where }) {
  const errors = unknownKeys({ value: step, allowed: ["id", "type", "description", "probe", "command", "undo"], where });
  errors.push(...validateJsonKeyProbe({ probe: step.probe, where: `${where}.probe` }));
  errors.push(...validateCommand({ value: step.command, where: `${where}.command`, allowForwardEnv: true }));
  errors.push(...validateCommand({ value: step.undo, where: `${where}.undo`, allowForwardEnv: false }));
  return errors;
}

function validateStep({ step, where }) {
  if (!isPlainObject(step)) return [`${where}: must be an object`];
  const errors = missingStrings({ value: step, keys: ["description"], where });
  if (typeof step.id !== "string" || !STEP_ID_PATTERN.test(step.id)) errors.push(`${where}.id: must be lower-case letters, digits and hyphens`);
  if (!STEP_TYPES.has(step.type)) return [...errors, `${where}.type: must be one of ${[...STEP_TYPES].join(", ")}`];
  const typeErrors = step.type === "check" ? validateCheckStep({ step, where }) : validateExternalStep({ step, where });
  return [...errors, ...typeErrors];
}

function duplicateIds({ items, where }) {
  const seen = new Set();
  const errors = [];
  for (const item of items) {
    if (!isPlainObject(item) || typeof item.id !== "string") continue;
    if (seen.has(item.id)) errors.push(`${where}: duplicate id "${item.id}"`);
    seen.add(item.id);
  }
  return errors;
}

function validateSteps({ value }) {
  if (!Array.isArray(value)) return ["steps: must be an array"];
  const errors = value.flatMap((step, index) => validateStep({ step, where: `steps[${index}]` }));
  return [...errors, ...duplicateIds({ items: value, where: "steps" })];
}

export function validateSetup(value) {
  if (!isPlainObject(value)) return ["setup: must be a JSON object"];
  const errors = unknownKeys({ value, allowed: TOP_LEVEL_KEYS, where: "setup" });
  if (value.schema !== SETUP_SCHEMA) errors.push(`schema: must be ${SETUP_SCHEMA}`);
  const withDefaults = { ...defaultSetup(), ...value };
  errors.push(...validatePathList({ value: withDefaults.protected, where: "protected", pathProblem: relativePathProblem }));
  errors.push(...validatePathList({ value: withDefaults.keep, where: "keep", pathProblem: exactPathProblem }));
  errors.push(...validateRequires({ value: withDefaults.requires }));
  errors.push(...validateNameList({ value: withDefaults.companions, where: "companions" }));
  errors.push(...validateNameList({ value: withDefaults.replaces, where: "replaces" }));
  errors.push(...validateExternalState({ value: withDefaults.externalState }));
  errors.push(...validateBusy({ value: withDefaults.busy, externalState: withDefaults.externalState }));
  if (Array.isArray(withDefaults.busy)) errors.push(...duplicateIds({ items: withDefaults.busy, where: "busy" }));
  errors.push(...validateSteps({ value: withDefaults.steps }));
  return errors;
}
