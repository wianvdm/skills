import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { makeSandbox, writeTargetFile } from "../test-support.mjs";
import { hashFile } from "./hash.mjs";
import { readJournals, writeJournal } from "./journal.mjs";
import { recover } from "./recovery.mjs";
import { emptyRecord, readRecord, writeRecord } from "./record.mjs";
import { listSnapshots } from "./snapshot.mjs";

const NOW = new Date("2026-12-10T12:00:00.000Z");

function sandboxFor(t, prefix) {
  const sandbox = makeSandbox(prefix);
  t.after(sandbox.cleanup);
  return sandbox;
}

function writeFile(absPath, content) {
  mkdirSync(path.dirname(absPath), {recursive: true});
  writeFileSync(absPath, content);
  return absPath;
}

function preimageFile({ sandbox, skill, rel, content }) {
  return writeFile(path.join(sandbox.stateDir, "preimage", skill, ...rel.split("/")), content);
}

function recordEntry(files = {}, incomplete = null) {
  return {
    version: "v1.0.0",
    source: {commit: "old", dirty: false},
    installed_at: "2026-12-01T00:00:00.000Z",
    files,
    protected: [],
    keep: [],
    held: null,
    incomplete,
    setup: {applied: {}, declined: {}},
  };
}

function journalOp({ sandbox, skill, op, rel, preimageContent, plannedContent }) {
  const preimageRel = op === "create" ? null : `preimage/${skill}/${rel}`;
  if (preimageContent !== null) preimageFile({ sandbox, skill, rel, content: preimageContent });
  const target = path.join(sandbox.target, skill, ...rel.split("/"));
  const preimage = preimageContent === null
    ? null
    : hashFile(path.join(sandbox.stateDir, "preimage", skill, ...rel.split("/")));
  let planned = null;
  if (plannedContent !== null) {
    const plannedFile = writeTargetFile({ sandbox, skill, rel, content: plannedContent });
    planned = hashFile(plannedFile);
    if (op === "delete") writeTargetFile({ sandbox, skill, rel, content: plannedContent });
  }
  return {op, path: rel, preimage_hash: preimage, planned_hash: planned, preimage_file: preimageRel};
}

function runRecover(sandbox, record) {
  return recover({target: sandbox.target, stateDir: sandbox.stateDir, record, now: NOW});
}

test("recovery handles pre-image, planned and diverged disk states and restores creates and deletes", (t) => {
  const sandbox = sandboxFor(t, "p3-recover-states-");
  const record = emptyRecord("1.0.0");
  record.skills.alpha = recordEntry({}, {reason: "previous failure", since: NOW.toISOString(), files: []});
  writeRecord(sandbox.target, record);

  const unchanged = journalOp({ sandbox, skill: "alpha", op: "replace", rel: "unchanged.txt", preimageContent: "old", plannedContent: "planned" });
  writeTargetFile({ sandbox, skill: "alpha", rel: "unchanged.txt", content: "old" });
  const planned = journalOp({ sandbox, skill: "alpha", op: "replace", rel: "planned.txt", preimageContent: "old", plannedContent: "planned" });
  const diverged = journalOp({ sandbox, skill: "alpha", op: "replace", rel: "diverged.txt", preimageContent: "old", plannedContent: "planned" });
  writeTargetFile({ sandbox, skill: "alpha", rel: "diverged.txt", content: "edited-after-crash" });
  const created = journalOp({ sandbox, skill: "alpha", op: "create", rel: "created.txt", preimageContent: null, plannedContent: "created" });
  const deleted = journalOp({ sandbox, skill: "alpha", op: "delete", rel: "deleted.txt", preimageContent: "old", plannedContent: null });
  writeJournal(sandbox.stateDir, {
    schema: 1,
    skill: "alpha",
    started_at: NOW.toISOString(),
    ops: [unchanged, planned, diverged, created, deleted],
  });
  writeFile(path.join(sandbox.stateDir, "staging", "alpha", "staged.txt"), "staged");

  const result = runRecover(sandbox, record);

  assert.equal(result.status, "recovered");
  assert.deepEqual(result.skills, ["alpha"]);
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "unchanged.txt"), "utf8"), "old");
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "planned.txt"), "utf8"), "old");
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "diverged.txt"), "utf8"), "old");
  assert.equal(existsSync(path.join(sandbox.target, "alpha", "created.txt")), false);
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "deleted.txt"), "utf8"), "old");
  const snapshots = listSnapshots(sandbox.stateDir, "alpha");
  assert.equal(snapshots.length, 1);
  assert.equal(readFileSync(path.join(snapshots[0].dir, "files", "diverged.txt"), "utf8"), "edited-after-crash");
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
  assert.equal(existsSync(path.join(sandbox.stateDir, "staging", "alpha")), false);
  assert.equal(result.record.skills.alpha.incomplete, null);
  assert.equal(readRecord(sandbox.target).record.skills.alpha.incomplete, null);
});

