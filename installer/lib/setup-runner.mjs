import { accessSync, constants, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { checkRequires, findCommand, homeDirectory, runCheckSteps } from "./probes.mjs";
import { defaultSetup } from "./setup-schema.mjs";
import { renderCommand } from "./shell-command.mjs";

const CLAUDE_JSON = ".claude.json";
const DEFAULT_PATHEXT = ".EXE;.CMD;.BAT;.COM";
const FORWARD_ENV_PREFIX = "{forwardEnv:";
const MAX_RECHECKS = 3;
const SHELLS = ["powershell", "cmd", "posix"];

const ANSWER_RECHECK = "recheck";
const ANSWER_SKIP = "skip";
const ANSWER_DECLINE = "decline";
const ANSWER_LEAVE = "leave";
const ANSWER_CANCEL = "cancel";

const EXIT_DONE = 0;
const EXIT_PENDING = 1;
const EXIT_NEEDS_DECISION = 2;

const ANSWERS = {
  external: [ANSWER_RECHECK, ANSWER_SKIP, ANSWER_DECLINE],
  undo: [ANSWER_RECHECK, ANSWER_LEAVE, ANSWER_CANCEL],
};

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function placeholderValues({ context, env }) {
  const claudeJson = env.CLAUDE_CONFIG_DIR ? join(context.configDir, CLAUDE_JSON) : join(context.home, CLAUDE_JSON);
  return {
    target: context.target,
    home: context.home,
    configDir: context.configDir,
    node: process.execPath,
    skillDir: join(context.target, context.skill),
    claudeJson,
  };
}

function expandTemplate({ template, context, env }) {
  const values = placeholderValues({ context, env });
  return template.replace(/\{([^{}]+)\}/g, (match, name) => values[name] ?? match);
}

function forwardedEnvironment({ probe, env }) {
  const names = probe.forwardEnv?.names ?? [];
  return Object.fromEntries(names
    .filter((name) => env[name] !== undefined)
    .map((name) => [name, env[name]]));
}

function commandTokens({ step, context, env, forwarded }) {
  return step.command.flatMap((token) => {
    if (!token.startsWith(FORWARD_ENV_PREFIX)) return [expandTemplate({ template: token, context, env })];
    const flag = token.slice(FORWARD_ENV_PREFIX.length, -1);
    return Object.entries(forwarded).flatMap(([name, value]) => [flag, `${name}=${value}`]);
  });
}

function renderTokens({ tokens, context, env }) {
  if (!env.CLAUDE_CONFIG_DIR) {
    const shell = process.platform === "win32" ? "powershell" : "posix";
    return [{ shell, text: renderCommand(tokens, { shell }) }];
  }
  return SHELLS.map((shell) => ({ shell, text: renderCommand(tokens, { shell, configDir: context.configDir }) }));
}

function renderUndo({ step, context, env }) {
  const tokens = step.undo.map((token) => expandTemplate({ template: token, context, env }));
  return renderTokens({ tokens, context, env });
}

function result({ state, detail, commands = [], undo = [], env = {} }) {
  return { state, detail, commands, undo, env };
}

function readKey({ file, keyPath }) {
  if (!existsSync(file)) return { missing: true };
  let document;
  try {
    document = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { error: `${file} is not readable JSON: ${error.message}` };
  }
  let current = document;
  for (const key of keyPath) {
    if (!isPlainObject(current)) return { error: `${file} has an unexpected shape at ${key}` };
    if (!Object.hasOwn(current, key)) return { missing: true };
    current = current[key];
  }
  return { registered: current };
}

function normalizedPath(path) {
  let resolved = resolve(path);
  try {
    resolved = realpathSync(resolved);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function outsideDirectory({ directory, candidate }) {
  const remainder = relative(normalizedPath(directory), normalizedPath(candidate));
  return remainder === ".." || remainder.startsWith(`..${sep}`) || isAbsolute(remainder);
}

function isRunnableFile({ path, extensions }) {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform === "win32") return extensions.includes(extname(path).toLowerCase());
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function commandExists({ command, env }) {
  if (!isAbsolute(command)) return findCommand({ name: command, env }) !== null;
  const extensions = process.platform === "win32"
    ? (env.PATHEXT ?? DEFAULT_PATHEXT).split(";").filter(Boolean).map((extension) => extension.toLowerCase())
    : [""];
  return isRunnableFile({ path: command, extensions });
}

function sameArguments({ registered, expected }) {
  return registered.length === expected.length && registered.every((value, index) => {
    if (index === 0) return normalizedPath(value) === normalizedPath(expected[0]);
    return value === expected[index];
  });
}

function differingEnvKeys({ registered, expected, names }) {
  const source = isPlainObject(registered) ? registered : {};
  return names.filter((name) => source[name] !== expected[name]).sort();
}

function validRegistrationShape(registered) {
  if (!isPlainObject(registered) || typeof registered.command !== "string") return false;
  if (!Array.isArray(registered.args) || !registered.args.every((value) => typeof value === "string")) return false;
  if (typeof registered.args[0] !== "string") return false;
  return registered.env === undefined || (isPlainObject(registered.env)
    && Object.values(registered.env).every((value) => typeof value === "string"));
}

function classifyRegistration({ registered, expected, context, env, names, absent }) {
  if (absent) return { state: "absent", detail: "external registration is absent" };
  if (!validRegistrationShape(registered)) return { state: "unknown", detail: "the registered entry has an unexpected shape" };
  if (outsideDirectory({ directory: join(context.target, context.skill), candidate: registered.args[0] })) {
    return { state: "foreign", detail: `registered from ${registered.args[0]}, outside this target` };
  }
  if (!commandExists({ command: registered.command, env })) {
    return { state: "drifted", detail: `registered binary ${registered.command} no longer exists` };
  }
  if (normalizedPath(registered.command) !== normalizedPath(expected.command)) {
    return { state: "drifted", detail: `registered command differs from ${expected.command}` };
  }
  if (!sameArguments({ registered: registered.args, expected: expected.args })) {
    return { state: "drifted", detail: `registered arguments differ from ${JSON.stringify(expected.args)}` };
  }
  const envKeys = differingEnvKeys({ registered: registered.env, expected: expected.env, names });
  if (envKeys.length > 0) {
    return { state: "drifted", detail: `registered env differs from this target on ${envKeys.join(", ")}` };
  }
  return { state: "current", detail: "registered and matches this target" };
}

export async function runExternalStep({ step, context }) {
  const env = context.env ?? process.env;
  const file = expandTemplate({ template: step.probe.file, context, env });
  const read = readKey({ file, keyPath: step.probe.keyPath });
  const forwarded = forwardedEnvironment({ probe: step.probe, env });
  const undo = renderUndo({ step, context, env });
  if (read.error) return result({ state: "unknown", detail: `${read.error}; check by hand`, undo });
  const expected = {
    command: expandTemplate({ template: step.probe.expect.command, context, env }),
    args: step.probe.expect.args.map((arg) => expandTemplate({ template: arg, context, env })),
    env: forwarded,
  };
  const classified = classifyRegistration({
    registered: read.registered, expected, context, env, names: step.probe.forwardEnv?.names ?? [], absent: read.missing,
  });
  if (classified.state === "foreign" || classified.state === "unknown" || classified.state === "current") {
    return result({ ...classified, undo, env: forwarded });
  }
  const tokens = commandTokens({ step, context, env, forwarded });
  const commands = renderTokens({ tokens, context, env });
  const replaceHint = classified.state === "drifted" ? "; run the undo command first, then the commands below" : "";
  return result({ ...classified, detail: `${classified.detail}${replaceHint}`, commands, undo, env: forwarded });
}

function externalSteps(setup) {
  return setup.steps.filter((step) => step.type === "external");
}

function stepReport({ step, outcome, status }) {
  return {
    id: step.id,
    description: step.description,
    status,
    state: outcome.state,
    detail: outcome.detail,
    commands: outcome.commands,
    undo: outcome.undo,
    env: outcome.env,
  };
}

function isExternalSettled(outcome) {
  return outcome.state === "current";
}

function isUndoSettled(outcome) {
  return outcome.state === "absent" || outcome.state === "foreign";
}

async function resolveByAsking({ ask, request, first, probe, isSettled }) {
  const allowed = ANSWERS[request.kind];
  let outcome = first;
  for (let rechecks = 0; rechecks < MAX_RECHECKS; rechecks++) {
    const answer = await ask({ ...request, state: outcome.state, detail: outcome.detail, commands: outcome.commands, undo: outcome.undo, env: outcome.env });
    if (answer !== ANSWER_RECHECK) return { result: outcome, answer: allowed.includes(answer) ? answer : allowed[1] };
    outcome = await probe();
    if (isSettled(outcome)) return { result: outcome, answer: ANSWER_RECHECK };
  }
  return { result: outcome, answer: null };
}

function externalStatus({ outcome, answer }) {
  if (outcome.state === "current") return "current";
  if (answer === ANSWER_DECLINE) return "declined";
  return answer === ANSWER_SKIP ? "skipped" : "pending";
}

function appliedEntry({ outcome, entry, step, now }) {
  const earlier = entry?.setup?.applied?.[step.id];
  return { undo: outcome.undo, at: earlier?.at ?? now.toISOString() };
}

async function runExternal({ skill, step, entry, context, ask, now }) {
  const probe = () => runExternalStep({ step, context });
  const first = await probe();
  if (first.state !== "absent" && first.state !== "drifted") {
    const applied = first.state === "current" ? appliedEntry({ outcome: first, entry, step, now }) : null;
    return { report: stepReport({ step, outcome: first, status: first.state }), applied };
  }
  if (!ask) return { report: stepReport({ step, outcome: first, status: "pending" }), applied: null };
  const request = { kind: "external", skill, step };
  const { result: outcome, answer } = await resolveByAsking({ ask, request, first, probe, isSettled: isExternalSettled });
  const status = externalStatus({ outcome, answer });
  return {
    report: stepReport({ step, outcome, status }),
    applied: status === "current" ? appliedEntry({ outcome, entry, step, now }) : null,
    declinedAt: status === "declined" ? now.toISOString() : null,
  };
}

function declinedReport(step) {
  const outcome = result({ state: "unknown", detail: "declined earlier" });
  return stepReport({ step, outcome, status: "declined" });
}

async function runExternalSteps({ skill, setup, entry, context, ask, now }) {
  const external = [];
  const applied = {};
  const declined = {};
  for (const step of externalSteps(setup)) {
    if (entry?.setup?.declined?.[step.id]) {
      external.push(declinedReport(step));
      continue;
    }
    const outcome = await runExternal({ skill, step, entry, context, ask, now });
    external.push(outcome.report);
    if (outcome.applied) applied[step.id] = outcome.applied;
    if (outcome.declinedAt) declined[step.id] = outcome.declinedAt;
  }
  return { external, applied, declined };
}

function pendingExit(external) {
  return external.some((report) => ["pending", "skipped"].includes(report.status)) ? EXIT_PENDING : EXIT_DONE;
}

function undoProbe({ step, recipe, sourceSkill, context }) {
  const unprobed = result({ state: "unknown", detail: "manifest unavailable, undo comes from the record", undo: recipe.undo });
  if (!step || !sourceSkill) return async () => unprobed;
  return async () => {
    const probed = await runExternalStep({ step, context });
    return { ...probed, undo: probed.undo.length > 0 ? probed.undo : recipe.undo };
  };
}

function undoStatus({ outcome, answer }) {
  if (isUndoSettled(outcome)) return "gone";
  if (answer === ANSWER_LEAVE) return "left";
  return answer === ANSWER_CANCEL ? "cancelled" : "pending";
}

async function undoOne({ skill, id, step, recipe, sourceSkill, context, ask }) {
  const reported = { id, description: step?.description ?? id };
  const probe = undoProbe({ step, recipe, sourceSkill, context });
  const first = await probe();
  if (isUndoSettled(first)) return stepReport({ step: reported, outcome: first, status: "gone" });
  if (!ask) return stepReport({ step: reported, outcome: first, status: "pending" });
  const request = { kind: "undo", skill, step: reported };
  const { result: outcome, answer } = await resolveByAsking({ ask, request, first, probe, isSettled: isUndoSettled });
  return stepReport({ step: reported, outcome, status: undoStatus({ outcome, answer }) });
}

async function runRemoveSetup({ skill, setup, sourceSkill, entry, context, ask }) {
  const external = [];
  let exit = EXIT_DONE;
  for (const [id, recipe] of Object.entries(entry?.setup?.applied ?? {})) {
    const step = externalSteps(setup).find((candidate) => candidate.id === id);
    const report = await undoOne({ skill, id, step, recipe, sourceSkill, context, ask });
    external.push(report);
    if (report.status === "pending" || report.status === "cancelled") exit = EXIT_NEEDS_DECISION;
    if (report.status === "cancelled") break;
  }
  return { requires: [], checks: [], external, declined: {}, applied: {}, exit };
}

function installedSetupChecks({ entry, target, configDir, home, env }) {
  const setup = { ...defaultSetup(), steps: entry?.setup?.checks ?? [] };
  return runCheckSteps({ setup, target, configDir, home, env });
}

export async function runSetup({ skill, sourceSkill, entry, mode, target, configDir, env = process.env, ask = null, now = new Date() }) {
  const setup = sourceSkill?.setup ?? defaultSetup();
  const home = homeDirectory(env);
  const context = { skill, target, configDir, home, env };
  if (mode === "remove") return runRemoveSetup({ skill, setup, sourceSkill, entry, context, ask });
  if (mode === "held") {
    const heldChecks = installedSetupChecks({ entry, target, configDir, home, env });
    return { requires: [], checks: heldChecks, external: [], declined: {}, applied: {}, exit: EXIT_DONE };
  }
  const checks = runCheckSteps({ setup, target, configDir, home, env });
  const requires = checkRequires({ setup, env });
  const { external, applied, declined } = await runExternalSteps({ skill, setup, entry, context, ask, now });
  return { requires, checks, external, declined, applied, exit: pendingExit(external) };
}
