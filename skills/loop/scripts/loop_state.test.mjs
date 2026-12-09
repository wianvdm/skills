import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("./loop_state.mjs", import.meta.url));

function createRepository(t, { ignored = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "loop-state-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  if (ignored) fs.writeFileSync(path.join(root, ".gitignore"), ".artifacts/\n", "utf8");
  return root;
}

function writeJson(root, name, value) {
  const filePath = path.join(root, name);
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return filePath;
}

function runJson(root, args, input) {
  const output = execFileSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    encoding: "utf8",
    input,
  });
  return JSON.parse(output);
}

function runFailure(root, args, input) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: root,
    encoding: "utf8",
    input,
  });
}

function runConfig(overrides = {}) {
  return {
    scope: "ticket-123",
    goal: "Complete the agreed implementation",
    completion_criteria: ["All plan items pass their relevant checks"],
    cycle: ["Implement and verify the next unit"],
    delegated_authority: [],
    instructions: "",
    max_rounds: null,
    ...overrides,
  };
}

function initialize(root, overrides = {}) {
  const config = runConfig(overrides);
  const configPath = writeJson(root, `${config.scope}-run.json`, config);
  return runJson(root, ["init", configPath]);
}

function result(root, name, summary, extra = {}) {
  return writeJson(root, name, { summary, ...extra });
}

test("init stores state under the scope's loop directory", (t) => {
  const root = createRepository(t);
  initialize(root);

  const statePath = path.join(root, ".artifacts", "ticket-123", "loop", "state.json");
  assert.equal(fs.existsSync(statePath), true);
});

test("an unsupported state version is refused without rewriting state", (t) => {
  const root = createRepository(t);
  initialize(root);
  const filePath = path.join(root, ".artifacts", "ticket-123", "loop", "state.json");
  const state = JSON.parse(fs.readFileSync(filePath, "utf8"));
  state.version = 99;
  fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  const before = fs.readFileSync(filePath, "utf8");

  const failure = runFailure(root, ["resume", "ticket-123"]);

  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /Unsupported state version 99 in .*state\.json; this script supports 1/);
  assert.equal(fs.readFileSync(filePath, "utf8"), before);
});

test("resume after a step-failure block resets retries and records previous failures", (t) => {
  const root = createRepository(t);
  initialize(root);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    runJson(root, ["start", "ticket-123"]);
    const failure = result(root, `failure-${attempt}.json`, `Failure ${attempt}`);
    runJson(root, ["fail-step", "ticket-123", failure]);
  }

  const resumed = runJson(root, ["resume", "ticket-123"]);

  assert.equal(resumed.step_failures, 0);
  assert.equal(resumed.step_attempt, 0);
  assert.equal(resumed.history.at(-1).previous_failures, 2);
  runJson(root, ["start", "ticket-123"]);
  const retry = result(root, "retry-failure.json", "Transient failure after resume");
  const afterRetry = runJson(root, ["fail-step", "ticket-123", retry]);
  assert.equal(afterRetry.status, "running");
  assert.equal(afterRetry.step_failures, 1);
});

test("resume after stopping at the retry limit resets the next failure to pending", (t) => {
  const root = createRepository(t);
  initialize(root);
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    runJson(root, ["start", "ticket-123"]);
    const failure = result(root, `stopped-failure-${attempt}.json`, `Failure ${attempt}`);
    runJson(root, ["fail-step", "ticket-123", failure]);
  }
  runJson(root, ["stop", "ticket-123"]);

  const resumed = runJson(root, ["resume", "ticket-123"]);

  assert.equal(resumed.step_failures, 0);
  assert.equal(resumed.step_attempt, 0);
  assert.equal(resumed.history.at(-1).previous_failures, 2);
  runJson(root, ["start", "ticket-123"]);
  const retry = result(root, "stopped-retry-failure.json", "Failure after stopped resume");
  const afterRetry = runJson(root, ["fail-step", "ticket-123", retry]);
  assert.equal(afterRetry.status, "running");
  assert.equal(afterRetry.step_status, "pending");
  assert.equal(afterRetry.step_failures, 1);
});

