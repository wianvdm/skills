import { existsSync, lstatSync, readdirSync, readlinkSync } from "node:fs";
import path from "node:path";

import * as defaultFs from "./fsops.mjs";
import { hashFile } from "./hash.mjs";
import { readJournals, removeJournal, setAsideJournal } from "./journal.mjs";
import {
  defaultCaseInsensitive,
  foldKey,
  isKept,
  isProtected,
  validateRelPath,
} from "./paths.mjs";
import { findRecordKey, writeRecord } from "./record.mjs";
import { createSnapshot } from "./snapshot.mjs";

export function recover({
  target,
  stateDir,
  record,
  now = new Date(),
  fs = defaultFs,
  caseInsensitive = defaultCaseInsensitive(),
}) {
  if (record.status !== undefined && record.status !== "ok") {
    throw new Error(`Recovery requires a readable record; status is ${record.status}.`);
  }
  const initialRecord = record.status === "ok" ? record.record : record;
  const context = {target, stateDir, now, fs, caseInsensitive};
  const journals = readJournals(stateDir);
  let nextRecord = structuredClone(initialRecord);

  if (journals.corrupt.length > 0) {
    return recoverCorrupt({journals: journals.corrupt, record: nextRecord, context});
  }
  if (journals.ok.length === 0) {
    return {status: "none", skills: [], record: nextRecord, messages: []};
  }

  const skills = [];
  const messages = [];
  for (const journal of journals.ok) {
    skills.push(journal.skill);
    const validationError = validateJournal({journal, record: nextRecord, context});
    if (validationError) {
      return incompleteRecovery({ journal, reason: validationError, record: nextRecord, context, skills, messages });
    }

    const missing = missingPreimage({journal, context});
    if (missing) {
      const reason = `Missing or invalid pre-image for ${missing.path}: ${missing.preimageFile ?? "none"}.`;
      return incompleteRecovery({ journal, reason, record: nextRecord, context, skills, messages });
    }

    try {
      const recovered = recoverJournal({ journal, record: nextRecord, context });
      nextRecord = recovered.record;
      messages.push(`${journal.skill}: rolled back.`);
    } catch (error) {
      const reason = errorMessage(error);
      const message = `${journal.skill}: recovery incomplete: ${reason}`;
      return incompleteRecovery({ journal, reason, message, record: nextRecord, context, skills, messages });
    }
  }

  return {status: "recovered", skills, record: nextRecord, messages};
}

function recoverJournal({ journal, record, context }) {
  for (const op of [...journal.ops].reverse()) recoverOp({ journal, op, record, context });
  restorePending({ journal, context });
  removeJournal(context.stateDir, journal.skill);
  removeTree(resolveContained(context.stateDir, `staging/${journal.skill}`));
  removeTree(resolveContained(context.stateDir, `preimage/${journal.skill}`));
  const clearedRecord = clearIncomplete(record, journal.skill, context.caseInsensitive);
  if (clearedRecord !== record) writeRecord(context.target, clearedRecord);
  return { record: clearedRecord };
}

function incompleteRecovery({ journal, reason, message = `${journal.skill}: ${reason}`, record, context, skills, messages }) {
  const nextRecord = incompleteRecord({ record, journal, reason, context });
  writeRecord(context.target, nextRecord);
  const aside = setAsideJournal({stateDir: context.stateDir, skill: journal.skill, now: context.now});
  messages.push(`${message} Journal set aside at ${aside}.`);
  return { status: "incomplete", skills, record: nextRecord, messages };
}

function recoverCorrupt({journals, record, context}) {
  let nextRecord = structuredClone(record);
  const skills = [];
  const messages = [];
  for (const corrupt of journals) {
    const aside = setAsideJournal({stateDir: context.stateDir, skill: corrupt.skill, now: context.now});
    const journal = {skill: corrupt.skill, ops: []};
    const reason = `Corrupt journal set aside at ${aside}.`;
    nextRecord = incompleteRecord({record: nextRecord, journal, reason, context});
    skills.push(corrupt.skill);
    messages.push(`${corrupt.skill}: ${reason}`);
  }
  writeRecord(context.target, nextRecord);
  return {status: "corrupt", skills, record: nextRecord, messages};
}

