import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveTarget } from "../targets/claude-code.mjs";
import {
  assertPathInside,
  copyDirectory,
  makeDirectory,
  removeTree,
  writeJsonAtomic,
} from "./fsops.mjs";
import { writeJson } from "./output.mjs";
import { wrapCommand } from "./shell-command.mjs";
import { loadSource } from "./source.mjs";

export const SANDBOX_PREFIX = "skills-sandbox-";

const ID_BYTES = 4;
const ID_PATTERN = /^[0-9a-f]{8}$/;
const SANDBOX_METADATA = "sandbox.json";
const SIGINT_EXIT = 130;
const UNKNOWN_CHILD_EXIT = 1;
const SANDBOX_CHILD_TIMEOUT_MS = 60 * 60 * 1000;

function inputError(message) {
  const error = new Error(message);
  error.exit = 2;
  return error;
}

function optionValue(argv, index) {
  const value = argv[index + 1];
  if (!value) throw inputError(`${argv[index]} requires a value.`);
  return value;
}

export function parseSandboxArguments(argv) {
  const options = { from: null, seed: "real", upstream: null, clean: null, json: false, subcommand: [] };
  let list = false;
  let seedSelected = false;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--list") {
      list = true;
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--clean") {
      options.clean = optionValue(argv, index);
      index += 1;
    } else if (argument === "--from") {
      options.from = optionValue(argv, index);
      index += 1;
    } else if (argument === "--upstream") {
      options.upstream = optionValue(argv, index);
      index += 1;
    } else if (argument === "--seed") {
      options.seed = optionValue(argv, index);
      seedSelected = true;
      index += 1;
    } else {
      options.subcommand.push(argument);
    }
  }
  if (!["real", "empty"].includes(options.seed)) throw inputError("--seed must be real or empty.");
  if (list && options.clean !== null) throw inputError("Use either --list or --clean, not both.");
  const action = list ? "list" : options.clean === null ? "create" : "clean";
  const createOnly = options.from !== null || options.upstream !== null || seedSelected || options.subcommand.length > 0;
  if (action !== "create" && createOnly) throw inputError(`--${action} cannot be combined with create options or a subcommand.`);
  return { action, ...options };
}

function copySeed({ env, skillsDir, options }) {
  if (options.seed === "empty" && options.from === null) return;
  const source = options.from === null ? resolveTarget({ env }).skillsDir : path.resolve(options.from);
  if (!fs.existsSync(source)) return;
  copyDirectory(source, skillsDir);
}

function externalStateDirectories({ source, root }) {
  return (source?.skills ?? []).flatMap((skill) => (skill.setup?.externalState ?? []).map((entry) => ({
    env: entry.env,
    path: path.join(root, "state", `${skill.name}-${entry.id}`),
  })));
}

export function createSandbox({ env, tmpRoot, options, source = null }) {
  const settings = { from: null, seed: "real", upstream: null, ...options };
  if (!["real", "empty"].includes(settings.seed)) throw inputError("--seed must be real or empty.");
  const id = randomBytes(ID_BYTES).toString("hex");
  const root = path.join(path.resolve(tmpRoot), `${SANDBOX_PREFIX}${id}`);
  const configDir = path.join(root, "claude");
  const skillsDir = path.join(configDir, "skills");
  const tmpDir = path.join(root, "tmp");
  const externalState = externalStateDirectories({ source, root });
  makeDirectory(path.resolve(tmpRoot), { recursive: true });
  makeDirectory(root);
  for (const directory of [skillsDir, tmpDir, ...externalState.map((entry) => entry.path)]) {
    makeDirectory(directory, { recursive: true });
  }
  copySeed({ env, skillsDir, options: settings });
  const metadata = {
    id,
    created: new Date().toISOString(),
    seed: settings.seed,
    from: settings.from === null ? null : path.resolve(settings.from),
    upstream: settings.upstream === null ? null : path.resolve(settings.upstream),
  };
  writeJsonAtomic(path.join(root, SANDBOX_METADATA), metadata);
  return { id, root, configDir, skillsDir, tmpDir, externalState };
}

