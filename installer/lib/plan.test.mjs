import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { hashBuffer, hashTree } from "./hash.mjs";
import { isMissingPathError } from "./fsops.mjs";
import { scanTarget } from "./scan.mjs";
import {
  buildInstallPlan, buildRemovePlan, buildRestorePlan, verifyFingerprint,
} from "./plan.mjs";
import { createSnapshot } from "./snapshot.mjs";
import { assertSafePath, makeSandbox } from "../test-support.mjs";

const NOW = new Date("2026-01-02T03:04:05.000Z");
const EMPTY_PLAN_HASH = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
const DEFAULT_SETUP = { protected: ["presets/**"], keep: [], replaces: [] };

function hash(content) {
  return hashBuffer(Buffer.from(content));
}

function write(root, rel, content) {
  const destination = path.join(root, ...rel.split("/"));
  assertSafePath(destination);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, content);
}

function sandbox(t) {
  const value = makeSandbox("installer-plan-");
  t.after(value.cleanup);
  return value;
}

function diskShape(files) {
  const dirs = new Set();
  for (const rel of Object.keys(files)) {
    const segments = rel.split("/");
    for (let index = 1; index < segments.length; index += 1) dirs.add(segments.slice(0, index).join("/"));
  }
  return { files: Object.fromEntries(Object.entries(files).map(([rel, content]) => [rel, hash(content)])), dirs: [...dirs] };
}

function fixture(t, {
  name = "alpha", state = "clean", upstream = { "file.txt": "upstream" },
  disk = { "file.txt": "base" }, baseline = { "file.txt": hash("base") },
  installedVersion = "v1.0.0", sourceVersion = "v1.0.0", setup = DEFAULT_SETUP,
  held = null, incomplete = null, managed = true, sourceErrors = [],
} = {}) {
  const box = sandbox(t);
  const sourceDir = path.join(box.repo, "skills", name);
  const targetDir = path.join(box.target, name);
  for (const [rel, content] of Object.entries(upstream)) write(sourceDir, rel, content);
  for (const [rel, content] of Object.entries(disk)) write(targetDir, rel, content);
  const sourceFiles = Object.fromEntries(Object.entries(upstream).map(([rel, content]) => [rel, hash(content)]));
  const sourceSkill = {
    name, dir: sourceDir, version: sourceVersion, files: sourceFiles,
    upstream: hashTree(sourceFiles), setup, errors: sourceErrors,
  };
  const entry = managed ? {
    version: installedVersion, files: baseline, protected: setup.protected, keep: setup.keep,
    held, incomplete, source: { commit: null, dirty: false },
  } : null;
  const record = { bytesHash: "", skills: entry ? { [name]: entry } : {} };
  const scanSkill = {
    name, state, dir: targetDir, disk: diskShape(disk),
    ...(entry ? { entry } : {}), source: sourceSkill,
  };
  const source = { commit: null, dirty: false, skills: [sourceSkill] };
  function install(options = {}) {
    const { decisions = {}, busy = {}, now = NOW } = options;
    const selection = Object.hasOwn(options, "selection") ? options.selection : [name];
    return buildInstallPlan({
      scan: [scanSkill], source, record, selection, decisions, busy,
      target: box.target, stateDir: box.stateDir, caseInsensitive: true, now,
    });
  }
  return { box, sourceDir, targetDir, sourceSkill, scanSkill, entry, record, source, install };
}

function rowPlan(t, { before, disk, upstream, beforeRel = "file.txt", diskRel = beforeRel, upstreamRel = beforeRel, setup = DEFAULT_SETUP }) {
  return fixture(t, {
    upstream: upstream === null ? {} : { [upstreamRel]: upstream },
    disk: disk === null ? {} : { [diskRel]: disk },
    baseline: before === null ? {} : { [beforeRel]: hash(before) },
    setup,
  }).install({ decisions: { onConflict: "override" } });
}

function onlySkill(plan) {
  assert.equal(plan.skills.length, 1);
  return plan.skills[0];
}

test("missing-path errors include only ENOENT and ENOTDIR", () => {
  const codes = ["ENOENT", "ENOTDIR", "EISDIR", "EACCES"];
  assert.deepEqual(codes.map((code) => isMissingPathError({code})), [true, true, false, false]);
});

test("row 1 unchanged disk and upstream does nothing", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "same", disk: "same", upstream: "same" }));
  assert.deepEqual(skill.ops, []);
  assert.deepEqual(skill.baseline, { "file.txt": hash("same") });
  assert.equal(skill.exit, 0);
});

test("row 2 unchanged disk and changed upstream replaces", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "base", upstream: "new" }));
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [{ op: "replace", row: 2 }]);
});

test("row 3 unchanged disk and removed upstream deletes", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "base", upstream: null }));
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [{ op: "delete", row: 3 }]);
  assert.deepEqual(skill.baseline, {});
});

test("row 4 user edit with unchanged upstream keeps disk", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "mine", upstream: "base" }));
  assert.deepEqual(skill.ops, []);
  assert.deepEqual(skill.baseline, { "file.txt": hash("base") });
});

test("row 5 matching user and upstream change only advances baseline", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "same-change", upstream: "same-change" }));
  assert.deepEqual(skill.ops, []);
  assert.deepEqual(skill.baseline, { "file.txt": hash("same-change") });
  assert.equal(skill.record, "set");
});

test("row 6 conflicting edits take upstream after override", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "mine", upstream: "theirs" }));
  assert.deepEqual(skill.conflicts, ["file.txt"]);
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [{ op: "replace", row: 6 }]);
});

