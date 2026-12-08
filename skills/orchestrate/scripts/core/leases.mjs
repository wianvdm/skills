// Machine-wide leases: one file per pool slot, created exclusively (wx) so concurrent processes cannot share a slot.
// Expired or malformed slots are reclaimed by renaming them aside; only one racer can win the rename.

import { closeSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

import { BUSY_CODES, MINUTE_MS, SCHEMA_VERSION, isObject, isValidDate, pauseMs, toIso, warn, writeStateFile } from "./state.mjs";

export const NOT_FOUND = "not found";
export const BUSY = "busy";
const FOLDER = "leases";
const SLOT_SUFFIX = ".json";
const RECLAIM_SUFFIX = ".reclaim";
const RECLAIMING_SUFFIX = ".reclaiming";
const LEASE_FILE_PATTERN = /^(\d+)\.json(?:\.[^.]+\.reclaim)?$/;
const LEASE_ID_PATTERN = /^(.+)\.(\d+)\.([0-9a-f]{8})$/;
const LEASE_ID_BYTES = 4;
const RECLAIM_ATTEMPTS = 5;
const RECLAIM_BACKOFF_MS = 20;
const SLOT_LOCK_RETRY_MS = 20;
const SLOT_LOCK_WAIT_MS = 2000;
const RECLAIM_STALE_MS = 5000;
// A slot is created, then written: an unreadable file this young may be a claim still in progress.
const IN_PROGRESS_GRACE_MS = 5000;

function poolDirectory(context, pool) {
  return join(context.stateDir, FOLDER, encodeURIComponent(pool.toLowerCase()));
}

function slotPath(context, pool, slot) {
  return join(poolDirectory(context, pool), `${slot}${SLOT_SUFFIX}`);
}

function isValidLease(lease) {
  return isObject(lease) && Number.isInteger(lease.schema) && typeof lease.lease_id === "string" && isValidDate(lease.expires_at);
}

// State is one of: missing, live, expired, malformed (old enough to reclaim), busy (unreadable now or too young to judge).
function inspect(context, path) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return { state: error.code === "ENOENT" ? "missing" : "busy" };
  }
  let lease = null;
  try {
    lease = JSON.parse(text);
  } catch {
    lease = null;
  }
  if (!isValidLease(lease)) return { state: isRecent(path) ? "busy" : "malformed" };
  if (lease.schema > SCHEMA_VERSION) throw new Error(`${path} has schema ${lease.schema}, newer than the supported ${SCHEMA_VERSION}`);
  return { state: Date.parse(lease.expires_at) > context.now ? "live" : "expired", lease };
}

function isRecent(path) {
  try {
    return Date.now() - statSync(path).mtimeMs < IN_PROGRESS_GRACE_MS;
  } catch {
    return true;
  }
}