test("a corrupt sibling is listed but excluded from scope-less transitions", (t) => {
  const root = createRepository(t);
  initialize(root);
  runJson(root, ["stop", "ticket-123"]);
  const brokenDirectory = path.join(root, ".artifacts", "broken", "loop");
  fs.mkdirSync(brokenDirectory, { recursive: true });
  fs.writeFileSync(path.join(brokenDirectory, "state.json"), "{", "utf8");

  const states = runJson(root, ["status"]);

  assert.equal(states.length, 2);
  assert.equal(states.find((state) => state.scope === "ticket-123").status, "stopped");
  assert.match(states.find((state) => state.scope === "broken").error, /Cannot read JSON/);
  assert.equal(runFailure(root, ["status", "broken"]).status, 1);
  assert.equal(runJson(root, ["resume"]).scope, "ticket-123");
  assert.equal(runJson(root, ["stop"]).status, "stopped");
});

test("init --preset stores the preset hash and base runs store versioned base metadata", (t) => {
  const root = createRepository(t);
  const presetPath = path.join(root, "Delivery.md");
  const presetSource = "# Delivery cycle\n";
  fs.writeFileSync(presetPath, presetSource, "utf8");
  const configPath = writeJson(root, "run.json", runConfig());

  const initialized = runJson(root, ["init", configPath, "--preset", presetPath]);

  assert.deepEqual(initialized.preset, {
    name: "delivery",
    path: presetPath,
    sha256: createHash("sha256").update(presetSource).digest("hex"),
    skill_version: "v1.1.0",
  });
  const base = initialize(root, { scope: "base" });
  assert.deepEqual(base.preset, {
    name: "base",
    path: null,
    sha256: null,
    skill_version: "v1.1.0",
  });
  const invalidPath = writeJson(root, "invalid.json", runConfig({ scope: "invalid", preset: null }));
  const invalid = runFailure(root, ["init", invalidPath]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /must not contain preset; use --preset/);
});

test("resume refuses preset and skill drift unless the stored cycle is kept", (t) => {
  const root = createRepository(t);
  const presetPath = path.join(root, "delivery.md");
  const originalSource = "# Original cycle\n";
  fs.writeFileSync(presetPath, originalSource, "utf8");
  const configPath = writeJson(root, "run.json", runConfig());
  const initialized = runJson(root, ["init", configPath, "--preset", presetPath]);
  runJson(root, ["stop", "ticket-123"]);

  const missingPreset = runFailure(root, ["resume", "ticket-123"]);
  assert.equal(missingPreset.status, 1);
  assert.ok(missingPreset.stderr.includes(presetPath));

  const changedSource = "# Changed cycle\n";
  fs.writeFileSync(presetPath, changedSource, "utf8");
  const changedHash = createHash("sha256").update(changedSource).digest("hex");
  const hashDrift = runFailure(root, ["resume", "ticket-123", "--preset", presetPath]);
  assert.equal(hashDrift.status, 1);
  assert.ok(hashDrift.stderr.includes(initialized.preset.sha256));
  assert.ok(hashDrift.stderr.includes(changedHash));

  const keptHash = runJson(root, ["resume", "ticket-123", "--keep-cycle", "--preset", presetPath]);
  assert.equal(keptHash.history.at(-1).cycle_kept, true);
  assert.equal(keptHash.history.at(-1).stored_preset_sha256, initialized.preset.sha256);
  assert.equal(keptHash.history.at(-1).current_preset_sha256, changedHash);

  runJson(root, ["stop", "ticket-123"]);
  fs.writeFileSync(presetPath, originalSource, "utf8");
  const filePath = path.join(root, ".artifacts", "ticket-123", "loop", "state.json");
  const oldState = JSON.parse(fs.readFileSync(filePath, "utf8"));
  oldState.preset.skill_version = "v0.9.0";
  fs.writeFileSync(filePath, `${JSON.stringify(oldState, null, 2)}\n`, "utf8");
  const versionDrift = runFailure(root, ["resume", "ticket-123", "--preset", presetPath]);
  assert.equal(versionDrift.status, 1);
  assert.match(versionDrift.stderr, /v0\.9\.0/);
  assert.match(versionDrift.stderr, /v1\.1\.0/);

  const keptVersion = runJson(root, ["resume", "--preset", presetPath, "--keep-cycle", "ticket-123"]);
  assert.equal(keptVersion.history.at(-1).stored_skill_version, "v0.9.0");
  assert.equal(keptVersion.history.at(-1).current_skill_version, "v1.1.0");

  runJson(root, ["stop", "ticket-123"]);
  const stateWithoutVersion = JSON.parse(fs.readFileSync(filePath, "utf8"));
  delete stateWithoutVersion.preset.skill_version;
  fs.writeFileSync(filePath, `${JSON.stringify(stateWithoutVersion, null, 2)}\n`, "utf8");
  const before = fs.readFileSync(filePath, "utf8");
  const missingVersion = runFailure(root, ["resume", "ticket-123", "--preset", presetPath]);
  assert.equal(missingVersion.status, 1);
  assert.match(missingVersion.stderr, /preset\.skill_version is missing/);
  assert.equal(fs.readFileSync(filePath, "utf8"), before);
});

