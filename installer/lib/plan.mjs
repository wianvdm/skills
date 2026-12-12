import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hashFile, hashTree } from "./hash.mjs";
import { isMissingPathError, listFiles } from "./fsops.mjs";
import {
  defaultCaseInsensitive,
  foldKey,
  isKept,
  isProtected,
} from "./paths.mjs";
import { listSnapshots } from "./snapshot.mjs";
import { findRecordKey, readRecord } from "./record.mjs";
import { classifyVersion } from "./version.mjs";
const DEFAULT_PROTECTED = ["presets/**"];
const RESTORE_OCCUPIED_QUESTION = "Restore over the existing skill?";
const SKILL_SNAPSHOT = "skills".slice(0, -1);
const ROW = Object.freeze({
  UNCHANGED: 1,
  UPSTREAM_CHANGED: 2,
  UPSTREAM_REMOVED: 3,
  USER_EDIT: 4,
  MATCHING_USER_AND_UPSTREAM_EDIT: 5,
  CONFLICTING_EDITS: 6,
  EDITED_FILE_REMOVED_UPSTREAM: 7,
  USER_DELETION: 8,
  USER_DELETION_WITH_UPSTREAM_EDIT: 9,
  USER_AND_UPSTREAM_DELETION: 10,
  UNMANAGED_EXTRA: 11,
  EQUAL_NEW_FILE: 12,
  CONFLICTING_NEW_FILE: 13,
  NEW_FILE: 14,
  USER_OWNED: 15,
  CASE_ONLY_RENAME: 16,
  TYPE_SWAP: 17,
});
const CONFLICT_ROWS = new Set([
  ROW.CONFLICTING_EDITS,
  ROW.EDITED_FILE_REMOVED_UPSTREAM,
  ROW.USER_DELETION_WITH_UPSTREAM_EDIT,
  ROW.CONFLICTING_NEW_FILE,
]);
const UPSTREAM_BASELINE_ROWS = new Set([
  ROW.UPSTREAM_CHANGED,
  ROW.MATCHING_USER_AND_UPSTREAM_EDIT,
  ROW.CONFLICTING_EDITS,
  ROW.USER_DELETION_WITH_UPSTREAM_EDIT,
  ROW.EQUAL_NEW_FILE,
  ROW.CONFLICTING_NEW_FILE,
  ROW.NEW_FILE,
  ROW.TYPE_SWAP,
]);
const EXISTING_BASELINE_ROWS = new Set([ROW.UNCHANGED, ROW.USER_EDIT, ROW.USER_DELETION]);
const REPLACE_ROWS = new Set([ROW.UPSTREAM_CHANGED, ROW.CONFLICTING_EDITS, ROW.CONFLICTING_NEW_FILE]);
const CREATE_ROWS = new Set([ROW.USER_DELETION_WITH_UPSTREAM_EDIT, ROW.NEW_FILE]);
const DELETE_ROWS = new Set([ROW.UPSTREAM_REMOVED, ROW.EDITED_FILE_REMOVED_UPSTREAM]);
const OPERATION_ORDER = { rename: 0, delete: 1, create: 2, replace: 2 };

export function buildInstallPlan({
  scan = [], source = {}, record = {}, selection, decisions = {}, busy = {},
  target, stateDir, caseInsensitive = defaultCaseInsensitive(), now = new Date(), command = "install",
}) {
  const context = {
    scan, source, record, decisions, busy, target, stateDir, caseInsensitive, now, command,
    selection: selectSkills({ scan, record, selection }),
  };
  const plan = newPlan(command, target, source);
  for (const selected of context.selection.skills) {
    plan.skills.push(planInstallSkill({ ...context, selected }));
  }
  if (context.selection.needsSelection) plan.exit = 2;
  return finishPlan(plan, record, target);
}

export function buildRemovePlan({
  scan = [], source = {}, record = {}, selection, decisions = {}, busy = {},
  target, stateDir, caseInsensitive = defaultCaseInsensitive(),
}) {
  const selected = selectSkills({ scan, record, selection });
  const plan = newPlan("remove", target, source);
  for (const item of selected.skills) {
    const scanSkill = item.scanSkill;
    const entry = getEntry(record, scanSkill?.name ?? item.name)?.value;
    const skill = baseSkill({
      name: scanSkill?.name ?? item.name,
      state: scanSkill?.state ?? "missing",
      entry,
      sourceSkill: null,
    });
    skill.version = { from: entry?.version ?? null, to: null, label: "remove" };
    if (!scanSkill || !entry) {
      gate(skill, { exit: 2, flag: "--skill", question: "Remove requires a managed skill", reason: "only managed skills can be removed" });
      plan.skills.push(skill);
      continue;
    }
    const options = decisionsFor(decisions, skill.name);
    if (isBusy(busy, skill.name) && !options.evenIfBusy) {
      gate(skill, { exit: 1, flag: "--even-if-busy", question: "Skill is busy; remove anyway?", reason: "busy" });
      plan.skills.push(skill);
      continue;
    }
    plan.skills.push(planRemoveSkill({ skill, scanSkill, entry, stateDir, caseInsensitive }));
  }
  if (selected.needsSelection) plan.exit = 2;
  return finishPlan(plan, record, target);
}

export function buildRestorePlan({
  scan = [], source = {}, record = {}, selection, decisions = {}, busy = {},
  target, stateDir, caseInsensitive = defaultCaseInsensitive(), now = new Date(), snapshotId,
}) {
  const snapshots = listSnapshots(stateDir);
  const chosen = chooseRestoreSkills({ scan, snapshots, selection, snapshotId, record });
  const plan = newPlan("restore", target, source);
  for (const item of chosen) {
    plan.skills.push(planRestoreSkill({
      item, scan, source, record, decisions, busy, target, stateDir, caseInsensitive, now,
    }));
  }
  if (chosen.length === 0) plan.exit = 2;
  return finishPlan(plan, record, target);
}

