import { execFileSync } from "node:child_process";
import { accessSync, constants, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, join, resolve } from "node:path";

import { defaultSetup } from "./setup-schema.mjs";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const GIT_TIMEOUT_MS = 15000;
const MAX_DETAIL_FILES = 3;

export function homeDirectory(env) {
  const fromEnv = process.platform === "win32" ? env.USERPROFILE ?? env.HOME : env.HOME;
  return fromEnv || homedir();
}

function toMillis(now) {
  return now instanceof Date ? now.getTime() : Number(now);
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`${path}: ${error.message}`, { cause: error });
  }
}

function repoRootOf(cwd) {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GIT_TIMEOUT_MS,
      killSignal: "SIGKILL",
      windowsHide: true,
    }).trim();
  } catch {
    return null;
  }
}

export function resolveExternalState({ setup, env = process.env }) {
  const home = homeDirectory(env);
  return (setup?.externalState ?? []).map((entry) => ({
    ...entry,
    path: env[entry.env] ?? join(home, ...entry.default.slice(2).split("/")),
  }));
}

function probeRoot({ probe, setup, cwd, env }) {
  if (probe.root === "repo") return repoRootOf(cwd);
  return resolveExternalState({ setup, env }).find((entry) => entry.id === probe.root)?.path ?? null;
}

function segmentPattern(segment) {
  const escaped = segment.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*");
  return new RegExp(`^${escaped}$`, "i");
}

function isDirectory(entry) {
  return entry.isDirectory();
}

function isFile(entry) {
  return entry.isFile();
}

function childNames({ directory, matchesType }) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter(matchesType)
      .map((entry) => entry.name);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error(`${directory}: ${error.message}`, { cause: error });
  }
}

function expandGlob({ root, glob }) {
  const segments = glob.split("/");
  let current = [root];
  segments.forEach((segment, index) => {
    const wantDirectories = index < segments.length - 1;
    const matchesType = wantDirectories ? isDirectory : isFile;
    const pattern = segmentPattern(segment);
    current = current.flatMap((directory) => childNames({ directory, matchesType })
      .filter((name) => pattern.test(name))
      .map((name) => join(directory, name)));
  });
  return current;
}

function isFresh({ document, fresh, nowMillis }) {
  if (!fresh) return true;
  const timestamp = Date.parse(document?.[fresh.field]);
  return Number.isFinite(timestamp) && nowMillis - timestamp <= fresh.ms;
}

function itemMatches({ item, match }) {
  if (typeof item !== "object" || item === null || !(match.field in item)) return false;
  const included = (match.equals ?? match.notIn).includes(item[match.field]);
  return match.equals ? included : !included;
}

function documentMatches({ document, match }) {
  if (typeof document !== "object" || document === null) return false;
  if (!match.each) return itemMatches({ item: document, match });
  const items = document[match.each];
  return Array.isArray(items) && items.some((item) => itemMatches({ item, match }));
}

function runBusyProbe({ probe, setup, cwd, env, nowMillis }) {
  try {
    const root = probeRoot({ probe, setup, cwd, env });
    if (!root) return null;
    const hits = expandGlob({ root, glob: probe.glob }).filter((path) => {
      const document = readJson(path);
      return isFresh({ document, fresh: probe.fresh, nowMillis }) && documentMatches({ document, match: probe.match });
    });
    if (hits.length === 0) return null;
    const shown = hits.slice(0, MAX_DETAIL_FILES).join(", ");
    const more = hits.length > MAX_DETAIL_FILES ? `, +${hits.length - MAX_DETAIL_FILES} more` : "";
    return `${probe.message} (${shown}${more})`;
  } catch (error) {
    return `${probe.message} (${error.message})`;
  }
}

export function runBusyProbes({ setup, cwd, env = process.env, now = new Date() }) {
  const probes = setup?.busy ?? defaultSetup().busy;
  const nowMillis = toMillis(now);
  const details = probes.map((probe) => runBusyProbe({ probe, setup, cwd, env, nowMillis })).filter(Boolean);
  return { busy: details.length > 0, detail: details.join("; ") };
}