function validateJournal({journal, record, context}) {
  try {
    validateSkillName(journal.skill, context.target);
    const key = findRecordKey({record, name: journal.skill, caseInsensitive: context.caseInsensitive}) ?? journal.skill;
    const entry = record.skills?.[key];
    for (const op of journal.ops) {
      if (op.op === "unlink") {
        validateUnlink(op);
        continue;
      }
      validateJournalPath({ rel: op.path, entry, journal, caseInsensitive: context.caseInsensitive });
      if (op.op === "rename") {
        validateJournalPath({ rel: op.to, entry, journal, caseInsensitive: context.caseInsensitive });
      }
      if (op.preimage_file) resolveContained(context.stateDir, op.preimage_file);
    }
    return null;
  } catch (error) {
    return errorMessage(error);
  }
}

function validateSkillName(name, target) {
  if (!name || name === "." || name === ".." || /[\\/]/.test(name)) {
    throw new Error(`Invalid skill name in journal: ${name}`);
  }
  resolveContained(target, name);
}

function validateJournalPath({ rel, entry, journal, caseInsensitive }) {
  const error = validateRelPath(rel);
  if (error) throw new Error(`Invalid journal path "${rel}": ${error}`);
  const protectedMove = (journal.protectedMoves ?? [])
    .some((candidate) => foldKey(candidate, caseInsensitive) === foldKey(rel, caseInsensitive));
  if ((!protectedMove && isProtected(rel, entry?.protected ?? [])) || isKept(rel, entry?.keep ?? [])) {
    throw new Error(`Journal names protected or kept path: ${rel}`);
  }
}

function validateUnlink(op) {
  if (op.path !== "" || typeof op.link_target !== "string" || !path.isAbsolute(op.link_target)) {
    throw new Error("Invalid unlink journal operation.");
  }
}

