#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const STATE_VERSION = 1;
const DEFAULT_SKILL_DIR = fileURLToPath(new URL("../", import.meta.url));
const TERMINAL_STATUSES = new Set(["done", "failed", "cancelled"]);
const STATUSES = new Set(["pending", "launched", "running", "blocked", "question", ...TERMINAL_STATUSES]);
const SEND_KINDS = new Set(["order", "answer", "rework", "resume", "cancel"]);
const HOSTS = new Set(["t3", "claude-code", "generic"]);
const REPORT_PATTERN = /^(ACK|CHECKPOINT|QUESTION|BLOCKED|FINAL|RELAY) ([a-z0-9-]+): ([^\r\n]+)(?:\r?\n([\s\S]*))?$/;
const ALLOWED_TRANSITIONS = new Set([
  "pending->launched",
  "launched->running",
  "launched->done",
  "launched->failed",
  "running->blocked",
  "blocked->running",
  "running->question",
  "question->running",
  "question->blocked",
  "blocked->question",
  "running->done",
  "running->failed",
  "running->cancelled",
  "blocked->done",
  "blocked->failed",
  "blocked->cancelled",
  "question->done",
  "question->failed",
  "question->cancelled",
  "pending->cancelled",
  "launched->cancelled",
]);
const COMMAND_OPTIONS = {
  init: ["board", "scope", "overseer-thread", "host", "timezone", "skill-dir", "now"],
  add: ["board", "now"],
  update: ["board", "id", "thread", "client-request-id", "ledger", "max-at", "reason", "now"],
  rebind: ["board", "overseer-thread", "reason", "now"],
  transition: ["board", "id", "to", "reason", "now"],
  ingest: ["board", "id", "position", "now"],
  "next-wake": ["board", "now"],
  "send-check": ["board", "id", "kind"],
  render: ["board", "tz", "now"],
};

function fail(message) {
  throw new Error(message);
}

function requiredText(value, name) {
  if (typeof value !== "string" || value.trim() === "") fail(`${name} must be a non-empty string`);
  return value.trim();
}

function requiredOption(options, name) {
  return requiredText(options[name], `--${name}`);
}

function parseTime(value, name) {
  requiredText(value, name);
  if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) fail(`${name} must include a UTC offset or Z`);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) fail(`${name} must be a valid ISO 8601 time`);
  return new Date(timestamp).toISOString();
}

function commandTime(options) {
  return options.now === undefined ? new Date().toISOString() : parseTime(options.now, "--now");
}

function readText(filePath) {
  try {
    return filePath === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(filePath, "utf8");
  } catch (error) {
    fail(`Cannot read ${filePath === "-" ? "<stdin>" : filePath}: ${error.message}`);
  }
}

function readJson(filePath) {
  const sourceName = filePath === "-" ? "<stdin>" : filePath;
  let parsed;
  try {
    parsed = JSON.parse(readText(filePath));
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
    const commonDir = execFileSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    return path.dirname(commonDir);
  } catch {
    fail("Overseer board state requires a Git worktree");
  }
}

function canonicalPath(filePath) {
  const missingSegments = [];
  let ancestor = path.resolve(filePath);
  while (!fs.existsSync(ancestor)) {
    const parent = path.dirname(ancestor);
    if (parent === ancestor) fail(`Cannot resolve path: ${filePath}`);
    missingSegments.unshift(path.basename(ancestor));
    ancestor = parent;
  }
  try {
    return path.join(fs.realpathSync.native(ancestor), ...missingSegments);
  } catch {
    fail(`Cannot resolve path: ${filePath}`);
  }
}

function validateScope(scope) {
  requiredText(scope, "scope");
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(scope)) {
    fail("scope must contain only letters, numbers, dots, underscores, and hyphens");
  }
  return scope;
}

function requireIgnored(root, boardDir) {
  const relative = path.relative(root, boardDir);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    fail(`Board directory must be inside the Git worktree: ${boardDir}`);
  }
  const probe = `${relative.split(path.sep).join("/")}/probe`;
  const result = spawnSync("git", ["check-ignore", "-q", "--", probe], { cwd: root });
  if (result.error) fail(`Cannot run git check-ignore: ${result.error.message}`);
  if (result.status === 1) fail(`${probe} is not Git-ignored`);
  if (result.status !== 0) fail(`git check-ignore failed with status ${result.status}`);
}

