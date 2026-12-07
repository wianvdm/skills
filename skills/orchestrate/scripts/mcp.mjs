// Zero-dependency MCP stdio server for orchestrate (protocol 2025-11-25, LF framing with CR strip).

import { Console } from "node:console";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { loadAdapters, detectHarness } from "./core/harness.mjs";
import { TOOL_NAMES, TOOLS, createToolDispatcher } from "./mcp/tools.mjs";

globalThis.console = new Console(process.stderr, process.stderr);

const MAX_LINE_BYTES = 1024 * 1024;
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "orchestrate" };
const CAPABILITIES = { tools: { listChanged: false } };
const INSTRUCTIONS = [
  "Orchestrator sessions only: call session op start first; delegated agents never call these tools.",
  "Acquire before every dispatch and release after it; pass user ! commands verbatim to command.",
].join("\n");
const SKILL_DIR = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), ".."));

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isValidRequestId(id) {
  return typeof id === "string" || (typeof id === "number" && Number.isInteger(id));
}

function parseHarnessFlag(argv) {
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === "--harness") return argv[index + 1] ?? "";
    if (token.startsWith("--harness=")) return token.slice("--harness=".length);
  }
  return null;
}

function writeJsonLine(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

function sendResult(id, value) {
  writeJsonLine({ jsonrpc: "2.0", id, result: value });
}

function sendError(id, code, message) {
  writeJsonLine({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
}

function coveredSkillFiles(skillDir) {
  const files = [];
  function walk(directory, adapterFiles = false) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path, adapterFiles);
      const script = entry.name.endsWith(".mjs") && !entry.name.endsWith(".test.mjs");
      const adapterData = adapterFiles && (entry.name.endsWith(".json") || entry.name === "note.md");
      if (entry.isFile() && (script || adapterData)) files.push(path);
    }
  }
  walk(join(skillDir, "scripts"));
  walk(join(skillDir, "adapters"), true);
  return files
    .map((path) => ({ path, name: relative(skillDir, path).replaceAll("\\", "/") }))
    .filter(({ name }) => name !== "scripts/test-support.mjs")
    .sort((left, right) => left.name === right.name ? 0 : left.name < right.name ? -1 : 1);
}

function fileSignature(files) {
  return files.map(({ path, name }) => {
    const stats = statSync(path);
    return `${name}\0${stats.size}\0${stats.mtimeMs}`;
  });
}

function hashSkillFiles(files) {
  const hash = createHash("sha256");
  for (const { path, name } of files) {
    hash.update(name);
    hash.update(readFileSync(path));
  }
  return hash.digest("hex");
}

export function createSkillVersionChecker(skillDir) {
  const realSkillDir = realpathSync(skillDir);
  const initialFiles = coveredSkillFiles(realSkillDir);
  let signature = fileSignature(initialFiles);
  const version = hashSkillFiles(initialFiles);
  let changed = false;
  return {
    version,
    check() {
      const files = coveredSkillFiles(realSkillDir);
      const nextSignature = fileSignature(files);
      const unchanged = signature.length === nextSignature.length && signature.every((entry, index) => entry === nextSignature[index]);
      if (unchanged) return changed;
      changed = hashSkillFiles(files) !== version;
      signature = nextSignature;
      return changed;
    },
  };
}