test("row 7 edited file removed upstream conflicts then deletes on override", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "mine", upstream: null }));
  assert.deepEqual(skill.conflicts, ["file.txt"]);
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [{ op: "delete", row: 7 }]);
});

test("row 8 user deletion with unchanged upstream stays deleted", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: null, upstream: "base" }));
  assert.deepEqual(skill.ops, []);
  assert.match(skill.notices.join("\n"), /user deleted/);
  assert.deepEqual(skill.baseline, { "file.txt": hash("base") });
});

test("row 9 user deletion with changed upstream conflicts then creates on override", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: null, upstream: "new" }));
  assert.deepEqual(skill.conflicts, ["file.txt"]);
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [{ op: "create", row: 9 }]);
});

test("row 10 user deletion and upstream removal drops baseline", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: null, upstream: null }));
  assert.deepEqual(skill.ops, []);
  assert.deepEqual(skill.baseline, {});
  assert.match(skill.notices.join("\n"), /dropped from baseline/);
});

test("row 11 unmanaged extra is listed and never touched", (t) => {
  const skill = onlySkill(rowPlan(t, { before: null, disk: "extra", upstream: null }));
  assert.deepEqual(skill.ops, []);
  assert.deepEqual(skill.extras, ["file.txt"]);
  assert.deepEqual(skill.baseline, {});
});

test("row 12 new upstream file already equal on disk is adopted", (t) => {
  const skill = onlySkill(rowPlan(t, { before: null, disk: "same", upstream: "same" }));
  assert.deepEqual(skill.ops, []);
  assert.deepEqual(skill.baseline, { "file.txt": hash("same") });
});

test("row 13 new upstream file differing on disk conflicts", (t) => {
  const skill = onlySkill(rowPlan(t, { before: null, disk: "mine", upstream: "theirs" }));
  assert.deepEqual(skill.conflicts, ["file.txt"]);
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [{ op: "replace", row: 13 }]);
});

test("row 14 new upstream file absent on disk is created", (t) => {
  const skill = onlySkill(rowPlan(t, { before: null, disk: null, upstream: "new" }));
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [{ op: "create", row: 14 }]);
});

test("plan skill entries keep the exact field set that --json prints", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "base", upstream: "new" }));
  assert.deepEqual(Object.keys(skill).sort(), [
    "action", "baseline", "checkSteps", "companions", "conflicts", "exit", "extras", "held", "keep",
    "migrateFrom", "name", "needs", "notices", "ops", "pending", "protected", "reason", "record",
    "removeEmptyDir", "snapshots", "state", "unlink", "userOwned", "version", "externalState",
  ].sort());
  assert.deepEqual(Object.keys(skill.version).sort(), ["from", "label", "to"]);
});

test("row 15 newly protected and kept paths become user-owned without ops", (t) => {
  const protectedResult = onlySkill(rowPlan(t, {
    before: "base", disk: "base", upstream: "new", setup: { protected: ["file.txt"], keep: [] },
  }));
  assert.deepEqual(protectedResult.ops, []);
  assert.deepEqual(protectedResult.userOwned, ["file.txt"]);
  assert.deepEqual(protectedResult.baseline, {});
  const keptResult = onlySkill(rowPlan(t, {
    before: "base", disk: "base", upstream: "new", setup: { protected: [], keep: ["file.txt"] },
  }));
  assert.deepEqual(keptResult.ops, []);
  assert.deepEqual(keptResult.userOwned, ["file.txt"]);
});

test("row 16 case-only upstream rename precedes its content replace", (t) => {
  const skill = onlySkill(rowPlan(t, {
    before: "base", disk: "base", upstream: "new", beforeRel: "Readme.md", upstreamRel: "README.md",
  }));
  assert.deepEqual(skill.ops.map(({ op, row: number, path: from }) => ({ op, row: number, path: from })), [
    { op: "rename", row: 16, path: "Readme.md" },
    { op: "replace", row: 2, path: "README.md" },
  ]);
  assert.deepEqual(skill.baseline, { "README.md": hash("new") });
});

test("row 17 file-directory swap deletes the old side before creating", (t) => {
  const plan = fixture(t, {
    upstream: { "thing/child.txt": "new" }, disk: { thing: "base" }, baseline: { thing: hash("base") },
  }).install({ decisions: { onConflict: "override" } });
  const skill = onlySkill(plan);
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [
    { op: "delete", row: 3 }, { op: "create", row: 17 },
  ]);
});

test("planning treats ENOTDIR from a file-as-parent path as absent", (t) => {
  const current = fixture(t, {
    upstream: { "to-dir/child.txt": "new" }, disk: { "to-dir": "base" }, baseline: { "to-dir": hash("base") },
  });
  const absentChild = path.join(current.box.target, "alpha", "to-dir", "child.txt");
  const lstatSync = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (target) => {
    if (target !== absentChild) return lstatSync(target);
    const error = new Error("ENOTDIR: not a directory");
    error.code = "ENOTDIR";
    throw error;
  });
  const plan = buildInstallPlan({
    scan: [current.scanSkill], source: current.source, record: current.record, selection: ["alpha"],
    decisions: { onConflict: "override" }, target: current.box.target, stateDir: current.box.stateDir,
    caseInsensitive: false, now: NOW,
  });
  assert.deepEqual(onlySkill(plan).ops.map(({ op, row: number }) => ({ op, row: number })), [
    { op: "delete", row: 3 }, { op: "create", row: 17 },
  ]);
});

test("row 17 directory-file swap removes managed children before creating the file", (t) => {
  const plan = fixture(t, {
    upstream: { thing: "new" }, disk: { "thing/old.txt": "base" }, baseline: { "thing/old.txt": hash("base") },
  }).install({ decisions: { onConflict: "override" } });
  const skill = onlySkill(plan);
  assert.deepEqual(skill.ops.map(({ op, row: number }) => ({ op, row: number })), [
    { op: "delete", row: 3 }, { op: "create", row: 17 },
  ]);
});