test("stdin is accepted for init, results, suspension, and finish", (t) => {
  const root = createRepository(t);
  const initialized = runJson(root, ["init", "-"], JSON.stringify(runConfig()));
  assert.equal(initialized.preset.name, "base");

  runJson(root, ["start", "ticket-123"]);
  const failed = runJson(root, ["fail-step", "ticket-123", "-"], JSON.stringify({ summary: "Retry" }));
  assert.equal(failed.step_failures, 1);
  const recorded = runJson(root, ["record", "ticket-123", "-"], JSON.stringify({ summary: "Done", progress: true }));
  assert.equal(recorded.step_status, "cycle_complete");
  runJson(root, ["advance", "ticket-123"]);

  const suspended = runJson(root, ["suspend", "ticket-123", "-"], JSON.stringify({
    status: "approval-required",
    reason: "Approval needed",
  }));
  assert.equal(suspended.status, "approval-required");
  runJson(root, ["resume", "ticket-123"]);
  runJson(root, ["start", "ticket-123"]);
  const completedStep = runJson(root, ["complete-step", "ticket-123", "-"], JSON.stringify({
    summary: "Final step done",
    progress: true,
  }));
  assert.equal(completedStep.step_status, "cycle_complete");
  const finished = runJson(root, ["finish", "ticket-123", "-"], JSON.stringify({ summary: "Goal met" }));
  assert.equal(finished.status, "completed");
});

test("record bundles start and completion with complete-step validation", (t) => {
  const root = createRepository(t);
  initialize(root, { cycle: ["Implement", "Verify"] });
  const firstResult = result(root, "record-first.json", "Implemented");

  const first = runJson(root, ["record", "ticket-123", firstResult]);

  assert.deepEqual(first.history.map((event) => event.type), ["step_started", "step_completed"]);
  assert.equal(first.step_index, 1);
  assert.equal(first.step_status, "pending");
  const missingProgress = result(root, "record-invalid.json", "No progress field");
  const beforeInvalid = fs.readFileSync(path.join(root, ".artifacts", "ticket-123", "loop", "state.json"), "utf8");
  const invalid = runFailure(root, ["record", "ticket-123", missingProgress]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /boolean progress/);
  assert.equal(fs.readFileSync(path.join(root, ".artifacts", "ticket-123", "loop", "state.json"), "utf8"), beforeInvalid);

  runJson(root, ["start", "ticket-123"]);
  const running = runFailure(root, ["record", "ticket-123", missingProgress]);
  assert.equal(running.status, 1);
  assert.match(running.stderr, /complete-step/);
});

