import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { SETUP_SCHEMA, defaultSetup, validateSetup } from "./setup-schema.mjs";

const MANIFESTS_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "skills");

function validSetup(overrides = {}) {
  return { ...defaultSetup(), ...overrides };
}

function busyProbe(overrides = {}) {
  return {
    id: "probe",
    kind: "json-glob",
    root: "repo",
    glob: ".artifacts/*/state.json",
    match: { field: "status", equals: ["running"] },
    message: "busy",
    ...overrides,
  };
}

function externalState(overrides = {}) {
  return { id: "state", env: "DEMO_STATE_DIR", default: "~/.demo-state/v2", note: "Demo state", ...overrides };
}

function externalStep(overrides = {}) {
  return {
    id: "register",
    type: "external",
    description: "register fixture",
    probe: {
      kind: "json-key",
      file: "{claudeJson}",
      keyPath: ["mcpServers", "demo"],
      expect: { command: "{node}", args: ["{skillDir}/scripts/server.mjs"] },
      forwardEnv: { names: ["DEMO_STATE_DIR", "DEMO_WAIT_MS"] },
    },
    command: ["claude", "mcp", "add", "demo", "{forwardEnv:-e}", "--", "{node}", "{skillDir}/scripts/server.mjs"],
    undo: ["claude", "mcp", "remove", "demo"],
    ...overrides,
  };
}

test("defaultSetup is schema 2 with presets protected and validates", () => {
  const setup = defaultSetup();
  assert.equal(setup.schema, SETUP_SCHEMA);
  assert.deepEqual(setup.protected, ["presets/**"]);
  assert.deepEqual(setup.externalState, []);
  assert.deepEqual(validateSetup(setup), []);
  setup.protected.push("x");
  assert.deepEqual(defaultSetup().protected, ["presets/**"]);
});

test("a manifest with only schema is valid and every shipped manifest validates", () => {
  assert.deepEqual(validateSetup({ schema: 2 }), []);
  const names = readdirSync(MANIFESTS_DIR).filter((name) => name.endsWith(".json"));
  assert.equal(names.length >= 11, true);
  for (const name of names) {
    assert.deepEqual(validateSetup(JSON.parse(readFileSync(join(MANIFESTS_DIR, name), "utf8"))), [], name);
  }
});

test("non-objects, unknown keys and other schemas are rejected", () => {
  for (const value of [null, [], "x", 3]) assert.deepEqual(validateSetup(value), ["setup: must be a JSON object"]);
  assert.deepEqual(validateSetup(validSetup({ extra: 1 })), ['setup: unknown key "extra"']);
  assert.deepEqual(validateSetup(validSetup({ schema: 1 })), ["schema: must be 2"]);
  assert.deepEqual(validateSetup({}), ["schema: must be 2"]);
});

test("protected and keep paths are relative with no traversal; keep takes no wildcards", () => {
  assert.equal(validateSetup(validSetup({ protected: ["/abs"] })).length, 1);
  assert.equal(validateSetup(validSetup({ protected: ["a\\b"] })).length, 1);
  assert.equal(validateSetup(validSetup({ protected: ["../x"] })).length, 1);
  assert.equal(validateSetup(validSetup({ protected: "presets/**" })).length, 1);
  assert.equal(validateSetup(validSetup({ keep: ["assets/*.md"] })).length, 1);
  assert.deepEqual(validateSetup(validSetup({ keep: ["assets/support-email.md"], protected: ["pools.md", "presets/**"] })), []);
});

test("requires accepts node and command shapes only", () => {
  assert.deepEqual(validateSetup(validSetup({ requires: [{ kind: "node", min: "22.0.0" }, { kind: "command", name: "gh", hint: "x" }] })), []);
  assert.equal(validateSetup(validSetup({ requires: [{ kind: "node", min: "22" }] })).length, 1);
  assert.equal(validateSetup(validSetup({ requires: [{ kind: "command" }] })).length, 1);
  assert.equal(validateSetup(validSetup({ requires: [{ kind: "other" }] })).length, 1);
  assert.equal(validateSetup(validSetup({ requires: [{ kind: "command", name: "gh", extra: 1 }] })).length, 1);
});

test("companions and replaces hold skill names", () => {
  assert.deepEqual(validateSetup(validSetup({ companions: ["companion"], replaces: ["old-name"] })), []);
  assert.equal(validateSetup(validSetup({ companions: ["Bad Name"] })).length, 1);
  assert.equal(validateSetup(validSetup({ replaces: "x" })).length, 1);
});