test("adoption equal files adopts silently, creates missing and lists extras", (t) => {
  const { install } = fixture(t, {
    state: "unmanaged", managed: false, baseline: {},
    upstream: { "a.txt": "a", "b.txt": "b" }, disk: { "a.txt": "a", "extra.txt": "extra" },
  });
  const skill = onlySkill(install());
  assert.equal(skill.action, "adopt");
  assert.equal(skill.needs, null);
  assert.deepEqual(skill.ops.map((op) => op.path), ["b.txt"]);
  assert.deepEqual(skill.extras, ["extra.txt"]);
  assert.deepEqual(skill.snapshots, []);
});

test("adoption differing files leaves unmanaged by default with exit 1", (t) => {
  const { install } = fixture(t, {
    state: "unmanaged", managed: false, baseline: {}, upstream: { "a.txt": "upstream" }, disk: { "a.txt": "mine" },
  });
  const skill = onlySkill(install());
  assert.equal(skill.action, "none");
  assert.equal(skill.record, "keep");
  assert.equal(skill.needs.flag, "--adopt");
  assert.equal(skill.needs.default, "leave");
  assert.equal(skill.exit, 1);
});

test("adoption explicit leave has no unresolved decision", (t) => {
  const { install } = fixture(t, {
    state: "unmanaged", managed: false, baseline: {}, upstream: { "a.txt": "upstream" }, disk: { "a.txt": "mine" },
  });
  const skill = onlySkill(install({ decisions: { adopt: "leave" } }));
  assert.equal(skill.action, "none");
  assert.equal(skill.needs, null);
  assert.equal(skill.exit, 1);
});

test("adoption snapshot updates differing files and clean-extras deletes only after snapshot", (t) => {
  const { install } = fixture(t, {
    state: "unmanaged", managed: false, baseline: {},
    upstream: { "a.txt": "upstream" }, disk: { "a.txt": "mine", "extra.txt": "extra" },
  });
  const skill = onlySkill(install({ decisions: { adopt: "snapshot", cleanExtras: true } }));
  assert.equal(skill.action, "adopt");
  assert.equal(skill.snapshots[0].pinned, true);
  assert.deepEqual(skill.snapshots[0].files, ["a.txt", "extra.txt"]);
  assert.deepEqual(skill.ops.map((op) => op.op), ["delete", "replace"]);
});

test("conflict override snapshots unpinned and applies upstream", (t) => {
  const skill = onlySkill(rowPlan(t, { before: "base", disk: "mine", upstream: "theirs" }));
  assert.equal(skill.snapshots[0].pinned, false);
  assert.equal(skill.snapshots[0].reason, "override");
  assert.equal(skill.ops[0].op, "replace");
});

test("conflict save-mine snapshots pinned and applies upstream", (t) => {
  const { install } = fixture(t, { disk: { "file.txt": "mine" } });
  const skill = onlySkill(install({ decisions: { onConflict: "save-mine" } }));
  assert.equal(skill.snapshots[0].pinned, true);
  assert.equal(skill.snapshots[0].reason, "save-mine");
  assert.equal(skill.ops[0].op, "replace");
});

test("conflict keep-mine holds the whole skill and stages only upstream pending copies", (t) => {
  const { install } = fixture(t, { disk: { "file.txt": "mine" } });
  const skill = onlySkill(install({ decisions: { onConflict: "keep-mine" } }));
  assert.equal(skill.action, "hold");
  assert.deepEqual(skill.ops, []);
  assert.equal(skill.pending.replace[0].path, "file.txt");
  assert.equal(skill.held.conflicts[0], "file.txt");
  assert.equal(skill.needs, null);
  assert.equal(skill.exit, 1);
});

test("conflict [ni] default keeps mine, records needs and exits 1", (t) => {
  const { install } = fixture(t, { disk: { "file.txt": "mine" } });
  const skill = onlySkill(install());
  assert.equal(skill.action, "hold");
  assert.equal(skill.needs.flag, "--on-conflict");
  assert.equal(skill.needs.default, "keep-mine");
  assert.equal(skill.exit, 1);
});

test("held unchanged stays quiet and held with new upstream re-raises conflict", (t) => {
  const first = fixture(t, { state: "held", disk: { "file.txt": "mine" } });
  first.entry.held = { upstream: first.sourceSkill.upstream, since: NOW.toISOString(), conflicts: ["file.txt"] };
  const quiet = onlySkill(first.install());
  assert.equal(quiet.reason, "held; upstream unchanged");
  assert.equal(quiet.needs, null);
  assert.equal(quiet.record, "keep");

  const second = fixture(t, { state: "held", disk: { "file.txt": "mine" } });
  second.entry.held = { upstream: "old-upstream", since: NOW.toISOString(), conflicts: ["file.txt"] };
  const changed = onlySkill(second.install());
  assert.equal(changed.needs.flag, "--on-conflict");
  assert.equal(changed.pending.replace[0].path, "file.txt");
});

test("pending replacement snapshots the previous pending folder unpinned", (t) => {
  const current = fixture(t, { state: "held", disk: { "file.txt": "mine" } });
  current.entry.held = { upstream: "old-upstream", since: NOW.toISOString(), conflicts: ["file.txt"] };
  write(current.box.stateDir, "pending/alpha/file.txt", "old pending");
  const skill = onlySkill(current.install());
  assert.deepEqual(skill.snapshots, [{
    from: "pending", files: ["file.txt"], pinned: false, reason: "pending replacement",
  }]);
});