test("extend raises a reached round limit and returns to cycle complete", (t) => {
  const root = createRepository(t);
  initialize(root, { max_rounds: 1 });
  const stepResult = result(root, "step.json", "Round complete", { progress: true });
  runJson(root, ["record", "ticket-123", stepResult]);
  runJson(root, ["advance", "ticket-123"]);

  const invalid = runFailure(root, ["extend", "ticket-123", "0"]);
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /positive integer/);
  const extended = runJson(root, ["extend", "ticket-123", "2"]);

  assert.equal(extended.max_rounds, 3);
  assert.equal(extended.status, "running");
  assert.equal(extended.step_status, "cycle_complete");
  assert.equal(extended.history.at(-1).type, "run_extended");
  assert.equal(extended.history.at(-1).previous_max_rounds, 1);
  assert.equal(extended.history.at(-1).new_max_rounds, 3);
  assert.equal(runJson(root, ["advance", "ticket-123"]).round, 2);
});

test("extend does not account for the previous no-progress round twice", (t) => {
  const root = createRepository(t);
  initialize(root, { max_rounds: 1 });
  const stepResult = result(root, "no-progress.json", "No progress", { progress: false });
  runJson(root, ["record", "ticket-123", stepResult]);
  runJson(root, ["advance", "ticket-123"]);
  runJson(root, ["extend", "ticket-123", "2"]);

  const advanced = runJson(root, ["advance", "ticket-123"]);

  assert.equal(advanced.status, "running");
  assert.equal(advanced.round, 2);
  assert.equal(advanced.no_progress_rounds, 1);
  assert.equal(advanced.history.filter((event) => event.type === "round_completed").length, 1);
});

test("extend rejects non-decimal round counts", (t) => {
  const root = createRepository(t);
  initialize(root, { max_rounds: 1 });
  const stepResult = result(root, "decimal-step.json", "Round complete", { progress: true });
  runJson(root, ["record", "ticket-123", stepResult]);
  runJson(root, ["advance", "ticket-123"]);

  for (const value of ["1e2", "0x10"]) {
    const invalid = runFailure(root, ["extend", "ticket-123", value]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /positive integer/);
  }
  assert.equal(runJson(root, ["status", "ticket-123"]).max_rounds, 1);
});

test("a goal-bound run advances without a round cap and completes", (t) => {
  const root = createRepository(t);
  initialize(root);
  runJson(root, ["start", "ticket-123"]);
  const first = result(root, "first.json", "First unit completed", { progress: true });
  runJson(root, ["complete-step", "ticket-123", first]);
  const advanced = runJson(root, ["advance", "ticket-123"]);
  assert.equal(advanced.round, 2);
  assert.equal(advanced.status, "running");

  runJson(root, ["start", "ticket-123"]);
  const second = result(root, "second.json", "Final unit completed", { progress: true });
  runJson(root, ["complete-step", "ticket-123", second]);
  const completion = result(root, "completion.json", "All plan items are complete");
  const completed = runJson(root, ["finish", "ticket-123", completion]);
  assert.equal(completed.status, "completed");
  assert.equal(completed.history.at(-1).type, "run_completed");
});

test("a bounded run reaches its explicit limit", (t) => {
  const root = createRepository(t);
  initialize(root, { max_rounds: 1 });
  runJson(root, ["start", "ticket-123"]);
  const step = result(root, "step.json", "Bounded experiment completed", { progress: true });
  runJson(root, ["complete-step", "ticket-123", step]);
  const limited = runJson(root, ["advance", "ticket-123"]);
  assert.equal(limited.status, "limit-reached");
  assert.equal(limited.round, 1);
});