test("externalState declares home-relative roots and unique ids", () => {
  assert.deepEqual(validateSetup(validSetup({ externalState: [externalState()] })), []);
  assert.equal(validateSetup(validSetup({ externalState: [externalState({ default: ".demo" })] })).length, 1);
  assert.equal(validateSetup(validSetup({ externalState: [externalState({ default: "~/../demo" })] })).length, 1);
  assert.equal(validateSetup(validSetup({ externalState: [externalState({ env: "BAD-NAME" })] })).length, 1);
  assert.equal(validateSetup(validSetup({ externalState: [externalState({ note: "" })] })).length, 1);
  assert.deepEqual(validateSetup(validSetup({ externalState: [externalState(), externalState()] })), ['externalState: duplicate id "state"']);
});

test("busy probes accept repo or an externalState root and validate their shape", () => {
  const setup = validSetup({ externalState: [externalState()] });
  assert.deepEqual(validateSetup({ ...setup, busy: [busyProbe({ root: "state", fresh: { field: "at", ms: 120000 } })] }), []);
  assert.deepEqual(validateSetup({ ...setup, busy: [busyProbe({ match: { each: "rows", field: "status", notIn: ["done"] } })] }), []);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe({ root: "other" })] }).length, 1);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe({ kind: "other" })] }).length, 1);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe({ glob: "a/**/b.json" })] }).length, 1);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe({ glob: "../b.json" })] }).length, 1);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe({ match: { field: "status" } })] }).length, 1);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe({ match: { field: "status", equals: [1], notIn: [2] } })] }).length, 1);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe({ fresh: { field: "at", ms: 0 } })] }).length, 1);
  assert.equal(validateSetup({ ...setup, busy: [busyProbe(), busyProbe()] }).length, 1);
});

test("check steps validate kind, fields and placeholders", () => {
  const pathStep = { id: "guard-path", type: "check", kind: "path-exists", path: "{target}/x", expect: "{home}/y", description: "d" };
  const commandStep = { id: "node-on-path", type: "check", kind: "command", name: "node", description: "d" };
  assert.deepEqual(validateSetup(validSetup({ steps: [pathStep, commandStep] })), []);
  assert.equal(validateSetup(validSetup({ steps: [{ ...pathStep, path: "{nope}/x" }] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [{ ...pathStep, kind: "other" }] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [{ ...commandStep, name: undefined }] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [{ ...commandStep, description: "" }] })).length, 1);
});

test("external steps validate json-key probes, commands, undo and forwardEnv", () => {
  assert.deepEqual(validateSetup(validSetup({ steps: [externalStep()] })), []);
  assert.equal(validateSetup(validSetup({ steps: [externalStep({ module: "setup.mjs" })] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [externalStep({ command: ["prefix{forwardEnv:-e}"] })] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [externalStep({ undo: ["{forwardEnv:-e}"] })] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [externalStep({ command: ["{unknown}"] })] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [externalStep({ command: [] })] })).length, 1);
  const sensitive = externalStep();
  sensitive.probe.forwardEnv = { names: ["DEMO_STATE_DIR", "DEMO_API_KEY"] };
  assert.match(validateSetup(validSetup({ steps: [sensitive] })).join("\n"), /sensitive names are not allowed/);
  for (const forwardEnv of [{ prefix: "DEMO_" }, { names: "DEMO_STATE_DIR" }, { names: [""] }, { names: ["BAD-NAME"] }]) {
    const invalid = externalStep();
    invalid.probe.forwardEnv = forwardEnv;
    assert.equal(validateSetup(validSetup({ steps: [invalid] })).length > 0, true);
  }
  const step = externalStep();
  step.probe.keyPath = [];
  assert.equal(validateSetup(validSetup({ steps: [step] })).length, 1);
});

test("step ids are well-formed and unique, types are known", () => {
  assert.deepEqual(validateSetup(validSetup({ steps: [externalStep(), externalStep()] })), ['steps: duplicate id "register"']);
  assert.equal(validateSetup(validSetup({ steps: [externalStep({ id: "Bad_Id" })] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: [externalStep({ type: "local" })] })).length, 1);
  assert.equal(validateSetup(validSetup({ steps: ["x"] })).length, 1);
});
