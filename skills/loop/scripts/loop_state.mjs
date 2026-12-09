#!/usr/bin/env node

import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STATE_VERSION = 1;
const SKILL_FILE_PATH = fileURLToPath(new URL("../SKILL.md", import.meta.url));
const RESUMABLE_STATUSES = new Set(["approval-required", "blocked", "stopped"]);
const STOPPABLE_STATUSES = new Set(["running", "approval-required", "blocked"]);
const SUSPEND_STATUSES = new Set(["approval-required", "blocked"]);
const MAX_STEP_FAILURES = 2;

function fail(message) {
  throw new Error(message);
}

function requiredText(value, name) {
  if (typeof value !== "string" || value.trim() === "") {
    fail(`${name} must be a non-empty string`);
  }
  return value.trim();
}

function requiredTextList(value, name) {
  if (!Array.isArray(value) || value.length === 0) {
    fail(`${name} must be a non-empty array`);
  }
  return value.map((item, index) => requiredText(item, `${name}[${index}]`));
}

function readJson(filePath) {
  const sourceName = filePath === "-" ? "<stdin>" : filePath;
  let parsed;
  try {
    const source = filePath === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(filePath, "utf8");
    parsed = JSON.parse(source);
  } catch (error) {
    fail(`Cannot read JSON from ${sourceName}: ${error.message}`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    fail(`${sourceName} must contain a JSON object`);
  }
  return parsed;
}

function repositoryRoot() {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    fail("File-backed loop state requires a Git worktree");
  }
}

function validateScope(scope) {
  requiredText(scope, "scope");
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(scope)) {
    fail("scope must contain only letters, numbers, dots, underscores, and hyphens");
  }
  return scope;
}

function stateFile(root, scope) {
  return path.join(root, ".artifacts", scope, "loop", "state.json");
}

function requireIgnored(root, scope) {
  const probe = `.artifacts/${scope}/loop/probe`;
  const result = spawnSync("git", ["check-ignore", "-q", probe], { cwd: root });
  if (result.error) fail(`Cannot run git check-ignore: ${result.error.message}`);
  if (result.status === 1) fail(`${probe} is not Git-ignored`);
  if (result.status !== 0) fail(`git check-ignore failed with status ${result.status}`);
}

function saveState(root, state) {
  const filePath = stateFile(root, state.scope);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  state.updated_at = new Date().toISOString();
  fs.writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  fs.renameSync(temporaryPath, filePath);
  console.log(JSON.stringify(state, null, 2));
}

function loadState(root, scope) {
  const filePath = stateFile(root, validateScope(scope));
  if (!fs.existsSync(filePath)) fail(`No loop state exists for scope ${scope}`);
  const state = readJson(filePath);
  if (state.version !== STATE_VERSION) {
    fail(`Unsupported state version ${state.version} in ${filePath}; this script supports ${STATE_VERSION}`);
  }
  return state;
}

function listStates(root) {
  const artifactsRoot = path.join(root, ".artifacts");
  if (!fs.existsSync(artifactsRoot)) return [];
  return fs.readdirSync(artifactsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(stateFile(root, entry.name)))
    .map((entry) => {
      try {
        return loadState(root, entry.name);
      } catch (error) {
        return { scope: entry.name, error: error.message };
      }
    });
}

function resolveEligibleScope(root, requestedScope, eligibleStatuses) {
  if (requestedScope) return validateScope(requestedScope);
  const eligibleScopes = listStates(root)
    .filter((state) => eligibleStatuses.has(state.status))
    .map((state) => state.scope);
  if (eligibleScopes.length === 1) return eligibleScopes[0];
  if (eligibleScopes.length === 0) fail("No eligible loop run exists");
  fail(`Multiple eligible runs exist; supply a scope: ${eligibleScopes.join(", ")}`);
}

function currentSkillVersion() {
  let source;
  try {
    source = fs.readFileSync(SKILL_FILE_PATH, "utf8");
  } catch (error) {
    fail(`Cannot read skill version from ${SKILL_FILE_PATH}: ${error.message}`);
  }
  const metadata = source.match(/^metadata:\s*\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))+)/m);
  const version = metadata?.[1].match(/^[ \t]+version:\s*["']?([^"'\r\n]+?)["']?\s*$/m);
  if (!version?.[1]?.trim()) fail(`No metadata.version found in ${SKILL_FILE_PATH}`);
  return version[1].trim();
}

