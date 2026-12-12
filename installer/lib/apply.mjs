import { readFileSync, readlinkSync, statSync } from "node:fs";
import path from "node:path";
import { setImmediate as yieldImmediate } from "node:timers/promises";

import * as defaultFs from "./fsops.mjs";
import { hashFile } from "./hash.mjs";
import { removeEmptyDirectory, removeJournal, writeJournal } from "./journal.mjs";
import {
  defaultCaseInsensitive,
  foldKey,
  isKept,
  isProtected,
  validateRelPath,
} from "./paths.mjs";
import { verifyFingerprint } from "./plan.mjs";
import { findRecordKey, writeRecord } from "./record.mjs";
import { createSnapshot } from "./snapshot.mjs";
import { frontmatterVersion, parseFrontmatter } from "./source.mjs";

const DISK_SPACE_MARGIN = 1.2;
const ERROR_EXIT = 3;
const INTERRUPTED_EXIT = 130;
const JOURNAL_SCHEMA = 1;

class InterruptedError extends Error {}

export async function applyPlan({
  plan,
  target,
  stateDir,
  record,
  source,
  signal,
  now = new Date(),
  fs = defaultFs,
  freeBytes,
  onOp = () => {},
  caseInsensitive = defaultCaseInsensitive(),
}) {
  const context = {
    target,
    stateDir,
    source: source ?? plan.source,
    signal,
    now,
    fs,
    onOp,
    caseInsensitive,
    freeBytes: freeBytes ?? defaultFs.freeBytes,
  };
  let nextRecord = structuredClone(record);
  const activeSkills = plan.skills.filter(hasWork);
  const inactiveResults = plan.skills.filter((skill) => !hasWork(skill)).map(skippedResult);

  if (!verifyFingerprint(plan, target)) {
    return failureBeforeWrite({
      plan,
      record: nextRecord,
      message: "Plan fingerprint no longer matches the target; re-plan before applying.",
    });
  }

  let requiredBytes;
  try {
    validateSkills(activeSkills, context);
    requiredBytes = requiredDiskBytes(activeSkills, context);
  } catch (error) {
    return failureBeforeWrite({plan, record: nextRecord, message: errorMessage(error)});
  }

  const availableBytes = context.freeBytes(target);
  if (availableBytes < Math.ceil(requiredBytes * DISK_SPACE_MARGIN)) {
    return failureBeforeWrite({
      plan,
      record: nextRecord,
      message: `Insufficient disk space: need ${Math.ceil(requiredBytes * DISK_SPACE_MARGIN)} bytes, have ${availableBytes}.`,
    });
  }

  try {
    for (const skill of activeSkills) stageSkill({skill, context});
  } catch (error) {
    cleanupStaging(activeSkills, context);
    return failureBeforeWrite({plan, record: nextRecord, message: errorMessage(error)});
  }

  const prepared = [];
  const results = [...inactiveResults];
  for (const skill of activeSkills) {
    try {
      prepared.push(prepareSkill({skill, context}));
    } catch (error) {
      cleanupSkill({skill, context, journalWritten: true});
      results.push({name: skill.name, status: "skipped", error: errorMessage(error)});
    }
  }

  await yieldImmediate();
  if (signal?.aborted) {
    for (const item of prepared) cleanupSkill({...item, context});
    return interruptedBeforeWrite({plan, record: nextRecord, results});
  }

  let exit = results.length > inactiveResults.length ? ERROR_EXIT : 0;
  let interrupted = false;
  for (let index = 0; index < prepared.length; index += 1) {
    const item = prepared[index];
    if (index > 0) await yieldImmediate();
    if (signal?.aborted) {
      interrupted = true;
      exit = INTERRUPTED_EXIT;
      results.push({name: item.skill.name, status: "interrupted", error: "Interrupted before apply."});
      results.push(...prepared.slice(index + 1).map(({skill}) => ({name: skill.name, status: "interrupted"})));
      cleanupRemaining(prepared.slice(index), context);
      break;
    }

    const outcome = await applyPreparedSkill({item, context, record: nextRecord});
    nextRecord = outcome.record;
    results.push(...outcome.results);
    exit = Math.max(exit, outcome.exit);
    interrupted = outcome.interrupted;

    if (outcome.stop) {
      cleanupRemaining(prepared.slice(index + 1), context);
      results.push(...prepared.slice(index + 1).map(({skill}) => skippedResult(skill)));
      break;
    }
  }

  const ordered = orderResults(plan, results);
  exit = Math.max(exit, pendingExit(plan, ordered));
  return {results: ordered, record: nextRecord, interrupted, exit};
}