export function fingerprint(plan, target) {
  const digest = createHash("sha256");
  digest.update(JSON.stringify(fingerprintedPlan(plan)));
  const recordStatus = fingerprintedRecordStatus(plan);
  digest.update(`\0record\0${recordStatus}\0${String(plan.recordBytesHash ?? "")}`);
  for (const rel of touchedPaths(plan)) {
    const absolute = path.join(target, ...rel.split("/"));
    digest.update(`\0${rel}\0${hashCurrent(absolute)}`);
  }
  return digest.digest("hex");
}

function fingerprintedRecordStatus(plan) {
  const status = plan.recordStatus ?? (plan.recordBytesHash ? "ok" : "absent");
  return status === "absent" ? "absent" : "present";
}

function fingerprintedPlan(plan) {
  return {
    command: plan.command,
    source: { commit: plan.source?.commit ?? null, dirty: plan.source?.dirty ?? false },
    skills: plan.skills.map(fingerprintedSkill),
  };
}

function fingerprintedSkill(skill) {
  return {
    name: skill.name,
    state: skill.state,
    action: skill.action,
    version: { from: skill.version?.from ?? null, to: skill.version?.to ?? null },
    ops: skill.ops.map((op) => ({
      op: op.op, path: op.path, to: op.to ?? null, hash: op.hash ?? null, preimage: op.preimage ?? null,
    })),
    snapshots: skill.snapshots.map((snapshot) => ({
      from: snapshot.from, files: [...snapshot.files], pinned: snapshot.pinned, reason: snapshot.reason,
      record: snapshot.record ?? null,
    })),
    pending: fingerprintedPending(skill.pending),
    record: skill.record,
    restoreRecord: skill.restoreRecord ?? null,
    needs: skill.needs?.flag ?? null,
  };
}

function fingerprintedPending(pending) {
  if (!pending) return null;
  return {
    delete: pending.delete ?? false,
    replace: (pending.replace ?? []).map((item) => ({ path: item.path, src: item.src })),
  };
}

export function verifyFingerprint(plan, target) {
  const current = readRecord(target);
  const recordBytesHash = current.bytesHash ?? "";
  return fingerprint({ ...plan, recordBytesHash, recordStatus: current.status }, target) === plan.fingerprint;
}

function planInstallSkill(context) {
  const { selected, scan, source, record, decisions, busy, caseInsensitive } = context;
  const original = selected.scanSkill;
  const name = original?.name ?? selected.name;
  const sourceSkill = findByName(source.skills ?? [], name);
  const originalEntry = getEntry(record, name)?.value;
  const migration = original && sourceSkill
    ? findMigration({ scan, sourceSkill, original, record, stateDir: context.stateDir, caseInsensitive })
    : null;
  const scanSkill = migration?.scanSkill ?? original;
  const entry = migration?.entry ?? originalEntry;
  const skill = baseSkill({ name, state: scanSkill?.state ?? "missing", entry, sourceSkill });
  if (migration) skill.migrateFrom = migration.migrateFrom;

  if (!original || !scanSkill) {
    gate(skill, { exit: 2, flag: "--skill", question: "Select an available skill", reason: "unknown skill" });
    return skill;
  }
  if (entry && context.command === "install") skill.notices.push(`${name} is installed; use update`);
  if (original.state === "invalid" || sourceSkill?.errors?.length) {
    skill.action = "skip";
    skill.reason = "invalid source";
    skill.notices.push(`skipped invalid skill: ${name}`, ...(sourceSkill?.errors ?? []));
    if (selected.explicit) {
      gate(skill, { exit: 2, flag: "--skill", question: "Repair the source skill before installing", reason: "invalid source" });
    }
    return skill;
  }
  if (original.state === "retired" || (!sourceSkill && originalEntry)) {
    skill.reason = "retired; use remove to uninstall";
    return skill;
  }
  if (original.state === "linked" && !decisionsFor(decisions, name).convertLinks) {
    gate(skill, { exit: 1, flag: "--convert-links", question: "Convert the linked folder to a managed copy?", reason: "linked" });
    skill.notices.push(`link target: ${original.linkTarget}`);
    return skill;
  }

  const options = decisionsFor(decisions, name);
  if (original.state === "missing" && !selected.explicit) {
    skill.action = "drop";
    skill.reason = "folder missing; drop managed record entry";
    skill.record = "delete";
    skill.baseline = {};
    skill.held = null;
    skill.exit = 1;
    return skill;
  }
  if (!migration && isHeldUnchanged(entry, sourceSkill)
    && (!options.onConflict || options.onConflict === "keep-mine")) {
    skill.action = "hold";
    skill.reason = "held; upstream unchanged";
    skill.record = "keep";
    skill.baseline = { ...(entry.files ?? {}) };
    skill.held = entry.held;
    skill.exit = 1;
    return skill;
  }
  if (entry && sourceSkill && !setVersionGate({ skill, options })) return skill;
  if (isBusy(busy, name) && !options.evenIfBusy) {
    gate(skill, { exit: 1, flag: "--even-if-busy", question: "Skill is busy; update anyway?", reason: "busy" });
    return skill;
  }
  if (original.state === "incomplete" && !options.repair) {
    gate(skill, { exit: 2, flag: "--repair", question: "Repair the incomplete skill?", reason: "incomplete" });
    return skill;
  }

  addCompanionNotice(skill, context);
  if (migration) {
    const planned = planAbsent({ skill, sourceSkill, original, context });
    const remaining = migration.migrateFrom.remove.userOwned;
    if (remaining.length) planned.notices.push(`left in ${migration.migrateFrom.skill}: ${remaining.join(", ")}`);
    return planned;
  }
  if (original.state === "unmanaged") {
    return planAdoption({ skill, scanSkill, sourceSkill, options, context });
  }
  if (original.state === "incomplete") {
    return planAdoption({ skill, scanSkill, sourceSkill, options: { ...options, adopt: "snapshot" }, context, repair: true });
  }
  if (["absent", "missing", "linked"].includes(original.state)) {
    return planAbsent({ skill, sourceSkill, original, context });
  }
  return planManaged({ skill, scanSkill, sourceSkill, entry, options, context });
}