test("recovery ignores a missing pre-image when disk already matches its hash", (t) => {
  const sandbox = sandboxFor(t, "p3-recover-unchanged-missing-preimage-");
  const record = emptyRecord("1.0.0");
  record.skills.alpha = recordEntry();
  writeRecord(sandbox.target, record);
  const value = writeTargetFile({ sandbox, skill: "alpha", rel: "value.txt", content: "old" });
  writeJournal(sandbox.stateDir, {
    schema: 1,
    skill: "alpha",
    started_at: NOW.toISOString(),
    ops: [{
      op: "replace",
      path: "value.txt",
      preimage_hash: hashFile(value),
      planned_hash: "planned-hash",
      preimage_file: "preimage/alpha/missing.txt",
    }],
  });

  const result = runRecover(sandbox, record);

  assert.equal(result.status, "recovered");
  assert.equal(readFileSync(value, "utf8"), "old");
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
  assert.equal(existsSync(path.join(sandbox.stateDir, "journal-corrupt-20261210T120000000Z")), false);
  assert.equal(result.record.skills.alpha.incomplete, null);
  assert.deepEqual(readRecord(sandbox.target).record, record);
});

test("recovery sets aside a journal with a missing pre-image and a second recovery is quiet", (t) => {
  const sandbox = sandboxFor(t, "p3-recover-missing-");
  const record = emptyRecord("1.0.0");
  record.skills.alpha = recordEntry();
  writeRecord(sandbox.target, record);
  const value = writeTargetFile({ sandbox, skill: "alpha", rel: "value.txt", content: "planned" });
  writeJournal(sandbox.stateDir, {
    schema: 1,
    skill: "alpha",
    started_at: NOW.toISOString(),
    ops: [{
      op: "replace",
      path: "value.txt",
      preimage_hash: "expected-old-hash",
      planned_hash: hashFile(value),
      preimage_file: "preimage/alpha/missing.txt",
    }],
  });

  const result = runRecover(sandbox, record);

  assert.equal(result.status, "incomplete");
  assert.equal(readFileSync(value, "utf8"), "planned");
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
  const aside = path.join(sandbox.stateDir, "journal-corrupt-20261210T120000000Z", "alpha.json");
  assert.equal(existsSync(aside), true);
  assert.equal(result.messages[0].includes(aside), true);
  assert.deepEqual(result.record.skills.alpha.incomplete.files, ["value.txt"]);
  assert.match(result.messages[0], /preimage\/alpha\/missing.txt/);
  assert.equal(readRecord(sandbox.target).status, "ok");

  const second = runRecover(sandbox, result.record);
  assert.deepEqual(second, {status: "none", skills: [], record: result.record, messages: []});
  assert.equal(second.record.skills.alpha.incomplete.reason.includes("Missing or invalid pre-image"), true);
});

test("a corrupt journal is set aside, named incomplete, and prevents every target write", (t) => {
  const sandbox = sandboxFor(t, "p3-recover-corrupt-");
  const record = emptyRecord("1.0.0");
  writeRecord(sandbox.target, record);
  const alpha = writeTargetFile({ sandbox, skill: "alpha", rel: "value.txt", content: "mine" });
  const beta = writeTargetFile({ sandbox, skill: "beta", rel: "value.txt", content: "planned" });
  writeFile(path.join(sandbox.stateDir, "journal", "alpha.json"), "{truncated");
  writeJournal(sandbox.stateDir, {
    schema: 1,
    skill: "beta",
    started_at: NOW.toISOString(),
    ops: [{
      op: "create",
      path: "value.txt",
      preimage_hash: null,
      planned_hash: hashFile(beta),
      preimage_file: null,
    }],
  });

  const result = runRecover(sandbox, record);

  assert.equal(result.status, "corrupt");
  assert.deepEqual(result.skills, ["alpha"]);
  assert.equal(readFileSync(alpha, "utf8"), "mine");
  assert.equal(readFileSync(beta, "utf8"), "planned");
  assert.equal(existsSync(path.join(sandbox.stateDir, "journal", "alpha.json")), false);
  assert.equal(
    existsSync(path.join(sandbox.stateDir, "journal-corrupt-20261210T120000000Z", "alpha.json")),
    true,
  );
  assert.equal(readJournals(sandbox.stateDir).ok[0].skill, "beta");
  assert.equal(result.record.skills.alpha.incomplete.reason.includes("Corrupt journal"), true);
  assert.equal(readRecord(sandbox.target).status, "ok");
  assert.equal(listSnapshots(sandbox.stateDir).length, 0);
});

