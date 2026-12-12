import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync,
} from "node:fs";
import path from "node:path";

import { makeSandbox, makeSourceRepo, writeTargetFile } from "../test-support.mjs";
import { applyPlan } from "./apply.mjs";
import * as fsops from "./fsops.mjs";
import { readJournals } from "./journal.mjs";
import { buildInstallPlan, verifyFingerprint } from "./plan.mjs";
import { emptyRecord, readRecord } from "./record.mjs";
import { recover } from "./recovery.mjs";
import { scanTarget } from "./scan.mjs";
import { listSnapshots } from "./snapshot.mjs";
import { loadSource } from "./source.mjs";

const NOW = new Date("2026-12-10T12:00:00.000Z");

function sandboxFor(t, prefix) {
  const sandbox = makeSandbox(prefix);
  t.after(sandbox.cleanup);
  return sandbox;
}

function build(sandbox, repoRoot, options = {}) {
  const source = loadSource({repoRoot, caseInsensitive: true});
  const stored = readRecord(sandbox.target);
  const record = stored.status === "ok" ? stored.record : emptyRecord("1.0.0");
  const scan = scanTarget({target: sandbox.target, record, source, caseInsensitive: true});
  const plan = buildInstallPlan({
    scan,
    source,
    record: {record, bytesHash: stored.bytesHash ?? ""},
    selection: options.selection ?? "*",
    decisions: options.decisions ?? {},
    target: sandbox.target,
    stateDir: sandbox.stateDir,
    caseInsensitive: true,
    now: NOW,
  });
  return {plan, record, source};
}

function applyBuilt(sandbox, built, options = {}) {
  return applyPlan({
    plan: built.plan,
    target: sandbox.target,
    stateDir: sandbox.stateDir,
    record: built.record,
    source: built.source,
    now: NOW,
    freeBytes: () => 1_000_000_000,
    caseInsensitive: true,
    ...options,
  });
}

async function run(sandbox, repoRoot, options = {}) {
  const built = build(sandbox, repoRoot, options);
  return {...built, result: await applyBuilt(sandbox, built, options.apply)};
}

function linkedFixture(t, prefix) {
  const sandbox = sandboxFor(t, prefix);
  const external = path.join(sandbox.root, "external");
  mkdirSync(external, {recursive: true});
  writeFileSync(path.join(external, "sentinel.txt"), "safe");
  symlinkSync(external, path.join(sandbox.target, "s"), process.platform === "win32" ? "junction" : "dir");
  const repo = path.join(sandbox.root, "repo");
  makeSourceRepo(repo, {s: {version: "v1.0.0", files: {"x.md": "upstream\n"}}});
  return {sandbox, external, repo};
}

test("migration creates the new layout, removes the old skill, and preserves user files", async (t) => {
  const sandbox = sandboxFor(t, "r1-1-migration-");
  const firstRepo = path.join(sandbox.root, "first");
  makeSourceRepo(firstRepo, {old: {version: "v1.0.0", files: {"a.md": "A\n", "b.md": "B\n"}}});
  const installed = await run(sandbox, firstRepo);
  assert.equal(installed.result.exit, 0);
  writeTargetFile({ sandbox, skill: "old", rel: "b.md", content: "edited\n" });
  writeTargetFile({ sandbox, skill: "old", rel: "presets/mine.md", content: "private\n" });

  const secondRepo = path.join(sandbox.root, "second");
  makeSourceRepo(secondRepo, {
    new: {
      version: "v1.1.0",
      files: {"a.md": "A\n", "b.md": "B\n", "c.md": "C\n"},
      setup: {schema: 1, replaces: ["old"]},
    },
  });
  let activeJournals;
  const migrated = await run(sandbox, secondRepo, {
    selection: "new",
    apply: {onOp: () => { activeJournals ??= readJournals(sandbox.stateDir).ok; }},
  });
  const skill = migrated.plan.skills[0];
  assert.ok(skill.ops.every((op) => op.op === "create"));
  assert.equal(skill.migrateFrom.remove.action, "remove");
  assert.equal(skill.migrateFrom.remove.removeEmptyDir, true);
  assert.equal(migrated.result.results[0].status, "applied", JSON.stringify(migrated.result.results));
  assert.equal(readFileSync(path.join(sandbox.target, "new", "c.md"), "utf8"), "C\n");
  assert.equal(readFileSync(path.join(sandbox.target, "new", "presets", "mine.md"), "utf8"), "private\n");
  assert.equal(
    existsSync(path.join(sandbox.target, "old")),
    false,
    existsSync(path.join(sandbox.target, "old")) ? readdirSync(path.join(sandbox.target, "old"), {recursive: true}).join(", ") : "",
  );
  assert.deepEqual(Object.keys(readRecord(sandbox.target).record.skills), ["new"]);
  const saved = listSnapshots(sandbox.stateDir, "old").find((snapshot) => snapshot.pinned);
  assert.equal(readFileSync(path.join(saved.dir, "files", "b.md"), "utf8"), "edited\n");
  const newJournal = activeJournals.find((journal) => journal.skill === "new");
  const oldJournal = activeJournals.find((journal) => journal.skill === "old");
  assert.ok(newJournal.ops.some((op) => op.op === "create" && op.path === "presets/mine.md"));
  assert.ok(oldJournal.ops.some((op) => op.op === "delete" && op.path === "presets/mine.md"));
});