test("incomplete install requires repair then snapshots before replacing upstream", (t) => {
  const current = fixture(t, {
    state: "incomplete", incomplete: { reason: "rollback failed" }, disk: { "file.txt": "mine" },
  });
  const gated = onlySkill(current.install());
  assert.equal(gated.exit, 2);
  assert.equal(gated.needs.flag, "--repair");
  const repaired = onlySkill(current.install({ decisions: { repair: true } }));
  assert.equal(repaired.action, "adopt");
  assert.equal(repaired.snapshots[0].pinned, true);
  assert.equal(repaired.ops[0].op, "replace");
});

test("downgrade and major gates exit 2 before busy and conflict decisions", (t) => {
  const downgrade = fixture(t, { installedVersion: "v2.0.0", sourceVersion: "v1.0.0", disk: { "file.txt": "mine" } });
  const downgraded = onlySkill(downgrade.install({ busy: { alpha: { busy: true } } }));
  assert.equal(downgraded.exit, 2);
  assert.equal(downgraded.needs.flag, "--allow-downgrade");
  assert.deepEqual(downgraded.conflicts, []);

  const major = fixture(t, { installedVersion: "v1.0.0", sourceVersion: "v2.0.0", disk: { "file.txt": "mine" } });
  const majorResult = onlySkill(major.install({ busy: { alpha: { busy: true } } }));
  assert.equal(majorResult.exit, 2);
  assert.equal(majorResult.needs.flag, "--allow-major");
  assert.deepEqual(majorResult.conflicts, []);
});

test("busy skip exits 1 and even-if-busy proceeds to file planning", (t) => {
  const current = fixture(t, { disk: { "file.txt": "mine" } });
  const skipped = onlySkill(current.install({ busy: { alpha: { busy: true } } }));
  assert.equal(skipped.exit, 1);
  assert.equal(skipped.needs.flag, "--even-if-busy");
  assert.deepEqual(skipped.conflicts, []);
  const proceeded = onlySkill(current.install({
    busy: { alpha: { busy: true } }, decisions: { evenIfBusy: true },
  }));
  assert.equal(proceeded.action, "hold");
  assert.deepEqual(proceeded.conflicts, ["file.txt"]);
});

test("case-only source rename keeps the recorded target folder on case-sensitive paths", (t) => {
  const current = fixture(t, {
    name: "Alpha", upstream: { "file.txt": "new" }, disk: { "file.txt": "base" },
    baseline: { "file.txt": hash("base") },
  });
  current.sourceSkill.name = "alpha";
  const scan = scanTarget({
    target: current.box.target, record: current.record, source: current.source, caseInsensitive: false,
  });
  const plan = buildInstallPlan({
    scan, source: current.source, record: current.record, decisions: {},
    target: current.box.target, stateDir: current.box.stateDir, caseInsensitive: false, now: NOW,
  });
  const skill = onlySkill(plan);
  assert.equal(skill.action, "install");
  assert.equal(skill.name, "Alpha");
  assert.equal(scan[0].dir, current.targetDir);
  assert.deepEqual(skill.ops.map(({ op, path: rel }) => ({ op, path: rel })), [
    { op: "replace", path: "file.txt" },
  ]);
});

test("skill names match case-insensitively when paths are case-sensitive", (t) => {
  const current = fixture(t, {
    upstream: { "file.txt": "same" }, disk: { "file.txt": "same" }, baseline: { "file.txt": hash("same") },
  });
  const plan = buildInstallPlan({
    scan: [current.scanSkill], source: current.source, record: current.record, selection: ["ALPHA"],
    decisions: {}, target: current.box.target, stateDir: current.box.stateDir, caseInsensitive: false, now: NOW,
  });
  const skill = onlySkill(plan);
  assert.equal(skill.name, "alpha");
  assert.equal(skill.action, "none");
  assert.equal(skill.exit, 0);
});

test("case-insensitive planning adopts an equal path with different casing", (t) => {
  const plan = fixture(t, {
    upstream: { "Docs/Guide.md": "same" }, disk: { "docs/guide.MD": "same" }, baseline: {},
  }).install();
  const skill = onlySkill(plan);
  assert.deepEqual(skill.ops, []);
  assert.deepEqual(skill.baseline, { "Docs/Guide.md": hash("same") });
});

test("missing named reinstalls while unnamed selection drops the record", (t) => {
  const named = fixture(t, { state: "missing", disk: {} });
  assert.equal(onlySkill(named.install()).action, "reinstall");
  const unnamed = fixture(t, { state: "missing", disk: {} });
  const dropped = onlySkill(unnamed.install({ selection: undefined }));
  assert.equal(dropped.action, "drop");
  assert.equal(dropped.record, "delete");
  assert.deepEqual(dropped.ops, []);
});

test("linked skips by default and convert-links unlinks then installs absent", (t) => {
  const current = fixture(t, { state: "linked", managed: false, disk: {}, baseline: {} });
  current.scanSkill.linkTarget = path.join(current.box.root, "elsewhere");
  const skipped = onlySkill(current.install());
  assert.equal(skipped.action, "skip");
  assert.equal(skipped.needs.flag, "--convert-links");
  const converted = onlySkill(current.install({ decisions: { convertLinks: true } }));
  assert.equal(converted.action, "convert-link");
  assert.equal(converted.unlink, true);
  assert.equal(converted.ops[0].op, "create");
});

