// MCP tool schemas, validation, session gate/rebind, and CLI delegation for orchestrate.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";

import { executeCommand } from "../budget.mjs";
import { assertSessionResolved, sessionSettings } from "../core/commands.mjs";
import { classifyHeartbeat, deleteHeartbeat, heartbeatIntervalMs, nextBindStartedAt, readHeartbeat, writeHeartbeat } from "../core/heartbeat.mjs";
import { deleteSession, listSessions, readSession, updateSession } from "../core/sessions.mjs";
import { Ask, createContext, stateFilePath } from "../core/state.mjs";
import { runLedgerCommand } from "../supervise.mjs";

const GATE_REFUSAL = "no orchestrate session: call session with op start (orchestrator only). If this conversation already had a session that another server attached, call session with op attach and its id instead of starting a new one.";
const SESSION_OPS = ["start", "attach", "set", "end", "report"];
const MODES = ["fast", "balanced", "cheap"];
const OUTCOMES = ["done", "failed", "cancelled", "rate_limit", "quota"];
const BUDGET_OPS = ["trip", "approve"];
const TRIP_KINDS = ["quota", "rate_limit"];
const LEDGER_OPS = ["validate", "init", "add", "record", "check", "status"];
const STATUS_SCOPES = ["session", "all"];
const STATUS_FORMATS = ["text", "json"];
const WAIT_RETRY_MS = 2000;
const WAIT_JITTER = 0.2;
const WAIT_MIN_SLEEP_MS = 50;
const TOOL_TIMEOUT_MARGIN_MS = 5000;
const DEFAULT_WAIT_BUDGET_MS = 30000;
const SKILL_CHANGED_WARNING = "skill changed on disk; reconnect soon";

const ACQUIRE_NEXT = {
  ok: "dispatch now with this alias; release the lease when the agent finishes",
  wait: "dispatch other ready work; if none is running, tell the user retry_at and end the turn",
  blocked: "stop new dispatches; ask the user once with options",
  pace_ahead: "stop new dispatches; ask the user once with options",
  paused: "stop new dispatches; ask the user once with options",
};
const ASK_NEXT = "relay the ask verbatim and stop until answered";

const BASE_ANNOTATIONS = { destructiveHint: false, openWorldHint: false };