function sha256File(filePath) {
  const hash = createHash("sha256");
  hash.update(fs.readFileSync(filePath));
  return hash.digest("hex");
}

function createPreset(presetPath, skillVersion) {
  if (presetPath === undefined) {
    return { name: "base", path: null, sha256: null, skill_version: skillVersion };
  }
  const absolutePath = path.resolve(presetPath);
  return {
    name: path.basename(absolutePath).replace(/\.md$/i, "").toLowerCase(),
    path: absolutePath,
    sha256: sha256File(absolutePath),
    skill_version: skillVersion,
  };
}

function normalizeRounds(value) {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || value < 1) fail("max_rounds must be null or a positive integer");
  return value;
}

function optionalTextList(value, name) {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) fail(`${name} must be an array`);
  return value.map((item, index) => requiredText(item, `${name}[${index}]`));
}

function optionalText(value, name) {
  if (value === null || value === undefined) return "";
  if (typeof value !== "string") fail(`${name} must be a string`);
  return value;
}

function newState(config, preset) {
  const timestamp = new Date().toISOString();
  return {
    version: STATE_VERSION,
    scope: validateScope(config.scope),
    status: "running",
    goal: requiredText(config.goal, "goal"),
    completion_criteria: requiredTextList(config.completion_criteria, "completion_criteria"),
    cycle: requiredTextList(config.cycle, "cycle"),
    delegated_authority: optionalTextList(config.delegated_authority, "delegated_authority"),
    instructions: optionalText(config.instructions, "instructions"),
    preset,
    max_rounds: normalizeRounds(config.max_rounds),
    round: 1,
    step_index: 0,
    step_status: "pending",
    step_attempt: 0,
    step_failures: 0,
    no_progress_rounds: 0,
    last_round_progress: null,
    pending: null,
    history: [],
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function initializeRun(configPath, presetPath) {
  const root = repositoryRoot();
  const config = readJson(configPath);
  if (Object.hasOwn(config, "preset")) fail("run.json must not contain preset; use --preset <path>");
  const state = newState(config, createPreset(presetPath, currentSkillVersion()));
  if (fs.existsSync(stateFile(root, state.scope))) fail(`Loop scope ${state.scope} already exists`);
  requireIgnored(root, state.scope);
  saveState(root, state);
}

function record(state, type, details = {}) {
  state.history.push({
    type,
    at: new Date().toISOString(),
    round: state.round,
    step_index: state.step_index,
    ...details,
  });
}

function currentStep(state) {
  return state.cycle[state.step_index];
}

function requireRunningStep(state) {
  if (state.status !== "running" || state.step_status !== "running") {
    fail("The current step is not running");
  }
}

function startPendingStep(state) {
  if (state.status !== "running" || state.step_status !== "pending") {
    fail("Only a pending step in a running loop can start");
  }
  state.step_status = "running";
  state.step_attempt += 1;
  record(state, "step_started", { step: currentStep(state), attempt: state.step_attempt });
}

function startStep(scope) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  startPendingStep(state);
  saveState(root, state);
}

function readResult(resultPath) {
  const result = readJson(resultPath);
  requiredText(result.summary, "result.summary");
  return result;
}

function completeRunningStep(state, resultPath) {
  requireRunningStep(state);
  const result = readResult(resultPath);
  const isFinalStep = state.step_index === state.cycle.length - 1;
  if (isFinalStep && typeof result.progress !== "boolean") {
    fail("The final step result must include a boolean progress field");
  }
  record(state, "step_completed", { step: currentStep(state), result });
  if (isFinalStep) {
    state.step_status = "cycle_complete";
    state.last_round_progress = result.progress;
  } else {
    state.step_index += 1;
    state.step_status = "pending";
    state.step_attempt = 0;
    state.step_failures = 0;
  }
}

function completeStep(scope, resultPath) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  completeRunningStep(state, resultPath);
  saveState(root, state);
}

function recordStep(scope, resultPath) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  if (state.status === "running" && state.step_status === "running") {
    fail("The current step is already running; use complete-step");
  }
  startPendingStep(state);
  completeRunningStep(state, resultPath);
  saveState(root, state);
}