test("retired install reports without removing and invalid selection exits 2", (t) => {
  const retired = fixture(t, { state: "retired" });
  retired.source.skills = [];
  delete retired.scanSkill.source;
  const retiredSkill = onlySkill(retired.install());
  assert.equal(retiredSkill.action, "none");
  assert.equal(retiredSkill.record, "keep");
  assert.match(retiredSkill.reason, /retired/);
  const invalid = fixture(t, { state: "invalid", sourceErrors: ["bad source"] });
  assert.equal(onlySkill(invalid.install()).exit, 2);
});

test("replaces migration uses the old baseline and declares protected moves", (t) => {
  const box = sandbox(t);
  const oldDir = path.join(box.target, "old");
  const newDir = path.join(box.repo, "skills", "new");
  write(oldDir, "file.txt", "base");
  write(oldDir, "presets/mine.md", "private");
  write(newDir, "file.txt", "new");
  const oldEntry = {
    version: "v1.0.0", files: { "file.txt": hash("base") }, protected: ["presets/**"], keep: [], held: null,
  };
  const sourceSkill = {
    name: "new", dir: newDir, version: "v1.1.0", files: { "file.txt": hash("new") },
    upstream: hashTree({ "file.txt": hash("new") }),
    setup: { protected: ["presets/**"], keep: [], replaces: ["old"] }, errors: [],
  };
  const oldScan = {
    name: "old", state: "retired", dir: oldDir, entry: oldEntry,
    disk: diskShape({ "file.txt": "base" }),
  };
  const newScan = { name: "new", state: "absent", dir: path.join(box.target, "new"), disk: { files: {}, dirs: [] }, source: sourceSkill };
  const plan = buildInstallPlan({
    scan: [oldScan, newScan], source: { skills: [sourceSkill] }, record: { bytesHash: "r", skills: { old: oldEntry } },
    selection: ["new"], decisions: {}, target: box.target, stateDir: box.stateDir, caseInsensitive: true, now: NOW,
  });
  const skill = onlySkill(plan);
  assert.equal(skill.migrateFrom.skill, "old");
  assert.deepEqual(skill.migrateFrom.protectedMoves, ["presets/mine.md"]);
  assert.deepEqual(skill.migrateFrom.remove.ops.map((op) => op.op), ["delete"]);
  assert.equal(skill.migrateFrom.remove.removeEmptyDir, true);
  assert.equal(skill.record, "set");
  assert.equal(skill.ops[0].op, "create");
  assert.equal(skill.ops[0].preimage, null);
});

test("remove of retired skill with user edits takes a pinned snapshot and preserves extras", (t) => {
  const current = fixture(t, { state: "retired", disk: { "file.txt": "mine", "extra.txt": "extra" } });
  current.source.skills = [];
  delete current.scanSkill.source;
  const plan = buildRemovePlan({
    scan: [current.scanSkill], source: current.source, record: current.record, selection: ["alpha"], decisions: {},
    target: current.box.target, stateDir: current.box.stateDir, caseInsensitive: true, now: NOW,
  });
  const skill = onlySkill(plan);
  assert.equal(skill.action, "remove");
  assert.deepEqual(skill.ops.map((op) => op.path), ["file.txt"]);
  assert.deepEqual(skill.snapshots[0], {
    from: "skill", files: ["extra.txt", "file.txt"], pinned: true, reason: "remove",
    record: current.entry,
  });
  assert.deepEqual(skill.extras, ["extra.txt"]);
  assert.equal(skill.record, "delete");
  assert.equal(skill.removeEmptyDir, false);
});

test("remove held snapshots and deletes pending, and busy requires even-if-busy", (t) => {
  const current = fixture(t, { state: "held", held: { upstream: "u", since: NOW.toISOString(), conflicts: ["file.txt"] } });
  write(current.box.stateDir, "pending/alpha/file.txt", "pending");
  const args = {
    scan: [current.scanSkill], source: current.source, record: current.record, selection: ["alpha"],
    target: current.box.target, stateDir: current.box.stateDir, caseInsensitive: true, now: NOW,
  };
  const busy = onlySkill(buildRemovePlan({ ...args, decisions: {}, busy: { alpha: { busy: true } } }));
  assert.equal(busy.exit, 1);
  assert.equal(busy.needs.flag, "--even-if-busy");
  const skill = onlySkill(buildRemovePlan({ ...args, decisions: { evenIfBusy: true }, busy: { alpha: { busy: true } } }));
  assert.deepEqual(skill.pending, { delete: true });
  assert.ok(skill.snapshots.some((snapshot) => snapshot.from === "pending" && !snapshot.pinned));
});

test("restore cross-version needs the flag and removes only unchanged managed layout files", (t) => {
  const current = fixture(t, {
    installedVersion: "v2.0.0", upstream: { "new.txt": "new" }, disk: { "new.txt": "new", "user.txt": "mine" },
    baseline: { "new.txt": hash("new") },
  });
  write(current.box.root, "snapshot-source/old.txt", "old");
  const snapshot = createSnapshot({
    stateDir: current.box.stateDir, skill: "alpha", fromDir: path.join(current.box.root, "snapshot-source"),
    files: ["old.txt"], pinned: true, version: "v1.0.0", reason: "test", now: NOW,
  });
  const args = {
    scan: [current.scanSkill], source: current.source, record: current.record, selection: ["alpha"],
    decisions: {}, target: current.box.target, stateDir: current.box.stateDir, caseInsensitive: true,
    now: NOW, snapshotId: snapshot.id,
  };
  const gated = onlySkill(buildRestorePlan(args));
  assert.equal(gated.exit, 2);
  assert.equal(gated.needs.flag, "--allow-cross-version");
  const restored = onlySkill(buildRestorePlan({ ...args, decisions: { allowCrossVersion: true } }));
  assert.equal(restored.action, "restore");
  assert.deepEqual(restored.ops.map(({ op, path: rel }) => ({ op, path: rel })), [
    { op: "delete", path: "new.txt" }, { op: "create", path: "old.txt" },
  ]);
  assert.ok(!restored.ops.some((op) => op.path === "user.txt"));
  assert.equal(restored.record, "keep");
  assert.deepEqual(restored.baseline, current.entry.files);
  assert.equal(restored.snapshots[0].reason, "restore");
});