export function sandboxEnv(sandbox, baseEnv) {
  const env = {
    ...baseEnv,
    CLAUDE_CONFIG_DIR: sandbox.configDir,
    SKILLS_SANDBOX_ROOT: sandbox.root,
    SKILLS_SANDBOX_ID: sandbox.id,
    SKILLS_SANDBOX_STATE_ENVS: sandbox.externalState.map((entry) => entry.env).join(","),
    TMP: sandbox.tmpDir,
    TEMP: sandbox.tmpDir,
    TMPDIR: sandbox.tmpDir,
  };
  for (const entry of sandbox.externalState) env[entry.env] = entry.path;
  return env;
}

function powershellQuote(value) {
  return `'${value.replaceAll("'", "''")}'`;
}

function posixQuote(value) {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function envLines(sandbox) {
  return {
    powershell: [
      `$env:CLAUDE_CONFIG_DIR = ${powershellQuote(sandbox.configDir)}`,
      ...sandbox.externalState.map((entry) => `$env:${entry.env} = ${powershellQuote(entry.path)}`),
      "claude",
    ],
    posix: [
      `export CLAUDE_CONFIG_DIR=${posixQuote(sandbox.configDir)}`,
      ...sandbox.externalState.map((entry) => `export ${entry.env}=${posixQuote(entry.path)}`),
      "claude",
    ],
  };
}

function environmentState(env) {
  return (env.SKILLS_SANDBOX_STATE_ENVS ?? "").split(",").filter(Boolean)
    .map((name) => ({ env: name, path: env[name] }));
}

function wrappedCommands(commands, width, shell) {
  return commands.flatMap((command) => wrapCommand(command, { width, shell }));
}

export function sandboxSetupLines(env, { width = Number.POSITIVE_INFINITY } = {}) {
  if (!env.SKILLS_SANDBOX_ROOT) return [];
  const warning = `Sandbox ${env.SKILLS_SANDBOX_ROOT}: set the matching environment lines before running these commands in a normal shell.`;
  if (!env.CLAUDE_CONFIG_DIR) return [warning];
  const lines = envLines({ configDir: env.CLAUDE_CONFIG_DIR, externalState: environmentState(env) });
  return [
    warning,
    "PowerShell:",
    ...wrappedCommands(lines.powershell.slice(0, -1), width, "powershell"),
    "POSIX:",
    ...wrappedCommands(lines.posix.slice(0, -1), width, "posix"),
  ];
}

function sandboxDirectories(tmpRoot) {
  const root = path.resolve(tmpRoot);
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(SANDBOX_PREFIX))
    .filter((entry) => fs.existsSync(path.join(root, entry.name, SANDBOX_METADATA)))
    .sort((left, right) => left.name.localeCompare(right.name));
}

export function listSandboxes({ tmpRoot }) {
  const root = path.resolve(tmpRoot);
  return sandboxDirectories(root).map((entry) => {
    const sandboxRoot = path.join(root, entry.name);
    const metadata = JSON.parse(fs.readFileSync(path.join(sandboxRoot, SANDBOX_METADATA), "utf8"));
    return { ...metadata, id: entry.name.slice(SANDBOX_PREFIX.length), root: sandboxRoot };
  });
}

export function cleanSandbox({ tmpRoot, which }) {
  if (which !== "all" && !ID_PATTERN.test(which)) throw inputError("Sandbox id must be eight hexadecimal characters or all.");
  const root = path.resolve(tmpRoot);
  const entries = sandboxDirectories(root);
  const selected = entries.filter((entry) => which === "all" || entry.name === `${SANDBOX_PREFIX}${which}`);
  if (which !== "all" && selected.length === 0) throw inputError(`Sandbox not found or invalid: ${which}`);
  for (const entry of selected) removeTree(path.join(root, entry.name));
  return selected.map((entry) => entry.name.slice(SANDBOX_PREFIX.length));
}