function planAbsent({ skill, sourceSkill, original, context }) {
  const files = managedSourceFiles(sourceSkill, context.caseInsensitive);
  skill.action = original.state === "linked" ? "convert-link" : original.state === "missing" ? "reinstall" : "install";
  skill.reason = original.state === "linked" ? "convert link without touching its target" : "install released files";
  skill.unlink = original.state === "linked";
  skill.ops = Object.values(files).map((file) => sourceOp({ operation: "create", file, sourceSkill, row: ROW.NEW_FILE }));
  skill.baseline = hashesOf(files);
  skill.record = "set";
  skill.exit = 1;
  return skill;
}

function planAdoption({ skill, scanSkill, sourceSkill, options, context, repair = false }) {
  const ci = context.caseInsensitive;
  const upstream = managedSourceFiles(sourceSkill, ci);
  const disk = mapByFold(scanSkill.disk.files, ci);
  const upstreamKeys = new Set(Object.keys(upstream));
  const differs = Object.entries(upstream)
    .filter(([key, file]) => disk.has(key) && disk.get(key).hash !== file.hash)
    .map(([, file]) => file.rel);
  const missing = Object.entries(upstream).filter(([key]) => !disk.has(key)).map(([, file]) => file.rel);
  const extras = Object.entries(scanSkill.disk.files)
    .filter(([rel]) => !upstreamKeys.has(foldKey(rel, ci)))
    .map(([rel]) => rel);
  skill.extras = extras.sort();
  skill.conflicts = differs;

  if (differs.length && options.adopt !== "snapshot") {
    skill.reason = repair ? "incomplete; repair required" : "left unmanaged";
    skill.exit = 1;
    if (options.adopt === undefined) {
      skill.needs = need({ flag: "--adopt", question: "Snapshot and adopt this skill?", options: ["snapshot", "leave"], defaultValue: "leave" });
    }
    return skill;
  }

  skill.action = "adopt";
  skill.reason = repair ? "repair from released files" : "adopt existing folder";
  skill.record = "set";
  skill.baseline = hashesOf(upstream);
  const takeSnapshot = differs.length > 0 || repair;
  if (takeSnapshot) {
    skill.snapshots.push({
      from: SKILL_SNAPSHOT, files: snapshotFiles(scanSkill, sourceSkill), pinned: true,
      reason: repair ? "repair" : "adopt",
    });
  }
  for (const file of Object.values(upstream)) {
    const current = disk.get(foldKey(file.rel, ci));
    if (current?.hash === file.hash) continue;
    skill.ops.push(sourceOp({
      operation: current ? "replace" : "create",
      file,
      sourceSkill,
      row: null,
      preimage: current?.hash,
    }));
  }
  if (options.cleanExtras && takeSnapshot) {
    for (const rel of extras) {
      skill.ops.push({ op: "delete", path: rel, src: null, hash: null, preimage: disk.get(foldKey(rel, ci)).hash, row: null });
    }
  }
  if (missing.length) skill.notices.push(`missing files restored: ${missing.join(", ")}`);
  sortOps(skill.ops, ci);
  skill.exit = 1;
  return skill;
}

function planManaged({ skill, scanSkill, sourceSkill, entry, options, context }) {
  const ci = context.caseInsensitive;
  const diff = diffManaged({ scanSkill, sourceSkill, entry, caseInsensitive: ci });
  skill.ops = diff.ops;
  skill.conflicts = diff.conflicts;
  skill.extras = diff.extras;
  skill.userOwned = diff.userOwned;
  skill.notices.push(...diff.notices);
  skill.baseline = diff.baseline;
  skill.held = null;

  if (diff.conflicts.length) {
    const decision = options.onConflict ?? "keep-mine";
    if (decision === "keep-mine") {
      planHold({ skill, diff, entry, sourceSkill, options, context });
      return skill;
    }
    skill.snapshots.push({
      from: SKILL_SNAPSHOT, files: snapshotFiles(scanSkill, sourceSkill),
      pinned: decision === "save-mine", reason: decision,
    });
  }

  if (entry.held) {
    const pendingFiles = listPending(context.stateDir, skill.name);
    if (pendingFiles.length) {
      skill.snapshots.push({ from: "pending", files: pendingFiles, pinned: false, reason: "pending resolved" });
    }
    skill.pending = { delete: true };
  }

  const versionChanged = skill.version.from !== skill.version.to;
  const recordChanged = !sameHashes(skill.baseline, entry.files ?? {}, ci)
    || versionChanged || Boolean(entry.held) || Boolean(skill.migrateFrom)
    || !sameStrings(skill.keep, entry.keep ?? [])
    || !sameStrings(skill.protected, entry.protected ?? []);
  skill.record = skill.ops.length || recordChanged ? "set" : "keep";
  skill.action = skill.record === "set" ? (scanSkill.state === "missing" ? "reinstall" : "install") : "none";
  skill.reason = skill.record === "set" ? "apply released files" : "up to date";
  skill.exit = skill.record === "set" || skill.snapshots.length ? 1 : 0;
  sortOps(skill.ops, ci);
  return skill;
}

function planHold({ skill, diff, entry, sourceSkill, options, context }) {
  const ci = context.caseInsensitive;
  skill.action = "hold";
  skill.reason = "keep local files";
  skill.ops = [];
  skill.record = "set";
  skill.baseline = baselineAfterUserOwned(entry.files ?? {}, diff.userOwned, ci);
  skill.held = {
    upstream: upstreamHash(sourceSkill),
    since: isoNow(context.now),
    conflicts: [...diff.conflicts],
  };
  skill.pending = {
    replace: diff.conflicts.filter((rel) => hasSourcePath(sourceSkill, rel, ci)).map((rel) => {
      const file = sourceFile(sourceSkill, rel, ci);
      return { path: file.rel, src: absoluteSource(sourceSkill, file.rel) };
    }),
  };
  const pendingFiles = listPending(context.stateDir, skill.name);
  if (pendingFiles.length) {
    skill.snapshots.push({ from: "pending", files: pendingFiles, pinned: false, reason: "pending replacement" });
  }
  if (!options.onConflict) {
    skill.needs = need({
      flag: "--on-conflict",
      question: "Local files conflict with upstream",
      options: ["override", "save-mine", "keep-mine"],
      defaultValue: "keep-mine",
    });
  }
  skill.exit = 1;
}