function failStep(scope, resultPath) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  requireRunningStep(state);
  const result = readResult(resultPath);
  state.step_failures += 1;
  state.step_status = "pending";
  record(state, "step_failed", { step: currentStep(state), result });
  if (state.step_failures >= MAX_STEP_FAILURES) {
    state.status = "blocked";
    state.pending = { reason: `Step failed twice: ${result.summary}`, failure: result };
  }
  saveState(root, state);
}

function advanceRound(scope) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  if (state.status !== "running" || state.step_status !== "cycle_complete") {
    fail("Only a completed cycle in a running loop can advance");
  }
  if (state.round_accounted) {
    delete state.round_accounted;
  } else {
    state.no_progress_rounds = state.last_round_progress ? 0 : state.no_progress_rounds + 1;
    record(state, "round_completed", { progress: state.last_round_progress });
  }
  if (state.no_progress_rounds >= 2) {
    state.status = "blocked";
    state.pending = { reason: "Two consecutive rounds produced no meaningful progress" };
  } else if (state.max_rounds !== null && state.round >= state.max_rounds) {
    state.status = "limit-reached";
  } else {
    state.round += 1;
    state.step_index = 0;
    state.step_status = "pending";
    state.step_attempt = 0;
    state.step_failures = 0;
    state.last_round_progress = null;
  }
  saveState(root, state);
}

function suspendRun(scope, suspensionPath) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  const suspension = readJson(suspensionPath);
  if (state.status !== "running") fail("Only a running loop can be suspended");
  if (!SUSPEND_STATUSES.has(suspension.status)) {
    fail("suspension.status must be approval-required or blocked");
  }
  state.status = suspension.status;
  state.pending = {
    reason: requiredText(suspension.reason, "suspension.reason"),
    proposal: suspension.proposal || null,
    side_effects: suspension.side_effects || null,
  };
  if (state.step_status === "running") state.step_status = "pending";
  record(state, "run_suspended", { step: currentStep(state), pending: state.pending });
  saveState(root, state);
}

function cycleDriftDetails(state, presetPath, keepCycle) {
  const storedPreset = state.preset || {};
  const storedHash = storedPreset.sha256 ?? null;
  const storedVersion = storedPreset.skill_version ?? null;
  if (storedVersion === null) {
    fail("Cannot resume corrupt or unsupported state: preset.skill_version is missing");
  }
  const currentVersion = currentSkillVersion();
  const currentPreset = presetPath === undefined
    ? null
    : createPreset(presetPath, currentVersion);
  if (!keepCycle && storedHash !== null && currentPreset === null) {
    fail(`Named preset ${storedPreset.path || storedPreset.name} requires --preset <path> or --keep-cycle`);
  }
  const currentHash = currentPreset?.sha256 ?? null;
  if (!keepCycle && currentHash !== storedHash) {
    fail(`Preset hash drift: stored ${storedHash}, current ${currentHash}`);
  }
  if (!keepCycle && currentVersion !== storedVersion) {
    fail(`Skill version drift: stored ${storedVersion}, current ${currentVersion}`);
  }
  if (!keepCycle) return {};
  return {
    cycle_kept: true,
    stored_preset_sha256: storedHash,
    current_preset_sha256: currentHash,
    stored_skill_version: storedVersion,
    current_skill_version: currentVersion,
  };
}

function resumeRun(options) {
  const root = repositoryRoot();
  const scope = resolveEligibleScope(root, options.requestedScope, RESUMABLE_STATUSES);
  const state = loadState(root, scope);
  if (!RESUMABLE_STATUSES.has(state.status)) {
    fail("Only an approval-required, blocked, or stopped loop can resume");
  }
  const driftDetails = cycleDriftDetails(state, options.presetPath, options.keepCycle);
  const retryResetRequired = state.step_failures >= MAX_STEP_FAILURES;
  const details = { previous_status: state.status, ...driftDetails };
  if (retryResetRequired) {
    details.previous_failures = state.step_failures;
    state.step_failures = 0;
    state.step_attempt = 0;
  }
  record(state, "run_resumed", details);
  state.status = "running";
  state.pending = null;
  state.no_progress_rounds = 0;
  saveState(root, state);
}