test("a step retries once and blocks after its second failure", (t) => {
  const root = createRepository(t);
  initialize(root);
  runJson(root, ["start", "ticket-123"]);
  const first = result(root, "first-failure.json", "The focused check failed");
  const retry = runJson(root, ["fail-step", "ticket-123", first]);
  assert.equal(retry.status, "running");
  assert.equal(retry.step_status, "pending");
  assert.equal(retry.step_failures, 1);

  runJson(root, ["start", "ticket-123"]);
  const second = result(root, "second-failure.json", "The corrected check failed again");
  const blocked = runJson(root, ["fail-step", "ticket-123", second]);
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.step_index, 0);
  assert.match(blocked.pending.reason, /failed twice/);
});

test("suspension and resume preserve the unresolved step", (t) => {
  const root = createRepository(t);
  initialize(root, { cycle: ["Review the proposal", "Implement the proposal"] });
  runJson(root, ["start", "ticket-123"]);
  const suspension = writeJson(root, "suspension.json", {
    status: "approval-required",
    reason: "The proposal exceeds the approved scope",
    proposal: { paths: ["src/outside.cs"] },
    side_effects: "No edits made",
  });
  const suspended = runJson(root, ["suspend", "ticket-123", suspension]);
  assert.equal(suspended.status, "approval-required");
  assert.equal(suspended.step_index, 0);

  const resumed = runJson(root, ["resume", "ticket-123"]);
  assert.equal(resumed.status, "running");
  assert.equal(resumed.step_index, 0);
  assert.equal(resumed.step_status, "pending");

  runJson(root, ["start", "ticket-123"]);
  const review = result(root, "review.json", "User approved the revised proposal");
  const advanced = runJson(root, ["complete-step", "ticket-123", review]);
  assert.equal(advanced.step_index, 1);
});

test("two consecutive rounds without meaningful progress block the run", (t) => {
  const root = createRepository(t);
  initialize(root);
  for (let round = 1; round <= 2; round += 1) {
    runJson(root, ["start", "ticket-123"]);
    const step = result(root, `round-${round}.json`, "No plan item advanced", { progress: false });
    runJson(root, ["complete-step", "ticket-123", step]);
    const state = runJson(root, ["advance", "ticket-123"]);
    if (round === 1) assert.equal(state.status, "running");
    if (round === 2) assert.equal(state.status, "blocked");
  }
});

test("completion requires a finished cycle", (t) => {
  const root = createRepository(t);
  initialize(root);
  const completion = result(root, "early-completion.json", "Attempted early completion");
  const spawnResult = spawnSync(process.execPath, [scriptPath, "finish", "ticket-123", completion], {
    cwd: root,
    encoding: "utf8",
  });
  assert.equal(spawnResult.status, 1);
  assert.match(spawnResult.stderr, /completed cycle/);
});

test("status ignores scope folders that have no state file", (t) => {
  const root = createRepository(t);
  initialize(root);
  fs.mkdirSync(path.join(root, ".artifacts", "incomplete", "loop"), { recursive: true });
  const states = runJson(root, ["status"]);
  assert.equal(states.length, 1);
  assert.equal(states[0].scope, "ticket-123");
});

test("initialization refuses an unignored artifact path", (t) => {
  const root = createRepository(t, { ignored: false });
  const configPath = writeJson(root, "run.json", runConfig());
  const emptyGitConfig = path.join(root, "empty.gitconfig");
  fs.writeFileSync(emptyGitConfig, "", "utf8");
  const result = spawnSync(process.execPath, [scriptPath, "init", configPath], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: emptyGitConfig,
      GIT_CONFIG_SYSTEM: emptyGitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      XDG_CONFIG_HOME: path.join(root, "xdg"),
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /not Git-ignored/);
  assert.equal(fs.existsSync(path.join(root, ".artifacts", "ticket-123", "loop", "state.json")), false);
});