function diffManaged({ scanSkill, sourceSkill, entry, caseInsensitive }) {
  const baseline = mapByFold(entry.files ?? {}, caseInsensitive);
  const disk = mapByFold(scanSkill.disk.files, caseInsensitive);
  const upstream = managedSourceFiles(sourceSkill, caseInsensitive);
  const keys = new Set([...baseline.keys(), ...disk.keys(), ...Object.keys(upstream)]);
  const upstreamDirs = directoryKeys(upstream, caseInsensitive);
  const baselineDirs = directoryKeys(baseline, caseInsensitive);
  const swapRoots = new Set();
  const result = {
    ops: [], conflicts: [], extras: [], userOwned: [], notices: [], baseline: {},
  };

  for (const key of [...keys].sort()) {
    const before = baseline.get(key);
    let current = disk.get(key);
    const released = upstream[key];
    const rel = released?.rel ?? current?.rel ?? before?.rel;
    if (isUserOwned(rel, sourceSkill)) {
      result.userOwned.push(rel);
      continue;
    }
    if (before && upstreamDirs.has(key)) {
      swapRoots.add(key);
      if (current) {
        const row = current.hash === before.hash ? ROW.UPSTREAM_REMOVED : ROW.EDITED_FILE_REMOVED_UPSTREAM;
        applyRow({ result, row, before, current, released: null, sourceSkill });
      }
      continue;
    }
    if (before && released && before.rel !== released.rel && current && current.rel !== released.rel) {
      result.ops.push({
        op: "rename", path: current.rel, to: released.rel, src: null,
        hash: current.hash, preimage: current.hash, row: ROW.CASE_ONLY_RENAME,
      });
      current = { ...current, rel: released.rel };
    }
    const row = released && baselineDirs.has(key) && !before ? ROW.TYPE_SWAP : classifyRow(before, current, released);
    applyRow({ result, row, before, current, released, sourceSkill });
  }
  markTypeSwapDescendants(result.ops, swapRoots, caseInsensitive);
  sortOps(result.ops, caseInsensitive);
  result.conflicts.sort();
  result.extras.sort();
  result.userOwned.sort();
  return result;
}

function classifyRow(before, current, released) {
  if (!before) {
    if (!current) return ROW.NEW_FILE;
    if (!released) return ROW.UNMANAGED_EXTRA;
    return current.hash === released.hash ? ROW.EQUAL_NEW_FILE : ROW.CONFLICTING_NEW_FILE;
  }
  if (current?.hash === before.hash) {
    if (!released) return ROW.UPSTREAM_REMOVED;
    return released.hash === before.hash ? ROW.UNCHANGED : ROW.UPSTREAM_CHANGED;
  }
  if (current) {
    if (!released) return ROW.EDITED_FILE_REMOVED_UPSTREAM;
    if (released.hash === before.hash) return ROW.USER_EDIT;
    return released.hash === current.hash ? ROW.MATCHING_USER_AND_UPSTREAM_EDIT : ROW.CONFLICTING_EDITS;
  }
  if (!released) return ROW.USER_AND_UPSTREAM_DELETION;
  return released.hash === before.hash ? ROW.USER_DELETION : ROW.USER_DELETION_WITH_UPSTREAM_EDIT;
}

function applyRow({ result, row, before, current, released, sourceSkill }) {
  const rel = released?.rel ?? current?.rel ?? before?.rel;
  if (CONFLICT_ROWS.has(row)) result.conflicts.push(rel);
  updateRowBaseline({ result, row, before, released });

  if (REPLACE_ROWS.has(row)) {
    result.ops.push(sourceOp({ operation: "replace", file: released, sourceSkill, row, preimage: current.hash, diskRel: current.rel }));
    return;
  }
  if (CREATE_ROWS.has(row)) {
    result.ops.push(sourceOp({ operation: "create", file: released, sourceSkill, row }));
    return;
  }
  if (DELETE_ROWS.has(row)) {
    result.ops.push(deleteOp(current?.rel ?? before.rel, current?.hash, row));
    return;
  }
  if (row === ROW.TYPE_SWAP && released) {
    const operation = current ? "replace" : "create";
    result.ops.push(sourceOp({ operation, file: released, sourceSkill, row, preimage: current?.hash, diskRel: current?.rel }));
    return;
  }
  if (row === ROW.USER_DELETION) result.notices.push(`user deleted: ${rel}`);
  if (row === ROW.USER_AND_UPSTREAM_DELETION) result.notices.push(`dropped from baseline: ${rel}`);
  if (row === ROW.UNMANAGED_EXTRA) result.extras.push(current.rel);
}

function updateRowBaseline({ result, row, before, released }) {
  if (UPSTREAM_BASELINE_ROWS.has(row) && released) {
    result.baseline[released.rel] = released.hash;
    return;
  }
  if (EXISTING_BASELINE_ROWS.has(row) && before) {
    result.baseline[released?.rel ?? before.rel] = before.hash;
  }
}

function markTypeSwapDescendants(ops, swapRoots, caseInsensitive) {
  for (const op of ops) {
    const key = [...swapRoots].find((root) => foldKey(op.path, caseInsensitive).startsWith(`${root}/`));
    if (op.op !== "delete" && key) op.row = ROW.TYPE_SWAP;
  }
}

