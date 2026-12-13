// Sessions: one file per orchestrating conversation, holding its preset, mode, own overrides and pause.

import { randomBytes } from "node:crypto";
import { closeSync, openSync, statSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";

import { BUSY_CODES, isObject, isValidDate, listStateKeys, pauseMs, readStateFile, removeStateFile, stateFileName, stateFilePath, toIso, warn, writeStateFile } from "./state.mjs";

export const MODES = ["fast", "balanced", "cheap"];
export const DEFAULT_MODE = "balanced";
export const SESSION_PACE_ACTIONS = ["ask", "fallback", "wait", "force"];
const FOLDER = "sessions";
const SESSION_ID_BYTES = 4;
const LOCK_RETRY_MS = 20;
const LOCK_TIMEOUT_MS = 5000;
const LOCK_STALE_MS = 10000;

function sessionPath(context, id) {
  return stateFilePath(context, FOLDER, id);
}

function isValidSession(session) {
  return typeof session.id === "string" && typeof session.preset === "string" && MODES.includes(session.mode)
    && isValidDate(session.created_at) && isValidDate(session.updated_at) && isObject(session.overrides)
    && (session.approvals === undefined || isObject(session.approvals))
    && (session.pace_ahead === undefined || SESSION_PACE_ACTIONS.includes(session.pace_ahead))
    && (session.snapshot === undefined || isObject(session.snapshot))
    && (session.preset_hash === undefined || typeof session.preset_hash === "string")
    && (session.ledgers === undefined || (Array.isArray(session.ledgers) && session.ledgers.every((path) => typeof path === "string")));
}

// A pause with a resume_at ends at that time; one without stays until it is lifted.
function isPauseOver(context, paused) {
  return Boolean(paused?.resume_at) && Date.parse(paused.resume_at) <= context.now;
}

export function readSession(context, id) {
  const path = sessionPath(context, id);
  const session = readStateFile(context, path);
  if (!session) return null;
  if (!isValidSession(session)) {
    warn(context, `ignored malformed ${path}`);
    return null;
  }
  if (session.paused != null && !isObject(session.paused)) {
    warn(context, `ignored malformed paused in ${path}`);
    session.paused = null;
  }
  if (isPauseOver(context, session.paused)) session.paused = null;
  return session;
}

export function requireSession(context, id) {
  if (!id) throw new Error("--session is required");
  const session = readSession(context, id);
  if (!session) throw new Error(`unknown session ${id}`);
  return session;
}

export function createSession(context, { preset, mode, snapshot, harness }) {
  if (!snapshot) throw new Error("createSession requires a snapshot");
  const at = toIso(context.now);
  const session = {
    id: randomBytes(SESSION_ID_BYTES).toString("hex"),
    preset,
    mode,
    created_at: at,
    updated_at: at,
    overrides: {},
    paused: null,
    ...(harness ? { harness } : {}),
    snapshot,
    preset_hash: snapshot.hash,
  };
  writeStateFile(sessionPath(context, session.id), session);
  return session;
}

function lockPath(context, id) {
  return join(dirname(sessionPath(context, id)), stateFileName(id).replace(/\.json$/, ".lock"));
}

function removeStaleLock(path) {
  try {
    if (Date.now() - statSync(path).mtimeMs > LOCK_STALE_MS) unlinkSync(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

function acquireSessionLock(context, id) {
  const path = lockPath(context, id);
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      // context.openLock replaces the open in tests.
      const descriptor = (context.openLock ?? openSync)(path, "wx");
      closeSync(descriptor);
      return;
    } catch (error) {
      if (error.code !== "EEXIST" && !BUSY_CODES.includes(error.code)) throw new Error(`could not lock session ${id}: ${error.message}`);
      try {
        removeStaleLock(path);
      } catch (staleError) {
        if (!BUSY_CODES.includes(staleError.code)) throw new Error(`could not lock session ${id}: ${staleError.message}`);
      }
      if (Date.now() >= deadline) throw new Error(`could not lock session ${id}`);
      pauseMs(LOCK_RETRY_MS);
    }
  }
}

// The lock covers the re-read, change and atomic write, so concurrent updates start from each other's result.
export function updateSession(context, id, change) {
  requireSession(context, id);
  acquireSessionLock(context, id);
  try {
    const session = requireSession(context, id);
    change(session);
    session.updated_at = toIso(context.now);
    writeStateFile(sessionPath(context, id), session);
    return session;
  } finally {
    unlinkSync(lockPath(context, id));
  }
}

export function registerSessionLedger(context, id, path) {
  updateSession(context, id, (session) => {
    session.ledgers ??= [];
    if (!session.ledgers.includes(path)) session.ledgers.push(path);
  });
}

export function deleteSession(context, id) {
  return removeStateFile(sessionPath(context, id));
}

export function listSessions(context) {
  return listStateKeys(context, FOLDER).flatMap((id) => readSession(context, id) ?? []);
}

export function activeSessionOverrides(context, session) {
  return Object.entries(session?.overrides ?? {}).flatMap(([key, entry]) => {
    if (!isObject(entry)) {
      warn(context, `ignored malformed override for ${key} in ${sessionPath(context, session.id)}`);
      return [];
    }
    const hasExpiry = entry.expires_at !== null && entry.expires_at !== undefined;
    if (hasExpiry && !isValidDate(entry.expires_at)) {
      warn(context, `ignored override for ${key} with invalid expires_at in ${sessionPath(context, session.id)}`);
      return [];
    }
    const expiresMs = hasExpiry ? Date.parse(entry.expires_at) : null;
    if (expiresMs !== null && expiresMs <= context.now) return [];
    return [{ key, level: entry.level, setAt: entry.set_at, expiresMs, duration: entry.duration ?? null, reason: entry.reason ?? "" }];
  });
}

// Approvals given to this session alone (a reserve it raised with `here`); same shape as the machine-wide ones.
export function readSessionApproval(context, session, pool) {
  const approval = session?.approvals?.[pool];
  if (!approval) return null;
  if (!isValidDate(approval.until) || !isValidDate(approval.at)) {
    warn(context, `ignored malformed approval for ${pool} in session ${session.id}`);
    return null;
  }
  const untilMs = Date.parse(approval.until);
  return untilMs > context.now ? { ...approval, untilMs } : null;
}

export function activeSessionApprovals(context, session) {
  return Object.keys(session?.approvals ?? {}).flatMap((pool) => {
    const approval = readSessionApproval(context, session, pool);
    return approval ? [{ pool, at: approval.at, until: approval.until }] : [];
  });
}

export function writeSessionApproval(context, id, pool, approval) {
  updateSession(context, id, (session) => {
    session.approvals = { ...session.approvals, [pool]: approval };
  });
}