function adoptRestoreFixture(t, {
  snapshotVersion = "v1.0.0", entryOverrides = {}, saved = "saved",
  disk = { "file.txt": saved }, baseline = { "file.txt": hash(saved) },
} = {}) {
  const current = fixture(t, { disk, baseline, upstream: { "file.txt": "current" } });
  Object.assign(current.entry, entryOverrides);
  write(current.box.root, "snapshot-source/file.txt", saved);
  const snapshot = createSnapshot({
    stateDir: current.box.stateDir, skill: "alpha", fromDir: path.join(current.box.root, "snapshot-source"),
    files: ["file.txt"], pinned: true, version: snapshotVersion, reason: "adopt", now: NOW,
  });
  const args = {
    scan: [current.scanSkill], source: current.source, record: current.record, selection: ["alpha"],
    decisions: {}, target: current.box.target, stateDir: current.box.stateDir, caseInsensitive: true,
    now: NOW, snapshotId: snapshot.id,
  };
  return { ...current, args };
}

test("restore of a null-version adopt snapshot over a versioned record needs the cross-version flag", (t) => {
  const { args } = adoptRestoreFixture(t, { snapshotVersion: null });
  const gated = onlySkill(buildRestorePlan(args));
  assert.equal(gated.exit, 2);
  assert.equal(gated.needs.flag, "--allow-cross-version");
  const allowed = onlySkill(buildRestorePlan({ ...args, decisions: { allowCrossVersion: true } }));
  assert.equal(allowed.record, "delete");
});

test("restore of an adopt snapshot removes its record and leaves external setup registered", (t) => {
  const setup = { applied: { register: { status: "done" } }, declined: {} };
  const { args } = adoptRestoreFixture(t, { entryOverrides: { setup } });
  const restored = onlySkill(buildRestorePlan(args));
  assert.equal(restored.record, "delete");
  assert.deepEqual(restored.baseline, {});
  assert.ok(restored.notices.includes("external setup stays registered: register"));
  assert.equal(restored.exit, 1);
});

test("same-version adopt restore cleans unchanged managed files without the cross-version flag", (t) => {
  const { args } = adoptRestoreFixture(t, {
    disk: { "file.txt": "saved", "new.txt": "new" },
    baseline: { "file.txt": hash("saved"), "new.txt": hash("new") },
  });
  const restored = onlySkill(buildRestorePlan(args));
  assert.equal(restored.exit, 1);
  assert.equal(restored.needs, null);
  assert.deepEqual(restored.ops.map(({ op, path: rel }) => ({ op, path: rel })), [
    { op: "delete", path: "new.txt" },
  ]);
});

test("adopt restore snapshots and deletes pending files for a held entry", (t) => {
  const held = { upstream: "u", since: NOW.toISOString(), conflicts: ["file.txt"] };
  const { box, args } = adoptRestoreFixture(t, { entryOverrides: { held } });
  write(box.stateDir, "pending/alpha/file.txt", "pending");
  const restored = onlySkill(buildRestorePlan(args));
  assert.deepEqual(restored.pending, { delete: true });
  assert.deepEqual(
    restored.snapshots.filter((snapshot) => snapshot.from === "pending").map(({ files, pinned }) => ({ files, pinned })),
    [{ files: ["file.txt"], pinned: false }],
  );
  assert.equal(restored.held, null);
});

test("repeat adopt restore is a no-op after its record entry is gone", (t) => {
  const { args, scanSkill } = adoptRestoreFixture(t);
  const repeated = onlySkill(buildRestorePlan({
    ...args,
    record: { bytesHash: "after", skills: {} },
    scan: [{ ...scanSkill, state: "unmanaged", entry: undefined }],
  }));
  assert.equal(repeated.action, "none");
  assert.equal(repeated.reason, "snapshot already restored");
  assert.equal(repeated.record, "keep");
  assert.equal(repeated.exit, 0);
  assert.deepEqual(repeated.ops, []);
  assert.deepEqual(repeated.snapshots, []);
  assert.equal(repeated.pending, null);
});

test("restore to unmanaged skill writes snapshot files without adding a record", (t) => {
  const box = sandbox(t);
  write(box.root, "snapshot-source/file.txt", "saved");
  const snapshot = createSnapshot({
    stateDir: box.stateDir, skill: "removed", fromDir: path.join(box.root, "snapshot-source"),
    files: ["file.txt"], pinned: false, version: "v1.0.0", reason: "test", now: NOW,
  });
  const plan = buildRestorePlan({
    scan: [], source: { skills: [] }, record: { bytesHash: "r", skills: {} }, selection: ["removed"],
    decisions: {}, target: box.target, stateDir: box.stateDir, caseInsensitive: true, now: NOW, snapshotId: snapshot.id,
  });
  const skill = onlySkill(plan);
  assert.equal(skill.state, "unmanaged");
  assert.equal(skill.record, "keep");
  assert.equal(skill.ops[0].op, "create");
  assert.equal(skill.ops[0].hash, hash("saved"));
  assert.deepEqual(skill.baseline, {});
});