export const TOOLS = [
  {
    name: "session",
    description: "Manage the orchestrator budget session. Start first, attach to bind an existing id, set mode or preset, end when done, or report run metrics for an active or ended session.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: SESSION_OPS, description: "Session operation: start, attach, set, end, or report." },
        words: { type: "array", items: { type: "string" }, maxItems: 2, description: "At most two leading preset or mode words for start." },
        provider: { type: "string", description: "Provider id hint for start auto-detection." },
        model: { type: "string", description: "Model id hint for start auto-detection." },
        id: { type: "string", description: "Existing session id for attach or report; report defaults to the bound session." },
        mode: { type: "string", enum: MODES, description: "Planning mode for set." },
        preset: { type: "string", description: "Preset name for set." },
      },
      required: ["op"],
      additionalProperties: false,
    },
    annotations: { ...BASE_ANNOTATIONS },
  },
  {
    name: "acquire",
    description: "Acquire a model alias and machine-wide lease before dispatch. Walks the preset route, enforces pool levels and caps, and returns the lease and next step. Pass not_models for reviewers. Pass wait_s: 0 when other ready work exists.",
    inputSchema: {
      type: "object",
      properties: {
        role: { type: "string", description: "Target role token such as RECON, UNIT, FEATURE, REVIEW, ARCH, JUDGE, ADVISE, or ESCALATE." },
        alias: { type: "string", description: "Specific preset alias to try instead of the role route." },
        not_models: { type: "array", items: { type: "string" }, description: "Models to exclude, such as the writer model for reviewers." },
        task: { type: "string", description: "Task id recorded on the lease." },
        ttl_min: { type: "number", exclusiveMinimum: 0, description: "Lease TTL in minutes; pass packet max_active_minutes for ledgered dispatches." },
        allow_fallback: { type: "boolean", description: "Use a fallback alias after user consent when normal aliases are blocked." },
        pace: { type: "string", enum: ["fallback", "force"], description: "Carry out the user's pace-ahead choice." },
        wait_s: { type: "number", minimum: 0, description: "Maximum seconds to wait for a cap slot; defaults to the harness budget. Zero makes one attempt." },
      },
      required: ["role"],
      additionalProperties: false,
    },
    annotations: { ...BASE_ANNOTATIONS },
  },
  {
    name: "release",
    description: "Release a lease after the dispatched agent finishes, fails, or is cancelled. Record quota or rate_limit outcomes to trip the pool automatically. Safe to retry.",
    inputSchema: {
      type: "object",
      properties: {
        lease_id: { type: "string", description: "Lease id returned by acquire." },
        outcome: { type: "string", enum: OUTCOMES, description: "Dispatch outcome." },
        until: { type: "string", description: "Optional future ISO 8601 trip expiry for quota or rate_limit." },
        reason: { type: "string", description: "Optional short reason for the outcome or trip." },
        thread: { type: "string", description: "Child thread id returned by the host; usage is read from the session harness adapter." },
      },
      required: ["lease_id", "outcome"],
      additionalProperties: false,
    },
    annotations: { idempotentHint: true, ...BASE_ANNOTATIONS },
  },
  {
    name: "command",
    description: "Execute a user ! command (!budget, !mode, !preset, !pace, !resume, !status, !status all) verbatim for the bound session. Use this instead of editing budget state directly.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Verbatim user ! command text." },
      },
      required: ["text"],
      additionalProperties: false,
    },
    annotations: { ...BASE_ANNOTATIONS },
  },
  {
    name: "status",
    description: "Inspect pool levels, usage windows, active overrides, trips, approvals, leases, and sessions. Defaults to text format scoped to the bound session; pass scope all for every pool and session.",
    inputSchema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: STATUS_SCOPES, description: "Scope: bound session (default) or all pools and sessions." },
        format: { type: "string", enum: STATUS_FORMATS, description: "Output format: text table (default) or compact JSON." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, ...BASE_ANNOTATIONS },
  },
  {
    name: "budget",
    description: "Record a pool or model-key trip (op trip) when a provider fails outside release, or approve a reserve pool (op approve) for heavy work in the bound session.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: BUDGET_OPS, description: "Budget operation: trip or approve." },
        pool: { type: "string", description: "Pool id (or pool:model key for trip)." },
        kind: { type: "string", enum: TRIP_KINDS, description: "Trip kind, required for op trip." },
        until: { type: "string", description: "Optional future ISO 8601 expiry timestamp." },
        reason: { type: "string", description: "Optional trip reason." },
      },
      required: ["op", "pool"],
      additionalProperties: false,
    },
    annotations: { ...BASE_ANNOTATIONS },
  },
  {
    name: "ledger",
    description: "Validate packets and manage a supervision ledger (init, add, record, check, status) using absolute file paths. Automatically binds the session on init and add.",
    inputSchema: {
      type: "object",
      properties: {
        op: { type: "string", enum: LEDGER_OPS, description: "Ledger operation." },
        ledger: { type: "string", description: "Absolute path to the ledger JSON file (all ops except validate)." },
        packets: { type: "array", items: { type: "string" }, description: "Absolute paths to packet JSON files (init, add)." },
        packet: { type: "string", description: "Absolute path to a packet JSON file (validate)." },
        event: { type: "object", description: "Ledger event object (record)." },
        now: { type: "string", description: "Optional ISO 8601 timestamp (check, status)." },
      },
      required: ["op"],
      additionalProperties: false,
    },
    annotations: { ...BASE_ANNOTATIONS },
  },
];

export const TOOL_NAMES = new Set(TOOLS.map((tool) => tool.name));

export function isMutatingTool(name) {
  return name !== "status";
}

function toolOk(text) {
  return { content: [{ type: "text", text }], isError: false };
}