function planRemoveSkill({ skill, scanSkill, entry, stateDir, caseInsensitive }) {
  const baseline = mapByFold(entry.files ?? {}, caseInsensitive);
  const disk = mapByFold(scanSkill.disk.files, caseInsensitive);
  const deletedKeys = new Set();
  for (const [key, before] of baseline) {
    const current = disk.get(key);
    if (!current) continue;
    if (isUserOwned(current.rel, { setup: { protected: skill.protected, keep: skill.keep } })) continue;
    skill.ops.push(deleteOp(current.rel, current.hash, null));
    deletedKeys.add(key);
  }
  const removedFiles = snapshotFiles(scanSkill, { setup: { protected: skill.protected, keep: skill.keep } });
  if (removedFiles.length) {
    skill.snapshots.push({
      from: SKILL_SNAPSHOT, files: removedFiles, pinned: true, reason: "remove", record: structuredClone(entry),
    });
  }
  const pendingFiles = entry.held ? listPending(stateDir, skill.name) : [];
  if (entry.held) {
    if (pendingFiles.length) {
      skill.snapshots.push({ from: "pending", files: pendingFiles, pinned: false, reason: "remove held" });
    }
    skill.pending = { delete: true };
  }
  skill.action = "remove";
  skill.reason = "remove managed files";
  skill.record = "delete";
  skill.baseline = {};
  skill.held = null;
  skill.extras = Object.keys(scanSkill.disk.files).filter((rel) => !baseline.has(foldKey(rel, caseInsensitive))).sort();
  const ownedFiles = listUserOwnedFiles(scanSkill.dir, skill.protected, skill.keep);
  skill.userOwned = [...new Set([...skill.extras, ...ownedFiles])].sort();
  skill.removeEmptyDir = skill.userOwned.length === 0 && Object.entries(scanSkill.disk.files)
    .every(([rel]) => deletedKeys.has(foldKey(rel, caseInsensitive)));
  skill.exit = 1;
  sortOps(skill.ops, caseInsensitive);
  return skill;
}

function planRestoreSkill(context) {
  const { item, scan, source, record, decisions, busy, target, caseInsensitive } = context;
  const removedRecord = item.snapshot?.record ?? null;
  const name = removedRecord ? item.snapshot.skill : item.name;
  const sourceSkill = findByName(source.skills ?? [], name);
  const entry = getEntry(record, name)?.value;
  let scanSkill = findByName(scan, name);
  if (!scanSkill) scanSkill = scanRestoreTarget({ name, target, entry, sourceSkill });
  const skill = baseSkill({ name, state: scanSkill.state, entry, sourceSkill });
  skill.version = { from: entry?.version ?? null, to: item.snapshot?.version ?? null, label: "restore" };
  if (!item.snapshot) {
    gate(skill, { exit: 2, flag: "--snapshot", question: item.reason ?? "Choose a snapshot", reason: item.reason ?? "snapshot required" });
    return skill;
  }
  const crossVersion = Boolean(entry?.version && entry.version !== item.snapshot.version);
  const adoptRestore = item.snapshot.reason === "adopt";
  const options = decisionsFor(decisions, name);
  const setup = removedRecord ? restoreSetup(null, removedRecord) : restoreSetup(sourceSkill, entry);
  const disk = mapByFold(scanSkill.disk.files, caseInsensitive);
  const saved = mapByFold(item.snapshot.files ?? {}, caseInsensitive);
  const changed = Object.entries(scanSkill.disk.files)
    .filter(([rel, hash]) => saved.get(foldKey(rel, caseInsensitive))?.hash !== hash)
    .map(([rel]) => rel)
    .filter((rel) => !isUserOwned(rel, { setup }))
    .sort();
  const occupied = removedRecord && (Boolean(entry) || changed.length > 0);
  if (occupied) skill.conflicts = changed;
  if (occupied && !options.onConflict) {
    gate(skill, { exit: 2, flag: null, question: RESTORE_OCCUPIED_QUESTION, reason: "remove restore target exists" });
    skill.needs = need({
      flag: "--on-conflict", question: RESTORE_OCCUPIED_QUESTION,
      options: ["override", "save-mine", "keep-mine"], defaultValue: "keep-mine",
    });
    return skill;
  }
  if (occupied && options.onConflict === "keep-mine") {
    gate(skill, { exit: 1, flag: null, question: RESTORE_OCCUPIED_QUESTION, reason: "keep existing skill" });
    return skill;
  }
  if (crossVersion && !options.allowCrossVersion) {
    gate(skill, { exit: 2, flag: "--allow-cross-version", question: "Restore across skill versions?", reason: "cross-version restore" });
    return skill;
  }
  if (scanSkill.state === "linked") {
    gate(skill, { exit: 2, flag: null, question: "Restore into a linked folder is not safe", reason: "linked" });
    return skill;
  }
  if (isBusy(busy, name) && !options.evenIfBusy) {
    gate(skill, { exit: 1, flag: "--even-if-busy", question: "Skill is busy; restore anyway?", reason: "busy" });
    return skill;
  }

  const baseline = mapByFold(entry?.files ?? {}, caseInsensitive);
  if (changed.length) {
    const pinned = !(removedRecord && options.onConflict === "override");
    skill.snapshots.push({ from: SKILL_SNAPSHOT, files: changed, pinned, reason: "restore" });
  }
  if ((removedRecord || adoptRestore) && entry?.held) {
    const pendingFiles = listPending(context.stateDir, name);
    if (pendingFiles.length) {
      skill.snapshots.push({ from: "pending", files: pendingFiles, pinned: false, reason: "restore held" });
    }
    skill.pending = { delete: true };
  }
  if (crossVersion || adoptRestore) {
    for (const [key, current] of disk) {
      if (saved.has(key) || !baseline.has(key) || baseline.get(key).hash !== current.hash) continue;
      if (!isUserOwned(current.rel, { setup })) skill.ops.push(deleteOp(current.rel, current.hash, null));
    }
  }
  for (const [key, savedFile] of saved) {
    if (isUserOwned(savedFile.rel, { setup })) continue;
    const current = disk.get(key);
    if (current?.hash === savedFile.hash) continue;
    skill.ops.push({
      op: current ? "replace" : "create", path: savedFile.rel,
      src: path.join(item.snapshot.dir, "files", ...savedFile.rel.split("/")),
      hash: savedFile.hash, preimage: current?.hash ?? null, row: null,
    });
  }
  skill.action = "restore";
  skill.reason = `restore snapshot ${item.snapshot.id}`;
  skill.record = adoptRestore && entry ? "delete" : "keep";
  skill.baseline = adoptRestore && entry ? {} : { ...(entry?.files ?? {}) };
  skill.held = adoptRestore && entry ? null : entry?.held ?? null;
  if (adoptRestore) {
    const appliedSetup = Object.keys(entry?.setup?.applied ?? {}).sort();
    if (appliedSetup.length) skill.notices.push(`external setup stays registered: ${appliedSetup.join(", ")}`);
  }
  if (removedRecord) {
    skill.restoreRecord = restoredEntry(removedRecord);
    skill.record = "set";
    skill.baseline = { ...(removedRecord.files ?? {}) };
    skill.held = null;
    skill.keep = [...(removedRecord.keep ?? [])];
    skill.protected = [...(removedRecord.protected ?? DEFAULT_PROTECTED)];
  }
  skill.exit = skill.ops.length || skill.snapshots.length || skill.record !== "keep" ? 1 : 0;
  if (!skill.ops.length && !skill.snapshots.length && skill.record === "keep") {
    skill.action = "none";
    skill.reason = "snapshot already restored";
  }
  sortOps(skill.ops, caseInsensitive);
  return skill;
}