export async function startServer(argv = process.argv.slice(2)) {
  const skillVersion = createSkillVersionChecker(SKILL_DIR);
  process.on("unhandledRejection", (error) => console.error("unhandled rejection:", error));
  process.on("uncaughtException", (error) => {
    console.error("uncaught exception:", error);
    process.exit(1);
  });
  const adapters = loadAdapters(SKILL_DIR);
  const argvHarness = parseHarnessFlag(argv);
  let activeHarness = detectHarness({ argvHarness, env: process.env, adapters });
  for (const warning of activeHarness.warnings) console.error(`warning: ${warning}`);
  let initialized = false;
  let clientInitialized = false;
  const cancelledRequests = new Set();

  // Serializes binding decisions and mutating attempts in arrival order; acquire sleeps outside this queue.
  let mutatingTail = Promise.resolve();
  function enqueueMutating(fn, request, { ignoreCancellation = false } = {}) {
    const start = () => {
      if (!ignoreCancellation && request?.controller.signal.aborted) return null;
      if (request) request.queued = false;
      return fn();
    };
    const run = mutatingTail.then(start, start);
    mutatingTail = run.catch(() => {});
    return run;
  }

  const dispatchTool = createToolDispatcher({
    getHarness: () => activeHarness,
    env: process.env,
    cwd: process.cwd(),
    checkSkillVersion: () => skillVersion.check(),
  });

  const inFlight = new Set();
  const activeRequests = new Map();

  function track(promise) {
    inFlight.add(promise);
    promise.finally(() => inFlight.delete(promise));
  }

  async function handleToolCall(id, params) {
    if (!initialized) {
      sendError(id, -32002, "server not initialized");
      return;
    }
    if (!isPlainObject(params) || typeof params.name !== "string") {
      sendError(id, -32602, "Invalid params: tool name is required");
      return;
    }
    if (!TOOL_NAMES.has(params.name)) {
      sendError(id, -32602, `Unknown tool: ${params.name}`);
      return;
    }
    const request = {
      name: params.name,
      controller: new AbortController(),
      queued: true,
    };
    activeRequests.set(id, request);
    if (cancelledRequests.has(id)) cancelRequest(request);
    const options = {
      signal: request.controller.signal,
      enqueueMutating: (fn, queueOptions) => enqueueMutating(fn, request, queueOptions),
    };
    try {
      const value = await dispatchTool(params.name, params.arguments, options);
      if (value === null && request.controller.signal.aborted) return;
      sendResult(id, value);
    } catch (error) {
      if (request.controller.signal.aborted && params.name === "acquire") return;
      sendResult(id, { content: [{ type: "text", text: `ERROR: ${error?.message || error}` }], isError: true });
    } finally {
      activeRequests.delete(id);
    }
  }

  function handleInitialize(id, params) {
    activeHarness = detectHarness({
      argvHarness,
      clientName: params?.clientInfo?.name,
      env: process.env,
      adapters,
    });
    initialized = true;
    const requested = params?.protocolVersion;
    const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0];
    sendResult(id, {
      protocolVersion,
      capabilities: CAPABILITIES,
      serverInfo: { name: SERVER_INFO.name, version: skillVersion.version.slice(0, 12) },
      instructions: INSTRUCTIONS,
    });
  }

  function cancelRequest(request) {
    if (request.name === "acquire" || request.queued) request.controller.abort();
  }

  function handleNotification(message) {
    if (message.method === "notifications/initialized") {
      clientInitialized = true;
    } else if (message.method === "notifications/cancelled" && message.params?.requestId !== undefined) {
      const requestId = message.params.requestId;
      cancelledRequests.add(requestId);
      const request = activeRequests.get(requestId);
      if (request) cancelRequest(request);
    }
  }

  async function handleMessage(message) {
    if (!isPlainObject(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string" || !message.method) {
      const id = isPlainObject(message) && isValidRequestId(message.id) ? message.id : null;
      sendError(id, -32600, "Invalid Request");
      return;
    }
    if (message.id === undefined) {
      handleNotification(message);
      return;
    }
    if (!isValidRequestId(message.id)) {
      sendError(null, -32600, "Invalid Request: id must be a string or integer");
      return;
    }
    if (message.method === "initialize") {
      handleInitialize(message.id, message.params);
      return;
    }
    if (message.method === "ping") {
      sendResult(message.id, {});
      return;
    }
    if (message.method === "tools/list") {
      sendResult(message.id, { tools: TOOLS });
      return;
    }
    if (message.method === "tools/call") {
      await handleToolCall(message.id, message.params);
      return;
    }
    sendError(message.id, -32601, `Method not found: ${message.method}`);
  }

  function consumeLine(line) {
    if (line.length > MAX_LINE_BYTES) {
      sendError(null, -32600, "Invalid Request: line exceeds 1 MiB");
      return;
    }
    if (line.length === 0 || /^[ \t]*$/.test(line.toString("utf8"))) return;
    let message;
    try {
      message = JSON.parse(line.toString("utf8"));
    } catch {
      sendError(null, -32700, "Parse error");
      return;
    }
    track(
      handleMessage(message).catch((error) => {
        const id = isPlainObject(message) && isValidRequestId(message.id) ? message.id : null;
        sendError(id, -32603, error?.message || "Internal error");
      }),
    );
  }

  let buffered = Buffer.alloc(0);
  let discardingOversize = false;

  process.stdin.on("data", (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    let newline;
    while ((newline = buffered.indexOf(10)) !== -1) {
      let line = buffered.subarray(0, newline);
      buffered = buffered.subarray(newline + 1);
      if (discardingOversize) {
        discardingOversize = false;
        continue;
      }
      if (line.length > 0 && line[line.length - 1] === 13) line = line.subarray(0, line.length - 1);
      consumeLine(line);
    }
    if (discardingOversize) {
      buffered = Buffer.alloc(0);
      return;
    }
    const exceedsWithCr = buffered.length > MAX_LINE_BYTES + 1
      || (buffered.length === MAX_LINE_BYTES + 1 && buffered[MAX_LINE_BYTES] !== 13);
    if (exceedsWithCr) {
      sendError(null, -32600, "Invalid Request: line exceeds 1 MiB");
      discardingOversize = true;
      buffered = Buffer.alloc(0);
    }
  });

  process.stdin.on("end", async () => {
    if (!discardingOversize && buffered.length > 0) {
      let line = buffered;
      if (line[line.length - 1] === 13) line = line.subarray(0, line.length - 1);
      consumeLine(line);
    }
    buffered = Buffer.alloc(0);
    for (const request of activeRequests.values()) {
      if (request.name === "acquire") request.controller.abort();
    }
    await Promise.allSettled([...inFlight]);
    dispatchTool.shutdown();
    process.stdout.write("", () => process.exit(0));
  });

  process.stdin.resume();

  return {
    getState: () => ({ initialized, clientInitialized, cancelledRequests: [...cancelledRequests], harnessId: activeHarness.session.id }),
  };
}

function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isCliEntry()) await startServer();