export function assertInsideSandbox(root, target) {
  return assertPathInside(root, target);
}

function temporaryRoot(env) {
  return env.TMPDIR || env.TMP || env.TEMP || os.tmpdir();
}

function printLines(stream, lines) {
  stream.write(`${lines.join("\n")}\n`);
}

function commandWidth(stream) {
  return stream.columns === undefined ? Number.POSITIVE_INFINITY : stream.columns - 1;
}

function printCreate(stream, sandbox) {
  const lines = envLines(sandbox);
  const width = commandWidth(stream);
  printLines(stream, [
    `id: ${sandbox.id}`,
    `root: ${sandbox.root}`,
    "PowerShell:",
    ...wrappedCommands(lines.powershell, width, "powershell"),
    "POSIX:",
    ...wrappedCommands(lines.posix, width, "posix"),
  ]);
}

function childExit(code, signal) {
  if (signal === "SIGINT") return SIGINT_EXIT;
  return code ?? UNKNOWN_CHILD_EXIT;
}

function spawnInstaller({ installer, subcommand, env, json }) {
  return new Promise((resolve, reject) => {
    const stdio = json ? ["inherit", "pipe", "inherit"] : "inherit";
    const child = spawn(process.execPath, [installer, ...subcommand], { env, stdio, windowsHide: true });
    let stdout = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => { stdout += chunk; });
    const timer = setTimeout(() => child.kill("SIGKILL"), SANDBOX_CHILD_TIMEOUT_MS);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      resolve({ exit: childExit(code, signal), stdout });
    });
  });
}

function sandboxDocument(sandbox) {
  const external = Object.fromEntries(sandbox.externalState.map((entry) => [entry.env, entry.path]));
  return { id: sandbox.id, root: sandbox.root, env: { CLAUDE_CONFIG_DIR: sandbox.configDir, ...external } };
}

export async function runSandbox({ argv, env, io, installerPath }) {
  const options = parseSandboxArguments(argv);
  const tmpRoot = temporaryRoot(env);
  if (options.action === "list") {
    const sandboxes = listSandboxes({ tmpRoot });
    if (options.json) writeJson(io.stdout, { sandboxes });
    else printLines(io.stdout, sandboxes.map((sandbox) => `${sandbox.id} ${sandbox.root}`));
    return 0;
  }
  if (options.action === "clean") {
    const removed = cleanSandbox({ tmpRoot, which: options.clean });
    if (options.json) writeJson(io.stdout, { cleaned: removed });
    else printLines(io.stdout, removed.map((id) => `removed ${id}`));
    return 0;
  }
  const sourceRoot = options.upstream === null
    ? path.resolve(installerPath, "..", "..")
    : path.resolve(options.upstream);
  const source = loadSource({ repoRoot: sourceRoot });
  const sandbox = createSandbox({ env, tmpRoot, options, source });
  printCreate(options.json ? io.stderr : io.stdout, sandbox);
  const childEnv = sandboxEnv(sandbox, env);
  assertInsideSandbox(sandbox.root, resolveTarget({ env: childEnv }).skillsDir);
  const installer = options.upstream === null
    ? path.resolve(installerPath)
    : path.resolve(options.upstream, "installer", "install.mjs");
  const subcommand = options.json ? [...options.subcommand, "--json"] : options.subcommand;
  const child = await spawnInstaller({ installer, subcommand, env: childEnv, json: options.json });
  if (!options.json) return child.exit;
  if (child.stdout.length === 0) {
    writeJson(io.stdout, { sandbox: sandboxDocument(sandbox), exit: child.exit });
    return child.exit;
  }
  writeJson(io.stdout, { ...JSON.parse(child.stdout), sandbox: sandboxDocument(sandbox) });
  return child.exit;
}