function chooseRestoreSkills({ scan, snapshots, selection, snapshotId, record }) {
  const known = new Map();
  for (const skill of scan) known.set(foldKey(skill.name, true), skill.name);
  for (const snapshot of snapshots) known.set(foldKey(snapshot.skill, true), snapshot.skill);
  const requested = selectionNames(selection);
  let names = requested.all ? [...known.values()] : requested.names;
  if (!names.length && snapshotId) {
    names = snapshots.filter((snapshot) => snapshot.id === snapshotId).map((snapshot) => snapshot.skill);
  }
  if (!names.length && selection == null) names = Object.keys(record?.record?.skills ?? record?.skills ?? {});
  const items = names.map((name) => ({ name, snapshot: null, reason: "snapshot required" }));
  if (snapshotId) {
    for (const item of items) {
      item.snapshot = snapshots.find((snapshot) => sameName(snapshot.skill, item.name)
        && (snapshot.id === snapshotId || `${snapshot.skill}/${snapshot.id}` === snapshotId)) ?? null;
      if (!item.snapshot) item.reason = "snapshot not found";
    }
  }
  for (const item of items) {
    if (!known.has(foldKey(item.name, true)) && !item.snapshot) item.reason = "unknown skill or snapshot";
  }
  return items;
}

function restoredEntry(removedRecord) {
  return {
    ...structuredClone(removedRecord),
    held: null,
    setup: { applied: {}, declined: structuredClone(removedRecord.setup?.declined ?? {}) },
  };
}

function scanRestoreTarget({ name, target, entry, sourceSkill }) {
  const setup = restoreSetup(sourceSkill, entry);
  const dir = path.join(target, name);
  const files = {};
  let listing;
  try {
    listing = listFiles(dir, {
      skip: (rel) => isProtected(rel, setup.protected) || isKept(rel, setup.keep) || isProtectedTree(rel, setup.protected),
    });
  } catch (error) {
    if (!isMissingPathError(error)) throw error;
    listing = { files: [], dirs: [] };
  }
  for (const rel of listing.files) {
    const hash = hashFile(path.join(dir, ...rel.split("/")));
    if (hash !== null) files[rel] = hash;
  }
  return { name, dir, state: entry ? "missing" : "unmanaged", entry, source: sourceSkill, disk: { files, dirs: listing.dirs } };
}

function newPlan(command, target, source) {
  return {
    command, target,
    source: { commit: source.commit ?? null, dirty: source.dirty ?? false },
    fingerprint: "", skills: [], exit: 0,
  };
}

function baseSkill({ name, state, entry, sourceSkill }) {
  const setup = sourceSkill?.setup ?? entry ?? {};
  return {
    name, state, action: "none", reason: "up to date",
    version: {
      from: entry?.version ?? null, to: sourceSkill?.version ?? null,
      label: entry && sourceSkill
        ? classifyVersion({ installed: entry.version, source: sourceSkill.version, sameContent: upstreamHash(sourceSkill) === hashTree(entry.files ?? {}) })
        : sourceSkill ? "new" : "same",
    },
    unlink: false, ops: [], snapshots: [], pending: null, record: "keep",
    baseline: { ...(entry?.files ?? {}) }, held: entry?.held ?? null,
    keep: [...(setup.keep ?? [])], protected: [...(setup.protected ?? DEFAULT_PROTECTED)],
    companions: [...(setup.companions ?? [])], externalState: structuredClone(setup.externalState ?? []),
    checkSteps: structuredClone((setup.steps ?? []).filter((step) => step.type === "check")),
    conflicts: [], extras: [], userOwned: [], notices: [], removeEmptyDir: false,
    migrateFrom: null, needs: null, exit: 0,
  };
}

function setVersionGate({ skill, options }) {
  if (skill.version.label === "downgrade" && !options.allowDowngrade) {
    gate(skill, { exit: 2, flag: "--allow-downgrade", question: "Install an older version?", reason: "downgrade" });
    return false;
  }
  if (skill.version.label === "major" && !options.allowMajor) {
    gate(skill, { exit: 2, flag: "--allow-major", question: "Install a new major version?", reason: "major upgrade" });
    return false;
  }
  return true;
}

function gate(skill, { exit, flag, question, reason }) {
  skill.action = "skip";
  skill.reason = reason;
  skill.record = "keep";
  skill.ops = [];
  skill.exit = exit;
  if (flag) skill.needs = need({ flag, question, options: [flag.replace(/^--/, ""), "skip"], defaultValue: "skip" });
}

