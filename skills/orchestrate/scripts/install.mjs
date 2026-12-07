import { statSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadAdapters } from "./core/harness.mjs";

const ORCHESTRATE_ENV_ALLOWLIST = new Set([
  "ORCHESTRATE_STATE_DIR",
  "ORCHESTRATE_HISTORY_DIR",
  "ORCHESTRATE_PRESETS_DIR",
  "ORCHESTRATE_REGISTRY",
  "ORCHESTRATE_T3_CACHE_DIR",
  "ORCHESTRATE_WAIT_MS",
  "ORCHESTRATE_HEARTBEAT_MS",
]);
const SENSITIVE_ENV_NAME = /TOKEN|SECRET|PASSWORD|KEY/;

function parseArguments(argv) {
  let harness;
  let json = false;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--json") {
      json = true;
      continue;
    }
    if (argument === "--harness") {
      harness = argv[++index];
      if (!harness || harness.startsWith("--")) throw new Error("--harness requires an id");
      continue;
    }
    throw new Error(`unknown argument: ${argument}`);
  }
  return { harness, json };
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function orchestrateEnvironment(env) {
  const forwarded = {};
  for (const [key, value] of Object.entries(env)) {
    if (!key.startsWith("ORCHESTRATE_")) continue;
    if (SENSITIVE_ENV_NAME.test(key)) {
      throw new Error(`refusing to forward ${key}: ORCHESTRATE_* names containing TOKEN, SECRET, PASSWORD or KEY are not allowed`);
    }
    if (ORCHESTRATE_ENV_ALLOWLIST.has(key) && value !== undefined) forwarded[key] = value;
  }
  return forwarded;
}

function defaultRegistration({ skillDir, nodePath = "node", harnessArgs = [], env = {} } = {}) {
  return {
    type: "stdio",
    command: nodePath,
    args: [join(skillDir, "scripts", "mcp.mjs"), ...harnessArgs],
    env: { ...env },
  };
}

function defaultInstructions({ entry }) {
  return {
    commands: [],
    permission: null,
    text: `${JSON.stringify(entry, null, 2)}\nAny stdio MCP client can use this entry.`,
  };
}

async function loadRegistration(adapter) {
  const path = join(adapter.directory, "register.mjs");
  if (!isFile(path)) return { registration: defaultRegistration, instructions: defaultInstructions };
  const module = await import(pathToFileURL(path).href);
  if (typeof module.registration !== "function" || typeof module.instructions !== "function") {
    throw new Error(`${path} must export registration() and instructions()`);
  }
  return module;
}

function selectHarness(requested, adapters, registrations, env) {
  if (requested) {
    const selected = adapters.find((adapter) => adapter.id === requested);
    if (selected) return selected;
  }
  const detected = adapters.find((adapter) => registrations.get(adapter.id).detect?.(env));
  return detected ?? adapters.find((adapter) => adapter.id === "generic");
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const skillDir = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
  const adapters = loadAdapters(skillDir);
  const registrations = new Map();
  for (const adapter of adapters) registrations.set(adapter.id, await loadRegistration(adapter));
  const harness = selectHarness(options.harness, adapters, registrations, process.env);
  const environment = orchestrateEnvironment(process.env);
  const registration = registrations.get(harness.id);
  const harnessArgs = options.harness === harness.id ? ["--harness", harness.id] : [];
  const entry = registration.registration({
    skillDir,
    nodePath: process.execPath,
    harnessArgs,
    env: environment,
  });
  const instructions = registration.instructions({ entry, environment });
  if (options.json) {
    console.log(JSON.stringify({ harness: harness.id, entry, commands: instructions.commands, permission: instructions.permission }, null, 2));
    return;
  }
  console.log(instructions.text);
}

main().catch((error) => {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
});
