// Pool budget state and decisions: sessions, levels, machine-wide leases, overrides, trips, approvals.
// Usage: node budget.mjs <session|acquire|release|check|status|set|clear|trip|untrip|approve|migrate|cmd> [arguments]
// JSON on stdout. Exit 1: ERROR on stderr. Exit 2: ASK ({"ask", "candidates"}). Exit 3: not dispatchable, JSON still on stdout.
// The logic lives in core/; harness-specific usage readers live in ../adapters/.

import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  acquire,
  approvePool,
  check,
  clearOverride,
  release,
  runUserCommand,
  sessionEnd,
  sessionResume,
  sessionSet,
  sessionStart,
  setOverride,
  status,
  tripPool,
  untripPool,
} from "./core/commands.mjs";
import { renewLease as renewLeaseFile } from "./core/leases.mjs";
import { migrateState } from "./core/migrate.mjs";
import { Ask, MINUTE_MS, createContext } from "./core/state.mjs";

export { checkAlias, presetAliasModels, sessionPresetName } from "./core/commands.mjs";
export { allowsRole } from "./core/levels.mjs";
export { renameWithRetry } from "./core/state.mjs";

export function renewLease(leaseId, options, contextOptions = {}) {
  const context = createContext({ now: options.now, ...contextOptions });
  const remainingMs = (options.maxActiveMinutes - options.activeMinutes) * MINUTE_MS;
  return renewLeaseFile(context, leaseId, context.now + remainingMs);
}

const EXIT_ASK = 2;
const EXIT_NOT_DISPATCHABLE = 3;
const VALUE_FLAGS = [
  "session", "preset", "now", "mode", "provider", "model", "for", "until", "reason", "kind", "outcome", "task", "ttl", "alias", "from", "usage", "pace",
];
const REPEATABLE_FLAGS = ["not-model"];
const BOOLEAN_FLAGS = ["here", "text", "allow-fallback", "dry-run"];
const USAGE = "Usage: node budget.mjs <session|acquire|release|check|status|set|clear|trip|untrip|approve|migrate|cmd> ...";
const SESSION_COMMANDS = ["start", "set", "resume", "end"];
const POSITIONAL_COUNTS = { acquire: 1, release: 1, check: 2, status: 0, set: 2, clear: 1, trip: 1, untrip: 1, approve: 1, migrate: 0 };

function validatePositionals(command, positional) {
  if (command === "cmd" || (command === "session" && positional[0] === "start")) return;
  const maximum = command === "session" ? 1 : POSITIONAL_COUNTS[command];
  if (maximum === undefined || positional.length <= maximum) return;
  const surplus = positional.slice(maximum);
  throw new Error(`unexpected positionals: ${surplus.join(", ")}; flags use -- (use --${surplus[0]})`);
}

function parseArguments(argv, command) {
  const positional = [];
  const flags = Object.fromEntries(REPEATABLE_FLAGS.map((name) => [name, []]));
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const name = token.slice(2);
    if (command === "cmd" && !["session", "text", "now"].includes(name)) {
      throw new Error(`cmd does not accept ${token}; quote the command text`);
    }
    if (BOOLEAN_FLAGS.includes(name)) {
      flags[name] = true;
      continue;
    }
    if (![...VALUE_FLAGS, ...REPEATABLE_FLAGS].includes(name)) throw new Error(`unknown flag ${token}`);
    const value = argv[++index];
    if (value === undefined) throw new Error(`${token} needs a value`);
    if (REPEATABLE_FLAGS.includes(name)) flags[name].push(value);
    else flags[name] = value;
  }
  return { positional, flags };
}

function parseTtl(text, now) {
  if (text === undefined) return undefined;
  if (!/^(?:[1-9]\d*|0)(?:\.\d+)?$/.test(text)) throw new Error(`--ttl must be a positive number of minutes, got ${text}`);
  const minutes = Math.ceil(Number(text));
  if (minutes <= 0) throw new Error(`--ttl must be a positive number of minutes, got ${text}`);
  if (!Number.isFinite(new Date(now + minutes * MINUTE_MS).getTime())) throw new Error("--ttl is out of range");
  return minutes;
}