function pathEntries(env) {
  return (env.PATH ?? env.Path ?? env.path ?? "").split(delimiter).filter(Boolean);
}

function isRunnableFile(path) {
  try {
    if (!statSync(path).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function commandCandidates({ directory, name, env }) {
  const base = join(directory, name);
  if (process.platform !== "win32") return [base];
  const extensions = (env.PATHEXT ?? DEFAULT_PATHEXT).split(";").filter(Boolean);
  const hasExtension = extensions.includes(extname(name).toUpperCase());
  return hasExtension ? [base] : [base, ...extensions.map((extension) => `${base}${extension.toLowerCase()}`)];
}

export function findCommand({ name, env = process.env }) {
  for (const directory of pathEntries(env)) {
    const found = commandCandidates({ directory, name, env }).find(isRunnableFile);
    if (found) return found;
  }
  return null;
}

function versionAtLeast({ actual, minimum }) {
  const actualParts = actual.split(".").map(Number);
  const minimumParts = minimum.split(".").map(Number);
  for (let index = 0; index < minimumParts.length; index++) {
    const difference = (actualParts[index] ?? 0) - minimumParts[index];
    if (difference !== 0) return difference > 0;
  }
  return true;
}

function checkRequirement({ requirement, env }) {
  const hint = requirement.hint ?? null;
  if (requirement.kind === "node") {
    const actual = process.versions.node;
    const ok = versionAtLeast({ actual, minimum: requirement.min });
    return {
      kind: "node",
      name: "node",
      ok,
      detail: ok ? `node ${actual}` : `node ${actual} is below ${requirement.min}`,
      hint: hint ?? "https://nodejs.org",
    };
  }
  const found = findCommand({ name: requirement.name, env });
  return {
    kind: "command",
    name: requirement.name,
    ok: found !== null,
    detail: found ?? `${requirement.name} not found on PATH`,
    hint,
  };
}

export function checkRequires({ setup, env = process.env }) {
  const requirements = setup?.requires ?? defaultSetup().requires;
  return requirements.map((requirement) => checkRequirement({ requirement, env }));
}

function expandPlaceholders({ template, target, configDir, home }) {
  const values = { target, configDir, home };
  return template.replace(/\{(target|configDir|home)\}/g, (_, name) => values[name]);
}

function sameFile({ left, right }) {
  try {
    const leftReal = realpathSync(left);
    const rightReal = realpathSync(right);
    return process.platform === "win32" ? leftReal.toLowerCase() === rightReal.toLowerCase() : leftReal === rightReal;
  } catch {
    return false;
  }
}

function pathExists(path) {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

function runPathExistsCheck({ step, context }) {
  const path = resolve(expandPlaceholders({ template: step.path, ...context }));
  if (!pathExists(path)) return { id: step.id, ok: false, detail: `${path} does not exist` };
  if (!step.expect) return { id: step.id, ok: true, detail: path };
  const expected = resolve(expandPlaceholders({ template: step.expect, ...context }));
  if (!pathExists(expected)) return { id: step.id, ok: false, detail: `${expected} does not exist, so ${path} is never reached` };
  if (!sameFile({ left: path, right: expected })) {
    return { id: step.id, ok: false, detail: `${expected} resolves to a different file than ${path}` };
  }
  return { id: step.id, ok: true, detail: path };
}

function runCommandCheck({ step, env }) {
  const found = findCommand({ name: step.name, env });
  return { id: step.id, ok: found !== null, detail: found ?? `${step.name} not found on PATH` };
}

export function runCheckSteps({ setup, target, home, env = process.env }) {
  const steps = (setup?.steps ?? []).filter((step) => step.type === "check");
  const configDir = resolve(env.CLAUDE_CONFIG_DIR || join(home, ".claude"));
  const context = { target, configDir, home };
  return steps.map((step) => (step.kind === "path-exists" ? runPathExistsCheck({ step, context }) : runCommandCheck({ step, env })));
}