function removedSnapshotFixture(t, { skill = "removed", entryOverrides = {} } = {}) {
  const box = sandbox(t);
  write(box.root, "snapshot-source/file.txt", "saved");
  const removedEntry = {
    version: "v1.0.0", files: { "file.txt": hash("saved") }, protected: [], keep: [], held: null,
    source: { commit: "old", dirty: false }, installed_at: NOW.toISOString(), incomplete: null,
    setup: { applied: {}, declined: {} }, ...entryOverrides,
  };
  const snapshot = createSnapshot({
    stateDir: box.stateDir, skill, fromDir: path.join(box.root, "snapshot-source"),
    files: ["file.txt"], pinned: true, version: "v1.0.0", reason: "remove",
    record: removedEntry, now: NOW,
  });
  const args = {
    scan: [], source: { skills: [] }, record: { bytesHash: "r", skills: {} }, selection: [skill],
    decisions: {}, target: box.target, stateDir: box.stateDir, caseInsensitive: true, now: NOW,
    snapshotId: snapshot.id,
  };
  const occupiedArgs = { ...args, record: { bytesHash: "r", skills: { [skill]: removedEntry } } };
  return { box, removedEntry, args, occupiedArgs };
}

test("restore of a remove snapshot restores its record and gates an occupied target", (t) => {
  const { box, removedEntry, args, occupiedArgs } = removedSnapshotFixture(t);
  const restored = onlySkill(buildRestorePlan(args));
  assert.equal(restored.record, "set");
  assert.equal(restored.version.to, "v1.0.0");
  assert.deepEqual(restored.baseline, removedEntry.files);
  assert.deepEqual(restored.restoreRecord, removedEntry);
  assert.equal(restored.exit, 1);

  write(box.target, "removed/file.txt", "newer");
  const blocked = onlySkill(buildRestorePlan(occupiedArgs));
  assert.equal(blocked.exit, 2);
  assert.equal(blocked.needs.flag, "--on-conflict");
  assert.deepEqual(blocked.conflicts, ["file.txt"]);
  assert.deepEqual(blocked.ops, []);
  const override = onlySkill(buildRestorePlan({ ...occupiedArgs, decisions: { onConflict: "override" } }));
  assert.equal(override.action, "restore");
  assert.equal(override.ops[0].op, "replace");
  assert.deepEqual(override.snapshots.map(({ pinned, reason }) => ({ pinned, reason })), [{ pinned: false, reason: "restore" }]);
});

test("restore gates an unmanaged folder whose files are disjoint from the snapshot", (t) => {
  const { box, args } = removedSnapshotFixture(t);
  write(box.target, "removed/other.txt", "mine");
  const blocked = onlySkill(buildRestorePlan(args));
  assert.equal(blocked.exit, 2);
  assert.equal(blocked.needs.flag, "--on-conflict");
  assert.deepEqual(blocked.conflicts, ["other.txt"]);
});

test("restore override onto a held entry deletes its pending folder", (t) => {
  const held = { upstream: "u", since: NOW.toISOString(), conflicts: ["file.txt"] };
  const { box, occupiedArgs } = removedSnapshotFixture(t, { entryOverrides: { held } });
  write(box.stateDir, "pending/removed/file.txt", "pending");
  const plan = onlySkill(buildRestorePlan({ ...occupiedArgs, decisions: { onConflict: "override" } }));
  assert.deepEqual(plan.pending, { delete: true });
  assert.deepEqual(
    plan.snapshots.filter((snapshot) => snapshot.from === "pending").map(({ files, pinned }) => ({ files, pinned })),
    [{ files: ["file.txt"], pinned: false }],
  );
  assert.equal(plan.held, null);
});

test("restore claims no applied setup and keeps declined steps", (t) => {
  const setup = { applied: { register: { status: "done" } }, declined: { extra: { status: "declined" } } };
  const { args } = removedSnapshotFixture(t, { entryOverrides: { setup } });
  const restored = onlySkill(buildRestorePlan(args));
  assert.deepEqual(restored.restoreRecord.setup, { applied: {}, declined: setup.declined });
});

test("restore of a removed held skill clears held", (t) => {
  const held = { upstream: "u", since: NOW.toISOString(), conflicts: ["file.txt"] };
  const { args } = removedSnapshotFixture(t, { entryOverrides: { held } });
  const restored = onlySkill(buildRestorePlan(args));
  assert.equal(restored.restoreRecord.held, null);
  assert.equal(restored.held, null);
});

test("restore of a remove snapshot names the skill by the snapshot casing", (t) => {
  const { args } = removedSnapshotFixture(t, { skill: "Removed" });
  const restored = onlySkill(buildRestorePlan({ ...args, selection: ["removed"] }));
  assert.equal(restored.name, "Removed");
  assert.equal(restored.action, "restore");
});

test("restore keep-mine skips the restore and writes nothing", (t) => {
  const { box, occupiedArgs } = removedSnapshotFixture(t);
  write(box.target, "removed/file.txt", "newer");
  const kept = onlySkill(buildRestorePlan({ ...occupiedArgs, decisions: { onConflict: "keep-mine" } }));
  assert.equal(kept.action, "skip");
  assert.equal(kept.exit, 1);
  assert.equal(kept.record, "keep");
  assert.deepEqual(kept.ops, []);
  assert.deepEqual(kept.snapshots, []);
  assert.equal(kept.restoreRecord, undefined);
});

test("restore save-mine pins a snapshot of the current copy before restoring", (t) => {
  const { box, occupiedArgs } = removedSnapshotFixture(t);
  write(box.target, "removed/file.txt", "newer");
  const saved = onlySkill(buildRestorePlan({ ...occupiedArgs, decisions: { onConflict: "save-mine" } }));
  assert.equal(saved.action, "restore");
  assert.deepEqual(saved.snapshots.map(({ files, pinned }) => ({ files, pinned })), [{ files: ["file.txt"], pinned: true }]);
  assert.equal(saved.ops[0].op, "replace");
});