test("migration leaves and reports protected files the new skill does not declare", async (t) => {
  const sandbox = sandboxFor(t, "r1-1-migration-left-");
  const firstRepo = path.join(sandbox.root, "first");
  makeSourceRepo(firstRepo, {old: {version: "v1.0.0", files: {"x.md": "old\n"}}});
  await run(sandbox, firstRepo);
  writeTargetFile({ sandbox, skill: "old", rel: "presets/mine.md", content: "private\n" });
  const secondRepo = path.join(sandbox.root, "second");
  makeSourceRepo(secondRepo, {
    new: {
      version: "v1.1.0",
      files: {"x.md": "new\n"},
      setup: {schema: 1, protected: ["config/**"], replaces: ["old"]},
    },
  });

  const migrated = await run(sandbox, secondRepo, {selection: "new"});
  assert.equal(migrated.result.results[0].status, "applied", JSON.stringify(migrated.result.results));
  assert.deepEqual(migrated.plan.skills[0].migrateFrom.protectedMoves, []);
  assert.match(migrated.plan.skills[0].notices.join("\n"), /left in old: presets\/mine.md/);
  assert.equal(readFileSync(path.join(sandbox.target, "old", "presets", "mine.md"), "utf8"), "private\n");
  assert.equal(existsSync(path.join(sandbox.target, "old", "SKILL.md")), false);
  assert.equal(existsSync(path.join(sandbox.target, "new", "presets", "mine.md")), false);
  assert.equal(readRecord(sandbox.target).record.skills.old, undefined);
});

test("a case-only rename over a user edit applies without rollback", async (t) => {
  const sandbox = sandboxFor(t, "r1-2-case-edit-");
  const firstRepo = path.join(sandbox.root, "first");
  makeSourceRepo(firstRepo, {s: {version: "v1.0.0", files: {"notes.md": "N\n"}}});
  await run(sandbox, firstRepo);
  writeTargetFile({ sandbox, skill: "s", rel: "notes.md", content: "mine\n" });
  const secondRepo = path.join(sandbox.root, "second");
  makeSourceRepo(secondRepo, {s: {version: "v1.0.1", files: {"Notes.md": "N\n"}}});

  const renamed = await run(sandbox, secondRepo);
  const skill = renamed.plan.skills[0];
  const notesOps = skill.ops.filter((op) => op.path.toLowerCase() === "notes.md");
  assert.deepEqual(notesOps.map((op) => op.row), [16]);
  assert.equal(notesOps[0].hash, notesOps[0].preimage);
  assert.equal(renamed.result.results[0].status, "applied", JSON.stringify(renamed.result.results));
  assert.equal(readFileSync(path.join(sandbox.target, "s", "Notes.md"), "utf8"), "mine\n");
  assert.ok(readdirSync(path.join(sandbox.target, "s")).includes("Notes.md"));
});

test("hold preserves the installed record version, source, timestamp, and baseline", async (t) => {
  const sandbox = sandboxFor(t, "r1-3-hold-record-");
  const firstRepo = path.join(sandbox.root, "first");
  makeSourceRepo(firstRepo, {s: {version: "v1.0.0", files: {"x.md": "1\n"}}});
  await run(sandbox, firstRepo);
  const previous = readRecord(sandbox.target).record.skills.s;
  writeTargetFile({ sandbox, skill: "s", rel: "x.md", content: "mine\n" });
  const secondRepo = path.join(sandbox.root, "second");
  makeSourceRepo(secondRepo, {s: {version: "v1.1.0", files: {"x.md": "2\n"}}});

  const held = await run(sandbox, secondRepo);
  const entry = readRecord(sandbox.target).record.skills.s;
  assert.equal(held.result.exit, 1);
  assert.equal(entry.version, previous.version);
  assert.deepEqual(entry.source, previous.source);
  assert.equal(entry.installed_at, previous.installed_at);
  assert.deepEqual(entry.files, previous.files);
  assert.equal(entry.held.upstream, held.plan.skills[0].held.upstream);
  assert.equal(readFileSync(path.join(sandbox.target, "s", "x.md"), "utf8"), "mine\n");
});

test("invalid source under --all skips with a notice and does not block valid skills", async (t) => {
  const sandbox = sandboxFor(t, "r1-4-invalid-all-");
  const repo = path.join(sandbox.root, "repo");
  makeSourceRepo(repo, {
    good: {version: "v1.0.0", files: {}},
    bad: {version: "v1.0.0", files: {"SKILL.md": "no frontmatter\n"}},
  });
  const result = await run(sandbox, repo);
  const bad = result.plan.skills.find((skill) => skill.name === "bad");
  assert.equal(bad.action, "skip");
  assert.equal(bad.exit, 0);
  assert.match(bad.notices.join("\n"), /skipped invalid skill: bad/);
  assert.equal(result.result.results.find((item) => item.name === "good").status, "applied");
  assert.equal(result.result.exit, 0);
});

