import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { makeSandbox } from "../test-support.mjs";
import { createSnapshot, listSnapshots, pruneSnapshots, snapshotDiskUse } from "./snapshot.mjs";

function sandbox(t) {
  const value = makeSandbox("snapshot-test-");
  t.after(value.cleanup);
  return value;
}

function sourceFiles(root) {
  mkdirSync(path.join(root, "nested"), { recursive: true });
  writeFileSync(path.join(root, "SKILL.md"), "skill");
  writeFileSync(path.join(root, "nested", "file.txt"), "content");
}

test("createSnapshot copies requested files and resolves id collisions", (t) => {
  const { stateDir, root } = sandbox(t);
  const fromDir = path.join(root, "source");
  sourceFiles(fromDir);
  const now = new Date("2026-04-05T06:07:08.009Z");
  const record = { version: "v1.0.0", source: { commit: "abc123", dirty: false }, files: { "SKILL.md": "hash" } };
  const first = createSnapshot({ stateDir, skill: "alpha", fromDir, files: ["SKILL.md", "nested/file.txt"], pinned: false, version: "v1.0.0", reason: "test", record, now });
  const second = createSnapshot({ stateDir, skill: "alpha", fromDir, files: ["SKILL.md"], pinned: false, version: "v1.0.0", reason: "test", now });
  assert.equal(first.id, "20260405T060708009Z");
  assert.equal(second.id, "20260405T060708009Z-2");
  assert.equal(readFileSync(path.join(first.dir, "files", "nested", "file.txt"), "utf8"), "content");
  const meta = JSON.parse(readFileSync(path.join(first.dir, "meta.json"), "utf8"));
  assert.equal(meta.skill, "alpha");
  assert.equal(meta.pinned, false);
  assert.deepEqual(meta.record, record);
  assert.deepEqual(Object.keys(meta.files), ["SKILL.md", "nested/file.txt"]);
  assert.equal(first.dir, path.join(stateDir, "snapshots", "alpha", first.id));
});

test("listSnapshots orders pinned first then newest and reports disk use", (t) => {
  const { stateDir, root } = sandbox(t);
  const fromDir = path.join(root, "source");
  sourceFiles(fromDir);
  createSnapshot({ stateDir, skill: "alpha", fromDir, files: ["SKILL.md"], pinned: false, version: "v1.0.0", reason: "old", now: new Date("2026-01-02T00:00:00.000Z") });
  createSnapshot({ stateDir, skill: "alpha", fromDir, files: ["SKILL.md"], pinned: true, version: "v1.0.0", reason: "pin", now: new Date("2026-01-01T00:00:00.000Z") });
  createSnapshot({ stateDir, skill: "beta", fromDir, files: ["SKILL.md"], pinned: false, version: "v2.0.0", reason: "new", now: new Date("2026-01-03T00:00:00.000Z") });

  const all = listSnapshots(stateDir);
  assert.deepEqual(all.map((snapshot) => `${snapshot.skill}:${snapshot.reason}`), ["alpha:pin", "beta:new", "alpha:old"]);
  assert.equal(all[0].pinned, true);
  assert.ok(all.every((snapshot) => snapshot.bytes > 0));
  assert.equal(listSnapshots(stateDir, "alpha").length, 2);
  assert.ok(snapshotDiskUse(stateDir) > 0);
});

test("prune keeps pinned snapshots unless includePinned is set", (t) => {
  const { stateDir, root } = sandbox(t);
  const fromDir = path.join(root, "source");
  sourceFiles(fromDir);
  const old = new Date("2020-01-01T00:00:00.000Z");
  createSnapshot({ stateDir, skill: "alpha", fromDir, files: ["SKILL.md"], pinned: false, version: "v1.0.0", reason: "old", now: old });
  const pinned = createSnapshot({ stateDir, skill: "alpha", fromDir, files: ["SKILL.md"], pinned: true, version: "v1.0.0", reason: "pin", now: new Date(old.getTime() + 1000) });
  const now = new Date("2026-01-01T00:00:00.000Z");

  const removed = pruneSnapshots({ stateDir, olderThanDays: 30, includePinned: false, now });
  assert.deepEqual(removed.map((snapshot) => snapshot.reason), ["old"]);
  assert.deepEqual(listSnapshots(stateDir).map((snapshot) => snapshot.id), [pinned.id]);
  assert.equal(existsSync(pinned.dir), true);

  const pinnedRemoved = pruneSnapshots({ stateDir, olderThanDays: 30, includePinned: true, now });
  assert.deepEqual(pinnedRemoved.map((snapshot) => snapshot.id), [pinned.id]);
  assert.equal(snapshotDiskUse(stateDir), 0);
});