function currentSkillVersion(skillDir) {
  const skillPath = path.join(skillDir, "SKILL.md");
  const source = readText(skillPath);
  const metadata = source.match(/^metadata:\s*\r?\n((?:[ \t]+[^\r\n]*(?:\r?\n|$))+)/m);
  const version = metadata?.[1].match(/^[ \t]+version:\s*["']?([^"'\r\n]+?)["']?\s*$/m);
  if (!version?.[1]?.trim()) fail(`No metadata.version found in ${skillPath}`);
  return version[1].trim();
}

function validateTimeZone(timeZone) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
  } catch {
    fail(`Unknown IANA time zone: ${timeZone}`);
  }
  return timeZone;
}

function boardJsonPath(boardDir) {
  return path.join(boardDir, "board.json");
}

function saveBoard(boardDir, state, timestamp) {
  fs.mkdirSync(boardDir, { recursive: true });
  state.updated_at = timestamp;
  const filePath = boardJsonPath(boardDir);
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
  fs.renameSync(temporaryPath, filePath);
}

function loadBoard(boardDir) {
  const filePath = boardJsonPath(boardDir);
  if (!fs.existsSync(filePath)) fail(`No overseer board exists at ${filePath}`);
  const state = readJson(filePath);
  if (state.version !== STATE_VERSION) {
    fail(`Unsupported board version ${state.version} in ${filePath}; this script supports ${STATE_VERSION}`);
  }
  if (!Array.isArray(state.rows)) fail(`Board has no rows array: ${filePath}`);
  return state;
}

function findRow(state, id) {
  const row = state.rows.find((candidate) => candidate.id === id);
  if (!row) fail(`Unknown order id: ${id}`);
  return row;
}

function printJson(value) {
  console.log(JSON.stringify(value));
}

function parseArguments(command, args) {
  const allowed = new Set(COMMAND_OPTIONS[command]);
  const options = {};
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (!argument.startsWith("--")) {
      positional.push(argument);
      continue;
    }
    const name = argument.slice(2);
    if (!allowed.has(name)) fail(`${command} does not accept --${name}`);
    if (Object.hasOwn(options, name)) fail(`${command} accepts --${name} only once`);
    if (index + 1 >= args.length) fail(`--${name} requires a value`);
    options[name] = args[index + 1];
    index += 1;
  }
  requiredOption(options, "board");
  return { options, positional };
}

function initializeBoard(options, positional) {
  if (positional.length !== 0) fail("Usage: init --board <dir> --scope <s> --overseer-thread <id>");
  const root = repositoryRoot();
  const scope = validateScope(requiredOption(options, "scope"));
  const boardDir = path.resolve(requiredOption(options, "board"));
  const expectedDir = path.resolve(root, ".artifacts", scope, "overseer");
  const canonicalBoardDir = canonicalPath(boardDir);
  const canonicalExpectedDir = canonicalPath(expectedDir);
  const boardMatches = process.platform === "win32"
    ? canonicalBoardDir.toLowerCase() === canonicalExpectedDir.toLowerCase()
    : canonicalBoardDir === canonicalExpectedDir;
  if (!boardMatches) fail(`Board directory must be ${expectedDir}`);
  if (fs.existsSync(boardJsonPath(boardDir))) fail(`Board already exists at ${boardJsonPath(boardDir)}`);
  requireIgnored(root, expectedDir);

  const skillDir = path.resolve(options["skill-dir"] || DEFAULT_SKILL_DIR);
  const version = currentSkillVersion(skillDir);
  const host = options.host || "generic";
  if (!HOSTS.has(host)) fail("--host must be t3, claude-code, or generic");
  const timeZone = options.timezone === undefined ? null : validateTimeZone(options.timezone);
  const timestamp = commandTime(options);
  const rulesPath = path.join(boardDir, `rules-v${version.replace(/^v/, "")}.md`);
  fs.mkdirSync(path.join(boardDir, "tasks"), { recursive: true });
  fs.mkdirSync(path.join(boardDir, "inbox"), { recursive: true });
  fs.copyFileSync(path.join(skillDir, "assets", "rules.md"), rulesPath, fs.constants.COPYFILE_EXCL);
  const state = {
    version: STATE_VERSION,
    scope,
    overseer_thread: requiredOption(options, "overseer-thread"),
    overseer_threads_history: [],
    host,
    timezone: timeZone,
    skill_version: version,
    rows: [],
    created_at: timestamp,
    updated_at: timestamp,
  };
  saveBoard(boardDir, state, timestamp);
  printJson({ board: boardJsonPath(boardDir), rules: rulesPath, version });
}