function toolError(text) {
  return { content: [{ type: "text", text }], isError: true };
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function checkAllowedKeys(args, allowed) {
  if (!isPlainObject(args)) return "arguments must be an object";
  const unexpected = Object.keys(args).find((key) => !allowed.includes(key));
  return unexpected ? `unexpected argument: ${unexpected}` : null;
}

function rejectUnexpected(args, disallowed) {
  const found = disallowed.find((key) => key in args);
  return found ? `${found} is not allowed for op ${args.op}` : null;
}

function requireStringField(args, field) {
  if (!(field in args)) return `${field} is required`;
  return isNonEmptyString(args[field]) ? null : `${field} must be a non-empty string`;
}

function optionalStringField(args, field) {
  if (!(field in args)) return null;
  return isNonEmptyString(args[field]) ? null : `${field} must be a non-empty string`;
}

function validateAbsolutePath(value, field) {
  if (!isNonEmptyString(value) || value !== value.trim()) return `${field} must be an absolute path`;
  return isAbsolute(value) ? null : `${field} must be an absolute path`;
}

function validateStringArray(args, field, { maxItems, required, absolutePaths, positionals } = {}) {
  if (!(field in args)) return required ? `${field} is required` : null;
  const value = args[field];
  if (!Array.isArray(value)) return `${field} must be an array of strings`;
  if (required && value.length === 0) return `${field} must not be empty`;
  if (maxItems !== undefined && value.length > maxItems) return `${field} accepts at most ${maxItems} items`;
  for (const item of value) {
    if (!isNonEmptyString(item)) return `${field} items must be non-empty strings`;
    if (positionals && item.startsWith("-")) return `${field} items must not start with -`;
    if (absolutePaths && validateAbsolutePath(item, field)) return `${field} entries must be absolute paths`;
  }
  return null;
}

function validatePositional(value, field) {
  return value.startsWith("-") ? `${field} must not start with -` : null;
}

function validateSessionArgs(args) {
  const keyError = checkAllowedKeys(args, ["op", "words", "provider", "model", "id", "mode", "preset"]);
  if (keyError) return keyError;
  if (!SESSION_OPS.includes(args.op)) return `op must be one of ${SESSION_OPS.join(", ")}`;
  if (args.op === "start") {
    if ("mode" in args || "preset" in args) return "session start does not accept mode or preset; pass them in words";
    return rejectUnexpected(args, ["id"])
      ?? validateStringArray(args, "words", { maxItems: 2, positionals: true })
      ?? optionalStringField(args, "provider")
      ?? optionalStringField(args, "model");
  }
  if (args.op === "attach") {
    return rejectUnexpected(args, ["words", "provider", "model", "mode", "preset"])
      ?? requireStringField(args, "id");
  }
  if (args.op === "set") {
    const error = rejectUnexpected(args, ["words", "provider", "model", "id"])
      ?? optionalStringField(args, "preset");
    if (error) return error;
    if ("mode" in args && !MODES.includes(args.mode)) return `mode must be one of ${MODES.join(", ")}`;
    if (!("mode" in args) && !("preset" in args)) return "session set requires mode or preset";
    return null;
  }
  if (args.op === "end") return rejectUnexpected(args, ["words", "provider", "model", "id", "mode", "preset"]);
  return rejectUnexpected(args, ["words", "provider", "model", "mode", "preset"]) ?? optionalStringField(args, "id");
}

function validateAcquireArgs(args) {
  const keyError = checkAllowedKeys(args, ["role", "alias", "not_models", "task", "ttl_min", "allow_fallback", "pace", "wait_s"]);
  if (keyError) return keyError;
  const stringError = requireStringField(args, "role")
    ?? validatePositional(args.role, "role")
    ?? optionalStringField(args, "alias")
    ?? optionalStringField(args, "task")
    ?? validateStringArray(args, "not_models");
  if (stringError) return stringError;
  if ("ttl_min" in args && (typeof args.ttl_min !== "number" || !Number.isFinite(args.ttl_min) || args.ttl_min <= 0)) {
    return "ttl_min must be a positive number";
  }
  if ("allow_fallback" in args && typeof args.allow_fallback !== "boolean") return "allow_fallback must be a boolean";
  if ("pace" in args && !["fallback", "force"].includes(args.pace)) return "pace must be fallback or force";
  if ("wait_s" in args && (typeof args.wait_s !== "number" || !Number.isFinite(args.wait_s) || args.wait_s < 0)) {
    return "wait_s must be a non-negative number";
  }
  return null;
}

function validateReleaseArgs(args) {
  const keyError = checkAllowedKeys(args, ["lease_id", "outcome", "until", "reason", "thread"]);
  if (keyError) return keyError;
  const fieldError = requireStringField(args, "lease_id")
    ?? validatePositional(args.lease_id, "lease_id")
    ?? optionalStringField(args, "until")
    ?? optionalStringField(args, "thread");
  if (fieldError) return fieldError;
  if (!OUTCOMES.includes(args.outcome)) return `outcome must be one of ${OUTCOMES.join(", ")}`;
  if ("reason" in args && typeof args.reason !== "string") return "reason must be a string";
  return null;
}

function validateCommandArgs(args) {
  const error = checkAllowedKeys(args, ["text"]) ?? requireStringField(args, "text");
  if (error) return error;
  return args.text.startsWith("!") ? null : "command text must start with !";
}

function validateStatusArgs(args) {
  const keyError = checkAllowedKeys(args, ["scope", "format"]);
  if (keyError) return keyError;
  if ("scope" in args && !STATUS_SCOPES.includes(args.scope)) return `scope must be one of ${STATUS_SCOPES.join(", ")}`;
  if ("format" in args && !STATUS_FORMATS.includes(args.format)) return `format must be one of ${STATUS_FORMATS.join(", ")}`;
  return null;
}

function validateBudgetArgs(args) {
  const keyError = checkAllowedKeys(args, ["op", "pool", "kind", "until", "reason"]);
  if (keyError) return keyError;
  if (!BUDGET_OPS.includes(args.op)) return `op must be one of ${BUDGET_OPS.join(", ")}`;
  const poolError = requireStringField(args, "pool")
    ?? validatePositional(args.pool, "pool")
    ?? optionalStringField(args, "until");
  if (poolError) return poolError;
  if (args.op === "trip") {
    if (!TRIP_KINDS.includes(args.kind)) return `kind must be one of ${TRIP_KINDS.join(", ")}`;
    if ("reason" in args && typeof args.reason !== "string") return "reason must be a string";
    return null;
  }
  return rejectUnexpected(args, ["kind", "reason"]);
}

function validateLedgerArgs(args) {
  const keyError = checkAllowedKeys(args, ["op", "ledger", "packets", "packet", "event", "now"]);
  if (keyError) return keyError;
  if (!LEDGER_OPS.includes(args.op)) return `op must be one of ${LEDGER_OPS.join(", ")}`;
  if (args.op === "validate") {
    return rejectUnexpected(args, ["ledger", "packets", "event", "now"]) ?? validateAbsolutePath(args.packet, "packet");
  }
  const ledgerError = validateAbsolutePath(args.ledger, "ledger");
  if (ledgerError) return ledgerError;
  if (args.op === "init" || args.op === "add") {
    return rejectUnexpected(args, ["packet", "event", "now"])
      ?? validateStringArray(args, "packets", { required: true, absolutePaths: true });
  }
  if (args.op === "record") {
    const disallowed = rejectUnexpected(args, ["packet", "packets", "now"]);
    if (disallowed) return disallowed;
    return isPlainObject(args.event) ? null : "event must be a JSON object";
  }
  return rejectUnexpected(args, ["packet", "packets", "event"]) ?? optionalStringField(args, "now");
}

function isStatusCommandText(text) {
  const [head, ...words] = text.trim().split(/\s+/);
  if (head.toLowerCase() !== "!status") return false;
  return words.length === 0 || (words.length === 1 && words[0].toLowerCase() === "all");
}

function appendJsonWarning(text, warning) {
  if (!text.startsWith("{")) return null;
  try {
    const parsed = JSON.parse(text);
    if (!isPlainObject(parsed)) return null;
    parsed.warnings = [...(Array.isArray(parsed.warnings) ? parsed.warnings : []), warning];
    return JSON.stringify(parsed);
  } catch {
    return null;
  }
}

function withToolText(result, text) {
  return { ...result, content: [{ type: "text", text }] };
}

function applyRebindWarning(result, warning) {
  if (!warning) return result;
  const text = result.content[0].text;
  const updatedJson = appendJsonWarning(text, warning);
  if (updatedJson !== null) return withToolText(result, updatedJson);
  if (/(?:^|\n)warnings\n  /.test(text)) return withToolText(result, `${text}\n  ${warning}`);
  return withToolText(result, `${text}\n\nwarnings\n  ${warning}`);
}

async function runBudgetCli(argv, transformResult) {
  try {
    const outcome = await executeCommand(argv);
    if (!transformResult) return toolOk(outcome.output);
    const updated = transformResult(outcome);
    return toolOk(updated === outcome.result ? outcome.output : JSON.stringify(updated));
  } catch (error) {
    return toolError(`ERROR: ${error.message}`);
  }
}

async function runLedgerCli(argv, cwd) {
  try {
    const result = await runLedgerCommand(argv, { cwd });
    if (result.exit !== 0) return toolError(result.stderr || "ERROR: ledger command failed");
    return toolOk(result.stderr ? `${result.stdout}\n${result.stderr}` : result.stdout);
  } catch (error) {
    if (error instanceof Ask) {
      return toolOk(JSON.stringify({ ask: error.message, candidates: error.candidates, next: ASK_NEXT }));
    }
    return toolError(`ERROR: ${error.message}`);
  }
}

function harnessSessionKey(adapter, env) {
  const keyEnv = adapter?.session?.keyEnv;
  if (!keyEnv) return null;
  const value = env?.[keyEnv];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function harnessIdentity(harness, env) {
  const key = harnessSessionKey(harness.session, env);
  const hostThread = harnessSessionKey(harness.surface, env) ?? key;
  return { id: harness.session.id, ...(key ? { key } : {}), surface: harness.surface.id, host_thread: hostThread };
}

function harnessStartDetails(harness) {
  return {
    id: harness.surface.id,
    profile: harness.surface.report.profile,
    note: readFileSync(harness.surface.notePath, "utf8"),
  };
}

function findMatchingSession(harness, env) {
  const key = harnessSessionKey(harness.session, env);
  if (!key) return null;
  const context = createContext();
  const matches = listSessions(context)
    .filter((session) => session.harness?.id === harness.session.id && session.harness?.key === key)
    .map((session) => readSession(context, session.id) ?? session)
    .sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at));
  return matches[0]?.id ?? null;
}