function pendingExit(plan, results) {
  const applied = new Set(results.filter((result) => result.status === "applied").map((result) => result.name));
  return Math.max(0, ...plan.skills
    .filter((skill) => skill.action === "hold" || !applied.has(skill.name))
    .map((skill) => skill.exit));
}

function hasWork(skill) {
  return Boolean(
    skill.unlink ||
    skill.ops.length ||
    skill.snapshots.length ||
    skill.pending ||
    skill.record !== "keep" ||
    skill.removeEmptyDir ||
    skill.migrateFrom
  );
}

function skippedResult(skill) {
  return {name: skill.name, status: "skipped"};
}

function failureBeforeWrite({plan, record, message}) {
  return {
    results: plan.skills.map((skill) => ({name: skill.name, status: "skipped", error: message})),
    record,
    interrupted: false,
    exit: ERROR_EXIT,
  };
}

function interruptedBeforeWrite({plan, record, results}) {
  const byName = new Map(results.map((result) => [result.name, result]));
  for (const skill of plan.skills) {
    if (!byName.has(skill.name)) byName.set(skill.name, {name: skill.name, status: "interrupted"});
  }
  return {
    results: orderResults(plan, [...byName.values()]),
    record,
    interrupted: true,
    exit: INTERRUPTED_EXIT,
  };
}

function orderResults(plan, results) {
  const byName = new Map(results.map((result) => [result.name, result]));
  return plan.skills.map((skill) => byName.get(skill.name) ?? skippedResult(skill));
}

function validateSkills(skills, context) {
  for (const skill of skills) validateSkill({skill, context});
}

function validateSkill({skill, context}) {
  validateSkillName(skill.name, context.target);
  if (skill.migrateFrom) validateSkillName(skill.migrateFrom.skill, context.target);
  if (skill.migrateFrom?.remove) validateSkill({skill: skill.migrateFrom.remove, context});
  for (const op of skill.ops) {
    validateUserPath(op.path, skill);
    if (op.to) validateUserPath(op.to, skill);
  }
  for (const replacement of skill.pending?.replace ?? []) validateUserPath(replacement.path, skill);
  for (const snapshot of skill.snapshots) {
    for (const rel of snapshot.files) validateUserPath(rel, skill);
  }
  for (const rel of skill.migrateFrom?.protectedMoves ?? []) validateRel(rel);
}

function validateSkillName(name, target) {
  if (!name || name === "." || name === ".." || /[\\/]/.test(name)) {
    throw new Error(`Invalid skill name: ${name}`);
  }
  resolveContained(target, name);
}

function validateUserPath(rel, skill) {
  validateRel(rel);
  if (isProtected(rel, skill.protected) || isKept(rel, skill.keep)) {
    throw new Error(`Refusing to write protected or kept path ${skill.name}/${rel}.`);
  }
}