function addRow(options, positional) {
  if (positional.length !== 1) fail("Usage: add --board <dir> [--now <ISO>] <row.json|->");
  const boardDir = path.resolve(options.board);
  const state = loadBoard(boardDir);
  const input = readJson(positional[0]);
  const id = requiredText(input.id, "row.id");
  if (!/^[a-z0-9-]+$/.test(id)) fail("row.id must match [a-z0-9-]+");
  if (state.rows.some((row) => row.id === id)) fail(`Order id already exists: ${id}`);
  if (!Object.hasOwn(input, "thread") || (input.thread !== null && typeof input.thread !== "string")) {
    fail("row.thread must be a string or null");
  }
  const timestamp = commandTime(options);
  const row = {
    id,
    goal: requiredText(input.goal, "row.goal"),
    thread: input.thread,
    expected_at: parseTime(input.expected_at, "row.expected_at"),
    max_at: parseTime(input.max_at, "row.max_at"),
    status: "pending",
    created_at: timestamp,
    last_report_at: null,
    review: null,
    usage: null,
  };
  for (const field of ["wave", "client_request_id", "ledger"]) {
    if (Object.hasOwn(input, field)) row[field] = input[field];
  }
  state.rows.push(row);
  saveBoard(boardDir, state, timestamp);
  printJson(row);
}

function updateRow(options, positional) {
  if (positional.length !== 0) fail("Usage: update --board <dir> --id <id> [--thread <id>] [--max-at <ISO> --reason <text>]");
  const boardDir = path.resolve(options.board);
  const state = loadBoard(boardDir);
  const row = findRow(state, requiredOption(options, "id"));
  const timestamp = commandTime(options);
  let changed = false;
  const fields = { thread: "thread", "client-request-id": "client_request_id", ledger: "ledger" };
  for (const [option, field] of Object.entries(fields)) {
    if (options[option] === undefined) continue;
    row[field] = requiredText(options[option], `--${option}`);
    changed = true;
  }
  if (options["max-at"] !== undefined) {
    const extended = parseTime(options["max-at"], "--max-at");
    const reason = requiredOption(options, "reason");
    if (Date.parse(extended) <= Date.parse(row.max_at)) fail("--max-at must be later than the current max_at");
    row.extensions ||= [];
    row.extensions.push({ from: row.max_at, to: extended, reason, at: timestamp });
    row.max_at = extended;
    changed = true;
  } else if (options.reason !== undefined) {
    fail("--reason requires --max-at");
  }
  if (!changed) fail("update requires at least one row fact or --max-at");
  saveBoard(boardDir, state, timestamp);
  printJson(row);
}

function rebindBoard(options, positional) {
  if (positional.length !== 0) fail("Usage: rebind --board <dir> --overseer-thread <id> [--reason <text>]");
  const boardDir = path.resolve(options.board);
  const state = loadBoard(boardDir);
  state.overseer_threads_history ||= [];
  state.overseer_threads_history.push(state.overseer_thread);
  state.overseer_thread = requiredOption(options, "overseer-thread");
  if (options.reason !== undefined) state.overseer_thread_rebind_reason = requiredText(options.reason, "--reason");
  saveBoard(boardDir, state, commandTime(options));
  printJson({ overseer_thread: state.overseer_thread, overseer_threads_history: state.overseer_threads_history });
}

function applyTransition(row, to, reason) {
  if (!STATUSES.has(to)) fail(`Unknown status: ${to}`);
  const from = row.status;
  if (TERMINAL_STATUSES.has(from) && to === "running") {
    if (typeof reason !== "string" || !/^(?:rework|resume):\s*\S/.test(reason)) {
      fail(`Transition ${from} -> running requires --reason rework:<text> or resume:<text>`);
    }
  } else if (!ALLOWED_TRANSITIONS.has(`${from}->${to}`)) {
    fail(`Illegal transition: ${from} -> ${to}`);
  }
  row.status = to;
  if (reason !== undefined) row.reason = requiredText(reason, "--reason");
}