// A session whose preset cannot load is left to the CLI call, which reports the error.
function presetWaitBudgetSeconds(sessionId) {
  try {
    return sessionSettings(sessionId).wait_budget_s;
  } catch {
    return null;
  }
}

// ORCHESTRATE_WAIT_MS (tests) beats the wait_budget_s setting, which beats the harness adapter.
function acquireBudgetMs(harness, env, { waitSeconds, presetBudgetSeconds }) {
  const override = env.ORCHESTRATE_WAIT_MS;
  const configuredMs = presetBudgetSeconds === null ? null : presetBudgetSeconds * 1000;
  const transport = harness?.session?.session;
  let harnessBudget = /^\d+$/.test(override ?? "") && Number.isFinite(Number(override))
    ? Number(override)
    : configuredMs ?? transport?.waitBudgetMs ?? DEFAULT_WAIT_BUDGET_MS;
  if (typeof transport?.toolTimeoutMs === "number") {
    harnessBudget = Math.min(harnessBudget, Math.max(0, transport.toolTimeoutMs - TOOL_TIMEOUT_MARGIN_MS));
  }
  return Math.min(waitSeconds === undefined ? harnessBudget : waitSeconds * 1000, harnessBudget);
}

function retrySleepMs(result, budgetLeft) {
  const jitter = 1 + (Math.random() * 2 - 1) * WAIT_JITTER;
  let delay = Math.min(WAIT_RETRY_MS * jitter, budgetLeft);
  const retryAt = Date.parse(result.retry_at);
  if (Number.isFinite(retryAt) && retryAt > Date.now()) delay = Math.min(delay, retryAt - Date.now());
  return Math.max(WAIT_MIN_SLEEP_MS, delay);
}

