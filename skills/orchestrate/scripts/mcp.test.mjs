import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

import { executeCommand } from "./budget.mjs";
import { readHistory } from "./core/history.mjs";
import { heartbeatPath, readHeartbeat } from "./core/heartbeat.mjs";
import { loadAdapters } from "./core/harness.mjs";
import { readSession } from "./core/sessions.mjs";
import { createContext } from "./core/state.mjs";
import { TOOLS } from "./mcp/tools.mjs";
import { runLedgerCommand } from "./supervise.mjs";
import { tempStateDir } from "./test-support.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const MCP_PATH = join(SCRIPTS_DIR, "mcp.mjs");
const BUDGET_PATH = join(SCRIPTS_DIR, "budget.mjs");
const EXAMPLE_PACKET = join(SCRIPTS_DIR, "..", "examples", "unit.json");
const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const GATE_REFUSAL = "no orchestrate session: call session with op start (orchestrator only). If this conversation already had a session that another server attached, call session with op attach and its id instead of starting a new one.";

const REGISTRY = `# pools
Fixture registry.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | 2 | t3:inst/w1?,w2 | |
| other | 1 | - | |
| held | 1 | - | |

MODEL WINDOWS
| Pool | Model | Usage |
| :--- | :--- | :--- |
`;

function presetText(name, mainLevel = "ok", heldLevel = "reserve") {
  return `# ${name}
Fixture preset ${name}.

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| main | ${mainLevel} | |
| other | ok | |
| held | ${heldLevel} | |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
| m1 | main | prov | model-a | | |
| m2 | main | prov | model-b | | |
| o1 | other | prov | model-c | | |
| h1 | held | prov | model-d | effort=high | |

ROUTES
| Role | Order |
| :--- | :--- |
| [RECON] | h1, m1, o1 |
| [RUNNER] | m1 |
| [UNIT] | m1, m2, o1 |
| [FEATURE] | m1, m2, o1 |
| [REVIEW] | m2, o1 |
| [ARCH] | h1, o1 |
| [JUDGE] | h1 |
`;
}

function createFixtureEnv(prefix = "mcp-") {
  const { root, stateDir, historyDir } = tempStateDir(prefix);
  const presetsDir = join(root, "presets");
  const cacheDir = join(root, "cache");
  mkdirSync(presetsDir, { recursive: true });
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(join(presetsDir, "pools.md"), REGISTRY, "utf8");
  writeFileSync(join(presetsDir, "default.md"), presetText("default", "ok", "reserve"), "utf8");
  writeFileSync(join(presetsDir, "alt.md"), presetText("alt", "save", "ok"), "utf8");
  writeFileSync(join(presetsDir, "detect.json"), "[]", "utf8");
  const checkedAt = new Date(Date.now() - 60_000).toISOString();
  const futureReset = new Date(Date.now() + 3_600_000).toISOString();
  writeFileSync(
    join(cacheDir, "inst.json"),
    JSON.stringify({ usageLimits: { checkedAt, windows: [{ id: "w2", usedPercent: 5, resetsAt: futureReset, windowDurationMins: 300 }] } }),
    "utf8",
  );
  process.env.ORCHESTRATE_PRESETS_DIR = presetsDir;
  process.env.ORCHESTRATE_REGISTRY = join(presetsDir, "pools.md");
  process.env.ORCHESTRATE_T3_CACHE_DIR = cacheDir;
  return { root, stateDir, historyDir, presetsDir, cacheDir };
}

function buildChildEnv(fixture, extra = {}) {
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("T3CODE_") && !name.startsWith("CLAUDE_CODE_")));
  return {
    ...inherited,
    ORCHESTRATE_STATE_DIR: fixture.stateDir,
    ORCHESTRATE_HISTORY_DIR: fixture.historyDir,
    ORCHESTRATE_T3_CACHE_DIR: fixture.cacheDir,
    ORCHESTRATE_PRESETS_DIR: fixture.presetsDir,
    ORCHESTRATE_REGISTRY: join(fixture.presetsDir, "pools.md"),
    ORCHESTRATE_WAIT_MS: "0",
    ...extra,
  };
}