function transitionRow(options, positional) {
  if (positional.length !== 0) fail("Usage: transition --board <dir> --id <id> --to <status> [--reason <text>]");
  const boardDir = path.resolve(options.board);
  const state = loadBoard(boardDir);
  const row = findRow(state, requiredOption(options, "id"));
  applyTransition(row, requiredOption(options, "to"), options.reason);
  saveBoard(boardDir, state, commandTime(options));
  printJson(row);
}

function parseReport(source, expectedId) {
  const match = source.match(REPORT_PATTERN);
  if (!match) fail("Report must start with <KIND> <order id>: <one-line summary>");
  const [, kind, id, summary, body = ""] = match;
  if (id !== expectedId) fail(`Report id ${id} does not match --id ${expectedId}`);
  return { kind, id, summary: requiredText(summary, "report summary"), body, source };
}

function finalField(body, name) {
  const pattern = new RegExp(`^${name}:[ \\t]*([^\\r\\n]*?)[ \\t]*$`, "m");
  return body.match(pattern)?.[1];
}

function parseFinal(report) {
  const outcome = finalField(report.body, "Outcome");
  if (outcome !== "done" && outcome !== "failed") fail("FINAL requires Outcome: done or Outcome: failed");
  const review = finalField(report.body, "Review");
  if (review !== undefined && !/^\S+ (?:pass|fail) \S.*$/.test(review)) {
    fail("FINAL Review must be <family> <pass|fail> <note>");
  }
  const usage = finalField(report.body, "Usage");
  if (usage !== undefined && usage.trim() === "") fail("FINAL Usage must not be empty");
  return { outcome, review, usage };
}

function reportPosition(value) {
  if (value === undefined) return "?";
  if (!/^[1-9]\d*$/.test(value)) fail("--position must be a positive integer");
  return value;
}

function appendTaskReport(boardDir, report, receivedAt, position) {
  const tasksDir = path.join(boardDir, "tasks");
  fs.mkdirSync(tasksDir, { recursive: true });
  const taskPath = path.join(tasksDir, `${report.id}.md`);
  const verbatim = report.kind === "FINAL" || report.kind === "BLOCKED" || report.kind === "RELAY";
  const content = verbatim
    ? report.source
    : `${receivedAt} ${report.kind} pos ${position}: ${report.summary}\n`;
  let separator = "";
  if (fs.existsSync(taskPath)) {
    const previous = fs.readFileSync(taskPath, "utf8");
    if (previous.length > 0 && !previous.endsWith("\n")) separator = "\n";
  }
  fs.appendFileSync(taskPath, separator + content, "utf8");
}

function ingestReport(options, positional) {
  if (positional.length !== 1) fail("Usage: ingest --board <dir> --id <id> [--position <n>] <report.md|->");
  const boardDir = path.resolve(options.board);
  const state = loadBoard(boardDir);
  const id = requiredOption(options, "id");
  const row = findRow(state, id);
  const report = parseReport(readText(positional[0]), id);
  const final = report.kind === "FINAL" ? parseFinal(report) : null;
  if (report.kind === "ACK" && row.status !== "running") applyTransition(row, "running");
  if (report.kind === "QUESTION" && row.status !== "question" && row.status !== "blocked") {
    applyTransition(row, "question");
  }
  if (report.kind === "BLOCKED" && row.status !== "blocked") applyTransition(row, "blocked");
  if (final) applyTransition(row, final.outcome);
  const timestamp = commandTime(options);
  row.last_report_at = timestamp;
  if (final?.review !== undefined) row.review = final.review;
  if (final?.usage !== undefined) row.usage = final.usage;
  saveBoard(boardDir, state, timestamp);
  appendTaskReport(boardDir, report, timestamp, reportPosition(options.position));
  printJson({ id, kind: report.kind, status: row.status });
}

function nextWake(options, positional) {
  if (positional.length !== 0) fail("Usage: next-wake --board <dir> [--now <ISO>]");
  if (options.now !== undefined) parseTime(options.now, "--now");
  const state = loadBoard(path.resolve(options.board));
  const candidates = state.rows.filter((row) => !TERMINAL_STATUSES.has(row.status));
  candidates.sort((left, right) => Date.parse(left.max_at) - Date.parse(right.max_at));
  const nearest = candidates[0];
  printJson(nearest ? { wake_at: nearest.max_at, id: nearest.id, reason: "max" } : { wake_at: null });
}