function resolveContained(root, rel) {
  if (path.isAbsolute(rel) || rel.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
    throw new Error(`Path escapes its root: ${rel}`);
  }
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(root, ...rel.split("/"));
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Path escapes its root: ${rel}`);
  }
  return resolved;
}

function missingPreimage({journal, context}) {
  const dir = resolveContained(context.target, journal.skill);
  for (const op of journal.ops) {
    if (op.preimage_hash === null) continue;
    const destination = resolveContained(dir, op.path);
    if (currentHash(destination) === op.preimage_hash) continue;
    const problem = checkPreimage({op, context});
    if (problem) return {path: op.path, preimageFile: op.preimage_file, ...problem};
  }
  return null;
}

function checkPreimage({op, context}) {
  if (!op.preimage_file) return {error: "no pre-image path"};
  const preimage = resolveContained(context.stateDir, op.preimage_file);
  if (hashFile(preimage) !== op.preimage_hash) return {error: "pre-image hash mismatch"};
  return null;
}

function recoverOp({journal, op, record, context}) {
  if (op.op === "unlink") {
    recoverUnlink({journal, op, context});
    return;
  }
  if (op.op === "rename") {
    recoverRename({journal, op, record, context});
    return;
  }
  const dir = resolveContained(context.target, journal.skill);
  const destination = resolveContained(dir, op.path);
  const diskHash = currentHash(destination);
  if (diskHash === op.preimage_hash) return;
  if (diskHash !== op.planned_hash && diskHash !== null) {
    snapshotDiverged({journal, rel: op.path, record, context});
  }
  restorePreimage({journal, op, destination, context});
}

function recoverUnlink({journal, op, context}) {
  const dir = resolveContained(context.target, journal.skill);
  try {
    const stat = lstatSync(dir);
    if (stat.isSymbolicLink() && path.resolve(path.dirname(dir), readlinkSync(dir)) === op.link_target) return;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  context.fs.removeEmptyDirs(dir, context.target);
  context.fs.createDirectoryLink(op.link_target, dir);
}

function recoverRename({journal, op, record, context}) {
  const dir = resolveContained(context.target, journal.skill);
  const oldPath = resolveContained(dir, op.path);
  const newPath = resolveContained(dir, op.to);
  const oldHash = currentHash(oldPath);
  const newHash = currentHash(newPath);
  if (renameMatchesPreimage({op, oldPath, newPath, oldHash, newHash, context})) return;

  if (newHash !== null && newHash !== op.planned_hash) {
    snapshotDiverged({journal, rel: op.to, record, context});
  }
  if (oldHash !== null && oldHash !== op.preimage_hash) {
    snapshotDiverged({journal, rel: op.path, record, context});
  }
  if (newHash !== null) {
    restoreRenamedPath({ op, dir, oldPath, newPath, context });
    context.fs.removeEmptyDirs(path.dirname(newPath), dir);
    return;
  }
  restorePreimage({journal, op, destination: oldPath, context});
}

function restoreRenamedPath({ op, dir, oldPath, newPath, context }) {
  if (foldKey(op.path, context.caseInsensitive) === foldKey(op.to, context.caseInsensitive)) {
    context.fs.renameCaseOnly(dir, op.to, op.path);
    return;
  }
  context.fs.renameOver(newPath, oldPath);
}

function renameMatchesPreimage({op, oldPath, newPath, oldHash, newHash, context}) {
  if (foldKey(op.path, context.caseInsensitive) !== foldKey(op.to, context.caseInsensitive)) {
    return oldHash === op.preimage_hash && newHash === null;
  }
  return exactPathExists(oldPath) && !exactPathExists(newPath);
}

function exactPathExists(absPath) {
  try {
    const names = readdirSync(path.dirname(absPath));
    return names.includes(path.basename(absPath));
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function currentHash(absPath) {
  try {
    return hashFile(absPath);
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code)) return null;
    throw error;
  }
}

function restorePreimage({journal, op, destination, context}) {
  if (op.preimage_hash === null) {
    context.fs.removeFile(destination);
    context.fs.removeEmptyDirs(path.dirname(destination), resolveContained(context.target, journal.skill));
    return;
  }
  const problem = checkPreimage({op, context});
  if (problem) throw new Error(`Missing or invalid pre-image for ${op.path}: ${problem.error}.`);
  const preimage = resolveContained(context.stateDir, op.preimage_file);
  context.fs.copyFileSafe(preimage, destination);
}

function snapshotDiverged({journal, rel, record, context}) {
  createSnapshot({
    stateDir: context.stateDir,
    skill: journal.skill,
    fromDir: resolveContained(context.target, journal.skill),
    files: [rel],
    pinned: false,
    version: record.skills?.[findRecordKey({
      record, name: journal.skill, caseInsensitive: context.caseInsensitive,
    })]?.version ?? null,
    reason: "recovery-diverged",
    now: context.now,
    fs: context.fs,
  });
}

function incompleteRecord({record, journal, reason, context}) {
  const next = structuredClone(record);
  next.skills ??= {};
  const key = findRecordKey({record: next, name: journal.skill, caseInsensitive: context.caseInsensitive}) ?? journal.skill;
  const previous = next.skills[key] ?? {};
  const created = previous.incomplete?.created ?? !Object.hasOwn(next.skills, key);
  const files = [...new Set(journal.ops.filter((op) => op.op !== "unlink")
    .flatMap((op) => op.to ? [op.path, op.to] : [op.path]))];
  next.skills[key] = {
    version: previous.version ?? "v0.0.0",
    source: previous.source ?? {commit: null, dirty: false},
    installed_at: previous.installed_at ?? context.now.toISOString(),
    files: previous.files ?? {},
    protected: previous.protected ?? [],
    keep: previous.keep ?? [],
    held: previous.held ?? null,
    ...previous,
    incomplete: {reason, since: context.now.toISOString(), files, created},
    setup: previous.setup ?? {applied: {}, declined: {}},
  };
  return next;
}

function clearIncomplete(record, skill, caseInsensitive) {
  const key = findRecordKey({record, name: skill, caseInsensitive});
  if (key === null) return record;
  const previous = record.skills[key];
  if (!previous?.incomplete) return record;
  const next = structuredClone(record);
  if (previous.incomplete.created) delete next.skills[key];
  else next.skills[key].incomplete = null;
  return next;
}

function restorePending({journal, context}) {
  if (!journal.pending) return;
  const destination = resolveContained(context.stateDir, `pending/${journal.skill}`);
  const backup = resolveContained(context.stateDir, `preimage/${journal.skill}/pending-old`);
  if (journal.pending.hadPending && !existsSync(backup)) return;
  removeTree(destination);
  if (journal.pending.hadPending) context.fs.renameOver(backup, destination);
}

function removeTree(absPath) {
  defaultFs.removeTree(absPath);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