function need({ flag, question, options, defaultValue }) {
  return { flag, question, options, default: defaultValue };
}

function selectSkills({ scan, record, selection }) {
  const requested = selectionNames(selection);
  const explicit = new Set(requested.names.map((name) => foldKey(name, true)));
  let skills;
  if (requested.all) {
    skills = scan.map((scanSkill) => ({ scanSkill, name: scanSkill.name, explicit: explicit.has(foldKey(scanSkill.name, true)) }));
  } else if (requested.names.length) {
    skills = requested.names.map((name) => ({
      name, scanSkill: findByName(scan, name), explicit: true,
    }));
  } else {
    const entries = record?.record?.skills ?? record?.skills ?? {};
    skills = Object.keys(entries).map((name) => ({
      name, scanSkill: findByName(scan, name), explicit: false,
    }));
  }
  return { skills, explicit, needsSelection: !requested.all && !requested.names.length && skills.length === 0 };
}

function selectionNames(selection) {
  if (selection === "*" || selection === true || selection?.all) return { all: true, names: [] };
  if (typeof selection === "string") return { all: false, names: selection.split(",").map((name) => name.trim()).filter(Boolean) };
  if (Array.isArray(selection)) return { all: false, names: selection };
  if (selection instanceof Set) return { all: false, names: [...selection] };
  const names = selection?.skills ?? selection?.names ?? selection?.selected ?? [];
  return { all: false, names: Array.isArray(names) ? names : [names] };
}

function decisionsFor(decisions, name) {
  const perSkill = decisions.perSkill ?? {};
  const key = Object.keys(perSkill).find((candidate) => sameName(candidate, name));
  const global = Object.fromEntries(Object.entries(decisions).filter(([key]) => key !== "perSkill"));
  return { ...global, ...(key ? perSkill[key] : {}) };
}

function findMigration({ scan, sourceSkill, original, record, stateDir, caseInsensitive }) {
  if (original.entry || !sourceSkill.setup?.replaces?.length) return null;
  for (const oldName of sourceSkill.setup.replaces) {
    const old = findByName(scan, oldName);
    const entry = getEntry(record, oldName)?.value;
    if (!old || !entry || !old.disk) continue;
    const state = hasManagedEdits(entry, old.disk, caseInsensitive) ? "edited" : "clean";
    const removal = planRemoveSkill({
      skill: baseSkill({ name: old.name, state: old.state, entry, sourceSkill: null }),
      scanSkill: old,
      entry,
      stateDir,
      caseInsensitive,
    });
    const moves = protectedMoves({ old, sourceSkill, entry });
    const moved = new Set(moves.map((rel) => foldKey(rel, caseInsensitive)));
    removal.userOwned = removal.userOwned.filter((rel) => !moved.has(foldKey(rel, caseInsensitive)));
    const deleted = new Set(removal.ops.map((op) => foldKey(op.path, caseInsensitive)));
    removal.removeEmptyDir = removal.userOwned.length === 0 && Object.keys(old.disk.files)
      .every((rel) => deleted.has(foldKey(rel, caseInsensitive)));
    return {
      scanSkill: { ...old, name: sourceSkill.name, state, entry, source: sourceSkill },
      entry,
      migrateFrom: { skill: old.name, protectedMoves: moves, remove: removal },
    };
  }
  return null;
}

function protectedMoves({ old, sourceSkill, entry }) {
  const newProtected = sourceSkill.setup?.protected ?? DEFAULT_PROTECTED;
  const oldProtected = entry.protected ?? DEFAULT_PROTECTED;
  const shared = oldProtected.filter((glob) => newProtected.some((candidate) => candidate.toLowerCase() === glob.toLowerCase()));
  if (!shared.length) return [];
  return listProtectedFiles(old.dir, shared);
}

function managedSourceFiles(sourceSkill, caseInsensitive) {
  const files = {};
  for (const [rel, hash] of Object.entries(sourceSkill.files ?? {})) {
    if (!isUserOwned(rel, sourceSkill)) files[foldKey(rel, caseInsensitive)] = { rel, hash };
  }
  return files;
}

function isUserOwned(rel, sourceSkill) {
  const setup = sourceSkill?.setup ?? {};
  return isProtected(rel, setup.protected ?? DEFAULT_PROTECTED) || isKept(rel, setup.keep ?? []);
}

function mapByFold(files, caseInsensitive) {
  return new Map(Object.entries(files).map(([rel, hash]) => [foldKey(rel, caseInsensitive), { rel, hash }]));
}

function hashesOf(files) {
  return Object.fromEntries(Object.values(files).map((file) => [file.rel, file.hash]));
}

function snapshotFiles(scanSkill, sourceSkill) {
  return Object.keys(scanSkill.disk.files).filter((rel) => !isUserOwned(rel, sourceSkill)).sort();
}

function directoryKeys(files, caseInsensitive) {
  const dirs = new Set();
  const values = files instanceof Map ? files.values() : Object.values(files);
  for (const { rel } of values) {
    const segments = rel.split("/");
    for (let index = 1; index < segments.length; index++) {
      dirs.add(foldKey(segments.slice(0, index).join("/"), caseInsensitive));
    }
  }
  return dirs;
}

function sourceOp({ operation, file, sourceSkill, row, preimage = null, diskRel }) {
  return {
    op: operation,
    path: diskRel ?? file.rel,
    src: absoluteSource(sourceSkill, file.rel),
    hash: file.hash,
    preimage,
    row,
  };
}

function deleteOp(rel, preimage = null, row) {
  return { op: "delete", path: rel, src: null, hash: null, preimage, row };
}

function absoluteSource(sourceSkill, rel) {
  return path.join(sourceSkill.dir, ...rel.split("/"));
}

function sortOps(ops, caseInsensitive) {
  ops.sort((left, right) => OPERATION_ORDER[left.op] - OPERATION_ORDER[right.op]
    || foldKey(left.path, caseInsensitive).localeCompare(foldKey(right.path, caseInsensitive)));
}