function waitForRetry(milliseconds, signal) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve(!signal?.aborted);
    };
    const timer = setTimeout(done, milliseconds);
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted) done();
  });
}

function waitedSeconds(startedAt, attempts) {
  if (attempts === 1) return 0;
  return Math.round((Date.now() - startedAt) / 100) / 10;
}

// The core reads recordWait while recording. Cache that one decision for the loop's final return.
function acquireHistory(startedAt, budgetMs, attempts) {
  let recordWait;
  return {
    get waitedMs() { return attempts === 0 ? 0 : Date.now() - startedAt; },
    get recordWait() {
      recordWait ??= Date.now() - startedAt >= budgetMs;
      return recordWait;
    },
  };
}

export function createToolDispatcher({ getHarness, env = process.env, cwd = process.cwd(), checkSkillVersion = () => false }) {
  const instance = randomBytes(8).toString("hex");
  let boundSessionId = null;
  let rebindAttempted = false;
  let heartbeatStartedAt = null;
  let heartbeatTimer = null;
  let takenOverSessionId = null;

  function takeoverText(sessionId) {
    return `session ${sessionId} was taken over by another server; call session with op attach and id ${sessionId} to take it back`;
  }

  function stopHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }

  function clearBinding() {
    boundSessionId = null;
    heartbeatStartedAt = null;
    stopHeartbeat();
  }

  function loseTakeover() {
    const sessionId = boundSessionId;
    takenOverSessionId = sessionId;
    try {
      const context = createContext();
      if (existsSync(stateFilePath(context, "sessions", sessionId))) writeHeartbeat(context, heartbeatRecord(true));
    } finally {
      clearBinding();
    }
  }

  function checkTakeover() {
    if (boundSessionId === null) return takenOverSessionId !== null;
    const context = createContext();
    if (!existsSync(stateFilePath(context, "sessions", boundSessionId))) {
      clearBinding();
      return false;
    }
    const owner = readHeartbeat(context, boundSessionId);
    if (owner?.instance === instance) return false;
    loseTakeover();
    return true;
  }

  function heartbeatRecord(ended, sessionId = boundSessionId, startedAt = heartbeatStartedAt) {
    return {
      session: sessionId,
      instance,
      pid: process.pid,
      harness: getHarness()?.session?.id ?? "generic",
      started_at: startedAt,
      at: new Date().toISOString(),
      ended,
    };
  }

  function beat() {
    try {
      if (boundSessionId === null) return stopHeartbeat();
      if (checkTakeover()) return;
      if (boundSessionId !== null) writeHeartbeat(createContext(), heartbeatRecord(false));
    } catch (error) {
      console.error(`heartbeat failed for session ${boundSessionId}: ${error.message}`);
    }
  }

  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(beat, heartbeatIntervalMs(env));
    heartbeatTimer.unref();
  }

  function bindSession(sessionId) {
    if (boundSessionId !== null && boundSessionId !== sessionId) unbindSession();
    const context = createContext();
    const previous = readHeartbeat(context, sessionId);
    const takeover = previous && previous.instance !== instance && classifyHeartbeat(previous, Date.now(), env) === "live";
    const startedAt = nextBindStartedAt(context, sessionId, instance);
    writeHeartbeat(context, heartbeatRecord(false, sessionId, startedAt));
    heartbeatStartedAt = startedAt;
    boundSessionId = sessionId;
    takenOverSessionId = null;
    rebindAttempted = true;
    startHeartbeat();
    return takeover ? `took over session ${sessionId} from server ${previous.instance}` : null;
  }

  function unbindSession({ remove = false } = {}) {
    if (boundSessionId === null) return stopHeartbeat();
    const context = createContext();
    const sessionId = boundSessionId;
    try {
      if (!remove && existsSync(stateFilePath(context, "sessions", sessionId))) writeHeartbeat(context, heartbeatRecord(true));
      if (remove) deleteHeartbeat(context, sessionId);
    } finally {
      clearBinding();
    }
  }

  function maybeRebind(toolName, args) {
    if (toolName === "session" && !SESSION_OPS.includes(args?.op)) return [];
    if (toolName === "session" && (args.op === "start" || args.op === "attach")) return [];
    if (boundSessionId !== null || rebindAttempted) return [];
    const matched = findMatchingSession(getHarness(), env);
    if (!matched) return [];
    const takeover = bindSession(matched);
    return [`rebound to session ${matched}`, ...(takeover ? [takeover] : [])];
  }

  function needsGate(toolName, args) {
    if (toolName !== "session") return true;
    return args?.op === "set" || args?.op === "end" || (args?.op === "report" && !args.id);
  }

  function prepareCall(toolName, args) {
    const warnings = maybeRebind(toolName, args);
    if (needsGate(toolName, args) && checkTakeover()) {
      return { result: toolError(takeoverText(takenOverSessionId)), warnings };
    }
    if (needsGate(toolName, args) && !boundSessionId) return { result: toolError(GATE_REFUSAL), warnings };
    const changed = checkSkillVersion();
    if (!changed) return { warnings, sessionId: boundSessionId };
    const refuses = toolName === "acquire" || (toolName === "session" && (args.op === "start" || args.op === "attach"));
    if (refuses) {
      const prefix = "orchestrate skill changed on disk since this server started: run /mcp to reconnect the orchestrate server";
      if (toolName === "session" && args.op === "start" && !boundSessionId) {
        return { result: toolError(`${prefix}, then call session with op start again`), warnings };
      }
      const sessionId = toolName === "session" && args.op === "attach" ? args.id : boundSessionId ?? "your session id";
      return { result: toolError(`${prefix}, then call session with op attach and id ${sessionId}`), warnings };
    }
    return { warnings: [...warnings, SKILL_CHANGED_WARNING], sessionId: boundSessionId };
  }

  function withWarnings(result, warnings) {
    return warnings.reduce((current, warning) => applyRebindWarning(current, warning), result);
  }

  async function runSession(args) {
    const error = validateSessionArgs(args);
    if (error) return toolError(error);
    if (args.op === "attach") {
      const context = createContext();
      const session = readSession(context, args.id);
      if (!session) return toolError(`ERROR: unknown session ${args.id}`);
      // Reject before updating harness ownership so the unsupported file stays unchanged.
      try {
        assertSessionResolved(session);
      } catch (error) {
        return toolError(`ERROR: ${error.message}`);
      }
      const warnings = [...context.warnings];
      const harness = getHarness();
      updateSession(context, session.id, (current) => {
        current.harness = harnessIdentity(harness, env);
      });
      // Bind before resume hashing so the previous owner's next heartbeat yields immediately.
      const takeover = bindSession(session.id);
      let settings;
      let resumeAsk;
      try {
        settings = sessionSettings(session.id);
      } catch (error) {
        if (error instanceof Ask) resumeAsk = error;
        else warnings.push(`preset "${session.preset}": ${error.message}`);
      }
      warnings.push(...harness.warnings);
      if (takeover) warnings.push(takeover);
      if (resumeAsk) {
        const payload = { session: session.id, ask: resumeAsk.message, candidates: resumeAsk.candidates, next: ASK_NEXT, harness: harnessStartDetails(harness) };
        if (warnings.length) payload.warnings = warnings;
        return toolOk(JSON.stringify(payload));
      }
      const payload = { session: session.id, preset: session.preset, mode: session.mode, attached: true, harness: harnessStartDetails(harness) };
      if (settings !== undefined) payload.settings = settings;
      if (warnings.length) payload.warnings = warnings;
      return toolOk(JSON.stringify(payload));
    }
    if (args.op === "start") {
      const argv = [
        "session",
        "start",
        ...(args.words ?? []),
        ...(args.provider !== undefined ? ["--provider", args.provider] : []),
        ...(args.model !== undefined ? ["--model", args.model] : []),
      ];
      return runBudgetCli(argv, (outcome) => {
        if (outcome.exit !== 0 || !outcome.result?.session) return outcome.result;
        const harness = getHarness();
        updateSession(createContext(), outcome.result.session, (session) => {
          session.harness = harnessIdentity(harness, env);
        });
        let takeover;
        try {
          takeover = bindSession(outcome.result.session);
        } catch (error) {
          deleteSession(createContext(), outcome.result.session);
          throw error;
        }
        const result = { ...outcome.result, harness: harnessStartDetails(harness) };
        const warnings = [...(outcome.result.warnings ?? []), ...harness.warnings];
        if (takeover) warnings.push(takeover);
        if (warnings.length) result.warnings = warnings;
        return result;
      });
    }
    if (args.op === "set") {
      const argv = [
        "session",
        "set",
        "--session",
        boundSessionId,
        ...(args.mode !== undefined ? ["--mode", args.mode] : []),
        ...(args.preset !== undefined ? ["--preset", args.preset] : []),
      ];
      return runBudgetCli(argv);
    }
    if (args.op === "report") {
      return runBudgetCli(["report", "--session", args.id ?? boundSessionId]);
    }
    return runBudgetCli(["session", "end", "--session", boundSessionId], (outcome) => {
      if (outcome.exit === 0) unbindSession({ remove: true });
      return outcome.result;
    });
  }

  async function runAcquire(args, options) {
    const error = validateAcquireArgs(args);
    if (error) return toolError(error);
    const enqueue = options.enqueueMutating ?? ((fn) => fn());
    const signal = options.signal;
    const startedAt = Date.now();
    const prepared = await enqueue(() => prepareCall("acquire", args));
    if (prepared === null) return null;
    const finish = (result) => withWarnings(result, prepared.warnings);
    if (prepared.result) return finish(prepared.result);
    const budgetMs = acquireBudgetMs(getHarness(), env, { waitSeconds: args.wait_s, presetBudgetSeconds: presetWaitBudgetSeconds(prepared.sessionId) });
    const argv = [
      "acquire",
      args.role,
      "--session",
      prepared.sessionId,
      ...(args.alias !== undefined ? ["--alias", args.alias] : []),
      ...(args.not_models ? args.not_models.flatMap((model) => ["--not-model", model]) : []),
      ...(args.task !== undefined ? ["--task", args.task] : []),
      ...(args.ttl_min !== undefined ? ["--ttl", String(args.ttl_min)] : []),
      ...(args.allow_fallback === true ? ["--allow-fallback"] : []),
      ...(args.pace !== undefined ? ["--pace", args.pace] : []),
    ];
    let attempts = 0;
    for (;;) {
      if (signal?.aborted) return null;
      const historyAcquire = acquireHistory(startedAt, budgetMs, attempts);
      const attempt = await enqueue(async () => {
        const current = prepareCall("acquire", args);
        if (current.result) return { refusal: withWarnings(current.result, current.warnings) };
        if (current.sessionId !== prepared.sessionId) {
          const refusal = toolError("bound session changed during the wait; call acquire again");
          return { refusal: withWarnings(refusal, current.warnings) };
        }
        try {
          return { outcome: await executeCommand(argv, { historyAcquire }) };
        } catch (error) {
          return { refusal: toolError(`ERROR: ${error.message}`) };
        }
      });
      if (attempt === null) return null;
      if (attempt.refusal) return finish(attempt.refusal);
      const { outcome } = attempt;
      attempts++;
      if (signal?.aborted) {
        if (outcome.result?.status === "ok") {
          const leaseId = outcome.result.lease_id;
          const released = await enqueue(
            () => runBudgetCli(["release", leaseId, "--outcome", "cancelled"]),
            { ignoreCancellation: true },
          );
          const text = released?.content[0].text ?? "no release result";
          let releaseFailed = released?.isError !== false;
          try { releaseFailed ||= JSON.parse(text).released !== true; } catch { releaseFailed = true; }
          if (releaseFailed) console.error(`failed to release cancelled lease ${leaseId}: ${text}`);
        }
        return null;
      }
      const waited = waitedSeconds(startedAt, attempts);
      const result = {
        ...outcome.result,
        ...(waited > 0 || outcome.result.status !== "ok" ? { waited_s: waited } : {}),
        ...(outcome.result.status === "ok" ? {} : { next: outcome.result.next ?? ACQUIRE_NEXT[outcome.result.status] ?? ACQUIRE_NEXT.blocked }),
      };
      if (result.status !== "wait" || result.pace?.action === "wait") return finish(toolOk(JSON.stringify(result)));
      if (historyAcquire.recordWait) return finish(toolOk(JSON.stringify(result)));
      const budgetLeft = budgetMs - (Date.now() - startedAt);
      const retryAt = Date.parse(result.retry_at);
      if (Number.isFinite(retryAt) && retryAt > Date.now() + budgetLeft) return finish(toolOk(JSON.stringify(result)));
      if (!await waitForRetry(retrySleepMs(result, budgetLeft), signal)) return null;
    }
  }

  async function runRelease(args) {
    const error = validateReleaseArgs(args);
    if (error) return toolError(error);
    const argv = [
      "release",
      args.lease_id,
      "--outcome",
      args.outcome,
      ...(args.until !== undefined ? ["--until", args.until] : []),
      ...(args.reason !== undefined ? ["--reason", args.reason] : []),
      ...(args.thread !== undefined ? ["--thread", args.thread] : []),
    ];
    return runBudgetCli(argv);
  }

  async function runCommandTool(args) {
    const error = validateCommandArgs(args);
    if (error) return toolError(error);
    const argv = [
      "cmd",
      "--session",
      boundSessionId,
      ...(isStatusCommandText(args.text) ? ["--text"] : []),
      args.text,
    ];
    return runBudgetCli(argv, (outcome) => (
      outcome.exit === 2 ? { ...outcome.result, next: ASK_NEXT } : outcome.result
    ));
  }

  async function runStatus(args) {
    const error = validateStatusArgs(args);
    if (error) return toolError(error);
    const scope = args.scope ?? "session";
    const format = args.format ?? "text";
    const argv = [
      "status",
      ...(scope === "session" ? ["--session", boundSessionId] : []),
      ...(format === "text" ? ["--text"] : []),
    ];
    return runBudgetCli(argv);
  }

  async function runBudget(args) {
    const error = validateBudgetArgs(args);
    if (error) return toolError(error);
    const argv = args.op === "trip"
      ? [
        "trip",
        args.pool,
        "--kind",
        args.kind,
        ...(args.until !== undefined ? ["--until", args.until] : []),
        ...(args.reason !== undefined ? ["--reason", args.reason] : []),
      ]
      : [
        "approve",
        args.pool,
        "--session",
        boundSessionId,
        ...(args.until !== undefined ? ["--until", args.until] : []),
      ];
    return runBudgetCli(argv);
  }

  async function runLedger(args) {
    const error = validateLedgerArgs(args);
    if (error) return toolError(error);
    const argvByOp = {
      validate: ["validate", args.packet],
      init: ["init", args.ledger, "--session", boundSessionId, ...(args.packets ?? [])],
      add: ["add", args.ledger, "--session", boundSessionId, ...(args.packets ?? [])],
      record: ["record", args.ledger, JSON.stringify(args.event)],
      check: ["check", args.ledger, ...(args.now !== undefined ? ["--now", args.now] : [])],
      status: ["status", args.ledger, ...(args.now !== undefined ? ["--now", args.now] : [])],
    };
    return runLedgerCli(argvByOp[args.op], cwd);
  }

  const handlers = {
    session: runSession,
    release: runRelease,
    command: runCommandTool,
    status: runStatus,
    budget: runBudget,
    ledger: runLedger,
  };

  async function dispatchTool(name, rawArgs = {}, options = {}) {
    let warnings = [];
    const enqueue = options.enqueueMutating ?? ((fn) => fn());
    try {
      const args = rawArgs === undefined ? {} : rawArgs;
      if (!isPlainObject(args)) return toolError("arguments must be an object");
      if (name === "acquire") return await runAcquire(args, options);
      if (name === "status") {
        const prepared = await enqueue(() => prepareCall(name, args));
        if (prepared === null) return null;
        warnings = prepared.warnings;
        if (prepared.result) return withWarnings(prepared.result, warnings);
        const result = await handlers.status(args);
        return withWarnings(result, warnings);
      }
      return await enqueue(async () => {
        const prepared = prepareCall(name, args);
        warnings = prepared.warnings;
        if (prepared.result) return withWarnings(prepared.result, warnings);
        const result = await handlers[name](args);
        return withWarnings(result, warnings);
      });
    } catch (error) {
      return withWarnings(toolError(`ERROR: ${error.message}`), warnings);
    }
  }

  dispatchTool.shutdown = () => {
    try {
      unbindSession();
    } catch (error) {
      console.error(`failed to end heartbeat: ${error.message}`);
      stopHeartbeat();
    }
  };
  return dispatchTool;
}
