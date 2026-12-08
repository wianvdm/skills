// Per-run adapter usage and deterministic lease/ledger summaries.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { loadAdapters } from "./harness.mjs";
import { readHistory } from "./history.mjs";
import { listLeases } from "./leases.mjs";
import { listSessions, readSession } from "./sessions.mjs";
import { SKILL_DIR, registryOf, toIso, warn } from "./state.mjs";

const UNKNOWN = "unknown";
const USAGE_FIELDS =["turns", "cache_write", "cache_read", "input", "output"];

function hostThread(session) {
  return session?.harness?.host_thread ?? session?.harness?.key ?? null;
}

export async function readSessionUsage(session, threadId, { since, until } = {}) {
  if (!threadId) return { usage: null, usage_source: "no thread" };
  if (!session) return { usage: null, usage_source: "no session" };
  const harnessId = session.harness?.surface ?? session.harness?.id;
  if (!harnessId) return { usage: null, usage_source: "no harness" };
  try {
    const harness = loadAdapters(SKILL_DIR).find((adapter) => adapter.id === harnessId);
    const reader = harness?.usage?.reader;
    if (!reader) return { usage: null, usage_source: harness?.usage?.reason ?? `${harnessId} exposes no per-thread usage to this skill` };
    const module = await import(pathToFileURL(join(SKILL_DIR, "adapters", `${reader}.mjs`)).href);
    const usage = await module.readThreadUsage(threadId, { since, until });
    if (!usage) return { usage: null, usage_source: `${reader} usage unavailable for thread ${threadId}` };
    const boundaryNote = since && usage.started_at < since ? " (includes pre-session items from boundary turns)" : "";
    return { usage, usage_source: `${reader}${boundaryNote}` };
  } catch (error) {
    return { usage: null, usage_source: `could not read usage for harness ${harnessId}: ${error.message}` };
  }
}

function terminalOutcome(task) {
  if (task.state === "succeeded") return "done";
  if (task.state === "failed") return "failed";
  if (task.state === "cancelled" || (task.state === "timed_out" && task.stop_confirmed_at)) return "cancelled";
  return null;
}

export function ledgerSummary(context, session) {
  const tasks = {};
  const pending = new Set();
  const running = new Set();
  const terminal = new Map();
  let attempts = 0;
  for (const path of session.ledgers ?? []) {
    let ledger;
    try {
      ledger = JSON.parse(readFileSync(path, "utf8"));
      if (!Array.isArray(ledger.tasks)) throw new Error("tasks is not an array");
    } catch (error) {
      warn(context, `could not read session ledger ${path}: ${error.message}`);
      continue;
    }
    for (const task of ledger.tasks) {
      tasks[task.state] = (tasks[task.state] ?? 0) + 1;
      attempts += task.attempt ?? 0;
      if (task.state === "pending") pending.add(task.packet.id);
      if (task.state === "running" || task.state === "blocked") running.add(task.packet.id);
      const outcome = terminalOutcome(task);
      const key = task.lease || task.packet.id;
      if (outcome && !terminal.has(key)) terminal.set(key, outcome);
    }
  }
  return { tasks, attempts, pending: [...pending], running: [...running], terminal };
}

export function terminalLeaseOutcome(summary, lease) {
  if (summary.pending.includes(lease.task) || summary.running.includes(lease.task)) return null;
  return summary.terminal.get(lease.lease_id) ?? summary.terminal.get(lease.task) ?? null;
}

function activeInvariant(context, session, summary) {
  const releasable = [];
  const held = [];
  const leases = registryOf(context).pools.flatMap(({ pool }) => listLeases(context, pool))
    .filter((lease) => lease.session === session.id);
  for (const lease of leases) (terminalLeaseOutcome(summary, lease) ? releasable : held).push(lease.lease_id);
  return { pending: summary.pending, running: summary.running, releasable, held };
}

function latestRun(records, sessionId) {
  return records.filter((record) => record.event === "run" && (!sessionId || record.session === sessionId)).at(-1) ?? null;
}