test("recovery refuses a journal operation on a protected path", (t) => {
  const sandbox = sandboxFor(t, "p3-recover-protected-");
  const record = emptyRecord("1.0.0");
  record.skills.alpha = {...recordEntry(), protected: ["presets/**"]};
  writeRecord(sandbox.target, record);
  const preset = writeTargetFile({ sandbox, skill: "alpha", rel: "presets/user.md", content: "planned" });
  preimageFile({ sandbox, skill: "alpha", rel: "preset-old.md", content: "old" });
  const oldHash = hashFile(path.join(sandbox.stateDir, "preimage", "alpha", "preset-old.md"));
  writeJournal(sandbox.stateDir, {
    schema: 1,
    skill: "alpha",
    started_at: NOW.toISOString(),
    ops: [{
      op: "replace",
      path: "presets/user.md",
      preimage_hash: oldHash,
      planned_hash: hashFile(preset),
      preimage_file: "preimage/alpha/preset-old.md",
    }],
  });

  const result = runRecover(sandbox, record);

  assert.equal(result.status, "incomplete");
  assert.equal(readFileSync(preset, "utf8"), "planned");
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
  const aside = path.join(sandbox.stateDir, "journal-corrupt-20261210T120000000Z", "alpha.json");
  assert.equal(existsSync(aside), true);
  assert.equal(result.messages[0].includes(aside), true);
  assert.match(result.messages[0], /protected or kept/);
});

test("recovery refuses an unreadable record before touching its journal", (t) => {
  const sandbox = sandboxFor(t, "recovery-record-gate-");
  const recordPath = path.join(sandbox.target, ".skills-install.json");
  const journalPath = path.join(sandbox.stateDir, "journal", "alpha.json");
  writeFile(recordPath, JSON.stringify({schema: 99, skills: {alpha: {}}}));
  writeFile(journalPath, "{ truncated");
  const recordBytes = readFileSync(recordPath);
  const journalBytes = readFileSync(journalPath);

  assert.throws(
    () => runRecover(sandbox, {status: "newer", error: "newer schema"}),
    /Recovery requires a readable record/,
  );
  assert.deepEqual(readFileSync(recordPath), recordBytes);
  assert.deepEqual(readFileSync(journalPath), journalBytes);
});

test("recovery reports none when no journal exists", (t) => {
  const sandbox = sandboxFor(t, "p3-recover-none-");
  const record = emptyRecord("1.0.0");
  const result = runRecover(sandbox, record);
  assert.deepEqual(result, {status: "none", skills: [], record, messages: []});
});

test("recovery restores the old pending folder before removing pre-images", (t) => {
  const sandbox = sandboxFor(t, "r1-10-pending-recovery-");
  const record = emptyRecord("1.0.0");
  record.skills.alpha = recordEntry({}, {reason: "crash", since: NOW.toISOString(), files: []});
  writeFile(path.join(sandbox.stateDir, "pending", "alpha", "value.txt"), "new-pending");
  writeFile(path.join(sandbox.stateDir, "preimage", "alpha", "pending-old", "value.txt"), "old-pending");
  writeJournal(sandbox.stateDir, {
    schema: 1,
    skill: "alpha",
    started_at: NOW.toISOString(),
    pending: {hadPending: true},
    ops: [],
  });

  const result = runRecover(sandbox, record);
  assert.equal(result.status, "recovered", result.messages.join("\n"));
  assert.equal(readFileSync(path.join(sandbox.stateDir, "pending", "alpha", "value.txt"), "utf8"), "old-pending");
  assert.equal(existsSync(path.join(sandbox.stateDir, "preimage", "alpha")), false);
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
});