function spawnMcp(fixture, { args = [], env = {}, scriptPath = MCP_PATH } = {}) {
  const child = spawn(process.execPath, [scriptPath, ...args], {
    env: buildChildEnv(fixture, env),
    stdio: ["pipe", "pipe", "pipe"],
  });

  const messages = [];
  const waiters = [];
  let stdoutBuffer = "";
  let stderrText = "";

  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk.toString("utf8");
    let newline;
    while ((newline = stdoutBuffer.indexOf("\n")) !== -1) {
      const line = stdoutBuffer.slice(0, newline);
      stdoutBuffer = stdoutBuffer.slice(newline + 1);
      if (!line.length) continue;
      const parsed = JSON.parse(line);
      messages.push(parsed);
      while (waiters.length > 0 && waiters[0].predicate(parsed)) {
        waiters.shift().resolve(parsed);
      }
      for (let index = waiters.length - 1; index >= 0; index--) {
        if (waiters[index].predicate(parsed)) {
          waiters.splice(index, 1)[0].resolve(parsed);
        }
      }
    }
  });

  child.stderr.on("data", (chunk) => {
    stderrText += chunk.toString("utf8");
  });

  const exitPromise = new Promise((resolve) => {
    child.on("close", (code) => resolve({ code, stderr: stderrText, trailingStdout: stdoutBuffer }));
  });

  let nextId = 1;

  function waitFor(predicate, timeoutMs = 15000) {
    const existingIndex = messages.findIndex(predicate);
    if (existingIndex !== -1) return Promise.resolve(messages[existingIndex]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((entry) => entry.resolve === resolve);
        if (idx !== -1) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for MCP message; stderr: ${stderrText}`));
      }, timeoutMs);
      waiters.push({
        predicate,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  }

  function sendRaw(text) {
    child.stdin.write(text);
  }

  function sendMessage(msg) {
    sendRaw(`${JSON.stringify(msg)}\n`);
  }

  async function request(method, params, id = nextId++) {
    sendMessage({ jsonrpc: "2.0", id, method, params });
    return waitFor((msg) => msg.id === id);
  }

  async function initialize({ protocolVersion = "2025-11-25", clientInfo = { name: "test-client", version: "1.0.0" } } = {}) {
    const res = await request("initialize", { protocolVersion, capabilities: {}, clientInfo });
    sendMessage({ jsonrpc: "2.0", method: "notifications/initialized" });
    return res;
  }

  async function callTool(name, argsObj = {}) {
    const res = await request("tools/call", { name, arguments: argsObj });
    assert.ok(res.result, `Expected result for ${name}, got error: ${JSON.stringify(res.error)}`);
    return res.result;
  }

  async function close() {
    if (!child.stdin.writableEnded) child.stdin.end();
    return exitPromise;
  }

  return {
    child,
    messages,
    sendRaw,
    sendMessage,
    request,
    initialize,
    callTool,
    waitFor,
    close,
    getStderr: () => stderrText,
  };
}

function copySkill(fixture) {
  const skillDir = join(fixture.root, "skill");
  cpSync(join(SCRIPTS_DIR, ".."), skillDir, { recursive: true });
  return {
    skillDir,
    mcpPath: join(skillDir, "scripts", "mcp.mjs"),
    t3AdapterPath: join(skillDir, "adapters", "t3.mjs"),
    genericAdapterPath: join(skillDir, "adapters", "harness", "generic", "adapter.json"),
  };
}

function runBudgetCli(fixture, args, env = {}) {
  return spawnSync(process.execPath, [BUDGET_PATH, ...args], {
    encoding: "utf8",
    env: buildChildEnv(fixture, env),
  });
}

function leaseFiles(fixture, pool = "other") {
  const directory = join(fixture.stateDir, "leases", pool);
  return existsSync(directory) ? readdirSync(directory).filter((name) => name.endsWith(".json")) : [];
}

function expireHeldLeaseWithin(fixture, milliseconds) {
  const [name] = leaseFiles(fixture);
  const path = join(fixture.stateDir, "leases", "other", name);
  const lease = JSON.parse(readFileSync(path, "utf8"));
  lease.expires_at = new Date(Date.now() + milliseconds).toISOString();
  writeFileSync(path, JSON.stringify(lease), "utf8");
}

function historyFor(fixture, sessionId) {
  return readHistory(fixture.historyDir, "leases").records.filter((record) => record.session === sessionId);
}

function cloneFixture(source, suffix) {
  const target = tempStateDir(suffix);
  cpSync(source.stateDir, target.stateDir, { recursive: true });
  return {
    ...source,
    root: target.root,
    stateDir: target.stateDir,
    historyDir: target.historyDir,
  };
}

function setProcessEnv(fixture) {
  process.env.ORCHESTRATE_STATE_DIR = fixture.stateDir;
  process.env.ORCHESTRATE_HISTORY_DIR = fixture.historyDir;
  process.env.ORCHESTRATE_T3_CACHE_DIR = fixture.cacheDir;
  process.env.ORCHESTRATE_PRESETS_DIR = fixture.presetsDir;
  process.env.ORCHESTRATE_REGISTRY = join(fixture.presetsDir, "pools.md");
}

// ---- Protocol, handshake, framing, error codes ----

for (const version of SUPPORTED_VERSIONS) {
  test(`protocol: initialize echoes supported version ${version}`, async () => {
    const fixture = createFixtureEnv();
    const server = spawnMcp(fixture);
    try {
      const res = await server.request("initialize", {
        protocolVersion: version,
        capabilities: {},
        clientInfo: { name: "test", version: "1.0" },
      });
      assert.equal(res.result.protocolVersion, version);
      assert.deepEqual(res.result.capabilities, { tools: { listChanged: false } });
      assert.equal(res.result.serverInfo.name, "orchestrate");
      assert.match(res.result.serverInfo.version, /^[0-9a-f]{12}$/);
      assert.equal(
        res.result.instructions,
        "Orchestrator sessions only: call session op start first; delegated agents never call these tools.\nAcquire before every dispatch and release after it; pass user ! commands verbatim to command.",
      );
    } finally {
      const exit = await server.close();
      assert.equal(exit.code, 0);
      assert.equal(exit.trailingStdout, "");
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
}

test("protocol: unsupported initialize version falls back to newest, server/discover returns -32601, ping works", async () => {
  const fixture = createFixtureEnv();
  const server = spawnMcp(fixture);
  try {
    const discover = await server.request("server/discover", { _meta: { protocolVersion: "2026-07-28" } }, "server-discover-probe-1");
    assert.equal(discover.id, "server-discover-probe-1");
    assert.equal(discover.error.code, -32601);

    const earlyCall = await server.request("tools/call", { name: "status", arguments: {} });
    assert.equal(earlyCall.error.code, -32002);
    assert.match(earlyCall.error.message, /server not initialized/);

    const init = await server.request("initialize", { protocolVersion: "2020-01-01", capabilities: {}, clientInfo: { name: "x" } });
    assert.equal(init.result.protocolVersion, "2025-11-25");

    const ping = await server.request("ping");
    assert.deepEqual(ping.result, {});

    const unknownTool = await server.request("tools/call", { name: "nonexistent", arguments: {} });
    assert.equal(unknownTool.error.code, -32602);
  } finally {
    const exit = await server.close();
    assert.equal(exit.code, 0);
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("framing: CRLF, two messages in one chunk, split across chunks, blank lines, malformed JSON, non-object, oversize line, notifications", async () => {
  const fixture = createFixtureEnv();
  const server = spawnMcp(fixture);
  try {
    // CRLF + blank lines + two messages in one chunk
    const msg1 = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", clientInfo: { name: "c" } } });
    const msg2 = JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" });
    server.sendRaw(`\r\n${msg1}\r\n\r\n${msg2}\r\n`);
    const r1 = await server.waitFor((m) => m.id === 1);
    const r2 = await server.waitFor((m) => m.id === 2);
    assert.equal(r1.result.protocolVersion, "2025-11-25");
    assert.deepEqual(r2.result, {});

    // Message split across 3 chunks
    const msg3 = JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    server.sendRaw(msg3.slice(0, 12));
    server.sendRaw(msg3.slice(12, 30));
    server.sendRaw(`${msg3.slice(30)}\n`);
    const r3 = await server.waitFor((m) => m.id === 3);
    assert.equal(r3.result.tools.length, 7);

    // Notifications produce no response
    server.sendMessage({ jsonrpc: "2.0", method: "notifications/initialized" });
    server.sendMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 99, reason: "timeout" } });
    server.sendMessage({ jsonrpc: "2.0", method: "notifications/other" });

    // Malformed JSON -> -32700 with id null
    server.sendRaw("{broken json\n");
    const parseErr = await server.waitFor((m) => m.error?.code === -32700);
    assert.equal(parseErr.id, null);

    // Non-object and missing method -> -32600
    server.sendRaw("[1,2,3]\n");
    const nonObj = await server.waitFor((m) => m.error?.code === -32600 && m.id === null && m.error.message === "Invalid Request");
    assert.equal(nonObj.error.code, -32600);

    server.sendRaw(JSON.stringify({ jsonrpc: "2.0", id: 4 }) + "\n");
    const missingMethod = await server.waitFor((m) => m.id === 4);
    assert.equal(missingMethod.error.code, -32600);

    // Oversize line (> 1 MiB) -> -32600 with id null, then next valid message still works
    const huge = `{"jsonrpc":"2.0","id":5,"method":"ping","pad":"${"a".repeat(1024 * 1024 + 100)}"}\n`;
    const beforeErrors = server.messages.filter((m) => m.error?.code === -32600 && m.id === null).length;
    server.sendRaw(huge);
    const afterOversize = await server.waitFor(
      () => server.messages.filter((m) => m.error?.code === -32600 && m.id === null).length > beforeErrors,
    );
    assert.equal(afterOversize.error.code, -32600);

    const r6 = await server.request("ping", undefined, 6);
    assert.deepEqual(r6.result, {});
  } finally {
    const exit = await server.close();
    assert.equal(exit.code, 0);
    assert.equal(exit.trailingStdout, "");
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("CB1 F4: whitespace-only protocol lines are blank", async () => {
  const fixture = createFixtureEnv("mcp-whitespace-lines-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    server.sendRaw(" \t \t\r\n\t \n");
    const pong = await server.request("ping", undefined, 40);
    assert.deepEqual(pong.result, {});
    assert.equal(server.messages.some((message) => message.error?.code === -32700), false);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("stdin end waits for in-flight tool call and exits 0 with clean stdout", async () => {
  const fixture = createFixtureEnv();
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    server.sendMessage({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "session", arguments: { op: "start" } },
    });
    server.child.stdin.end();
    const res = await server.waitFor((m) => m.id === 10);
    assert.equal(res.result.isError, false);
    const exit = await server.close();
    assert.equal(exit.code, 0);
    assert.equal(exit.trailingStdout, "");
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

// ---- Schemas, descriptions, annotations, validation ----

test("schemas: flat object schemas, additionalProperties false, <= 60 word descriptions, annotations", async () => {
  const fixture = createFixtureEnv();
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const list = await server.request("tools/list");
    const tools = list.result.tools;
    assert.equal(tools.length, TOOLS.length);
    assert.deepEqual(tools.map((t) => t.name), ["session", "acquire", "release", "command", "status", "budget", "ledger"]);
    for (const tool of tools) {
      const schema = tool.inputSchema;
      assert.equal(schema.type, "object", `${tool.name} schema must be object`);
      assert.equal(schema.additionalProperties, false, `${tool.name} must disallow additionalProperties`);
      assert.equal("oneOf" in schema || "anyOf" in schema || "allOf" in schema, false, `${tool.name} must be flat`);
      const words = tool.description.trim().split(/\s+/).length;
      assert.ok(words <= 60, `${tool.name} description has ${words} words (> 60)`);
      assert.equal(tool.annotations.destructiveHint, false);
      assert.equal(tool.annotations.openWorldHint, false);
    }
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    assert.equal(byName.status.annotations.readOnlyHint, true);
    assert.equal(byName.release.annotations.idempotentHint, true);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("validation: bad arguments return isError true naming the argument, never protocol errors", async () => {
  const fixture = createFixtureEnv();
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const badOp = await server.callTool("session", { op: "bogus" });
    assert.equal(badOp.isError, true);
    assert.match(badOp.content[0].text, /\bop\b/);

    const badWords = await server.callTool("session", { op: "start", words: ["a", "b", "c"] });
    assert.equal(badWords.isError, true);
    assert.match(badWords.content[0].text, /\bwords\b/);

    const start = await server.callTool("session", { op: "start" });
    assert.equal(start.isError, false);

    const missingRole = await server.callTool("acquire", {});
    assert.equal(missingRole.isError, true);
    assert.match(missingRole.content[0].text, /\brole\b/);

    const relLedger = await server.callTool("ledger", { op: "validate", packet: "relative/path.json" });
    assert.equal(relLedger.isError, true);
    assert.match(relLedger.content[0].text, /\bpacket\b/);

    const relInit = await server.callTool("ledger", { op: "init", ledger: "rel.json", packets: [EXAMPLE_PACKET] });
    assert.equal(relInit.isError, true);
    assert.match(relInit.content[0].text, /\bledger\b/);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("MCP command accepts session-only force with a duration", async () => {
  const fixture = createFixtureEnv("mcp-force-");
  const registryPath = join(fixture.presetsDir, "pools.md");
  writeFileSync(registryPath, readFileSync(registryPath, "utf8").replace(
    "| main | 2 | t3:inst/w1?,w2 | |",
    "| main | 2 | t3:inst/w1?,w2 | |\n| pool-a | 1 | - | |",
  ), "utf8");
  const presetPath = join(fixture.presetsDir, "default.md");
  writeFileSync(presetPath, readFileSync(presetPath, "utf8").replace(
    "| main | ok | |",
    "| main | ok | |\n| pool-a | ok | |",
  ), "utf8");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    assert.equal((await server.callTool("session", { op: "start" })).isError, false);
    const response = await server.callTool("command", { text: "!budget pool-a force here for 1h" });
    assert.equal(response.isError, false);
    const result = JSON.parse(response.content[0].text);
    assert.deepEqual([result.command, result.target, result.level, result.scope, result.duration], ["set", "pool-a", "force", "session", "for"]);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

// ---- Gate, attach, end, harness selection, rebind ----

test("gate: every gated tool and session set/end refuse until bound; attach and end update binding", async () => {
  const fixture = createFixtureEnv();
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const gatedCalls = [
      ["session", { op: "set", mode: "cheap" }],
      ["session", { op: "end" }],
      ["acquire", { role: "UNIT" }],
      ["release", { lease_id: "main.0.12345678", outcome: "done" }],
      ["command", { text: "!status" }],
      ["status", {}],
      ["budget", { op: "trip", pool: "main", kind: "quota" }],
      ["ledger", { op: "validate", packet: EXAMPLE_PACKET }],
    ];
    for (const [name, args] of gatedCalls) {
      const res = await server.callTool(name, args);
      assert.equal(res.isError, true, `${name} should refuse when unbound`);
      assert.equal(res.content[0].text, GATE_REFUSAL);
    }

    const badAttach = await server.callTool("session", { op: "attach", id: "missing1" });
    assert.equal(badAttach.isError, true);

    const started = await server.callTool("session", { op: "start" });
    assert.equal(started.isError, false);
    const startPayload = JSON.parse(started.content[0].text);
    const sessionId = startPayload.session;
    assert.deepEqual(Object.keys(startPayload.harness), ["id", "profile", "note"]);
    assert.equal(startPayload.harness.id, "generic");
    assert.equal(startPayload.harness.profile, "completion-only");
    assert.equal(startPayload.harness.note, readFileSync(join(SCRIPTS_DIR, "..", "adapters", "harness", "generic", "note.md"), "utf8"));

    const statusOk = await server.callTool("status", { format: "json" });
    assert.equal(statusOk.isError, false);

    const activeReport = await server.callTool("session", { op: "report" });
    assert.equal(activeReport.isError, false);
    assert.equal(JSON.parse(activeReport.content[0].text).session, sessionId);

    const ended = await server.callTool("session", { op: "end" });
    assert.equal(ended.isError, false);
    const endedReport = await server.callTool("session", { op: "report", id: sessionId });
    assert.equal(endedReport.isError, false);
    assert.equal(JSON.parse(endedReport.content[0].text).session, sessionId);

    const afterEnd = await server.callTool("status", {});
    assert.equal(afterEnd.isError, true);
    assert.equal(afterEnd.content[0].text, GATE_REFUSAL);

    // Re-create a session via CLI and attach explicitly
    setProcessEnv(fixture);
    const cliStart = await executeCommand(["session", "start"]);
    const attached = await server.callTool("session", { op: "attach", id: cliStart.result.session });
    assert.equal(attached.isError, false);
    const attachPayload = JSON.parse(attached.content[0].text);
    assert.equal(attachPayload.session, cliStart.result.session);
    assert.deepEqual(Object.keys(attachPayload.harness), ["id", "profile", "note"]);
    assert.equal(attachPayload.harness.id, "generic");
    assert.deepEqual(attachPayload.harness, startPayload.harness);
    assert.notEqual(cliStart.result.session, sessionId);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("harness & rebind: same CLAUDE_CODE_SESSION_ID rebinds to most recent session; different key stays gated", async () => {
  const fixture = createFixtureEnv();
  const keyA = "claude-session-aaa";
  const keyB = "claude-session-bbb";

  // Unknown --harness falls back to generic with stderr warning
  const unknownServer = spawnMcp(fixture, { args: ["--harness", "unknown-harness"], env: { CLAUDE_CODE_SESSION_ID: keyA } });
  await unknownServer.initialize({ clientInfo: { name: "claude-code", version: "2.1.327" } });
  const unknownStart = await unknownServer.callTool("session", { op: "start" });
  const unknownSid = JSON.parse(unknownStart.content[0].text).session;
  const unknownExit = await unknownServer.close();
  assert.match(unknownExit.stderr, /unknown harness/);
  setProcessEnv(fixture);
  assert.deepEqual(readSession(createContext(), unknownSid).harness, { id: "generic", surface: "generic", host_thread: null });

  // Server 1 (auto-selected claude-code via clientInfo.name) starts two sessions; second is newer
  const server1 = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: keyA } });
  await server1.initialize({ clientInfo: { name: "claude-code", version: "2.1.327" } });
  const s1 = JSON.parse((await server1.callTool("session", { op: "start" })).content[0].text).session;
  await new Promise((r) => setTimeout(r, 25));
  const s2 = JSON.parse((await server1.callTool("session", { op: "start" })).content[0].text).session;
  await server1.close();

  const stored2 = readSession(createContext(), s2);
  assert.deepEqual(stored2.harness, { id: "claude-code", key: keyA, surface: "claude-code", host_thread: keyA });
  assert.notEqual(s1, s2);

  // Server 2 with same CLAUDE_CODE_SESSION_ID rebinds on its first tool call to s2
  const server2 = spawnMcp(fixture, { args: ["--harness", "claude-code"], env: { CLAUDE_CODE_SESSION_ID: keyA } });
  await server2.initialize({ clientInfo: { name: "claude-code", version: "2.1.327" } });
  const status2 = await server2.callTool("status", { format: "json" });
  assert.equal(status2.isError, false);
  const statusJson = JSON.parse(status2.content[0].text);
  assert.equal(statusJson.session, s2);
  assert.ok(statusJson.warnings.includes(`rebound to session ${s2}`));
  await server2.close();

  // Server 3 with different CLAUDE_CODE_SESSION_ID stays gated
  const server3 = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: keyB } });
  await server3.initialize({ clientInfo: { name: "claude-code", version: "2.1.327" } });
  const gated = await server3.callTool("acquire", { role: "UNIT" });
  assert.equal(gated.isError, true);
  assert.equal(gated.content[0].text, GATE_REFUSAL);
  await server3.close();

  rmSync(fixture.root, { recursive: true, force: true });
});

test("T3 surface on claude-code MCP stores the host thread and reports T3 usage", async () => {
  const fixture = createFixtureEnv("mcp-t3-usage-");
  const dbPath = join(fixture.root, "state.sqlite");
  const server = spawnMcp(fixture, {
    env: {
      CLAUDE_CODE_ENTRYPOINT: "t3-code",
      T3CODE_THREAD_ID: "t3-thread-1",
      CLAUDE_CODE_SESSION_ID: "claude-session-1",
      ORCHESTRATE_T3_STATE_DB: dbPath,
    },
  });
  try {
    await server.initialize({ clientInfo: { name: "claude-code", version: "2.1.327" } });
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    setProcessEnv(fixture);
    const stored = readSession(createContext(), sessionId);
    assert.deepEqual(stored.harness, {
      id: "claude-code",
      key: "claude-session-1",
      surface: "t3",
      host_thread: "t3-thread-1",
    });

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE orchestration_v2_projection_provider_turns (
        provider_turn_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT,
        started_at TEXT, completed_at TEXT, payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_turn_items (
        turn_item_id TEXT PRIMARY KEY, thread_id TEXT, provider_turn_id TEXT,
        ordinal INTEGER, type TEXT
      );
    `);
    const completedAt = new Date(Date.parse(stored.created_at) + 60_000).toISOString();
    db.prepare(`INSERT INTO orchestration_v2_projection_provider_turns
      (provider_turn_id, thread_id, status, started_at, completed_at, payload_json) VALUES (?, ?, 'completed', ?, ?, ?)`)
      .run("turn-1", "t3-thread-1", stored.created_at, completedAt, JSON.stringify({ turnTokenUsage: { inputTokens: 10, outputTokens: 2 } }));
    db.prepare(`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, provider_turn_id, ordinal, type) VALUES ('item-1', 't3-thread-1', 'turn-1', 1, 'command_execution')`).run();
    db.close();

    const reported = await server.callTool("session", { op: "report", id: sessionId });
    assert.equal(reported.isError, false);
    const report = JSON.parse(reported.content[0].text);
    assert.equal(report.usage_source, "t3");
    assert.equal(report.orchestrator.round_trips, 1);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("CB1 F1: attach transfers the harness key to the attaching server", async () => {
  const fixture = createFixtureEnv("mcp-attach-harness-");
  const keyA = "attach-harness-a";
  const keyB = "attach-harness-b";
  const firstA = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: keyA } });
  const firstB = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: keyB } });
  const restartedB = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: keyB } });
  const restartedA = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: keyA } });
  try {
    await firstA.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    await firstB.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const started = await firstA.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const attached = await firstB.callTool("session", { op: "attach", id: sessionId });
    assert.equal(attached.isError, false);
    assert.deepEqual(readSession(createContext(), sessionId).harness, { id: "claude-code", key: keyB, surface: "claude-code", host_thread: keyB });
    await firstA.close();
    await firstB.close();

    await restartedB.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const rebound = await restartedB.callTool("status", { format: "json" });
    assert.equal(rebound.isError, false);
    assert.ok(JSON.parse(rebound.content[0].text).warnings.includes(`rebound to session ${sessionId}`));

    await restartedA.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const stale = await restartedA.callTool("status", { format: "json" });
    assert.equal(stale.isError, true);
    assert.equal(stale.content[0].text, GATE_REFUSAL);
  } finally {
    await firstA.close();
    await firstB.close();
    await restartedB.close();
    await restartedA.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("concurrency: mutating calls run FIFO while status runs without stalling", async () => {
  const fixture = createFixtureEnv();
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    await server.callTool("session", { op: "start" });
    // Send acquire, release/acquire, and status in one burst; mutating calls stay ordered.
    server.sendMessage({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1" } } });
    server.sendMessage({ jsonrpc: "2.0", id: 22, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1" } } });
    server.sendMessage({ jsonrpc: "2.0", id: 23, method: "tools/call", params: { name: "status", arguments: { format: "json" } } });
    const r21 = await server.waitFor((m) => m.id === 21);
    const r22 = await server.waitFor((m) => m.id === 22);
    const r23 = await server.waitFor((m) => m.id === 23);
    assert.equal(JSON.parse(r21.result.content[0].text).status, "ok");
    assert.equal(JSON.parse(r22.result.content[0].text).status, "wait");
    assert.equal(r23.result.isError, false);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

// ---- Parity tests (~36 commands against executeCommand / runLedgerCommand) ----

function normalizeTimestamps(text, isoReplacement = "<TS>") {
  return text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, isoReplacement);
}

test("parity: budget, command, status and session commands match executeCommand on identical state copies", async () => {
  const base = createFixtureEnv("mcp-parity-");
  setProcessEnv(base);
  const startCli = await executeCommand(["session", "start"]);
  const sid = startCli.result.session;

  const mcpSide = base;
  const cliSide = cloneFixture(base, "cli-parity-");
  const server = spawnMcp(mcpSide);
  try {
    await server.initialize();

    // 1. session start (compare shape and values minus random session id)
    const mcpStart = await server.callTool("session", { op: "start", words: ["alt", "cheap"] });
    setProcessEnv(cliSide);
    const cliStart = await executeCommand(["session", "start", "alt", "cheap"]);
    assert.equal(mcpStart.isError, false);
    const mcpStartJson = JSON.parse(mcpStart.content[0].text);
    const cliStartJson = JSON.parse(cliStart.output);
    const comparableMcpStart = { ...mcpStartJson };
    delete comparableMcpStart.harness;
    assert.deepEqual(
      { ...comparableMcpStart, session: "S", header: mcpStartJson.header.replace(mcpStartJson.session, "S") },
      { ...cliStartJson, session: "S", header: cliStartJson.header.replace(cliStartJson.session, "S") },
    );
    // Clean up step-1 sessions so both state copies stay identical for status parity
    await server.callTool("session", { op: "end" });
    await executeCommand(["session", "end", "--session", cliStartJson.session]);

    // Attach both sides to the identical pre-seeded session `sid` for exact state parity
    await server.callTool("session", { op: "attach", id: sid });
    cpSync(join(mcpSide.stateDir, "heartbeats"), join(cliSide.stateDir, "heartbeats"), { recursive: true });

    async function assertBudgetParity(toolName, toolArgs, cliArgv, { stripMcpFields = false, normalizeIso = false } = {}) {
      const mcpRes = await server.callTool(toolName, toolArgs);
      setProcessEnv(cliSide);
      let cliOut;
      let cliIsError = false;
      try {
        const outcome = await executeCommand(cliArgv);
        cliOut = outcome.output;
      } catch (error) {
        cliOut = `ERROR: ${error.message}`;
        cliIsError = true;
      }
      assert.equal(mcpRes.isError, cliIsError, `isError mismatch for ${toolName} ${JSON.stringify(toolArgs)}`);
      let mcpText = mcpRes.content[0].text;
      if (stripMcpFields) {
        const parsed = JSON.parse(mcpText);
        delete parsed.next;
        delete parsed.waited_s;
        mcpText = JSON.stringify(parsed);
      }
      if (normalizeIso) {
        mcpText = normalizeTimestamps(mcpText);
        cliOut = normalizeTimestamps(cliOut);
      }
      assert.equal(mcpText, cliOut, `text mismatch for ${toolName} ${JSON.stringify(toolArgs)}`);
      return mcpRes;
    }

    // 2. session set (mode)
    await assertBudgetParity("session", { op: "set", mode: "cheap" }, ["session", "set", "--session", sid, "--mode", "cheap"]);
    // 3. session set (preset)
    await assertBudgetParity("session", { op: "set", preset: "alt" }, ["session", "set", "--session", sid, "--preset", "alt"]);
    // Restore default preset and balanced mode for remaining checks
    await assertBudgetParity("session", { op: "set", preset: "default", mode: "balanced" }, ["session", "set", "--session", sid, "--preset", "default", "--mode", "balanced"]);

    // 4. acquire ok (strip waited_s, next, normalize random lease_id and timestamp)
    const acqOkMcp = await server.callTool("acquire", { role: "UNIT", alias: "o1", task: "T1", ttl_min: 15 });
    setProcessEnv(cliSide);
    const acqOkCli = await executeCommand(["acquire", "UNIT", "--session", sid, "--alias", "o1", "--task", "T1", "--ttl", "15"]);
    assert.equal(acqOkMcp.isError, false);
    const acqOkMcpJson = JSON.parse(acqOkMcp.content[0].text);
    const acqOkCliJson = JSON.parse(acqOkCli.output);
    assert.equal(acqOkMcpJson.waited_s, undefined);
    assert.equal(acqOkMcpJson.next, undefined);
    assert.equal(acqOkMcpJson.fallback, undefined);
    assert.equal(acqOkMcpJson.skipped, undefined);
    assert.deepEqual(
      { ...acqOkMcpJson, lease_id: "L", expires_at: "T", next: undefined, waited_s: undefined },
      { ...acqOkCliJson, lease_id: "L", expires_at: "T", next: undefined, waited_s: undefined },
    );

    // 5. acquire wait (pool other is full from step 4)
    const acqWaitMcp = await server.callTool("acquire", { role: "UNIT", alias: "o1" });
    setProcessEnv(cliSide);
    const acqWaitCli = await executeCommand(["acquire", "UNIT", "--session", sid, "--alias", "o1"]);
    assert.equal(acqWaitMcp.isError, false);
    const acqWaitMcpJson = JSON.parse(acqWaitMcp.content[0].text);
    const acqWaitCliJson = JSON.parse(acqWaitCli.output);
    assert.equal(acqWaitMcpJson.next, "dispatch other ready work; if none is running, tell the user retry_at and end the turn");
    assert.deepEqual(
      JSON.parse(normalizeTimestamps(JSON.stringify({ ...acqWaitMcpJson, next: undefined, waited_s: undefined }))),
      JSON.parse(normalizeTimestamps(JSON.stringify({ ...acqWaitCliJson, next: undefined, waited_s: undefined }))),
    );

    // 6. release done (using each side's own lease_id) + 7. release unknown
    const relDoneMcp = await server.callTool("release", { lease_id: acqOkMcpJson.lease_id, outcome: "done", thread: "child" });
    setProcessEnv(cliSide);
    const relDoneCli = await executeCommand(["release", acqOkCliJson.lease_id, "--outcome", "done", "--thread", "child"]);
    assert.equal(relDoneMcp.isError, false);
    assert.deepEqual(
      JSON.parse(relDoneMcp.content[0].text.replace(acqOkMcpJson.lease_id, "L")),
      JSON.parse(relDoneCli.output.replace(acqOkCliJson.lease_id, "L")),
    );
    await assertBudgetParity("release", { lease_id: "main.0.deadbeef", outcome: "done" }, ["release", "main.0.deadbeef", "--outcome", "done"]);

    // 8. acquire blocked (held is reserve without approval for JUDGE) -> 9. acquire paused
    await assertBudgetParity("acquire", { role: "JUDGE" }, ["acquire", "JUDGE", "--session", sid], { stripMcpFields: true, normalizeIso: true });
    await assertBudgetParity("acquire", { role: "JUDGE" }, ["acquire", "JUDGE", "--session", sid], { stripMcpFields: true, normalizeIso: true });

    // 10-20. All command tool forms + ASK
    const futureUntil = new Date(Date.now() + 7_200_000).toISOString();
    await assertBudgetParity("command", { text: "!resume" }, ["cmd", "--session", sid, "!resume"]);
    await assertBudgetParity("command", { text: "!budget main save until reset" }, ["cmd", "--session", sid, "!budget main save until reset"], { normalizeIso: true });
    await assertBudgetParity("command", { text: "!budget main clear" }, ["cmd", "--session", sid, "!budget main clear"]);
    await assertBudgetParity("command", { text: "!budget main off here for 2h" }, ["cmd", "--session", sid, "!budget main off here for 2h"], { normalizeIso: true });
    await assertBudgetParity("command", { text: "!budget main clear here" }, ["cmd", "--session", sid, "!budget main clear here"]);
    await assertBudgetParity("command", { text: "!mode cheap" }, ["cmd", "--session", sid, "!mode cheap"]);
    await assertBudgetParity("command", { text: "!preset alt" }, ["cmd", "--session", sid, "!preset alt"]);
    await assertBudgetParity("command", { text: "!preset default" }, ["cmd", "--session", sid, "!preset default"]);
    await assertBudgetParity("command", { text: "!status" }, ["cmd", "--session", sid, "--text", "!status"], { normalizeIso: true });
    await assertBudgetParity("command", { text: "!status all" }, ["cmd", "--session", sid, "--text", "!status all"], { normalizeIso: true });
    const askRes = await assertBudgetParity("command", { text: "!not-a-command" }, ["cmd", "--session", sid, "!not-a-command"], { stripMcpFields: true });
    assert.equal(JSON.parse(askRes.content[0].text).next, "relay the ask verbatim and stop until answered");

    // 21-24. status (both scopes x both formats)
    await assertBudgetParity("status", { scope: "session", format: "text" }, ["status", "--session", sid, "--text"], { normalizeIso: true });
    await assertBudgetParity("status", { scope: "session", format: "json" }, ["status", "--session", sid], { normalizeIso: true });
    await assertBudgetParity("status", { scope: "all", format: "text" }, ["status", "--text"], { normalizeIso: true });
    await assertBudgetParity("status", { scope: "all", format: "json" }, ["status"], { normalizeIso: true });

    // 25-27. budget trip, command untrip, budget approve
    await assertBudgetParity(
      "budget",
      { op: "trip", pool: "main", kind: "quota", until: futureUntil, reason: "429" },
      ["trip", "main", "--kind", "quota", "--until", futureUntil, "--reason", "429"],
      { normalizeIso: true },
    );
    await assertBudgetParity("command", { text: "!budget main untrip" }, ["cmd", "--session", sid, "!budget main untrip"]);
    await assertBudgetParity(
      "budget",
      { op: "approve", pool: "held", until: futureUntil },
      ["approve", "held", "--session", sid, "--until", futureUntil],
      { normalizeIso: true },
    );

    // 28. release quota (acquire + release with quota trip)
    const acqQuotaMcp = await server.callTool("acquire", { role: "UNIT", alias: "o1" });
    setProcessEnv(cliSide);
    const acqQuotaCli = await executeCommand(["acquire", "UNIT", "--session", sid, "--alias", "o1"]);
    const qLeaseMcp = JSON.parse(acqQuotaMcp.content[0].text).lease_id;
    const qLeaseCli = JSON.parse(acqQuotaCli.output).lease_id;
    const relQuotaMcp = await server.callTool("release", { lease_id: qLeaseMcp, outcome: "quota", until: futureUntil, reason: "cap" });
    setProcessEnv(cliSide);
    const relQuotaCli = await executeCommand(["release", qLeaseCli, "--outcome", "quota", "--until", futureUntil, "--reason", "cap"]);
    assert.equal(relQuotaMcp.isError, false);
    assert.deepEqual(
      JSON.parse(normalizeTimestamps(relQuotaMcp.content[0].text.replace(qLeaseMcp, "L"))),
      JSON.parse(normalizeTimestamps(relQuotaCli.output.replace(qLeaseCli, "L"))),
    );

    // 29. session end
    await assertBudgetParity("session", { op: "end" }, ["session", "end", "--session", sid]);
  } finally {
    await server.close();
    rmSync(mcpSide.root, { recursive: true, force: true });
    rmSync(cliSide.root, { recursive: true, force: true });
  }
});

test("parity: every ledger op (validate, init, add, record, check, status, error) matches runLedgerCommand", async () => {
  const fixture = createFixtureEnv("mcp-ledger-");
  setProcessEnv(fixture);
  const sid = (await executeCommand(["session", "start"])).result.session;

  const basePacket = JSON.parse(readFileSync(EXAMPLE_PACKET, "utf8"));
  const packet1 = join(fixture.root, "p1.json");
  const packet2 = join(fixture.root, "p2.json");
  const badPacket = join(fixture.root, "bad.json");
  writeFileSync(packet1, JSON.stringify({ ...basePacket, id: "T1", depends_on: [] }), "utf8");
  writeFileSync(packet2, JSON.stringify({ ...basePacket, id: "T2", depends_on: ["T1"], writable: [] }), "utf8");
  writeFileSync(badPacket, JSON.stringify({ id: "BAD" }), "utf8");

  const mcpLedger = join(fixture.root, "mcp-ledger.json");
  const cliLedger = join(fixture.root, "cli-ledger.json");

  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    await server.callTool("session", { op: "attach", id: sid });

    async function assertLedgerParity(toolArgs, cliArgv) {
      const mcpRes = await server.callTool("ledger", toolArgs);
      const cliRes = await runLedgerCommand(cliArgv);
      assert.equal(mcpRes.isError, cliRes.exit !== 0);
      assert.equal(mcpRes.content[0].text, cliRes.exit === 0 ? cliRes.stdout : cliRes.stderr);
    }

    await assertLedgerParity({ op: "validate", packet: packet1 }, ["validate", packet1]);
    await assertLedgerParity({ op: "validate", packet: badPacket }, ["validate", badPacket]);
    await assertLedgerParity({ op: "init", ledger: mcpLedger, packets: [packet1] }, ["init", cliLedger, "--session", sid, packet1]);
    await assertLedgerParity({ op: "add", ledger: mcpLedger, packets: [packet2] }, ["add", cliLedger, "--session", sid, packet2]);
    const event = { type: "start", task_id: "T1", alias: "m1", at: "2026-11-18T10:00:00.000Z" };
    await assertLedgerParity({ op: "record", ledger: mcpLedger, event }, ["record", cliLedger, JSON.stringify(event)]);
    await assertLedgerParity({ op: "check", ledger: mcpLedger, now: "2026-11-18T10:06:00.000Z" }, ["check", cliLedger, "--now", "2026-11-18T10:06:00.000Z"]);
    await assertLedgerParity({ op: "status", ledger: mcpLedger, now: "2026-11-18T10:06:00.000Z" }, ["status", cliLedger, "--now", "2026-11-18T10:06:00.000Z"]);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("zero-config MCP session start uses base and acquire returns host-native unmanaged dispatch", async () => {
  const fixture = createFixtureEnv("mcp-zero-config-");
  for (const name of ["default.md", "alt.md", "detect.json"]) rmSync(join(fixture.presetsDir, name));
  writeFileSync(join(fixture.presetsDir, "pools.md"), "# pools\n\nNo managed pools.\n", "utf8");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    assert.equal(started.isError, false, started.content[0].text);
    const payload = JSON.parse(started.content[0].text);
    assert.equal(payload.preset, "base");
    assert.deepEqual(payload.aliases, []);
    assert.deepEqual(payload.pools, []);
    assert.equal(payload.warnings.filter((warning) => warning.includes("budget enforcement, leases and route independence")).length, 1);

    const acquired = await server.callTool("acquire", { role: "UNIT", wait_s: 0 });
    assert.equal(acquired.isError, false, acquired.content[0].text);
    const dispatch = JSON.parse(acquired.content[0].text);
    assert.equal(dispatch.status, "unmanaged");
    assert.equal(dispatch.lease_id, undefined);
    assert.match(dispatch.next, /dispatch host-native without acquire\/release/);
    assert.doesNotMatch(acquired.content[0].text, /has no route/);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("session start without a default uses base and budget/command edge parity holds", async () => {
  const fixture = createFixtureEnv("mcp-base-default-");
  rmSync(join(fixture.presetsDir, "default.md"));
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const baseStart = await server.callTool("session", { op: "start" });
    assert.equal(baseStart.isError, false);
    assert.equal(JSON.parse(baseStart.content[0].text).preset, "base");

    const baseStatus = await server.callTool("status", {});
    assert.equal(baseStatus.isError, false);

    const okStart = await server.callTool("session", { op: "start", words: ["alt"] });
    assert.equal(okStart.isError, false);

    // Unmeasured target without duration produces command ASK with next and isError false
    const durationAsk = await server.callTool("command", { text: "!budget other off" });
    assert.equal(durationAsk.isError, false);
    assert.equal(JSON.parse(durationAsk.content[0].text).next, "relay the ask verbatim and stop until answered");

    // Approve on non-reserve pool produces CLI exit-1 ERROR with isError true
    const approveErr = await server.callTool("budget", { op: "approve", pool: "main" });
    assert.equal(approveErr.isError, true);
    assert.match(approveErr.content[0].text, /^ERROR: /);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("harness adapters expose session transport and dispatch data", () => {
  const adapters = loadAdapters(join(SCRIPTS_DIR, ".."));
  const claudeCode = adapters.find((adapter) => adapter.id === "claude-code");
  const generic = adapters.find((adapter) => adapter.id === "generic");
  assert.deepEqual(claudeCode.identify.clientNames, ["claude-code"]);
  assert.deepEqual(claudeCode.session, { keyEnv: "CLAUDE_CODE_SESSION_ID", toolTimeoutMs: null, waitBudgetMs: 30000 });
  assert.equal(claudeCode.dispatch.paths[0].tool, "Agent");
  assert.equal(generic.session.keyEnv, null);
  assert.equal(generic.session.waitBudgetMs, 30000);
  assert.equal(generic.report.profile, "completion-only");
});

// ---- Revision 22: R32 server review fixes ----

test("R32-1/R32-9: all console methods use stderr and an adapter rejection is survived", async () => {
  const fixture = createFixtureEnv("mcp-console-");
  const copy = copySkill(fixture);
  const adapter = readFileSync(copy.t3AdapterPath, "utf8").replace(
    "export async function readUsage(source) {",
    `export async function readUsage(source) {
      console.info("console-info-marker");
      console.debug("console-debug-marker");
      console.dir({ consoleDir: "marker" });
      console.log("console-log-marker");
      Promise.reject(new Error("adapter-rejection-marker"));`,
  );
  writeFileSync(copy.t3AdapterPath, adapter, "utf8");
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    assert.equal(started.isError, false);
    const ping = await server.request("ping");
    assert.deepEqual(ping.result, {});
    const exit = await server.close();
    assert.equal(exit.code, 0);
    assert.equal(exit.trailingStdout, "");
    for (const marker of ["console-info-marker", "console-debug-marker", "consoleDir", "console-log-marker", "adapter-rejection-marker"]) {
      assert.match(exit.stderr, new RegExp(marker));
    }
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R32-2: CLI positionals reject leading dashes and command text requires !", async () => {
  const fixture = createFixtureEnv("mcp-positionals-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const future = new Date(Date.now() + 60_000).toISOString();
    const badStart = await server.callTool("session", { op: "start", words: ["--now", future] });
    assert.equal(badStart.isError, true);
    assert.match(badStart.content[0].text, /words/);
    assert.equal(existsSync(fixture.stateDir), false);

    await server.callTool("session", { op: "start" });
    const calls = [
      ["acquire", { role: "--now", wait_s: 0 }, /role/],
      ["release", { lease_id: "--bad", outcome: "done" }, /lease_id/],
      ["budget", { op: "trip", pool: "--bad", kind: "quota" }, /pool/],
      ["command", { text: "status" }, /command text must start with !/],
    ];
    for (const [name, args, pattern] of calls) {
      const result = await server.callTool(name, args);
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, pattern);
    }
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R32-3: successful ledger stderr is appended to the tool result", async () => {
  const fixture = createFixtureEnv("mcp-ledger-warning-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const acquired = await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    const leaseId = JSON.parse(acquired.content[0].text).lease_id;
    const ledger = join(fixture.root, "ledger.json");
    await server.callTool("ledger", { op: "init", ledger, packets: [EXAMPLE_PACKET] });
    const at = new Date().toISOString();
    await server.callTool("ledger", {
      op: "record", ledger, event: { type: "start", task_id: "U3", alias: "o1", lease: leaseId, at },
    });
    await server.callTool("release", { lease_id: leaseId, outcome: "done" });
    const extended = await server.callTool("ledger", {
      op: "record",
      ledger,
      event: { type: "extend", task_id: "U3", at, max_active_minutes: 50, reason: "More work" },
    });
    assert.equal(extended.isError, false, extended.content[0].text);
    assert.match(extended.content[0].text, /^Recorded extend\n.+unknown lease/);
    assert.equal(readSession(createContext(), sessionId).id, sessionId);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R32-4/R32-5: failed binds do not spend rebind and rebound warnings survive errors", async () => {
  const fixture = createFixtureEnv("mcp-rebind-retry-");
  const key = "rebind-retry-key";
  const first = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: key } });
  await first.initialize({ clientInfo: { name: "claude-code", version: "1" } });
  const started = await first.callTool("session", { op: "start" });
  const sessionId = JSON.parse(started.content[0].text).session;
  await first.close();

  try {
    for (const failedCall of [
      { op: "attach", id: "missing-session" },
      { op: "start", words: ["--now", "2030-01-01T00:00:00Z"] },
    ]) {
      const server = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: key } });
      await server.initialize({ clientInfo: { name: "claude-code", version: "1" } });
      await server.callTool("session", failedCall);
      const status = await server.callTool("status", { format: "json" });
      assert.equal(status.isError, false);
      const payload = JSON.parse(status.content[0].text);
      assert.equal(payload.session, sessionId);
      assert.ok(payload.warnings.includes(`rebound to session ${sessionId}`));
      await server.close();
    }

    const server = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: key } });
    await server.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const failed = await server.callTool("budget", { op: "approve", pool: "main" });
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, new RegExp(`rebound to session ${sessionId}`));
    await server.close();
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("CB1 B2: a failed start heartbeat leaves no binding or new session", async () => {
  const fixture = createFixtureEnv("mcp-bind-failure-");
  mkdirSync(fixture.stateDir, { recursive: true });
  writeFileSync(join(fixture.stateDir, "heartbeats"), "blocks heartbeat directories", "utf8");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    assert.equal(started.isError, true);
    assert.match(started.content[0].text, /^ERROR: /);
    const sessions = readdirSync(join(fixture.stateDir, "sessions")).filter((name) => name.endsWith(".json"));
    assert.deepEqual(sessions, []);
    const status = await server.callTool("status", {});
    assert.equal(status.isError, true);
    assert.equal(status.content[0].text, GATE_REFUSAL);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("CB1 F2: an acquire error keeps the rebound warning", async () => {
  const fixture = createFixtureEnv("mcp-acquire-rebind-error-");
  const key = "acquire-rebind-error";
  const first = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: key } });
  const restarted = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: key } });
  try {
    await first.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    await first.close();
    const leases = join(fixture.stateDir, "leases", "other");
    mkdirSync(leases, { recursive: true });
    writeFileSync(join(leases, "0.json"), JSON.stringify({ schema: 2, lease_id: "other.0.deadbeef", expires_at: "2999-01-01T00:00:00Z" }), "utf8");

    await restarted.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const failed = await restarted.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    assert.equal(failed.isError, true);
    assert.match(failed.content[0].text, /^ERROR: .*schema 2/);
    assert.match(failed.content[0].text, new RegExp(`warnings\\n  rebound to session ${sessionId}`));
  } finally {
    await first.close();
    await restarted.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("CB1 F3: a warnings block follows ledger check output after rebind", async () => {
  const fixture = createFixtureEnv("mcp-check-warning-");
  const key = "check-warning-key";
  const first = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: key } });
  const restarted = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: key } });
  const ledger = join(fixture.root, "ledger.json");
  try {
    await first.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    await first.callTool("ledger", { op: "init", ledger, packets: [EXAMPLE_PACKET] });
    await first.close();

    await restarted.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const checked = await restarted.callTool("ledger", { op: "check", ledger });
    assert.equal(checked.isError, false);
    assert.equal(checked.content[0].text, `[]\n\nwarnings\n  rebound to session ${sessionId}`);
  } finally {
    await first.close();
    await restarted.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R32-6: tool exceptions become isError results, including rebind read failures", async () => {
  const fixture = createFixtureEnv("mcp-tool-errors-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const attached = await server.callTool("session", { op: "attach", id: "\ud800" });
    assert.equal(attached.isError, true);
    assert.match(attached.content[0].text, /^ERROR: /);
  } finally {
    await server.close();
  }

  mkdirSync(join(fixture.stateDir, "sessions"), { recursive: true });
  writeFileSync(join(fixture.stateDir, "sessions", "newer.json"), JSON.stringify({ schema: 2 }), "utf8");
  const rebound = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: "newer-schema" } });
  try {
    await rebound.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const result = await rebound.callTool("status", {});
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /schema 2/);
  } finally {
    await rebound.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

// ---- Revision 23: blocking acquire, cancellation and shutdown ----

test("R23: a distant retry returns without polling or a final wait record; zero waits once", async () => {
  const fixture = createFixtureEnv("mcp-wait-budget-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "1000" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    const sessionPath = join(fixture.stateDir, "sessions", `${sessionId}.json`);
    const before = readFileSync(sessionPath, "utf8");
    const startedAt = Date.now();
    const waited = await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 30 });
    const elapsed = Date.now() - startedAt;
    const result = JSON.parse(waited.content[0].text);
    assert.equal(result.status, "wait");
    assert.equal(result.waited_s, 0);
    assert.ok(elapsed < 800, `short-circuited wait took ${elapsed}ms`);
    assert.equal(readFileSync(sessionPath, "utf8"), before);
    assert.equal(historyFor(fixture, sessionId).filter(({ event }) => event === "wait").length, 0);

    const instant = await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    assert.equal(JSON.parse(instant.content[0].text).waited_s, 0);
    assert.equal(historyFor(fixture, sessionId).filter(({ event }) => event === "wait").length, 1);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R23: toolTimeoutMs budget still short-circuits a distant retry", async () => {
  const fixture = createFixtureEnv("mcp-tool-timeout-");
  const copy = copySkill(fixture);
  const harness = readFileSync(copy.genericAdapterPath, "utf8").replace('"toolTimeoutMs": null', '"toolTimeoutMs": 6000');
  writeFileSync(copy.genericAdapterPath, harness, "utf8");
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath, env: { ORCHESTRATE_WAIT_MS: "2000" } });
  try {
    await server.initialize();
    await server.callTool("session", { op: "start" });
    await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    const startedAt = Date.now();
    const waited = await server.callTool("acquire", { role: "UNIT", alias: "o1" });
    const elapsed = Date.now() - startedAt;
    const result = JSON.parse(waited.content[0].text);
    assert.equal(result.status, "wait");
    assert.equal(result.waited_s, 0);
    assert.ok(elapsed < 1000, `short-circuited tool timeout wait took ${elapsed}ms`);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R23: a cross-process CLI release unblocks a waiting acquire with one acquire record", async () => {
  const fixture = createFixtureEnv("mcp-cross-process-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "1000" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const holderStart = runBudgetCli(fixture, ["session", "start"]);
    assert.equal(holderStart.status, 0, holderStart.stderr);
    const holderSession = JSON.parse(holderStart.stdout).session;
    const held = runBudgetCli(fixture, ["acquire", "UNIT", "--session", holderSession, "--alias", "o1"]);
    assert.equal(held.status, 0, held.stderr);
    const leaseId = JSON.parse(held.stdout).lease_id;
    expireHeldLeaseWithin(fixture, 600);

    server.sendMessage({ jsonrpc: "2.0", id: 101, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 0.8 } } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const released = runBudgetCli(fixture, ["release", leaseId, "--outcome", "done"]);
    assert.equal(released.status, 0, released.stderr);
    const response = await server.waitFor((message) => message.id === 101);
    const result = JSON.parse(response.result.content[0].text);
    assert.equal(result.status, "ok");
    assert.ok(result.waited_s > 0);
    const records = historyFor(fixture, sessionId);
    assert.equal(records.filter(({ event }) => event === "acquire").length, 1);
    assert.equal(records.filter(({ event }) => event === "wait").length, 0);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R23: release completes promptly while an acquire sleeps outside the queue", async () => {
  const fixture = createFixtureEnv("mcp-queue-sleep-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "1000" } });
  try {
    await server.initialize();
    await server.callTool("session", { op: "start" });
    const held = await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    const leaseId = JSON.parse(held.content[0].text).lease_id;
    expireHeldLeaseWithin(fixture, 400);
    server.sendMessage({ jsonrpc: "2.0", id: 110, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 0.5 } } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const startedAt = Date.now();
    server.sendMessage({ jsonrpc: "2.0", id: 111, method: "tools/call", params: { name: "release", arguments: { lease_id: leaseId, outcome: "done" } } });
    const release = await server.waitFor((message) => message.id === 111);
    assert.equal(release.result.isError, false);
    assert.ok(Date.now() - startedAt < 1500, "release was stuck behind the acquire sleep");
    const acquired = await server.waitFor((message) => message.id === 110);
    assert.equal(JSON.parse(acquired.result.content[0].text).status, "ok");
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R23: cancel during sleep sends no response and writes no acquire or lease", async () => {
  const fixture = createFixtureEnv("mcp-cancel-sleep-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "1000" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const holderStart = runBudgetCli(fixture, ["session", "start"]);
    const holderSession = JSON.parse(holderStart.stdout).session;
    const held = runBudgetCli(fixture, ["acquire", "UNIT", "--session", holderSession, "--alias", "o1"]);
    assert.equal(held.status, 0, held.stderr);
    expireHeldLeaseWithin(fixture, 800);

    server.sendMessage({ jsonrpc: "2.0", id: 120, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 1 } } });
    await new Promise((resolve) => setTimeout(resolve, 80));
    server.sendMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 120 } });
    const ping = await server.request("ping");
    assert.deepEqual(ping.result, {});
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(server.messages.some((message) => message.id === 120), false);
    assert.equal(historyFor(fixture, sessionId).length, 0);
    assert.equal(leaseFiles(fixture).length, 1);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R23: cancel racing an ok attempt releases the won lease as cancelled", async () => {
  const fixture = createFixtureEnv("mcp-cancel-ok-");
  const copy = copySkill(fixture);
  const adapter = readFileSync(copy.t3AdapterPath, "utf8").replace(
    "export async function readUsage(source) {",
    "export async function readUsage(source) {\n  await new Promise((resolve) => setTimeout(resolve, 500));",
  );
  writeFileSync(copy.t3AdapterPath, adapter, "utf8");
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    server.sendMessage({ jsonrpc: "2.0", id: 130, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 0 } } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    server.sendMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 130 } });
    const exit = await server.close();
    assert.equal(exit.code, 0);
    assert.equal(server.messages.some((message) => message.id === 130), false);
    assert.equal(leaseFiles(fixture).length, 0);
    const records = historyFor(fixture, sessionId);
    assert.equal(records.filter(({ event }) => event === "acquire").length, 1);
    assert.equal(records.filter(({ event, outcome }) => event === "release" && outcome === "cancelled").length, 1);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R23: stdin end aborts a waiting acquire and exits 0 without a response", async () => {
  const fixture = createFixtureEnv("mcp-stdin-wait-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "1000" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const holderStart = runBudgetCli(fixture, ["session", "start"]);
    const holderSession = JSON.parse(holderStart.stdout).session;
    await runBudgetCli(fixture, ["acquire", "UNIT", "--session", holderSession, "--alias", "o1"]);
    expireHeldLeaseWithin(fixture, 800);
    server.sendMessage({ jsonrpc: "2.0", id: 140, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 1 } } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const exit = await server.close();
    assert.equal(exit.code, 0);
    assert.equal(exit.trailingStdout, "");
    assert.equal(server.messages.some((message) => message.id === 140), false);
    assert.equal(historyFor(fixture, sessionId).length, 0);
    assert.equal(leaseFiles(fixture).length, 1);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R23: queued cancellation drops the call and the wait loop has no blocking sleep", async () => {
  const fixture = createFixtureEnv("mcp-cancel-queued-");
  const copy = copySkill(fixture);
  const adapter = readFileSync(copy.t3AdapterPath, "utf8").replace(
    "export async function readUsage(source) {",
    "export async function readUsage(source) {\n  await new Promise((resolve) => setTimeout(resolve, 500));",
  );
  writeFileSync(copy.t3AdapterPath, adapter, "utf8");
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    server.sendMessage({ jsonrpc: "2.0", id: 150, method: "tools/call", params: { name: "command", arguments: { text: "!status" } } });
    server.sendMessage({ jsonrpc: "2.0", id: 151, method: "tools/call", params: { name: "session", arguments: { op: "set", mode: "cheap" } } });
    server.sendMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 151 } });
    const first = await server.waitFor((message) => message.id === 150);
    assert.equal(first.result.isError, false);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(server.messages.some((message) => message.id === 151), false);
    setProcessEnv(fixture);
    assert.equal(readSession(createContext(), sessionId).mode, "balanced");
    assert.doesNotMatch(readFileSync(join(SCRIPTS_DIR, "mcp", "tools.mjs"), "utf8"), /pauseMs|Atomics\.wait/);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