function sessionFromRun(run) {
  return {
    id: run.session,
    created_at: run.started_at,
    ledgers: run.ledgers,
    harness: run.harness ? { id: run.harness, surface: run.surface, host_thread: run.host_thread } : null,
  };
}

export function sessionForRelease(context, sessionId) {
  const active = readSession(context, sessionId);
  if (active) return active;
  const run = latestRun(readHistory(context.historyDir, "runs").records, sessionId);
  return run ? sessionFromRun(run) : null;
}

function reportSubject(context, sessionId) {
  if (sessionId) {
    const active = readSession(context, sessionId);
    if (active) return { active, run: null };
    const run = latestRun(readHistory(context.historyDir, "runs").records, sessionId);
    if (run) return { active: null, run };
    throw new Error(`unknown session ${sessionId}`);
  }
  const active = listSessions(context).sort((left, right) => Date.parse(right.updated_at) - Date.parse(left.updated_at))[0] ?? null;
  if (active) return { active, run: null };
  const run = latestRun(readHistory(context.historyDir, "runs").records);
  if (run) return { active: null, run };
  throw new Error("no session to report");
}

function shown(tokens) {
  return tokens ?? UNKNOWN;
}

function childSummary(records, attempts) {
  const known = {};
  const children = {
    dispatches: 0,
    releases: 0,
    waits: 0,
    attempts,
    turns: 0,
    cache_write: 0,
    cache_read: 0,
    input: 0,
    output: 0,
    with_usage: 0,
    without_usage: 0,
  };
  for (const record of records) {
    if (record.event === "acquire" && record.lease_id) children.dispatches++;
    if (record.event === "wait") children.waits++;
    if (record.event !== "release") continue;
    children.releases++;
    if (!record.usage) {
      children.without_usage++;
      continue;
    }
    children.with_usage++;
    for (const field of USAGE_FIELDS) {
      if (typeof record.usage[field] === "number") known[field] = (known[field] ?? 0) + record.usage[field];
    }
  }
  for (const field of USAGE_FIELDS) children[field] = known[field] ?? (children.with_usage > 0 ? UNKNOWN : 0);
  return children;
}

function orchestratorSummary(usage) {
  if (!usage) return null;
  return {
    round_trips: usage.tool_calls,
    turns: usage.turns,
    cache_write: shown(usage.cache_write),
    cache_read: shown(usage.cache_read),
    input: shown(usage.input),
    output: shown(usage.output),
    incomplete: usage.incomplete,
  };
}

function orchestratorUsage(session, threadId, options) {
  const harnessId = session?.harness?.surface ?? session?.harness?.id;
  if (threadId || !harnessId) return readSessionUsage(session, threadId, options);
  try {
    const harness = loadAdapters(SKILL_DIR).find((adapter) => adapter.id === harnessId);
    if (harness && !harness.usage.reader) return { usage: null, usage_source: harness.usage.reason };
  } catch {
    // The regular reader below supplies the unavailable reason.
  }
  return readSessionUsage(session, threadId, options);
}

export async function reportSession(context, { sessionId } = {}) {
  const { active, run } = reportSubject(context, sessionId);
  const session = active ?? sessionFromRun(run);
  const endedAt = active ? toIso(context.now) : run.ended_at;
  const ledger = active ? ledgerSummary(context, session) : { tasks: run.tasks, attempts: run.attempts };
  const history = readHistory(context.historyDir, "leases", { from: session.created_at }).records
    .filter((record) => record.session === session.id);
  const { usage, usage_source } = await orchestratorUsage(session, hostThread(session), { since: session.created_at, until: endedAt });
  const result = {
    session: session.id,
    wall_s: Math.max(0, (Date.parse(endedAt) - Date.parse(session.created_at)) / 1000),
    orchestrator: orchestratorSummary(usage),
    children: childSummary(history, ledger.attempts),
    tasks: ledger.tasks,
    invariant: active ? activeInvariant(context, session, ledger) : run.invariant,
    usage_source,
  };
  if (context.warnings.length > 0) result.warnings = context.warnings;
  return result;
}