function parseResumeArguments(args) {
  let requestedScope;
  let presetPath;
  let keepCycle = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === "--preset") {
      if (presetPath !== undefined || index + 1 >= args.length) fail("resume requires --preset <path>");
      presetPath = args[index + 1];
      index += 1;
    } else if (argument === "--keep-cycle") {
      if (keepCycle) fail("resume accepts --keep-cycle only once");
      keepCycle = true;
    } else if (argument.startsWith("-") || requestedScope !== undefined) {
      fail("Usage: resume [scope] [--preset <path>] [--keep-cycle]");
    } else {
      requestedScope = argument;
    }
  }
  return { requestedScope, presetPath, keepCycle };
}

function stopRun(requestedScope) {
  const root = repositoryRoot();
  const scope = resolveEligibleScope(root, requestedScope, STOPPABLE_STATUSES);
  const state = loadState(root, scope);
  if (!STOPPABLE_STATUSES.has(state.status)) fail("Only a running or suspended loop can stop");
  if (state.step_status === "running") state.step_status = "pending";
  record(state, "run_stopped", { previous_status: state.status });
  state.status = "stopped";
  saveState(root, state);
}

function extendRun(scope, value) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  if (state.status !== "limit-reached") fail("Only a limit-reached loop can be extended");
  if (!/^[1-9]\d*$/.test(value)) fail("n must be a positive integer");
  const additionalRounds = Number(value);
  if (!Number.isSafeInteger(additionalRounds)) fail("n must be a positive integer");
  const previousMaxRounds = state.max_rounds;
  const newMaxRounds = previousMaxRounds + additionalRounds;
  if (!Number.isSafeInteger(newMaxRounds)) fail("The new max_rounds is too large");
  state.max_rounds = newMaxRounds;
  state.status = "running";
  state.step_status = "cycle_complete";
  state.round_accounted = true;
  state.pending = null;
  record(state, "run_extended", {
    previous_max_rounds: previousMaxRounds,
    new_max_rounds: newMaxRounds,
  });
  saveState(root, state);
}

function finishRun(scope, resultPath) {
  const root = repositoryRoot();
  const state = loadState(root, scope);
  if (state.status !== "running" || state.step_status !== "cycle_complete") {
    fail("Only a completed cycle in a running loop can finish");
  }
  const result = readResult(resultPath);
  record(state, "run_completed", { result });
  state.status = "completed";
  state.pending = null;
  saveState(root, state);
}

function printStatus(requestedScope) {
  const root = repositoryRoot();
  if (requestedScope) {
    console.log(JSON.stringify(loadState(root, requestedScope), null, 2));
    return;
  }
  const summaries = listStates(root).map((state) => {
    if (state.error) return { scope: state.scope, error: state.error };
    return {
      scope: state.scope,
      status: state.status,
      goal: state.goal,
      round: state.round,
      step_index: state.step_index,
      step_status: state.step_status,
      pending: state.pending,
      latest_event: state.history.at(-1) || null,
      updated_at: state.updated_at,
    };
  });
  console.log(JSON.stringify(summaries, null, 2));
}

function hashFile(filePath) {
  console.log(sha256File(filePath));
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "init" && (args.length === 1 || (args.length === 3 && args[1] === "--preset"))) {
    return initializeRun(args[0], args[2]);
  }
  if (command === "start" && args.length === 1) return startStep(validateScope(args[0]));
  if (command === "complete-step" && args.length === 2) return completeStep(args[0], args[1]);
  if (command === "fail-step" && args.length === 2) return failStep(args[0], args[1]);
  if (command === "record" && args.length === 2) return recordStep(args[0], args[1]);
  if (command === "advance" && args.length === 1) return advanceRound(args[0]);
  if (command === "extend" && args.length === 2) return extendRun(args[0], args[1]);
  if (command === "suspend" && args.length === 2) return suspendRun(args[0], args[1]);
  if (command === "resume") return resumeRun(parseResumeArguments(args));
  if (command === "stop" && args.length <= 1) return stopRun(args[0]);
  if (command === "finish" && args.length === 2) return finishRun(args[0], args[1]);
  if (command === "status" && args.length <= 1) return printStatus(args[0]);
  if (command === "hash" && args.length === 1) return hashFile(args[0]);
  fail("Usage: init|start|complete-step|fail-step|record|advance|extend|suspend|resume|stop|finish|status|hash");
}

try {
  main();
} catch (error) {
  console.error(`loop-state: ${error.message}`);
  process.exitCode = 1;
}