// ---- Revision 24: queued binding and final-attempt recording ----

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function currentHeartbeat(fixture, sessionId) {
  return readHeartbeat(createContext({ stateDir: fixture.stateDir }), sessionId);
}

function instanceHeartbeat(fixture, sessionId, instance) {
  const path = heartbeatPath(createContext({ stateDir: fixture.stateDir }), sessionId, instance);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

test("R33-1: acquire rebinds, gates and captures its session in FIFO arrival order", async () => {
  const fixture = createFixtureEnv("mcp-r33-arrival-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    server.sendMessage({ jsonrpc: "2.0", id: 200, method: "tools/call", params: { name: "session", arguments: { op: "start" } } });
    server.sendMessage({ jsonrpc: "2.0", id: 201, method: "tools/call", params: { name: "acquire", arguments: { role: "RUNNER", wait_s: 0 } } });
    const started = await server.waitFor((message) => message.id === 200);
    const acquired = await server.waitFor((message) => message.id === 201);
    const sessionId = JSON.parse(started.result.content[0].text).session;
    assert.equal(acquired.result.isError, false, acquired.result.content[0].text);
    assert.equal(JSON.parse(acquired.result.content[0].text).status, "ok");
    assert.equal(historyFor(fixture, sessionId).filter(({ event }) => event === "acquire").length, 1);

    const otherStart = runBudgetCli(fixture, ["session", "start"]);
    const otherId = JSON.parse(otherStart.stdout).session;
    server.sendMessage({ jsonrpc: "2.0", id: 202, method: "tools/call", params: { name: "session", arguments: { op: "attach", id: otherId } } });
    server.sendMessage({ jsonrpc: "2.0", id: 203, method: "tools/call", params: { name: "acquire", arguments: { role: "RUNNER", wait_s: 0 } } });
    await server.waitFor((message) => message.id === 202);
    const attachedAcquire = await server.waitFor((message) => message.id === 203);
    assert.equal(JSON.parse(attachedAcquire.result.content[0].text).status, "ok");
    assert.equal(historyFor(fixture, otherId).filter(({ event }) => event === "acquire").length, 1);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R33-2/R33-3: an attempt that spends the budget returns its single recorded wait", async () => {
  const fixture = createFixtureEnv("mcp-r33-record-");
  const copy = copySkill(fixture);
  const adapter = readFileSync(copy.t3AdapterPath, "utf8").replace(
    "export async function readUsage(source) {",
    "export async function readUsage(source) {\n  await new Promise((resolve) => setTimeout(resolve, 80));",
  );
  writeFileSync(copy.t3AdapterPath, adapter, "utf8");
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath, env: { ORCHESTRATE_WAIT_MS: "20" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const holderStart = runBudgetCli(fixture, ["session", "start"]);
    const holderId = JSON.parse(holderStart.stdout).session;
    runBudgetCli(fixture, ["acquire", "UNIT", "--session", holderId, "--alias", "o1"]);
    const result = JSON.parse((await server.callTool("acquire", { role: "UNIT", alias: "o1" })).content[0].text);
    assert.equal(result.status, "wait");
    const waits = historyFor(fixture, sessionId).filter(({ event }) => event === "wait");
    assert.equal(waits.length, 1);
    assert.equal(waits[0].waited_s, result.waited_s);
    assert.match(
      readFileSync(join(SCRIPTS_DIR, "..", "references", "maintain.md"), "utf8"),
      /Acquire wait: .*waited_s.*CLI waits record 0/,
    );
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R33-4: a failed cancelled-attempt release logs the lease id and error", async () => {
  const fixture = createFixtureEnv("mcp-r33-release-log-");
  const copy = copySkill(fixture);
  const commandsPath = join(copy.skillDir, "scripts", "core", "commands.mjs");
  const commands = readFileSync(commandsPath, "utf8").replace(
    "  return { result: outcome.result, notDispatchable: !outcome.dispatched };",
    "  await new Promise((resolve) => setTimeout(resolve, 150));\n  return { result: outcome.result, notDispatchable: !outcome.dispatched };",
  );
  writeFileSync(commandsPath, commands, "utf8");
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath });
  try {
    await server.initialize();
    await server.callTool("session", { op: "start" });
    server.sendMessage({ jsonrpc: "2.0", id: 210, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 0 } } });
    let leaseName;
    for (let attempt = 0; attempt < 200 && !leaseName; attempt++) {
      [leaseName] = leaseFiles(fixture);
      if (!leaseName) await sleep(25);
    }
    assert.ok(leaseName, "lease was not claimed");
    const leasePath = join(fixture.stateDir, "leases", "other", leaseName);
    const leaseId = JSON.parse(readFileSync(leasePath, "utf8")).lease_id;
    unlinkSync(leasePath);
    server.sendMessage({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 210 } });
    await server.request("ping");
    for (let attempt = 0; attempt < 200; attempt++) {
      const stderr = server.getStderr();
      if (stderr.includes("failed to release cancelled lease") && stderr.includes(leaseId.slice(-8)) && /released.:false/.test(stderr)) break;
      await sleep(25);
    }
    assert.equal(server.messages.some((message) => message.id === 210), false);
    assert.match(server.getStderr(), new RegExp(`failed to release cancelled lease .*${leaseId.slice(-8)}`));
    assert.match(server.getStderr(), /released.:false/);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

// ---- Revision 25: heartbeats, takeover, liveness and version checks ----

test("R25: heartbeats advance, session end deletes one, and stdin end writes ended true", async () => {
  const fixture = createFixtureEnv("mcp-heartbeats-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "40" } });
  const restarted = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "40" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const first = currentHeartbeat(fixture, sessionId);
    const heartbeatDeadlineMs = 2000;
    const heartbeatPollMs = 25;
    const heartbeatDeadline = Date.now() + heartbeatDeadlineMs;
    let next = currentHeartbeat(fixture, sessionId);
    while (Date.parse(next.at) <= Date.parse(first.at) && Date.now() < heartbeatDeadline) {
      await sleep(heartbeatPollMs);
      next = currentHeartbeat(fixture, sessionId);
    }
    assert.equal(first.ended, false);
    assert.ok(Date.parse(next.at) > Date.parse(first.at));
    assert.equal(next.started_at, first.started_at);
    await server.callTool("session", { op: "end" });
    assert.equal(currentHeartbeat(fixture, sessionId), null);

    await restarted.initialize();
    const secondStart = await restarted.callTool("session", { op: "start" });
    const secondId = JSON.parse(secondStart.content[0].text).session;
    const secondInstance = currentHeartbeat(fixture, secondId).instance;
    const exit = await restarted.close();
    assert.equal(exit.code, 0);
    assert.equal(instanceHeartbeat(fixture, secondId, secondInstance).ended, true);
  } finally {
    await server.close();
    await restarted.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R25: SIGKILL leaves an orphaned session and lease without freeing the lease", async () => {
  const fixture = createFixtureEnv("mcp-orphan-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "50" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    const leasePath = join(fixture.stateDir, "leases", "other", leaseFiles(fixture)[0]);
    const before = readFileSync(leasePath, "utf8");
    server.child.kill("SIGKILL");
    await server.close();
    await sleep(300);
    const status = runBudgetCli(fixture, ["status"], { ORCHESTRATE_HEARTBEAT_MS: "50" });
    const report = JSON.parse(status.stdout);
    const sessionStatus = report.sessions.find(({ id }) => id === sessionId);
    assert.equal(sessionStatus.liveness, "orphaned");
    assert.equal(sessionStatus.server.pid, server.child.pid);
    assert.equal(sessionStatus.server.harness, "generic");
    assert.equal(sessionStatus.server.at, currentHeartbeat(fixture, sessionId).at);
    assert.equal(report.pools.find(({ pool }) => pool === "other").leases[0].orphaned, true);
    assert.equal(readFileSync(leasePath, "utf8"), before);
    const text = runBudgetCli(fixture, ["status", "--text"], { ORCHESTRATE_HEARTBEAT_MS: "50" });
    assert.match(text.stdout, /\(orphaned\)/);
    assert.match(text.stdout, /orphaned \([0-9a-f]{16}\)/);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R25: attach takes over, the old server refuses gated calls, and it can attach back", async () => {
  const fixture = createFixtureEnv("mcp-takeover-");
  const first = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "40" } });
  const second = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "40" } });
  try {
    await first.initialize();
    await second.initialize();
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const firstInstance = currentHeartbeat(fixture, sessionId).instance;
    const attached = await second.callTool("session", { op: "attach", id: sessionId });
    const secondInstance = currentHeartbeat(fixture, sessionId).instance;
    assert.notEqual(secondInstance, firstInstance);
    const attachResult = JSON.parse(attached.content[0].text);
    assert.equal(attachResult.harness.id, "generic");
    assert.ok(attachResult.warnings.includes(`took over session ${sessionId} from server ${firstInstance}`));
    const refused = await first.callTool("status", { format: "json" });
    assert.equal(refused.isError, true);
    assert.equal(refused.content[0].text, `session ${sessionId} was taken over by another server; call session with op attach and id ${sessionId} to take it back`);
    await sleep(100);
    assert.equal(currentHeartbeat(fixture, sessionId).instance, secondInstance);
    const attachedBack = await first.callTool("session", { op: "attach", id: sessionId });
    assert.ok(JSON.parse(attachedBack.content[0].text).warnings.includes(`took over session ${sessionId} from server ${secondInstance}`));
    assert.equal(currentHeartbeat(fixture, sessionId).instance, firstInstance);
    assert.equal((await second.callTool("release", { lease_id: "other.0.deadbeef", outcome: "done" })).isError, true);
  } finally {
    await first.close();
    await second.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R25: interrupt-style restart rebinds a live heartbeat with a new instance", async () => {
  const fixture = createFixtureEnv("mcp-rebind-live-");
  const harnessKey = "claude-session-restart";
  const first = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: harnessKey, ORCHESTRATE_HEARTBEAT_MS: "40" } });
  const second = spawnMcp(fixture, { env: { CLAUDE_CODE_SESSION_ID: harnessKey, ORCHESTRATE_HEARTBEAT_MS: "40" } });
  try {
    await first.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const firstInstance = currentHeartbeat(fixture, sessionId).instance;
    await first.close();
    assert.equal(instanceHeartbeat(fixture, sessionId, firstInstance).ended, true);
    await second.initialize({ clientInfo: { name: "claude-code", version: "1" } });
    const status = await second.callTool("status", { format: "json" });
    const report = JSON.parse(status.content[0].text);
    assert.equal(report.sessions.find(({ id }) => id === sessionId).liveness, "live");
    assert.notEqual(currentHeartbeat(fixture, sessionId).instance, firstInstance);
    assert.ok(report.warnings.includes(`rebound to session ${sessionId}`));
  } finally {
    await first.close();
    await second.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R25: covered edits refuse new work, warn on existing tools, and test edits are ignored", async () => {
  const fixture = createFixtureEnv("mcp-version-");
  const copy = copySkill(fixture);
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath });
  try {
    const initialized = await server.initialize();
    assert.match(initialized.result.serverInfo.version, /^[0-9a-f]{12}$/);
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const testPath = join(copy.skillDir, "scripts", "mcp.test.mjs");
    writeFileSync(testPath, `${readFileSync(testPath, "utf8")}\n// excluded version edit\n`, "utf8");
    const acquired = await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
    const leaseId = JSON.parse(acquired.content[0].text).lease_id;
    assert.equal(acquired.isError, false);

    const coveredPath = join(copy.skillDir, "scripts", "core", "commands.mjs");
    writeFileSync(coveredPath, `${readFileSync(coveredPath, "utf8")}\n// covered version edit\n`, "utf8");
    const expected = `orchestrate skill changed on disk since this server started: run /mcp to reconnect the orchestrate server, then call session with op attach and id ${sessionId}`;
    assert.equal((await server.callTool("acquire", { role: "UNIT", alias: "m1", wait_s: 0 })).content[0].text, expected);
    assert.equal((await server.callTool("session", { op: "start" })).content[0].text, expected);
    assert.equal((await server.callTool("session", { op: "attach", id: sessionId })).content[0].text, expected);
    const status = JSON.parse((await server.callTool("status", { format: "json" })).content[0].text);
    assert.ok(status.warnings.includes("skill changed on disk; reconnect soon"));
    const released = JSON.parse((await server.callTool("release", { lease_id: leaseId, outcome: "done" })).content[0].text);
    assert.equal(released.released, true);
    assert.ok(released.warnings.includes("skill changed on disk; reconnect soon"));
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("CB1 C2: unbound start and attach version refusals name their next call", async () => {
  const fixture = createFixtureEnv("mcp-version-refusal-");
  const copy = copySkill(fixture);
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath });
  try {
    await server.initialize();
    const coveredPath = join(copy.skillDir, "scripts", "core", "commands.mjs");
    writeFileSync(coveredPath, `${readFileSync(coveredPath, "utf8")}\n// covered version edit\n`, "utf8");
    const prefix = "orchestrate skill changed on disk since this server started: run /mcp to reconnect the orchestrate server";
    const started = await server.callTool("session", { op: "start" });
    assert.equal(started.content[0].text, `${prefix}, then call session with op start again`);
    const attached = await server.callTool("session", { op: "attach", id: "real123" });
    assert.equal(attached.content[0].text, `${prefix}, then call session with op attach and id real123`);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

// ---- Revision 27: takeover ordering, missing sessions and ordered gates ----

test("R34-1: start and attach end the previously bound session's heartbeat", async () => {
  const fixture = createFixtureEnv("mcp-r34-rebind-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "60000" } });
  try {
    await server.initialize();
    const firstStart = await server.callTool("session", { op: "start" });
    const firstId = JSON.parse(firstStart.content[0].text).session;
    const firstInstance = currentHeartbeat(fixture, firstId).instance;
    const secondStart = await server.callTool("session", { op: "start" });
    const secondId = JSON.parse(secondStart.content[0].text).session;
    const secondInstance = currentHeartbeat(fixture, secondId).instance;
    assert.equal(instanceHeartbeat(fixture, firstId, firstInstance).ended, true);
    const report = JSON.parse((await server.callTool("status", { scope: "all", format: "json" })).content[0].text);
    assert.equal(report.sessions.find(({ id }) => id === firstId).liveness, "unmanaged");
    assert.equal(report.sessions.find(({ id }) => id === secondId).liveness, "live");

    const thirdStart = runBudgetCli(fixture, ["session", "start"]);
    const thirdId = JSON.parse(thirdStart.stdout).session;
    await server.callTool("session", { op: "attach", id: thirdId });
    assert.equal(instanceHeartbeat(fixture, secondId, secondInstance).ended, true);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R34-2: the new owner serves all 150 takeovers while the old owner beats every millisecond", async () => {
  const fixture = createFixtureEnv("mcp-r34-takeover-race-");
  const env = { ORCHESTRATE_HEARTBEAT_MS: "1" };
  const first = spawnMcp(fixture, { env });
  const second = spawnMcp(fixture, { env });
  try {
    await first.initialize();
    await second.initialize();
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    let served = 0;
    let refused = 0;
    let wrongOwner = 0;
    for (let trial = 0; trial < 150; trial++) {
      const winner = trial % 2 === 0 ? second : first;
      const loser = winner === second ? first : second;
      const attached = await winner.callTool("session", { op: "attach", id: sessionId });
      assert.equal(attached.isError, false, attached.content[0].text);
      await sleep(8);
      const response = await winner.callTool("command", { text: "!status" });
      if (!response.isError) served++;
      const refusal = await loser.callTool("status", { format: "json" });
      if (refusal.isError && refusal.content[0].text === `session ${sessionId} was taken over by another server; call session with op attach and id ${sessionId} to take it back`) refused++;
      if (currentHeartbeat(fixture, sessionId).pid !== winner.child.pid) wrongOwner++;
    }
    assert.deepEqual({ served, refused, wrongOwner }, { served: 150, refused: 150, wrongOwner: 0 });
  } finally {
    await first.close();
    await second.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R28: five attach switches always leave the latest binder as owner", async () => {
  const fixture = createFixtureEnv("mcp-r28-attach-switches-");
  const env = { ORCHESTRATE_HEARTBEAT_MS: "1000" };
  const first = spawnMcp(fixture, { env });
  const second = spawnMcp(fixture, { env });
  try {
    await first.initialize();
    await second.initialize();
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    for (let switchIndex = 0; switchIndex < 5; switchIndex++) {
      const winner = switchIndex % 2 === 0 ? second : first;
      const loser = winner === second ? first : second;
      await winner.callTool("session", { op: "attach", id: sessionId });
      assert.equal(currentHeartbeat(fixture, sessionId).pid, winner.child.pid);
      const refused = await loser.callTool("status", { format: "json" });
      assert.equal(refused.isError, true);
      assert.equal(refused.content[0].text, `session ${sessionId} was taken over by another server; call session with op attach and id ${sessionId} to take it back`);
    }
  } finally {
    await first.close();
    await second.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R34-3: a waiting acquire rechecks ownership before claiming", async () => {
  const fixture = createFixtureEnv("mcp-r34-wait-takeover-");
  const env = { ORCHESTRATE_HEARTBEAT_MS: "1000", ORCHESTRATE_WAIT_MS: "1000" };
  const first = spawnMcp(fixture, { env });
  const second = spawnMcp(fixture, { env });
  try {
    await first.initialize();
    await second.initialize();
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const holderStart = runBudgetCli(fixture, ["session", "start"]);
    const holderId = JSON.parse(holderStart.stdout).session;
    const held = runBudgetCli(fixture, ["acquire", "UNIT", "--session", holderId, "--alias", "o1"]);
    const leaseId = JSON.parse(held.stdout).lease_id;
    expireHeldLeaseWithin(fixture, 800);
    first.sendMessage({ jsonrpc: "2.0", id: 300, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 1 } } });
    await sleep(80);
    await second.callTool("session", { op: "attach", id: sessionId });
    runBudgetCli(fixture, ["release", leaseId, "--outcome", "done"]);
    const response = await first.waitFor((message) => message.id === 300);
    assert.equal(response.result.isError, true);
    assert.equal(response.result.content[0].text, `session ${sessionId} was taken over by another server; call session with op attach and id ${sessionId} to take it back`);
    assert.equal(leaseFiles(fixture).length, 0);
    assert.equal(historyFor(fixture, sessionId).filter(({ event }) => event === "acquire").length, 0);
  } finally {
    await first.close();
    await second.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R35-8: a waiting acquire refuses when the bound session changes", async () => {
  const fixture = createFixtureEnv("mcp-r35-wait-session-change-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "1000", ORCHESTRATE_WAIT_MS: "1000" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const holderStart = runBudgetCli(fixture, ["session", "start"]);
    const holderId = JSON.parse(holderStart.stdout).session;
    const held = runBudgetCli(fixture, ["acquire", "UNIT", "--session", holderId, "--alias", "o1"]);
    const leaseId = JSON.parse(held.stdout).lease_id;
    expireHeldLeaseWithin(fixture, 800);
    server.sendMessage({ jsonrpc: "2.0", id: 305, method: "tools/call", params: { name: "acquire", arguments: { role: "UNIT", alias: "o1", wait_s: 1 } } });
    await sleep(80);
    await server.callTool("session", { op: "start" });
    runBudgetCli(fixture, ["release", leaseId, "--outcome", "done"]);
    const response = await server.waitFor((message) => message.id === 305);
    assert.equal(response.result.isError, true);
    assert.equal(response.result.content[0].text, "bound session changed during the wait; call acquire again");
    assert.equal(leaseFiles(fixture).length, 0);
    assert.equal(historyFor(fixture, sessionId).filter(({ event }) => event === "acquire").length, 0);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R34-4: a deleted session unbinds on a beat and never gets another heartbeat", async () => {
  const fixture = createFixtureEnv("mcp-r34-deleted-session-");
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_HEARTBEAT_MS: "40" } });
  try {
    await server.initialize();
    const started = await server.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    const instance = currentHeartbeat(fixture, sessionId).instance;
    const path = heartbeatPath(createContext({ stateDir: fixture.stateDir }), sessionId, instance);
    unlinkSync(join(fixture.stateDir, "sessions", `${sessionId}.json`));
    const before = readFileSync(path, "utf8");
    await sleep(120);
    const gated = await server.callTool("status", { format: "json" });
    assert.equal(gated.isError, true);
    assert.equal(gated.content[0].text, GATE_REFUSAL);
    const exit = await server.close();
    assert.equal(exit.code, 0);
    assert.equal(readFileSync(path, "utf8"), before);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R34-7: stdin end on the takeover loser leaves the winner's heartbeat unchanged", async () => {
  const fixture = createFixtureEnv("mcp-r34-loser-shutdown-");
  const env = { ORCHESTRATE_HEARTBEAT_MS: "1000" };
  const first = spawnMcp(fixture, { env });
  const second = spawnMcp(fixture, { env });
  try {
    await first.initialize();
    await second.initialize();
    const started = await first.callTool("session", { op: "start" });
    const sessionId = JSON.parse(started.content[0].text).session;
    await second.callTool("session", { op: "attach", id: sessionId });
    await first.callTool("status", { format: "json" });
    const instance = currentHeartbeat(fixture, sessionId).instance;
    const path = heartbeatPath(createContext({ stateDir: fixture.stateDir }), sessionId, instance);
    const before = readFileSync(path, "utf8");
    const exit = await first.close();
    assert.equal(exit.code, 0);
    assert.equal(readFileSync(path, "utf8"), before);
  } finally {
    await first.close();
    await second.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R34-5: newer heartbeat schemas warn as unmanaged and survive cleanup", async () => {
  const fixture = createFixtureEnv("mcp-r34-newer-heartbeat-");
  try {
    const started = runBudgetCli(fixture, ["session", "start"]);
    const sessionId = JSON.parse(started.stdout).session;
    const path = heartbeatPath(createContext({ stateDir: fixture.stateDir }), sessionId, "newer-schema-owner");
    mkdirSync(dirname(path), { recursive: true });
    const at = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString();
    writeFileSync(path, JSON.stringify({
      schema: 2,
      session: sessionId,
      instance: "newer-schema-owner",
      pid: 123,
      harness: "generic",
      started_at: at,
      at,
      ended: false,
    }), "utf8");
    const before = readFileSync(path, "utf8");
    const status = runBudgetCli(fixture, ["status"]);
    assert.equal(status.status, 0, status.stderr);
    const report = JSON.parse(status.stdout);
    assert.equal(report.sessions.find(({ id }) => id === sessionId).liveness, "unmanaged");
    assert.ok(report.warnings.some((warning) => warning.includes(path) && warning.includes("schema 2")));
    const nextStart = runBudgetCli(fixture, ["session", "start"]);
    assert.equal(nextStart.status, 0, nextStart.stderr);
    assert.equal(readFileSync(path, "utf8"), before);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R34-6: status waits for an earlier start before deciding its binding", async () => {
  const fixture = createFixtureEnv("mcp-r34-status-order-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    server.sendMessage({ jsonrpc: "2.0", id: 310, method: "tools/call", params: { name: "session", arguments: { op: "start" } } });
    server.sendMessage({ jsonrpc: "2.0", id: 311, method: "tools/call", params: { name: "status", arguments: { format: "json" } } });
    const started = await server.waitFor((message) => message.id === 310);
    const status = await server.waitFor((message) => message.id === 311);
    const sessionId = JSON.parse(started.result.content[0].text).session;
    assert.equal(status.result.isError, false, status.result.content[0].text);
    assert.equal(JSON.parse(status.result.content[0].text).session, sessionId);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});


// ---- Revision 33: settings ----

function addPresetSettings(fixture, file, rows) {
  const path = join(fixture.presetsDir, file);
  const body = Object.entries(rows).map(([key, value]) => `| ${key} | ${value} | |`).join("\n");
  writeFileSync(path, `${readFileSync(path, "utf8")}\nSETTINGS\n| Setting | Value | Notes |\n| :--- | :--- | :--- |\n${body}\n`, "utf8");
}

async function waitedSeconds(server, args = {}) {
  await server.callTool("acquire", { role: "UNIT", alias: "o1", wait_s: 0 });
  const waited = await server.callTool("acquire", { role: "UNIT", alias: "o1", ...args });
  const result = JSON.parse(waited.content[0].text);
  assert.equal(result.status, "wait");
  return result.waited_s;
}

test("R33/R41: session start, set and attach return the preset's settings", async () => {
  const fixture = createFixtureEnv("mcp-settings-session-");
  addPresetSettings(fixture, "alt.md", { ttl_core_min: 11, trivial_ledger: "skip" });
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const started = JSON.parse((await server.callTool("session", { op: "start" })).content[0].text);
    assert.equal(started.settings.ttl_core_min, 90);
    assert.equal(started.settings.trivial_ledger, "keep");
    const changed = JSON.parse((await server.callTool("session", { op: "set", preset: "alt" })).content[0].text);
    assert.equal(changed.settings.ttl_core_min, 11);
    assert.equal(changed.settings.trivial_ledger, "skip");
    const attached = JSON.parse((await server.callTool("session", { op: "attach", id: started.session })).content[0].text);
    assert.equal(attached.settings.ttl_core_min, 11);
    assert.equal(attached.settings.trivial_ledger, "skip");
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("resume: MCP attach ASKs on changed preset bytes and keep-original returns stored settings", async () => {
  const fixture = createFixtureEnv("mcp-resume-keep-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const started = JSON.parse((await server.callTool("session", { op: "start" })).content[0].text);
    const path = join(fixture.presetsDir, "default.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("model-a", "model-new"), "utf8");
    addPresetSettings(fixture, "default.md", { ttl_core_min: 11 });

    const asked = JSON.parse((await server.callTool("session", { op: "attach", id: started.session })).content[0].text);
    assert.match(asked.ask, /preset or registry changed/);
    assert.deepEqual(asked.candidates, ["keep-original", "start-new"]);
    assert.deepEqual(Object.keys(asked.harness), ["id", "profile", "note"]);
    const answered = await server.callTool("command", { text: "!resume keep-original" });
    assert.equal(answered.isError, false, answered.content[0].text);
    const attached = JSON.parse((await server.callTool("session", { op: "attach", id: started.session })).content[0].text);
    assert.equal(attached.attached, true);
    assert.equal(attached.settings.ttl_core_min, 90);
    const acquired = JSON.parse((await server.callTool("acquire", { role: "UNIT", alias: "m1", wait_s: 0 })).content[0].text);
    assert.equal(acquired.model, "model-a");
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("resume: MCP attach ASKs when only registry bytes change", async () => {
  const fixture = createFixtureEnv("mcp-resume-registry-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const started = JSON.parse((await server.callTool("session", { op: "start" })).content[0].text);
    const path = join(fixture.presetsDir, "pools.md");
    writeFileSync(path, `${readFileSync(path, "utf8")}\nRegistry comment changed.\n`, "utf8");
    const asked = JSON.parse((await server.callTool("session", { op: "attach", id: started.session })).content[0].text);
    assert.match(asked.ask, /preset or registry changed/);
    assert.deepEqual(asked.candidates, ["keep-original", "start-new"]);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("resume: MCP attach rejects a session without a resolved snapshot without changing it", async () => {
  const fixture = createFixtureEnv("mcp-resume-unsupported-");
  const started = runBudgetCli(fixture, ["session", "start"]);
  assert.equal(started.status, 0, started.stderr);
  const sessionId = JSON.parse(started.stdout).session;
  const path = join(fixture.stateDir, "sessions", `${sessionId}.json`);
  const corrupted = JSON.parse(readFileSync(path, "utf8"));
  delete corrupted.snapshot;
  delete corrupted.preset_hash;
  const before = JSON.stringify(corrupted);
  writeFileSync(path, before, "utf8");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    const attached = await server.callTool("session", { op: "attach", id: sessionId });
    assert.equal(attached.isError, true);
    assert.equal(attached.content[0].text, `ERROR: Session ${sessionId} file has no resolved snapshot and is unsupported; start a new session.`);
    assert.equal(readFileSync(path, "utf8"), before);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R42-1: attach warns for an invalid preset and ASKs for a deleted preset", async () => {
  for (const kind of ["invalid", "deleted"]) {
    const fixture = createFixtureEnv(`mcp-attach-${kind}-preset-`);
    const started = runBudgetCli(fixture, ["session", "start"]);
    assert.equal(started.status, 0, started.stderr);
    const sessionId = JSON.parse(started.stdout).session;
    if (kind === "invalid") addPresetSettings(fixture, "default.md", { cheap_share: "two" });
    else unlinkSync(join(fixture.presetsDir, "default.md"));
    const server = spawnMcp(fixture);
    try {
      await server.initialize();
      const attached = await server.callTool("session", { op: "attach", id: sessionId });
      assert.equal(attached.isError, false, `${kind}: ${attached.content[0].text}`);
      const result = JSON.parse(attached.content[0].text);
      assert.equal(result.session, sessionId);
      assert.equal(result.harness.id, "generic");
      assert.equal(Object.hasOwn(result, "settings"), false);
      if (kind === "deleted") {
        assert.match(result.ask, /preset or registry changed/);
        assert.deepEqual(result.candidates, ["keep-original", "start-new"]);
        assert.equal((await server.callTool("command", { text: "!resume keep-original" })).isError, false);
      } else {
        const warning = result.warnings.find((text) => text.includes("default"));
        assert.ok(warning, `${kind}: missing preset warning`);
        assert.match(warning, /invalid[\s\S]*cheap_share/);
      }

      const changed = await server.callTool("session", { op: "set", preset: "alt" });
      assert.equal(changed.isError, false, `${kind}: ${changed.content[0].text}`);
      const changedResult = JSON.parse(changed.content[0].text);
      assert.equal(changedResult.preset, "alt");
      assert.equal(changedResult.settings.ttl_core_min, 90);
    } finally {
      await server.close();
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test("R41-2: MCP status skips another session's invalid preset in both scopes", async () => {
  const fixture = createFixtureEnv("mcp-settings-invalid-other-");
  const server = spawnMcp(fixture);
  try {
    await server.initialize();
    await server.callTool("session", { op: "start" });
    const otherStart = runBudgetCli(fixture, ["session", "start", "alt"]);
    assert.equal(otherStart.status, 0, otherStart.stderr);
    const other = JSON.parse(otherStart.stdout).session;
    addPresetSettings(fixture, "alt.md", { cheap_share: "two" });

    const scoped = await server.callTool("status", { format: "json" });
    assert.equal(scoped.isError, false, scoped.content[0].text);
    assert.ok(JSON.parse(scoped.content[0].text).warnings.some((warning) => warning.includes("alt")));
    const global = await server.callTool("status", { scope: "all", format: "json" });
    assert.equal(global.isError, false, global.content[0].text);
    const report = JSON.parse(global.content[0].text);
    assert.deepEqual(report.sessions.find(({ id }) => id === other).levels, {});
    assert.equal(report.settings.presets.alt, undefined);
    assert.ok(report.warnings.some((warning) => warning.includes("alt") && warning.includes("skipping its settings and levels")));
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R33-settings: distant retries short-circuit with wait_budget_s and ORCHESTRATE_WAIT_MS", async () => {
  const fixture = createFixtureEnv("mcp-settings-wait-");
  addPresetSettings(fixture, "default.md", { wait_budget_s: 0.4 });
  const configured = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "" } });
  try {
    await configured.initialize();
    await configured.callTool("session", { op: "start" });
    const seconds = await waitedSeconds(configured);
    assert.equal(seconds, 0);
  } finally {
    await configured.close();
  }
  const overridden = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "100" } });
  try {
    await overridden.initialize();
    await overridden.callTool("session", { op: "start" });
    const seconds = await waitedSeconds(overridden);
    assert.equal(seconds, 0);
  } finally {
    await overridden.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R33-settings: distant retries short-circuit when toolTimeoutMs caps wait_budget_s", async () => {
  const fixture = createFixtureEnv("mcp-settings-cap-");
  addPresetSettings(fixture, "default.md", { wait_budget_s: 60 });
  const copy = copySkill(fixture);
  const harness = readFileSync(copy.genericAdapterPath, "utf8").replace('"toolTimeoutMs": null', '"toolTimeoutMs": 5300');
  writeFileSync(copy.genericAdapterPath, harness, "utf8");
  const server = spawnMcp(fixture, { scriptPath: copy.mcpPath, env: { ORCHESTRATE_WAIT_MS: "" } });
  try {
    await server.initialize();
    await server.callTool("session", { op: "start" });
    const seconds = await waitedSeconds(server);
    assert.equal(seconds, 0);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});

test("R41: MCP acquire returns pace_ahead with waited_s 0 on a projection refusal without waiting", async () => {
  const fixture = createFixtureEnv("mcp-r38-projection-refusal-");
  writeFileSync(
    join(fixture.presetsDir, "pools.md"),
    `${readFileSync(join(fixture.presetsDir, "pools.md"), "utf8")}\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n| main | w2 | 27 |\n`,
    "utf8",
  );
  writeFileSync(
    join(fixture.presetsDir, "default.md"),
    readFileSync(join(fixture.presetsDir, "default.md"), "utf8").replace("| [ARCH] | h1, o1 |", "| [ARCH] | m1 |"),
    "utf8",
  );
  const checkedAt = new Date(Date.now() - 60_000).toISOString();
  writeFileSync(
    join(fixture.cacheDir, "inst.json"),
    JSON.stringify({ usageLimits: { checkedAt, windows: [{ id: "w2", usedPercent: 0, resetsAt: null, windowDurationMins: 10080 }] } }),
    "utf8",
  );
  const server = spawnMcp(fixture, { env: { ORCHESTRATE_WAIT_MS: "500" } });
  try {
    await server.initialize();
    await server.callTool("session", { op: "start" });
    const startedAt = Date.now();
    const call = await server.callTool("acquire", { role: "ARCH", wait_s: 5 });
    const elapsed = Date.now() - startedAt;
    assert.equal(call.isError, false, call.content[0].text);
    const result = JSON.parse(call.content[0].text);
    assert.equal(result.status, "pace_ahead");
    assert.equal(result.waited_s, 0);
    assert.equal(result.pool, "main");
    assert.equal(result.projected_percent, 27);
    assert.equal(result.options.includes("approve main"), false);
    assert.ok(elapsed < 400, `projection refusal waited ${elapsed}ms`);
  } finally {
    await server.close();
    rmSync(fixture.root, { recursive: true, force: true });
  }
});