function sendCheck(options, positional) {
  if (positional.length !== 0) fail("Usage: send-check --board <dir> --id <id> --kind <kind>");
  const kind = requiredOption(options, "kind");
  if (!SEND_KINDS.has(kind)) fail("--kind must be order, answer, rework, resume, or cancel");
  const state = loadBoard(path.resolve(options.board));
  const id = requiredOption(options, "id");
  const row = state.rows.find((candidate) => candidate.id === id);
  if (!row) {
    printJson({ allowed: false, reason: `Unknown order id: ${id}` });
    process.exitCode = 3;
    return;
  }
  if (TERMINAL_STATUSES.has(row.status) && kind !== "rework" && kind !== "resume") {
    printJson({ allowed: false, reason: `Order ${id} is terminal (${row.status}); only rework or resume is allowed` });
    process.exitCode = 3;
    return;
  }
  printJson({ allowed: true });
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function zonedParts(timestamp, timeZone) {
  const date = new Date(timestamp);
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of formatter.formatToParts(date)) parts[part.type] = part.value;
  return parts;
}

function formatTime(timestamp, timeZone) {
  if (!timestamp) return "-";
  if (!timeZone) return `${timestamp.slice(0, 10)} ${timestamp.slice(11, 16)} Z`;
  const date = new Date(timestamp);
  const parts = zonedParts(timestamp, timeZone);
  const localAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  const offset = Math.round((localAsUtc - Math.floor(date.getTime() / 60000) * 60000) / 60000);
  const sign = offset < 0 ? "-" : "+";
  const absoluteOffset = Math.abs(offset);
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} UTC${sign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`;
}

function markdownCell(value) {
  return String(value ?? "-").replaceAll("|", "\\|").replaceAll("\n", " ");
}

function renderBoard(options, positional) {
  if (positional.length !== 0) fail("Usage: render --board <dir> [--tz <IANA>] [--now <ISO>]");
  const boardDir = path.resolve(options.board);
  const state = loadBoard(boardDir);
  const timeZone = options.tz === undefined ? state.timezone : validateTimeZone(options.tz);
  const timestamp = commandTime(options);
  const lines = [
    `# Overseer board: ${state.scope}`,
    "",
    `- Overseer thread: ${state.overseer_thread}`,
    `- Host: ${state.host}`,
    `- Skill version: ${state.skill_version}`,
    `- Rendered: ${formatTime(timestamp, timeZone)}`,
    "",
    "| ID | Status | Thread | Expected | Maximum | Last report | Extensions | Review | Goal |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const row of state.rows) {
    lines.push(`| ${markdownCell(row.id)} | ${row.status} | ${markdownCell(row.thread)} | ${formatTime(row.expected_at, timeZone)} | ${formatTime(row.max_at, timeZone)} | ${formatTime(row.last_report_at, timeZone)} | ${row.extensions?.length ?? 0} | ${markdownCell(row.review)} | ${markdownCell(row.goal)} |`);
  }
  const outputPath = path.join(boardDir, "board.md");
  fs.writeFileSync(outputPath, `${lines.join("\n")}\n`, "utf8");
  printJson({ path: outputPath });
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!Object.hasOwn(COMMAND_OPTIONS, command)) {
    fail("Usage: init|add|update|rebind|transition|ingest|next-wake|send-check|render --board <dir> [options]");
  }
  const { options, positional } = parseArguments(command, args);
  if (command === "init") return initializeBoard(options, positional);
  if (command === "add") return addRow(options, positional);
  if (command === "update") return updateRow(options, positional);
  if (command === "rebind") return rebindBoard(options, positional);
  if (command === "transition") return transitionRow(options, positional);
  if (command === "ingest") return ingestReport(options, positional);
  if (command === "next-wake") return nextWake(options, positional);
  if (command === "send-check") return sendCheck(options, positional);
  return renderBoard(options, positional);
}

try {
  main();
} catch (error) {
  console.error(`ERROR: ${error.message}`);
  process.exitCode = 1;
}