function tryCreate(path, lease) {
  try {
    writeFileSync(path, `${JSON.stringify(lease, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    return true;
  } catch (error) {
    if (error.code === "EEXIST" || BUSY_CODES.includes(error.code)) return false;
    throw error;
  }
}

// Returns { tombstone } on success; { busy: true } when the file stayed locked through every retry; {} when it is gone.
// context.renameFile replaces the rename in tests.
function moveAside(context, path) {
  const rename = context.renameFile ?? renameSync;
  const tombstone = `${path}.${randomBytes(LEASE_ID_BYTES).toString("hex")}.reclaim`;
  for (let attempt = 1; attempt <= RECLAIM_ATTEMPTS; attempt++) {
    try {
      rename(path, tombstone);
      return { tombstone };
    } catch (error) {
      if (error.code === "ENOENT") return {};
      if (!BUSY_CODES.includes(error.code)) throw error;
      pauseMs(RECLAIM_BACKOFF_MS * attempt);
    }
  }
  return { busy: true };
}

// Hard-links the moved file back into its slot, retrying while the slot is locked.
// Returns restored, taken (the slot has a new holder), gone (a racing rename moved the tombstone on, see takeAside)
// or unlinked (any other error, or locked through every retry: the caller recreates the slot instead).
// context.linkFile replaces the link in tests.
function linkBack(context, tombstone, path) {
  const link = context.linkFile ?? linkSync;
  for (let attempt = 1; attempt <= RECLAIM_ATTEMPTS; attempt++) {
    try {
      link(tombstone, path);
      return "restored";
    } catch (error) {
      if (error.code === "ENOENT") return "gone";
      if (error.code === "EEXIST") return "taken";
      if (!BUSY_CODES.includes(error.code)) return "unlinked";
      pauseMs(RECLAIM_BACKOFF_MS * attempt);
    }
  }
  return "unlinked";
}

// The fallback when linking fails: an exclusive create (wx) of the moved content, so a new holder is never overwritten.
// A slot this created but could not fill is removed again: a partial file would be reclaimed as malformed and free the slot.
// context.writeSlot replaces the write in tests.
function recreateFrom(context, tombstone, path) {
  let content;
  try {
    content = readFileSync(tombstone);
  } catch (error) {
    return error.code === "ENOENT" ? "gone" : "failed";
  }
  let descriptor;
  try {
    descriptor = openSync(path, "wx");
  } catch (error) {
    return error.code === "EEXIST" ? "taken" : "failed";
  }
  let written = true;
  try {
    (context.writeSlot ?? writeSync)(descriptor, content);
  } catch {
    written = false;
  } finally {
    closeSync(descriptor);
  }
  if (written) return "restored";
  rmSync(path, { force: true });
  return "failed";
}

// Puts a file back that was moved aside by mistake. A slot taken again meanwhile keeps its new holder: the moved file is dropped.
// A failed restore leaves the moved file where it is and says so: it still holds a live lease.
function restore(context, tombstone, path) {
  let outcome = linkBack(context, tombstone, path);
  if (outcome === "unlinked") outcome = recreateFrom(context, tombstone, path);
  if (outcome === "gone") return;
  if (outcome === "failed") {
    warn(context, `could not put slot ${path} back; the moved lease is still at ${tombstone}`);
    return;
  }
  if (outcome === "taken") warn(context, `slot ${path} was taken again while a lease was moved aside; the moved lease was dropped`);
  rmSync(tombstone, { force: true });
}

// Renames a slot aside and keeps that only when its content passes `accept`; otherwise it is put back.
// Returns { taken, busy }. A moved file that cannot be read is put back and reported busy: its content is unknown.
// On Windows two processes renaming the same file at once can both succeed: the file ends up at the later one's tombstone and
// the earlier one's is empty. The earlier one lost the race and must leave the file alone.
export function takeAside(context, path, accept) {
  const { tombstone, busy = false } = moveAside(context, path);
  if (!tombstone) return { taken: false, busy };
  const moved = inspect(context, tombstone);
  if (moved.state === "missing") return { taken: false, busy: false };
  if (moved.state === "busy") {
    restore(context, tombstone, path);
    return { taken: false, busy: true };
  }
  if (!accept(moved, tombstone)) {
    restore(context, tombstone, path);
    return { taken: false, busy: false };
  }
  if (isReclaimable(moved)) removeExpiredFile(context, tombstone);
  else rmSync(tombstone, { force: true });
  return { taken: true, busy: false };
}

// Only the marker holder may reclaim and refill a slot. A contender takes aside a stale marker,
// never unlinks it, so a fresh marker that wins the race is put back.
export function withReclaimLock(context, path, reclaim) {
  const marker = `${path}${RECLAIMING_SUFFIX}`;
  for (;;) {
    try {
      writeFileSync(marker, "", { flag: "wx" });
      break;
    } catch (error) {
      if (error.code !== "EEXIST" && !BUSY_CODES.includes(error.code)) throw error;
      if (error.code !== "EEXIST" || !removeStaleMarker(context, marker)) return { locked: false };
    }
  }
  try {
    return { locked: true, value: reclaim() };
  } finally {
    rmSync(marker, { force: true });
  }
}

// Renew and release wait briefly for one another; reclaim on claim still skips a locked slot immediately.
function withReclaimLockRetry(context, path, reclaim) {
  const deadline = Date.now() + SLOT_LOCK_WAIT_MS;
  for (;;) {
    const outcome = withReclaimLock(context, path, reclaim);
    if (outcome.locked) return outcome;
    context.slotLockBusy?.(path);
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) return outcome;
    pauseMs(Math.min(SLOT_LOCK_RETRY_MS, remainingMs));
  }
}

function removeStaleMarker(context, marker) {
  if (!isStaleMarker(marker)) return false;
  return takeAside(context, marker, (_moved, tombstone) => isStaleMarker(tombstone)).taken;
}

function isStaleMarker(path) {
  try {
    return Date.now() - statSync(path).mtimeMs > RECLAIM_STALE_MS;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function isReclaimable({ state }) {
  return state === "expired" || state === "malformed";
}

function removeExpiredFile(context, path) {
  try {
    (context.removeFile ?? rmSync)(path, { force: true });
  } catch (error) {
    if (error.code === "ENOENT" || BUSY_CODES.includes(error.code)) return;
    error.statePath = path;
    throw error;
  }
}

// Revision 32 pre-check: a missing slot, or a readable file holding another lease_id, cannot be this lease,
// so release and renew answer not found without waiting out a held marker. The file is read directly and
// context.now stays untouched: the grant/reclaim decision still happens only under the marker.
function slotCannotHoldLease(path, leaseId) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return error.code === "ENOENT";
  }
  try {
    const lease = JSON.parse(text);
    return isObject(lease) && typeof lease.lease_id === "string" && lease.lease_id !== leaseId;
  } catch {
    return false;
  }
}

// The marker holder must re-check the slot: its earlier inspection may predate another reclaim and grant.
export function takeReclaimableAside(context, path) {
  const found = inspect(context, path);
  if (!isReclaimable(found)) return { taken: false, busy: found.state === "busy" };
  return takeAside(context, path, isReclaimable);
}

export function parseLeaseId(leaseId) {
  const match = LEASE_ID_PATTERN.exec(leaseId ?? "");
  return match ? { pool: match[1], slot: Number(match[2]) } : null;
}

function leaseFileNames(context, pool, slot = null) {
  let names;
  try {
    names = readdirSync(poolDirectory(context, pool));
  } catch {
    return [];
  }
  return names.filter((name) => {
    const match = LEASE_FILE_PATTERN.exec(name);
    return match && (slot === null || Number(match[1]) === slot);
  });
}

function inspectListedLease(context, pool, name) {
  const path = join(poolDirectory(context, pool), name);
  const found = inspect(context, path);
  if (name.endsWith(RECLAIM_SUFFIX) && found.state === "expired") removeExpiredFile(context, path);
  return found;
}

export function listLeases(context, pool) {
  return leaseFileNames(context, pool).flatMap((name) => {
    const { state, lease } = inspectListedLease(context, pool, name);
    return state === "live" ? [lease] : [];
  });
}

function reclaimBlocksSlot(context, pool, slot) {
  const names = leaseFileNames(context, pool, slot).filter((name) => name.endsWith(RECLAIM_SUFFIX));
  return names.some((name) => ["live", "busy"].includes(inspectListedLease(context, pool, name).state));
}

function newLease(context, request, slot) {
  const { pool, session, alias, model, model_spec = null, role, task, ttlMinutes, options = "", usageAtAcquire = [] } = request;
  return {
    schema: SCHEMA_VERSION,
    lease_id: `${pool}.${slot}.${randomBytes(LEASE_ID_BYTES).toString("hex")}`,
    pool,
    slot,
    session,
    alias,
    model,
    ...(model_spec ? { model_spec } : {}),
    role,
    options,
    task: task ?? null,
    acquired_at: toIso(context.now),
    expires_at: toIso(context.now + ttlMinutes * MINUTE_MS),
    usage_at_acquire: usageAtAcquire,
  };
}

function claimSlot(context, request, slot) {
  const path = slotPath(context, request.pool, slot);
  const lease = newLease(context, request, slot);
  if (reclaimBlocksSlot(context, request.pool, slot)) return null;
  if (tryCreate(path, lease)) return lease;
  const found = inspect(context, path);
  if (found.state === "missing") return tryCreate(path, lease) ? lease : null;
  if (!isReclaimable(found)) return null;
  const reclaimed = withReclaimLock(context, path, () => {
    if (!takeReclaimableAside(context, path).taken) return null;
    return tryCreate(path, lease) ? lease : null;
  });
  return reclaimed.locked ? reclaimed.value : null;
}

// request: { pool, cap, session, alias, model, role, task, ttlMinutes, sessionLimit }
// Returns { lease } or { full: <reason> }.
export function claimLease(context, request) {
  const { pool, cap, session, sessionLimit } = request;
  mkdirSync(poolDirectory(context, pool), { recursive: true });
  const live = listLeases(context, pool);
  if (sessionLimit && live.filter((lease) => lease.session === session).length >= sessionLimit) {
    return { full: `cheap session already holds ${sessionLimit} leases on pool ${pool}`, sessionLimited: true };
  }
  for (let slot = 0; slot < cap; slot++) {
    const lease = claimSlot(context, request, slot);
    if (!lease) continue;
    const ownCount = listLeases(context, pool).filter((entry) => entry.session === session).length;
    if (sessionLimit && ownCount > sessionLimit) {
      releaseLease(context, lease.lease_id);
      return { full: `cheap session already holds ${sessionLimit} leases on pool ${pool}`, sessionLimited: true };
    }
    return { lease };
  }
  return { full: `pool ${pool} at cap (${Math.min(live.length, cap)}/${cap})` };
}

export function readLease(context, leaseId) {
  const parsed = parseLeaseId(leaseId);
  if (!parsed) return null;
  const { lease } = inspect(context, slotPath(context, parsed.pool, parsed.slot));
  return lease?.lease_id === leaseId ? lease : null;
}

// Ledger extensions only move an expiry later; the slot lock excludes a reclaim between the id check and write.
export function renewLease(context, leaseId, expiresAtMs) {
  const parsed = parseLeaseId(leaseId);
  const path = parsed ? slotPath(context, parsed.pool, parsed.slot) : null;
  if (!path) throw new Error(`unknown lease ${leaseId}`);
  if (slotCannotHoldLease(path, leaseId)) throw new Error(`unknown lease ${leaseId}`);
  let renewed;
  try {
    renewed = withReclaimLockRetry(context, path, () => {
      const { lease } = inspect(context, path);
      if (lease?.lease_id !== leaseId) throw new Error(`unknown lease ${leaseId}`);
      const expiresAt = toIso(Math.max(Date.parse(lease.expires_at), expiresAtMs));
      const updated = { ...lease, expires_at: expiresAt };
      writeStateFile(path, updated);
      return updated;
    });
  } catch (error) {
    if (error.code === "ENOENT") throw new Error(`unknown lease ${leaseId}`);
    throw error;
  }
  if (!renewed.locked) throw new Error(`lease ${leaseId} slot busy; extend recorded without renewing`);
  return renewed.value;
}

// The slot lock excludes renewal between the id check and delete; the id is re-checked after taking it.
// Returns the pool parsed from the id, whether a file went, and why not: NOT_FOUND or BUSY (locked, may still be there).
export function releaseLease(context, leaseId) {
  const parsed = parseLeaseId(leaseId);
  if (!parsed) return { released: false, pool: null, reason: NOT_FOUND };
  const path = slotPath(context, parsed.pool, parsed.slot);
  if (slotCannotHoldLease(path, leaseId)) return { released: false, pool: parsed.pool, reason: NOT_FOUND };
  let outcome;
  try {
    outcome = withReclaimLockRetry(context, path, () => {
      const { state, lease } = inspect(context, path);
      if (lease?.lease_id !== leaseId) return { released: false, pool: parsed.pool, reason: state === "busy" ? BUSY : NOT_FOUND };
      const { taken, busy } = takeAside(context, path, ({ lease: moved }) => moved?.lease_id === leaseId);
      if (taken) return { released: true, pool: parsed.pool };
      return { released: false, pool: parsed.pool, reason: busy ? BUSY : NOT_FOUND };
    });
  } catch (error) {
    if (error.code === "ENOENT") return { released: false, pool: parsed.pool, reason: NOT_FOUND };
    throw error;
  }
  if (!outcome.locked) return { released: false, pool: parsed.pool, reason: BUSY };
  return outcome.value;
}