function validateRel(rel) {
  const error = validateRelPath(rel);
  if (error) throw new Error(`Invalid relative path "${rel}": ${error}`);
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

function skillDir(skill, context) {
  return resolveContained(context.target, skill.name);
}

function stagedOpPath(skill, op, context) {
  return resolveContained(context.stateDir, `staging/${skill.name}/ops/${op.path}`);
}

function stagedPendingDir(skill, context) {
  return resolveContained(context.stateDir, `staging/${skill.name}/pending`);
}

function preimagePath({ skill, index, rel, context }) {
  return resolveContained(context.stateDir, `preimage/${skill.name}/${index}/${rel}`);
}

function preimageRel(skill, index, rel) {
  return `preimage/${skill.name}/${index}/${rel}`;
}

function pendingDir(skill, context) {
  return resolveContained(context.stateDir, `pending/${skill.name}`);
}

function pendingBackupDir(skill, context) {
  return resolveContained(context.stateDir, `preimage/${skill.name}/pending-old`);
}

function requiredDiskBytes(skills, context) {
  let bytes = 0;
  for (const skill of skills) bytes += skillDiskBytes(skill, context);
  return bytes;
}

function skillDiskBytes(skill, context) {
  let bytes = skill.migrateFrom?.remove ? skillDiskBytes(skill.migrateFrom.remove, context) : 0;
  for (const rel of skill.migrateFrom?.protectedMoves ?? []) {
    bytes += fileSize(resolveContained(resolveContained(context.target, skill.migrateFrom.skill), rel));
  }
  for (const op of skill.ops) {
    if (op.src) bytes += fileSize(op.src);
    if (op.op === "replace" || op.op === "delete") {
      bytes += fileSize(resolveContained(skillDir(skill, context), op.path));
    }
  }
  for (const snapshot of skill.snapshots) {
    const fromDir = snapshot.from === "pending" ? pendingDir(skill, context) : skillDir(skill, context);
    for (const rel of snapshot.files) bytes += fileSize(resolveContained(fromDir, rel));
  }
  for (const replacement of skill.pending?.replace ?? []) bytes += fileSize(replacement.src);
  return bytes;
}

function fileSize(absPath) {
  try {
    return statSync(absPath).size;
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
}

function stageSkill({skill, context}) {
  for (const op of skill.ops) {
    if (!op.src) continue;
    const staged = stagedOpPath(skill, op, context);
    context.fs.copyFileSafe(op.src, staged);
    verifyHash(staged, op.hash, `staged ${skill.name}/${op.path}`);
  }
  if (!skill.pending?.replace) return;
  context.fs.makeDirectory(stagedPendingDir(skill, context), {recursive: true});
  for (const replacement of skill.pending.replace) {
    const staged = resolveContained(stagedPendingDir(skill, context), replacement.path);
    context.fs.copyFileSafe(replacement.src, staged);
    verifyHash(staged, pendingHash(replacement), `staged pending ${skill.name}/${replacement.path}`);
  }
}

function pendingHash(replacement) {
  return replacement.hash ?? hashFile(replacement.src);
}

function currentHash(absPath) {
  try {
    return hashFile(absPath);
  } catch (error) {
    if (error.code === "EISDIR") return null;
    throw error;
  }
}

function verifyHash(absPath, expected, label) {
  const actual = hashFile(absPath);
  if (actual !== expected) {
    throw new Error(`Hash mismatch for ${label}: expected ${expected}, got ${actual}.`);
  }
}

function prepareSkill({skill, context}) {
  const removal = migrationRemoval(skill);
  const moves = skill.migrateFrom?.protectedMoves ?? [];
  const moveOps = protectedMoveOps(skill, moves, context);
  const journal = skillJournal({skill, context});
  journal.protectedMoves = moves;
  if (skill.unlink) journal.ops.unshift(unlinkJournalOp(skill, context));
  journal.ops.splice(skill.unlink ? 1 : 0, 0, ...moveOps.map((op) => journalOp({
    skill, op: {...op, op: "create", preimage: null}, index: 0,
  })));

  const migrationJournal = removal ? skillJournal({skill: removal, context}) : null;
  if (migrationJournal) {
    migrationJournal.protectedMoves = moves;
    migrationJournal.ops.unshift(...moveOps.map((op, index) => journalOp({
      skill: removal, op, index,
    })));
    for (let index = 0; index < removal.ops.length; index += 1) {
      const journalIndex = index + moves.length;
      migrationJournal.ops[moves.length + index].preimage_file = removal.ops[index].op === "replace"
        || removal.ops[index].op === "delete" ? preimageRel(removal, journalIndex, removal.ops[index].path) : null;
    }
  }

  const journalWritten = Boolean(journal.ops.length || journal.pending || skill.migrateFrom);
  const migrationJournalWritten = Boolean(migrationJournal
    && (migrationJournal.ops.length || migrationJournal.pending));
  if (journalWritten) writeJournal(context.stateDir, journal);
  if (migrationJournalWritten) writeJournal(context.stateDir, migrationJournal);

  copyPreimages({skill, ops: skill.ops, context});
  if (removal) {
    copyPreimages({skill: removal, ops: moveOps, context});
    copyPreimages({skill: removal, ops: removal.ops, indexOffset: moves.length, context});
  }
  prepareSnapshots(skill, context);
  if (removal) prepareSnapshots(removal, context);

  return {skill, journal, journalWritten, migrationJournal, migrationJournalWritten};
}

function skillJournal({skill, context}) {
  return {
    schema: JOURNAL_SCHEMA,
    skill: skill.name,
    started_at: context.now.toISOString(),
    pending: skill.pending ? {hadPending: pathExists(pendingDir(skill, context))} : null,
    ops: skill.ops.map((op, index) => journalOp({skill, op, index})),
  };
}

function journalOp({skill, op, index}) {
  return {
    op: op.op,
    path: op.path,
    ...(op.to ? {to: op.to} : {}),
    preimage_hash: op.preimage ?? null,
    planned_hash: op.hash ?? null,
    preimage_file: op.op === "replace" || op.op === "delete"
      ? preimageRel(skill, index, op.path)
      : null,
  };
}

function unlinkJournalOp(skill, context) {
  const link = skillDir(skill, context);
  return {
    op: "unlink",
    path: "",
    link_target: path.resolve(path.dirname(link), readlinkSync(link)),
    preimage_hash: null,
    planned_hash: null,
    preimage_file: null,
  };
}

function protectedMoveOps(skill, moves, context) {
  if (!skill.migrateFrom) return [];
  const oldDir = resolveContained(context.target, skill.migrateFrom.skill);
  return moves.map((rel) => {
    const hash = hashFile(resolveContained(oldDir, rel));
    return {
      op: "delete",
      path: rel,
      src: null,
      hash,
      preimage: hash,
      row: null,
    };
  });
}

function copyPreimages({skill, ops, indexOffset = 0, context}) {
  for (let index = 0; index < ops.length; index += 1) {
    const op = ops[index];
    if (op.op !== "replace" && op.op !== "delete") continue;
    const sourcePath = resolveContained(skillDir(skill, context), op.path);
    const backupPath = preimagePath({ skill, index: index + indexOffset, rel: op.path, context });
    context.fs.copyFileSafe(sourcePath, backupPath);
    verifyHash(backupPath, op.preimage, `pre-image ${skill.name}/${op.path}`);
  }
}

function prepareSnapshots(skill, context) {
  for (const snapshot of skill.snapshots) {
    const fromDir = snapshot.from === "pending" ? pendingDir(skill, context) : skillDir(skill, context);
    createSnapshot({
      stateDir: context.stateDir,
      skill: skill.name,
      fromDir,
      files: snapshot.files,
      pinned: snapshot.pinned,
      version: snapshot.reason === "adopt" ? adoptedVersion(fromDir) : skill.version?.from ?? skill.version?.to ?? null,
      reason: snapshot.reason,
      record: snapshot.record,
      now: context.now,
      fs: context.fs,
    });
  }
}

function adoptedVersion(fromDir) {
  const skillMarkdown = resolveContained(fromDir, "SKILL.md");
  let text;
  try {
    text = readFileSync(skillMarkdown, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  return frontmatterVersion(text);
}

async function applyPreparedSkill({item, context, record}) {
  const {skill} = item;
  let migration = null;
  let pending = null;
  let migrationPending = null;
  let nextRecord = record;
  const removal = migrationRemoval(skill);
  try {
    if (skill.unlink) context.fs.removeFile(skillDir(skill, context));
    migration = protectedMoveState(skill, context);
    pending = pendingState(skill, context);
    migrationPending = removal ? pendingState(removal, context) : null;
    applyProtectedMoves(migration, context);
    applyPending(skill, pending, context);
    applyPending(removal, migrationPending, context);
    await applyOps(skill, context);
    if (removal) await applyOps(removal, context);
    if (skill.removeEmptyDir) context.fs.removeEmptyDirs(skillDir(skill, context), context.target);
    if (removal?.removeEmptyDir) context.fs.removeEmptyDirs(skillDir(removal, context), context.target);
    verifyAppliedSkill(skill, context);
    if (removal) verifyAppliedSkill(removal, context);
    nextRecord = updatedRecord({skill, record, context});
    if (skill.record !== "keep") writeRecord(context.target, nextRecord);
  } catch (error) {
    return rollbackPreparedSkill({item, context, record, error, pending, migrationPending});
  }

  try {
    cleanupSkill({...item, context});
  } catch (error) {
    return {
      record: nextRecord,
      results: [{name: skill.name, status: "applied", error: `Cleanup failed: ${errorMessage(error)}`, files: touchedFiles(skill)}],
      interrupted: false,
      exit: ERROR_EXIT,
      stop: false,
    };
  }
  return {
    record: nextRecord,
    results: [{name: skill.name, status: "applied", files: touchedFiles(skill)}],
    interrupted: false,
    exit: 0,
    stop: false,
  };
}

function migrationRemoval(skill) {
  if (!skill.migrateFrom) return null;
  if (skill.migrateFrom.remove) return skill.migrateFrom.remove;
  return {
    ...skill,
    name: skill.migrateFrom.skill,
    ops: [],
    snapshots: [],
    pending: null,
    record: "keep",
    removeEmptyDir: false,
    migrateFrom: null,
  };
}

function protectedMoveState(skill, context) {
  if (!skill.migrateFrom) return null;
  return {
    oldDir: resolveContained(context.target, skill.migrateFrom.skill),
    newDir: skillDir(skill, context),
    rels: [...skill.migrateFrom.protectedMoves],
  };
}

function applyProtectedMoves(migration, context) {
  if (!migration) return;
  for (const rel of migration.rels) {
    const source = resolveContained(migration.oldDir, rel);
    context.fs.renameOver(source, resolveContained(migration.newDir, rel));
    context.fs.removeEmptyDirs(path.dirname(source), migration.oldDir);
  }
}

function pendingState(skill, context) {
  if (!skill.pending) return null;
  const destination = pendingDir(skill, context);
  return {destination, backup: pendingBackupDir(skill, context), hadPending: pathExists(destination)};
}

function applyPending(skill, pending, context) {
  if (!skill || !pending) return;
  if (pending.hadPending) context.fs.renameOver(pending.destination, pending.backup);
  if (skill.pending.replace) context.fs.renameOver(stagedPendingDir(skill, context), pending.destination);
}

function assertNotAborted(signal) {
  if (signal?.aborted) throw new InterruptedError("Interrupted between file operations.");
}

async function applyOps(skill, context) {
  for (let index = 0; index < skill.ops.length; index += 1) {
    assertNotAborted(context.signal);
    const op = skill.ops[index];
    applyOp({skill, op, index, context});
    context.onOp({skill: skill.name, index, op});
    assertNotAborted(context.signal);
    await yieldImmediate();
    assertNotAborted(context.signal);
  }
}

function applyOp({skill, op, index, context}) {
  const dir = skillDir(skill, context);
  const destination = resolveContained(dir, op.path);
  if (op.op === "create" || op.op === "replace") {
    context.fs.renameOver(stagedOpPath(skill, op, context), destination);
    return;
  }
  if (op.op === "delete") {
    context.fs.removeFile(destination);
    context.fs.removeEmptyDirs(path.dirname(destination), dir);
    return;
  }
  if (op.op !== "rename") throw new Error(`Unsupported operation: ${op.op}`);
  if (foldKey(op.path, context.caseInsensitive) === foldKey(op.to, context.caseInsensitive)) {
    context.fs.renameCaseOnly(dir, op.path, op.to);
    context.fs.removeEmptyDirs(path.dirname(destination), dir);
    return;
  }
  context.fs.renameOver(destination, resolveContained(dir, op.to));
  context.fs.removeEmptyDirs(path.dirname(destination), dir);
}

function verifyAppliedSkill(skill, context) {
  const dir = skillDir(skill, context);
  const lastOps = new Map();
  for (const op of skill.ops) {
    const rel = op.op === "rename" ? op.to : op.path;
    lastOps.set(foldKey(rel, context.caseInsensitive), op);
  }
  for (const op of lastOps.values()) verifyAppliedOperation({ skill, op, dir, context });
  for (const replacement of skill.pending?.replace ?? []) {
    verifyHash(
      resolveContained(pendingDir(skill, context), replacement.path),
      pendingHash(replacement),
      `pending ${skill.name}/${replacement.path}`,
    );
  }
  if (skill.record !== "set") return;
  const skillMarkdown = resolveContained(dir, "SKILL.md");
  parseFrontmatter(readFileSync(skillMarkdown, "utf8"));
}

function verifyAppliedOperation({ skill, op, dir, context }) {
  if (op.op === "delete") {
    if (currentHash(resolveContained(dir, op.path)) !== null) {
      throw new Error(`Delete verification failed for ${skill.name}/${op.path}.`);
    }
    return;
  }
  const rel = op.op === "rename" ? op.to : op.path;
  verifyHash(resolveContained(dir, rel), op.hash, `applied ${skill.name}/${rel}`);
}

function setupRecord({ skill, previous }) {
  const setup = structuredClone(previous.setup ?? {applied: {}, declined: {}});
  if (skill.checkSteps?.length) setup.checks = structuredClone(skill.checkSteps);
  return setup;
}

function externalStateRecord({ skill, previous }) {
  if (!skill.externalState?.length && !previous.externalState) return {};
  return { externalState: structuredClone(skill.externalState ?? []) };
}

function updatedRecord({skill, record, context}) {
  const next = structuredClone(record);
  next.skills ??= {};
  if (skill.record === "delete") {
    const key = findRecordKey({record: next, name: skill.name, caseInsensitive: true}) ?? skill.name;
    delete next.skills[key];
    return next;
  }
  if (skill.record !== "set") return next;

  const key = findRecordKey({record: next, name: skill.name, caseInsensitive: true}) ?? skill.name;
  const previous = next.skills[key] ?? {};
  if (skill.migrateFrom) {
    const oldName = skill.migrateFrom.skill;
    const oldKey = findRecordKey({record: next, name: oldName, caseInsensitive: true}) ?? oldName;
    delete next.skills[oldKey];
  }
  if (skill.action === "hold") {
    next.skills[key] = {
      ...previous,
      protected: [...skill.protected],
      keep: [...skill.keep],
      held: skill.held ? structuredClone(skill.held) : null,
    };
    return next;
  }
  if (skill.restoreRecord) {
    next.skills[key] = structuredClone(skill.restoreRecord);
    return next;
  }
  next.skills[key] = {
    ...previous,
    version: skill.version?.to ?? previous.version ?? null,
    source: {
      commit: context.source?.commit ?? null,
      dirty: context.source?.dirty ?? false,
    },
    installed_at: context.now.toISOString(),
    files: {...skill.baseline},
    protected: [...skill.protected],
    keep: [...skill.keep],
    held: skill.held ? structuredClone(skill.held) : null,
    incomplete: null,
    setup: setupRecord({ skill, previous }),
    ...externalStateRecord({ skill, previous }),
  };
  return next;
}

function touchedFiles(skill) {
  return [...new Set(skill.ops.flatMap((op) => op.to ? [op.path, op.to] : [op.path]))];
}

function rollbackPreparedSkill({item, context, record, error, pending, migrationPending}) {
  const interrupted = error instanceof InterruptedError || context.signal?.aborted;
  const failures = rollbackSkill({item, context});
  if (item.migrationJournal) {
    failures.push(...rollbackJournal({
      skill: migrationRemoval(item.skill),
      journal: item.migrationJournal,
      context,
    }));
  }
  restorePending(pending, context, failures);
  restorePending(migrationPending, context, failures);

  if (failures.length > 0) {
    const files = touchedFiles(item.skill);
    const detail = failures.map(rollbackFailureMessage).join("; ");
    const nextRecord = markIncomplete({record, skill: item.skill, context, files, reason: detail});
    writeRecord(context.target, nextRecord);
    return {
      record: nextRecord,
      results: [{
        name: item.skill.name,
        status: "incomplete",
        error: `Rollback failed: ${detail}`,
        files,
      }],
      interrupted,
      exit: ERROR_EXIT,
      stop: true,
    };
  }

  cleanupSkill({...item, context});
  return {
    record,
    results: [{
      name: item.skill.name,
      status: interrupted ? "interrupted" : "rolled-back",
      error: errorMessage(error),
      files: touchedFiles(item.skill),
    }],
    interrupted,
    exit: interrupted ? INTERRUPTED_EXIT : ERROR_EXIT,
    stop: interrupted,
  };
}

function rollbackSkill({item, context}) {
  return rollbackJournal({skill: item.skill, journal: item.journal, context});
}

function rollbackJournal({skill, journal, context}) {
  const failures = [];
  const ops = [...journal.ops].reverse();
  for (const op of ops) {
    try {
      rollbackOp({skill, op, context});
    } catch (error) {
      failures.push({path: op.to ?? op.path, preimageFile: op.preimage_file, error});
    }
  }
  return failures;
}

function rollbackOp({skill, op, context}) {
  const dir = skillDir(skill, context);
  if (op.op === "unlink") {
    restoreLink({dir, op, context});
    return;
  }
  if (op.op === "rename") {
    rollbackRename({skill, op, dir, context});
    return;
  }
  const destination = resolveContained(dir, op.path);
  const diskHash = currentHash(destination);
  if (diskHash === op.preimage_hash) return;
  if (diskHash !== op.planned_hash && diskHash !== null) snapshotDiverged({skill, rel: op.path, context});
  restorePreimage({skill, op, destination, context});
}

function rollbackRename({skill, op, dir, context}) {
  const oldPath = resolveContained(dir, op.path);
  const newPath = resolveContained(dir, op.to);
  const oldHash = currentHash(oldPath);
  const newHash = currentHash(newPath);
  if (oldHash === op.preimage_hash && newHash === null) return;
  if (newHash !== null && newHash !== op.planned_hash) snapshotDiverged({skill, rel: op.to, context});
  if (oldHash !== null && oldHash !== op.preimage_hash) snapshotDiverged({skill, rel: op.path, context});
  if (newHash !== null) {
    restoreRenamedPath({ op, dir, oldPath, newPath, context });
    return;
  }
  restorePreimage({skill, op: {...op, path: op.to}, destination: oldPath, context});
}

function restoreRenamedPath({ op, dir, oldPath, newPath, context }) {
  if (foldKey(op.path, context.caseInsensitive) === foldKey(op.to, context.caseInsensitive)) {
    context.fs.renameCaseOnly(dir, op.to, op.path);
    return;
  }
  context.fs.renameOver(newPath, oldPath);
}

function restorePreimage({skill, op, destination, context}) {
  if (op.preimage_hash === null) {
    context.fs.removeFile(destination);
    context.fs.removeEmptyDirs(path.dirname(destination), skillDir(skill, context));
    return;
  }
  if (!op.preimage_file) throw new Error(`Missing pre-image for ${skill.name}/${op.path}.`);
  const backup = resolveContained(context.stateDir, op.preimage_file);
  verifyHash(backup, op.preimage_hash, `pre-image ${skill.name}/${op.path}`);
  context.fs.copyFileSafe(backup, destination);
}

function snapshotDiverged({skill, rel, context}) {
  createSnapshot({
    stateDir: context.stateDir,
    skill: skill.name,
    fromDir: skillDir(skill, context),
    files: [rel],
    pinned: false,
    version: skill.version?.from ?? skill.version?.to ?? null,
    reason: "rollback-diverged",
    now: context.now,
    fs: context.fs,
  });
}

function restorePending(pending, context, failures) {
  if (!pending) return;
  try {
    removeTree(pending.destination);
    if (pending.hadPending) context.fs.renameOver(pending.backup, pending.destination);
  } catch (error) {
    failures.push({path: "pending", preimageFile: pending.backup, error});
  }
}

function restoreLink({dir, op, context}) {
  context.fs.removeEmptyDirs(dir, context.target);
  context.fs.createDirectoryLink(op.link_target, dir);
}

function rollbackFailureMessage(failure) {
  const preimage = failure.preimageFile ?? "none";
  return `${failure.path} (pre-image: ${preimage}): ${errorMessage(failure.error)}`;
}

function markIncomplete({record, skill, context, files, reason}) {
  const next = structuredClone(record);
  next.skills ??= {};
  const key = findRecordKey({record: next, name: skill.name, caseInsensitive: true}) ?? skill.name;
  const previous = next.skills[key] ?? {};
  const created = previous.incomplete?.created ?? !Object.hasOwn(next.skills, key);
  next.skills[key] = {
    version: previous.version ?? skill.version?.from ?? skill.version?.to ?? "v0.0.0",
    source: previous.source ?? {commit: context.source?.commit ?? null, dirty: context.source?.dirty ?? false},
    installed_at: previous.installed_at ?? context.now.toISOString(),
    files: previous.files ?? {},
    protected: previous.protected ?? [...skill.protected],
    keep: previous.keep ?? [...skill.keep],
    held: previous.held ?? null,
    ...previous,
    incomplete: {reason, since: context.now.toISOString(), files, created},
    setup: previous.setup ?? {applied: {}, declined: {}},
  };
  return next;
}

function cleanupRemaining(items, context) {
  for (const item of items) cleanupSkill({...item, context});
}

function cleanupStaging(skills, context) {
  for (const skill of skills) {
    removeTree(resolveContained(context.stateDir, `staging/${skill.name}`));
  }
  cleanupStateDirectories(context);
}

function cleanupStateDirectories(context) {
  removeEmptyDirectory(resolveContained(context.stateDir, "staging"));
  removeEmptyDirectory(resolveContained(context.stateDir, "journal"));
}

function cleanupSkill({skill, context, journalWritten}) {
  if (journalWritten) removeJournal(context.stateDir, skill.name);
  removeTree(resolveContained(context.stateDir, `staging/${skill.name}`));
  removeTree(resolveContained(context.stateDir, `preimage/${skill.name}`));
  if (skill.migrateFrom) {
    removeJournal(context.stateDir, skill.migrateFrom.skill);
    removeTree(resolveContained(context.stateDir, `staging/${skill.migrateFrom.skill}`));
    removeTree(resolveContained(context.stateDir, `preimage/${skill.migrateFrom.skill}`));
  }
  cleanupStateDirectories(context);
}

function pathExists(absPath) {
  try {
    statSync(absPath);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function removeTree(absPath) {
  defaultFs.removeTree(absPath);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