test("restore gates a disk-only copy with differing bytes", (t) => {
  const { box, args } = removedSnapshotFixture(t);
  write(box.target, "removed/file.txt", "newer");
  const blocked = onlySkill(buildRestorePlan(args));
  assert.equal(blocked.exit, 2);
  assert.equal(blocked.needs.flag, "--on-conflict");
  assert.deepEqual(blocked.conflicts, ["file.txt"]);
  assert.deepEqual(blocked.ops, []);
});

test("fingerprint identifies plan content without touched paths and ignores timestamps", (t) => {
  const unmanaged = fixture(t, {
    state: "unmanaged", managed: false, baseline: {}, upstream: { "a.txt": "upstream" }, disk: { "a.txt": "mine" },
  });
  const undecided = unmanaged.install();
  const left = unmanaged.install({ decisions: { adopt: "leave" } });
  assert.notEqual(undecided.fingerprint, left.fingerprint);
  assert.notEqual(undecided.fingerprint, EMPTY_PLAN_HASH);
  assert.notEqual(left.fingerprint, EMPTY_PLAN_HASH);

  const held = fixture(t, { disk: { "file.txt": "mine" } });
  const earlier = held.install({ decisions: { onConflict: "keep-mine" }, now: NOW });
  const later = held.install({
    decisions: { onConflict: "keep-mine" }, now: new Date("2027-02-03T04:05:06.000Z"),
  });
  assert.notEqual(onlySkill(earlier).held.since, onlySkill(later).held.since);
  assert.equal(earlier.fingerprint, later.fingerprint);
});

test("fingerprint detects target drift and record bytes changes", (t) => {
  const current = fixture(t, { state: "absent", managed: false, disk: {}, baseline: {} });
  const plan = current.install();
  const same = current.install();
  assert.equal(verifyFingerprint(plan, current.box.target), true);
  assert.equal(plan.fingerprint, same.fingerprint);
  write(current.box.target, "alpha/file.txt", "drift");
  assert.equal(verifyFingerprint(plan, current.box.target), false);
  current.record.bytesHash = "changed-record";
  assert.notEqual(current.install().fingerprint, plan.fingerprint);
});

test("selection defaults to record skills, rejects unknown and first-time empty selection", (t) => {
  const current = fixture(t);
  assert.equal(onlySkill(current.install({ selection: undefined })).name, "alpha");
  const unknown = onlySkill(current.install({ selection: ["unknown"] }));
  assert.equal(unknown.exit, 2);
  assert.match(unknown.reason, /unknown/);
  current.record.skills = {};
  current.scanSkill.state = "unmanaged";
  current.scanSkill.entry = undefined;
  assert.equal(current.install({ selection: undefined }).exit, 2);
});

test("plan JSON has the contract fields and per-skill decision overrides win", (t) => {
  const current = fixture(t, { disk: { "file.txt": "mine" } });
  const plan = current.install({ decisions: { onConflict: "keep-mine", perSkill: { ALPHA: { onConflict: "save-mine" } } } });
  assert.deepEqual(Object.keys(plan), ["command", "target", "source", "fingerprint", "skills", "exit", "recordBytesHash"]);
  assert.deepEqual(Object.keys(plan.skills[0]), [
    "name", "state", "action", "reason", "version", "unlink", "ops", "snapshots", "pending",
    "record", "baseline", "held", "keep", "protected", "companions", "externalState", "checkSteps",
    "conflicts", "extras", "userOwned", "notices", "removeEmptyDir", "migrateFrom", "needs", "exit",
  ]);
  assert.equal(plan.skills[0].snapshots[0].pinned, true);
  assert.doesNotThrow(() => JSON.stringify(plan));
});

test("adoption with snapshot skips files already equal to upstream", (t) => {
  const { install } = fixture(t, {
    state: "unmanaged", managed: false, baseline: {},
    upstream: { "same.txt": "same", "changed.txt": "upstream" },
    disk: { "same.txt": "same", "changed.txt": "mine" },
  });
  const skill = onlySkill(install({ decisions: { adopt: "snapshot" } }));
  assert.deepEqual(skill.ops.map((op) => op.path), ["changed.txt"]);
  assert.equal(skill.ops[0].op, "replace");
});

test("companion notices come from the manifest and stop when selected or installed", (t) => {
  const current = fixture(t, {
    state: "absent", managed: false, baseline: {},
    setup: { ...DEFAULT_SETUP, companions: ["helper"] },
  });
  assert.ok(onlySkill(current.install()).notices.includes("suggests helper"));
  current.record.skills.helper = {};
  assert.equal(onlySkill(current.install()).notices.includes("suggests helper"), false);
  delete current.record.skills.helper;
  const selected = current.install({ selection: ["alpha", "helper"] });
  assert.equal(selected.skills[0].notices.includes("suggests helper"), false);
});

test("explicit keep-mine on an unchanged hold is quiet", (t) => {
  const current = fixture(t, { state: "held", disk: { "file.txt": "mine" } });
  current.entry.held = { upstream: current.sourceSkill.upstream, since: NOW.toISOString(), conflicts: ["file.txt"] };
  write(current.box.stateDir, "pending/alpha/file.txt", "pending");
  const skill = onlySkill(current.install({ decisions: { onConflict: "keep-mine" } }));
  assert.equal(skill.action, "hold");
  assert.equal(skill.record, "keep");
  assert.equal(skill.pending, null);
  assert.deepEqual(skill.snapshots, []);
  assert.equal(skill.exit, 1);
});