function runSession(context, positional, flags) {
  const [subcommand, ...words] = positional;
  const input = { sessionId: flags.session, mode: flags.mode, preset: flags.preset };
  if (subcommand === "start") {
    if (flags.preset !== undefined) throw new Error("session start does not accept --preset; pass preset and mode as leading words");
    if (flags.mode !== undefined) throw new Error("session start does not accept --mode; pass preset and mode as leading words");
    return sessionStart(context, { words, provider: flags.provider, model: flags.model });
  }
  if (subcommand === "set") return sessionSet(context, input);
  if (subcommand === "resume") return sessionResume(context, input);
  if (subcommand === "end") return sessionEnd(context, input);
  throw new Error(`session needs one of ${SESSION_COMMANDS.join(", ")}`);
}

function runAcquire(context, positional, flags) {
  return acquire(context, {
    role: positional[0],
    sessionId: flags.session,
    alias: flags.alias,
    notModels: flags["not-model"],
    task: flags.task,
    ttl: parseTtl(flags.ttl, context.now),
    pace: flags.pace,
    allowFallback: flags["allow-fallback"] === true,
  });
}

function parseReleaseUsage(text) {
  if (text === undefined) return null;
  const invalid = () => new Error("--usage must be a JSON object whose values are finite numbers");
  let usage;
  try {
    usage = JSON.parse(text);
  } catch {
    throw invalid();
  }
  if (usage === null || typeof usage !== "object" || Array.isArray(usage)) throw invalid();
  if (!Object.values(usage).every((value) => typeof value === "number" && Number.isFinite(value))) throw invalid();
  return usage;
}

function runCommand(context, command, positional, flags) {
  const [first, second] = positional;
  const here = flags.here === true;
  if (command === "session") return runSession(context, positional, flags);
  if (command === "acquire") return runAcquire(context, positional, flags);
  if (command === "release") return release(context, { leaseId: first, outcome: flags.outcome, until: flags.until, reason: flags.reason, usage: parseReleaseUsage(flags.usage) });
  if (command === "check") return check(context, { alias: first, role: second, sessionId: flags.session, presetName: flags.preset });
  if (command === "status") return status(context, { sessionId: flags.session });
  if (command === "set") {
    return setOverride(context, { target: first, level: second, here, sessionId: flags.session, for: flags.for, until: flags.until, reason: flags.reason });
  }
  if (command === "clear") return clearOverride(context, { target: first, here, sessionId: flags.session });
  if (command === "trip") return tripPool(context, { pool: first, kind: flags.kind, until: flags.until, reason: flags.reason });
  if (command === "untrip") return untripPool(context, { pool: first, sessionId: flags.session });
  if (command === "approve") return approvePool(context, { pool: first, sessionId: flags.session, until: flags.until });
  if (command === "migrate") return migrateState(context, { from: flags.from, dryRun: flags["dry-run"] === true }).then((result) => ({ result }));
  if (command === "cmd") return runUserCommand(context, { sessionId: flags.session, text: positional.join(" ") });
  throw new Error(USAGE);
}

// Returns { result, exit, output }; callers print `output`. contextOptions lets tests swap the adapter directory.
export async function executeCommand(argv, contextOptions = {}) {
  const [command, ...rest] = argv;
  const { positional, flags } = parseArguments(rest, command);
  validatePositionals(command, positional);
  const context = createContext({ now: flags.now, ...contextOptions });
  if (contextOptions.historyAcquire !== undefined) context.historyAcquire = contextOptions.historyAcquire;
  try {
    const outcome = await runCommand(context, command, positional, flags);
    const output = flags.text && outcome.text ? outcome.text : JSON.stringify(outcome.result);
    return { result: outcome.result, exit: outcome.notDispatchable ? EXIT_NOT_DISPATCHABLE : 0, output };
  } catch (error) {
    if (!(error instanceof Ask)) throw error;
    const result = { ask: error.message, candidates: error.candidates };
    return { result, exit: EXIT_ASK, output: JSON.stringify(result) };
  }
}

// A timed-out adapter may still hold handles, so exit explicitly once the output has been flushed.
function finish(stream, text, code) {
  stream.write(`${text}\n`, () => process.exit(code));
}

function isCliEntry() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
  }
}

if (isCliEntry()) {
  try {
    const { exit, output } = await executeCommand(process.argv.slice(2));
    finish(process.stdout, output, exit);
  } catch (error) {
    finish(process.stderr, `ERROR: ${error.message}`, 1);
  }
}