function sourceFile(sourceSkill, rel, caseInsensitive) {
  const key = foldKey(rel, caseInsensitive);
  const found = Object.entries(sourceSkill.files ?? {}).find(([candidate]) => foldKey(candidate, caseInsensitive) === key);
  return found ? { rel: found[0], hash: found[1] } : null;
}

function hasSourcePath(sourceSkill, rel, caseInsensitive) {
  return sourceFile(sourceSkill, rel, caseInsensitive) !== null;
}

function upstreamHash(sourceSkill) {
  return sourceSkill.upstream ?? hashTree(sourceSkill.files ?? {});
}

function isHeldUnchanged(entry, sourceSkill) {
  return Boolean(entry?.held && sourceSkill && entry.held.upstream === upstreamHash(sourceSkill));
}

function hasManagedEdits(entry, disk, caseInsensitive) {
  const current = mapByFold(disk.files, caseInsensitive);
  return Object.entries(entry.files ?? {}).some(([rel, hash]) => current.get(foldKey(rel, caseInsensitive))?.hash !== hash);
}

function baselineAfterUserOwned(files, userOwned, caseInsensitive) {
  const owned = new Set(userOwned.map((rel) => foldKey(rel, caseInsensitive)));
  return Object.fromEntries(Object.entries(files).filter(([rel]) => !owned.has(foldKey(rel, caseInsensitive))));
}

function listPending(stateDir, skill) {
  return listRelativeFiles(path.join(stateDir, "pending", skill));
}

function listProtectedFiles(dir, globs) {
  return listRelativeFiles(dir).filter((rel) => isProtected(rel, globs)).sort();
}

function listUserOwnedFiles(dir, protectedGlobs, keep) {
  return listRelativeFiles(dir).filter((rel) => isProtected(rel, protectedGlobs) || isKept(rel, keep));
}

function listRelativeFiles(dir) {
  try {
    return listFiles(dir, { skip: () => false }).files.sort();
  } catch (error) {
    if (isMissingPathError(error)) return [];
    throw error;
  }
}

function isProtectedTree(rel, globs) {
  return globs.some((glob) => {
    const segments = glob.split("/");
    if (segments.at(-1) !== "**") return false;
    const root = segments.slice(0, -1);
    if (root.some((segment) => /[*?]/.test(segment))) return false;
    const prefix = root.join("/").toLowerCase();
    const candidate = rel.toLowerCase();
    return prefix.length > 0 && (candidate === prefix || candidate.startsWith(`${prefix}/`));
  });
}

function restoreSetup(sourceSkill, entry) {
  return {
    protected: sourceSkill?.setup?.protected ?? entry?.protected ?? DEFAULT_PROTECTED,
    keep: sourceSkill?.setup?.keep ?? entry?.keep ?? [],
  };
}

function getEntry(record, name) {
  const entries = record?.record?.skills ?? record?.skills ?? {};
  const actual = findRecordKey({record: {skills: entries}, name, caseInsensitive: true});
  return actual === null ? null : { name: actual, value: entries[actual] };
}

function findByName(items, name) {
  return items?.find((item) => sameName(item.name, name)) ?? null;
}

function sameName(left, right) {
  return foldKey(left, true) === foldKey(right, true);
}

function isBusy(busy, name) {
  const key = Object.keys(busy ?? {}).find((candidate) => sameName(candidate, name));
  return Boolean(key && busy[key]?.busy);
}

function sameHashes(first, second, caseInsensitive) {
  const left = mapByFold(first, caseInsensitive);
  const right = mapByFold(second, caseInsensitive);
  return left.size === right.size && [...left].every(([key, file]) => right.get(key)?.hash === file.hash);
}

function sameStrings(first, second) {
  return first.length === second.length && first.every((value, index) => value === second[index]);
}

function addCompanionNotice(skill, context) {
  const selected = new Set(context.selection.skills.map((item) => foldKey(item.scanSkill?.name ?? item.name, true)));
  const installed = new Set(Object.keys(context.record?.record?.skills ?? context.record?.skills ?? {})
    .map((name) => foldKey(name, true)));
  for (const companion of skill.companions) {
    const key = foldKey(companion, true);
    if (!selected.has(key) && !installed.has(key)) skill.notices.push(`suggests ${companion}`);
  }
}

function isoNow(now) {
  return now instanceof Date ? now.toISOString() : new Date(now).toISOString();
}

function finishPlan(plan, record, target) {
  plan.exit = Math.max(plan.exit, 0, ...plan.skills.map((skill) => skill.exit));
  plan.recordBytesHash = record?.bytesHash ?? "";
  plan.fingerprint = fingerprint({ ...plan, recordStatus: record?.status }, target);
  return plan;
}

function touchedPaths(plan) {
  const paths = new Set();
  for (const skill of plan.skills) {
    if (skill.unlink) paths.add(skill.name);
    addOperationPaths(paths, skill.name, skill.ops);
    addOperationPaths(paths, skill.migrateFrom?.skill, skill.migrateFrom?.remove?.ops ?? []);
    for (const rel of skill.migrateFrom?.protectedMoves ?? []) {
      paths.add(`${skill.migrateFrom.skill}/${rel}`);
      paths.add(`${skill.name}/${rel}`);
    }
  }
  return [...paths].sort();
}

function addOperationPaths(paths, skillName, ops) {
  for (const op of ops) {
    paths.add(`${skillName}/${op.path}`);
    if (op.to) paths.add(`${skillName}/${op.to}`);
  }
}

function hashCurrent(absolute) {
  let stat;
  try {
    stat = fs.lstatSync(absolute);
  } catch (error) {
    if (isMissingPathError(error)) return "null";
    throw error;
  }
  if (stat.isSymbolicLink()) {
    return createHash("sha256").update(fs.readlinkSync(absolute)).digest("hex");
  }
  if (stat.isDirectory()) return "directory";
  return hashFile(absolute) ?? "null";
}