test("convert-link rollback recreates the junction without touching its target", async (t) => {
  const {sandbox, external, repo} = linkedFixture(t, "r1-5-unlink-rollback-");
  const built = build(sandbox, repo, {decisions: {convertLinks: true}});
  const result = await applyBuilt(sandbox, built, {
    onOp: () => { throw new Error("injected convert-link failure"); },
  });
  assert.equal(result.results[0].status, "rolled-back");
  assert.equal(lstatSync(path.join(sandbox.target, "s")).isSymbolicLink(), true);
  assert.equal(readFileSync(path.join(external, "sentinel.txt"), "utf8"), "safe");
  assert.equal(readFileSync(path.join(sandbox.target, "s", "sentinel.txt"), "utf8"), "safe");
});

test("resolving a hold snapshots and removes pending", async (t) => {
  const sandbox = sandboxFor(t, "r1-6-resolve-hold-");
  const firstRepo = path.join(sandbox.root, "first");
  makeSourceRepo(firstRepo, {s: {version: "v1.0.0", files: {"x.md": "1\n"}}});
  await run(sandbox, firstRepo);
  writeTargetFile({ sandbox, skill: "s", rel: "x.md", content: "mine\n" });
  const secondRepo = path.join(sandbox.root, "second");
  makeSourceRepo(secondRepo, {s: {version: "v1.1.0", files: {"x.md": "2\n"}}});
  await run(sandbox, secondRepo);
  assert.equal(readFileSync(path.join(sandbox.stateDir, "pending", "s", "x.md"), "utf8"), "2\n");

  const resolved = await run(sandbox, secondRepo, {decisions: {onConflict: "override"}});
  assert.deepEqual(resolved.plan.skills[0].pending, {delete: true});
  assert.equal(resolved.plan.skills[0].snapshots.some((snapshot) => snapshot.from === "pending" && !snapshot.pinned), true);
  assert.equal(resolved.result.results[0].status, "applied", JSON.stringify(resolved.result.results));
  assert.equal(existsSync(path.join(sandbox.stateDir, "pending", "s")), false);
  assert.equal(readRecord(sandbox.target).record.skills.s.held, null);
  assert.equal(readFileSync(path.join(sandbox.target, "s", "x.md"), "utf8"), "2\n");
});

test("fingerprint survives a JSON round-trip and apply re-reads the record", async (t) => {
  const sandbox = sandboxFor(t, "r1-7-fingerprint-json-");
  const repo = path.join(sandbox.root, "repo");
  makeSourceRepo(repo, {s: {version: "v1.0.0", files: {"x.md": "1\n"}}});
  const built = build(sandbox, repo);
  const roundTripped = JSON.parse(JSON.stringify(built.plan));
  assert.equal(typeof roundTripped.recordBytesHash, "string");
  assert.equal(verifyFingerprint(roundTripped, sandbox.target), true);
  const result = await applyBuilt(sandbox, {...built, plan: roundTripped});
  assert.equal(result.results[0].status, "applied", JSON.stringify(result.results));
  assert.equal(verifyFingerprint(roundTripped, sandbox.target), false);
});

test("unmanaged adoption left pending makes install --apply exit 1", async (t) => {
  const sandbox = sandboxFor(t, "r1-8-adoption-exit-");
  writeTargetFile({ sandbox, skill: "s", rel: "x.md", content: "mine\n" });
  const repo = path.join(sandbox.root, "repo");
  makeSourceRepo(repo, {s: {version: "v1.0.0", files: {"x.md": "upstream\n"}}});
  const result = await run(sandbox, repo);
  assert.equal(result.plan.skills[0].action, "none");
  assert.equal(result.plan.skills[0].exit, 1);
  assert.equal(result.result.results[0].status, "skipped");
  assert.equal(result.result.exit, 1);
  assert.equal(readRecord(sandbox.target).status, "absent");
});

test("recovery deletes a first-install incomplete entry after restoring its link", async (t) => {
  const {sandbox, external, repo} = linkedFixture(t, "r1-11-created-recovery-");
  const built = build(sandbox, repo, {decisions: {convertLinks: true}});
  const fs = {
    ...fsops,
    removeFile(absPath) {
      if (absPath === path.join(sandbox.target, "s", "SKILL.md")) throw new Error("injected rollback failure");
      fsops.removeFile(absPath);
    },
  };
  const failed = await applyBuilt(sandbox, built, {
    fs,
    onOp: () => { throw new Error("force rollback"); },
  });
  assert.equal(failed.results[0].status, "incomplete");
  assert.equal(failed.record.skills.s.incomplete.created, true);

  const recovered = recover({
    target: sandbox.target,
    stateDir: sandbox.stateDir,
    record: failed.record,
    now: NOW,
    caseInsensitive: true,
  });
  assert.equal(recovered.status, "recovered", recovered.messages.join("\n"));
  assert.equal(recovered.record.skills.s, undefined);
  assert.equal(lstatSync(path.join(sandbox.target, "s")).isSymbolicLink(), true);
  assert.equal(readFileSync(path.join(external, "sentinel.txt"), "utf8"), "safe");
});
