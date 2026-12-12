import test from "node:test";
import assert from "node:assert/strict";
import fs, {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";

import { makeSandbox, makeSourceRepo, writeTargetFile as writeDisk } from "../test-support.mjs";
import * as fsops from "./fsops.mjs";
import { hashFile } from "./hash.mjs";
import { readJournals } from "./journal.mjs";
import { fingerprint } from "./plan.mjs";
import { emptyRecord, readRecord, writeRecord } from "./record.mjs";
import { listSnapshots } from "./snapshot.mjs";
import { applyPlan } from "./apply.mjs";

const NOW = new Date("2026-12-10T12:00:00.000Z");

function sandboxFor(t, prefix) {
  const sandbox = makeSandbox(prefix);
  t.after(sandbox.cleanup);
  return sandbox;
}

function sourcePath(sandbox, skill, rel) {
  return path.join(sandbox.repo, "skills", skill, ...rel.split("/"));
}

function contentOp({ sandbox, skill, op, rel, options = {} }) {
  const src = op === "delete" ? null : sourcePath(sandbox, skill, options.sourceRel ?? rel);
  const disk = path.join(sandbox.target, skill, ...rel.split("/"));
  return {
    op,
    path: rel,
    to: options.to,
    src,
    hash: src ? hashFile(src) : null,
    preimage: options.preimage === undefined ? hashFile(disk) : options.preimage,
    row: options.row ?? 2,
  };
}

function planSkill(name, options = {}) {
  return {
    name,
    state: "clean",
    action: "install",
    reason: "test",
    version: {from: "v1.0.0", to: "v1.0.0", label: "same"},
    unlink: false,
    ops: [],
    snapshots: [],
    pending: null,
    record: "set",
    baseline: {},
    held: null,
    keep: [],
    protected: [],
    conflicts: [],
    extras: [],
    userOwned: [],
    notices: [],
    removeEmptyDir: false,
    migrateFrom: null,
    needs: null,
    exit: 0,
    ...options,
  };
}

function makePlan(sandbox, skills, record = emptyRecord("1.0.0")) {
  writeRecord(sandbox.target, record);
  const plan = {
    command: "install",
    target: sandbox.target,
    source: {commit: "abc123", dirty: false},
    fingerprint: "",
    recordBytesHash: readRecord(sandbox.target).bytesHash,
    skills,
    exit: 0,
  };
  plan.fingerprint = fingerprint(plan, sandbox.target);
  return {plan, record};
}

function run({ sandbox, plan, record, options = {} }) {
  return applyPlan({
    plan,
    target: sandbox.target,
    stateDir: sandbox.stateDir,
    record,
    source: {commit: "abc123", dirty: false},
    now: NOW,
    freeBytes: () => 1_000_000_000,
    ...options,
  });
}

function recordEntry(files, version = "v1.0.0") {
  return {
    version,
    source: {commit: "old", dirty: false},
    installed_at: "2026-12-01T00:00:00.000Z",
    files,
    protected: [],
    keep: [],
    held: null,
    incomplete: null,
    setup: {applied: {}, declined: {}},
  };
}

test("applies create, replace, delete and case-only rename without rewriting unchanged files", async (t) => {
  const sandbox = sandboxFor(t, "p3-ops-");
  makeSourceRepo(sandbox.repo, {
    alpha: {version: "v1.1.0", files: {"new.txt": "new", "replace.txt": "new", "newcase.txt": "same"}},
  });
  const unchanged = writeDisk({ sandbox, skill: "alpha", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "alpha", "SKILL.md")) });
  writeDisk({ sandbox, skill: "alpha", rel: "replace.txt", content: "old" });
  writeDisk({ sandbox, skill: "alpha", rel: "delete.txt", content: "delete" });
  writeDisk({ sandbox, skill: "alpha", rel: "oldcase.txt", content: "same" });
  const oldTime = new Date("2020-01-01T00:00:00.000Z");
  utimesSync(unchanged, oldTime, oldTime);
  const originalMtime = statSync(unchanged).mtimeMs;

  const skill = planSkill("alpha", {
    version: {from: "v1.0.0", to: "v1.1.0", label: "upgrade"},
    ops: [
      contentOp({ sandbox, skill: "alpha", op: "rename", rel: "oldcase.txt", options: {to: "newcase.txt", sourceRel: "newcase.txt", row: 16} }),
      contentOp({ sandbox, skill: "alpha", op: "delete", rel: "delete.txt", options: {row: 3} }),
      contentOp({ sandbox, skill: "alpha", op: "replace", rel: "replace.txt" }),
      contentOp({ sandbox, skill: "alpha", op: "create", rel: "new.txt", options: {preimage: null, row: 14} }),
    ],
    baseline: {"SKILL.md": hashFile(unchanged), "new.txt": hashFile(sourcePath(sandbox, "alpha", "new.txt"))},
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  plan.exit = 1;
  const result = await run({ sandbox, plan, record, options: {caseInsensitive: true} });

  assert.equal(result.exit, 0);
  assert.equal(result.results[0].status, "applied");
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "replace.txt"), "utf8"), "new");
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "new.txt"), "utf8"), "new");
  assert.equal(existsSync(path.join(sandbox.target, "alpha", "delete.txt")), false);
  assert.equal(readdirSync(path.join(sandbox.target, "alpha")).includes("oldcase.txt"), false);
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "newcase.txt"), "utf8"), "same");
  assert.equal(statSync(unchanged).mtimeMs, originalMtime);
  assert.equal(result.record.skills.alpha.version, "v1.1.0");
  assert.deepEqual(result.record.skills.alpha.source, {commit: "abc123", dirty: false});
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
});

test("updates record skill names case-insensitively when paths are case-sensitive", async (t) => {
  const sandbox = sandboxFor(t, "p5-record-name-");
  makeSourceRepo(sandbox.repo, {
    alpha: {version: "v1.1.0", files: {"value.txt": "new"}},
  });
  writeDisk({ sandbox, skill: "alpha", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "alpha", "SKILL.md")) });
  const diskFile = writeDisk({ sandbox, skill: "alpha", rel: "value.txt", content: "old" });
  const initial = emptyRecord("1.0.0");
  initial.skills.Alpha = recordEntry({"value.txt": hashFile(diskFile)});
  const skill = planSkill("alpha", {
    version: {from: "v1.0.0", to: "v1.1.0", label: "upgrade"},
    ops: [contentOp({ sandbox, skill: "alpha", op: "replace", rel: "value.txt" })],
    baseline: {"value.txt": hashFile(sourcePath(sandbox, "alpha", "value.txt"))},
  });
  const {plan, record} = makePlan(sandbox, [skill], initial);
  const result = await run({ sandbox, plan, record, options: {caseInsensitive: false} });

  assert.equal(result.exit, 0, JSON.stringify(result.results));
  assert.equal(result.record.skills.Alpha.version, "v1.1.0");
  assert.deepEqual(Object.keys(readRecord(sandbox.target).record.skills), ["Alpha"]);
});

test("executes file-directory type swaps in both directions", async (t) => {
  const sandbox = sandboxFor(t, "p3-type-swap-");
  makeSourceRepo(sandbox.repo, {
    alpha: {version: "v1.0.0", files: {"to-file": "file", "to-dir/child.txt": "child"}},
  });
  writeDisk({ sandbox, skill: "alpha", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "alpha", "SKILL.md")) });
  writeDisk({ sandbox, skill: "alpha", rel: "to-file/old.txt", content: "old" });
  writeDisk({ sandbox, skill: "alpha", rel: "to-dir", content: "old" });
  const skill = planSkill("alpha", {
    ops: [
      contentOp({ sandbox, skill: "alpha", op: "delete", rel: "to-file/old.txt", options: {row: 3} }),
      contentOp({ sandbox, skill: "alpha", op: "delete", rel: "to-dir", options: {row: 3} }),
      contentOp({ sandbox, skill: "alpha", op: "create", rel: "to-file", options: {preimage: null, row: 17} }),
      contentOp({ sandbox, skill: "alpha", op: "create", rel: "to-dir/child.txt", options: {preimage: null, row: 17} }),
    ],
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  const result = await run({ sandbox, plan, record });

  assert.equal(result.exit, 0, JSON.stringify(result.results));
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "to-file"), "utf8"), "file");
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "to-dir", "child.txt"), "utf8"), "child");
});

test("an op failure rolls back only its skill, writes earlier records, and continues", async (t) => {
  const sandbox = sandboxFor(t, "p3-rollback-");
  makeSourceRepo(sandbox.repo, {
    a: {version: "v1.1.0", files: {"value.txt": "new-a"}},
    b: {version: "v1.1.0", files: {"value.txt": "new-b"}},
    c: {version: "v1.1.0", files: {"value.txt": "new-c"}},
  });
  const initial = emptyRecord("1.0.0");
  const skills = ["a", "b", "c"].map((name) => {
    writeDisk({ sandbox, skill: name, rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, name, "SKILL.md")) });
    writeDisk({ sandbox, skill: name, rel: "value.txt", content: `old-${name}` });
    initial.skills[name] = recordEntry({"value.txt": hashFile(path.join(sandbox.target, name, "value.txt"))});
    return planSkill(name, {
      version: {from: "v1.0.0", to: "v1.1.0", label: "upgrade"},
      ops: [contentOp({ sandbox, skill: name, op: "replace", rel: "value.txt" })],
      baseline: {"value.txt": hashFile(sourcePath(sandbox, name, "value.txt"))},
    });
  });
  const {plan, record} = makePlan(sandbox, skills, initial);
  let recordAtC;
  const result = await run({ sandbox, plan, record, options: {
    onOp: ({skill}) => {
      if (skill === "b") throw new Error("injected op failure");
      if (skill === "c") recordAtC = readRecord(sandbox.target).record;
    },
  } });

  assert.equal(result.exit, 3);
  assert.deepEqual(result.results.map(({status}) => status), ["applied", "rolled-back", "applied"]);
  assert.equal(readFileSync(path.join(sandbox.target, "b", "value.txt"), "utf8"), "old-b");
  assert.equal(readFileSync(path.join(sandbox.target, "c", "value.txt"), "utf8"), "new-c");
  assert.equal(recordAtC.skills.a.version, "v1.1.0");
  assert.equal(recordAtC.skills.b.version, "v1.0.0");
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
});

test("a pre-image failure aborts that skill before target writes and continues", async (t) => {
  const sandbox = sandboxFor(t, "p3-preimage-failure-");
  makeSourceRepo(sandbox.repo, {
    a: {version: "v1.1.0", files: {"value.txt": "new-a"}},
    b: {version: "v1.1.0", files: {"value.txt": "new-b"}},
  });
  const skills = ["a", "b"].map((name) => {
    writeDisk({ sandbox, skill: name, rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, name, "SKILL.md")) });
    writeDisk({ sandbox, skill: name, rel: "value.txt", content: `old-${name}` });
    return planSkill(name, {ops: [contentOp({ sandbox, skill: name, op: "replace", rel: "value.txt" })]});
  });
  const {plan, record} = makePlan(sandbox, skills);
  const fs = {
    ...fsops,
    copyFileSafe(from, to) {
      if (to.includes(`${path.sep}preimage${path.sep}b${path.sep}`)) throw new Error("injected pre-image failure");
      fsops.copyFileSafe(from, to);
    },
  };
  const result = await run({ sandbox, plan, record, options: {fs} });

  assert.equal(result.exit, 3);
  assert.deepEqual(result.results.map(({status}) => status), ["applied", "skipped"]);
  assert.equal(readFileSync(path.join(sandbox.target, "b", "value.txt"), "utf8"), "old-b");
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
});

test("rollback failure leaves the journal, marks incomplete, and stops later skills", async (t) => {
  const sandbox = sandboxFor(t, "p3-rollback-failure-");
  makeSourceRepo(sandbox.repo, {
    b: {version: "v1.1.0", files: {"value.txt": "new-b"}},
    c: {version: "v1.1.0", files: {"value.txt": "new-c"}},
  });
  const skills = ["b", "c"].map((name) => {
    writeDisk({ sandbox, skill: name, rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, name, "SKILL.md")) });
    writeDisk({ sandbox, skill: name, rel: "value.txt", content: `old-${name}` });
    return planSkill(name, {ops: [contentOp({ sandbox, skill: name, op: "replace", rel: "value.txt" })]});
  });
  const {plan, record} = makePlan(sandbox, skills);
  const fs = {
    ...fsops,
    copyFileSafe(from, to) {
      if (from.includes(`${path.sep}preimage${path.sep}b${path.sep}`)) throw new Error("injected rollback failure");
      fsops.copyFileSafe(from, to);
    },
  };
  const result = await run({ sandbox, plan, record, options: {
    fs,
    onOp: ({skill}) => {
      if (skill === "b") throw new Error("force rollback");
    },
  } });

  assert.equal(result.exit, 3);
  assert.deepEqual(result.results.map(({status}) => status), ["incomplete", "skipped"]);
  assert.equal(readFileSync(path.join(sandbox.target, "b", "value.txt"), "utf8"), "new-b");
  assert.equal(readFileSync(path.join(sandbox.target, "c", "value.txt"), "utf8"), "old-c");
  assert.equal(readJournals(sandbox.stateDir).ok[0].skill, "b");
  assert.deepEqual(result.record.skills.b.incomplete.files, ["value.txt"]);
  assert.match(result.results[0].error, /pre-image: preimage\/b\/0\/value.txt/);
  assert.equal(readRecord(sandbox.target).record.skills.b.incomplete.reason.includes("injected rollback failure"), true);
});

test("abort from onOp rolls back the current skill and keeps earlier skills", async (t) => {
  const sandbox = sandboxFor(t, "p3-interrupt-");
  makeSourceRepo(sandbox.repo, {
    a: {version: "v1.1.0", files: {"value.txt": "new-a"}},
    b: {version: "v1.1.0", files: {"value.txt": "new-b"}},
    c: {version: "v1.1.0", files: {"value.txt": "new-c"}},
  });
  const skills = ["a", "b", "c"].map((name) => {
    writeDisk({ sandbox, skill: name, rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, name, "SKILL.md")) });
    writeDisk({ sandbox, skill: name, rel: "value.txt", content: `old-${name}` });
    return planSkill(name, {ops: [contentOp({ sandbox, skill: name, op: "replace", rel: "value.txt" })]});
  });
  const {plan, record} = makePlan(sandbox, skills);
  const controller = new AbortController();
  const result = await run({ sandbox, plan, record, options: {
    signal: controller.signal,
    onOp: ({skill}) => {
      if (skill === "b") controller.abort();
    },
  } });

  assert.equal(result.interrupted, true);
  assert.equal(result.exit, 130);
  assert.deepEqual(result.results.map(({status}) => status), ["applied", "interrupted", "skipped"]);
  assert.equal(readFileSync(path.join(sandbox.target, "a", "value.txt"), "utf8"), "new-a");
  assert.equal(readFileSync(path.join(sandbox.target, "b", "value.txt"), "utf8"), "old-b");
  assert.equal(readFileSync(path.join(sandbox.target, "c", "value.txt"), "utf8"), "old-c");
});

test("async abort between ops rolls back the current skill and keeps earlier skills", async (t) => {
  const sandbox = sandboxFor(t, "p3-async-interrupt-");
  makeSourceRepo(sandbox.repo, {
    a: {version: "v1.1.0", files: {"value.txt": "new-a"}},
    b: {version: "v1.1.0", files: {"first.txt": "new-b1", "second.txt": "new-b2"}},
    c: {version: "v1.1.0", files: {"value.txt": "new-c"}},
  });
  writeDisk({ sandbox, skill: "a", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "a", "SKILL.md")) });
  writeDisk({ sandbox, skill: "a", rel: "value.txt", content: "old-a" });
  writeDisk({ sandbox, skill: "b", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "b", "SKILL.md")) });
  writeDisk({ sandbox, skill: "b", rel: "first.txt", content: "old-b1" });
  writeDisk({ sandbox, skill: "b", rel: "second.txt", content: "old-b2" });
  writeDisk({ sandbox, skill: "c", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "c", "SKILL.md")) });
  writeDisk({ sandbox, skill: "c", rel: "value.txt", content: "old-c" });
  const skills = [
    planSkill("a", {ops: [contentOp({ sandbox, skill: "a", op: "replace", rel: "value.txt" })]}),
    planSkill("b", {ops: [
      contentOp({ sandbox, skill: "b", op: "replace", rel: "first.txt" }),
      contentOp({ sandbox, skill: "b", op: "replace", rel: "second.txt" }),
    ]}),
    planSkill("c", {ops: [contentOp({ sandbox, skill: "c", op: "replace", rel: "value.txt" })]}),
  ];
  const {plan, record} = makePlan(sandbox, skills);
  const controller = new AbortController();
  let aborted = false;
  const result = await run({ sandbox, plan, record, options: {
    signal: controller.signal,
    onOp: ({skill, index}) => {
      if (skill === "b" && index === 0 && !aborted) {
        aborted = true;
        setImmediate(() => controller.abort());
      }
    },
  } });

  assert.equal(result.interrupted, true);
  assert.equal(result.exit, 130);
  assert.deepEqual(result.results.map(({status}) => status), ["applied", "interrupted", "skipped"]);
  assert.equal(readFileSync(path.join(sandbox.target, "a", "value.txt"), "utf8"), "new-a");
  assert.equal(readFileSync(path.join(sandbox.target, "b", "first.txt"), "utf8"), "old-b1");
  assert.equal(readFileSync(path.join(sandbox.target, "b", "second.txt"), "utf8"), "old-b2");
  assert.equal(readFileSync(path.join(sandbox.target, "c", "value.txt"), "utf8"), "old-c");
});

test("a completed apply removes empty staging and journal directories", async (t) => {
  const sandbox = sandboxFor(t, "p3-empty-state-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {"new.txt": "new"}}});
  const skill = planSkill("alpha", {
    ops: [
      contentOp({ sandbox, skill: "alpha", op: "create", rel: "SKILL.md", options: {preimage: null} }),
      contentOp({ sandbox, skill: "alpha", op: "create", rel: "new.txt", options: {preimage: null} }),
    ],
  });
  const {plan, record} = makePlan(sandbox, [skill]);

  const result = await run({sandbox, plan, record});

  assert.equal(result.exit, 0, JSON.stringify(result.results));
  assert.equal(existsSync(path.join(sandbox.stateDir, "staging")), false);
  assert.equal(existsSync(path.join(sandbox.stateDir, "journal")), false);
});

test("apply ignores EPERM and EBUSY while removing empty state directories", async (t) => {
  const originalRmdirSync = fs.rmdirSync;
  let errorCode;
  let sandbox;
  fs.rmdirSync = (directory) => {
    const stateDirectory = path.resolve(sandbox.stateDir);
    if (path.dirname(path.resolve(directory)) === stateDirectory) {
      const error = new Error(`${errorCode}: simulated directory handle`);
      error.code = errorCode;
      throw error;
    }
    originalRmdirSync(directory);
  };
  syncBuiltinESMExports();
  t.after(() => {
    fs.rmdirSync = originalRmdirSync;
    syncBuiltinESMExports();
  });
  const outcomes = [];
  for (const code of ["EPERM", "EBUSY"]) {
    errorCode = code;
    sandbox = sandboxFor(t, `p3-${code.toLowerCase()}-state-`);
    makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {"new.txt": "new"}}});
    const skill = planSkill("alpha", {
      ops: [contentOp({ sandbox, skill: "alpha", op: "create", rel: "SKILL.md", options: {preimage: null} })],
    });
    const planned = makePlan(sandbox, [skill]);
    const outcome = await run({ sandbox, plan: planned.plan, record: planned.record })
      .then((result) => ({result}), (error) => ({error}));
    outcomes.push({code, ...outcome});
  }
  for (const outcome of outcomes) {
    assert.equal(outcome.error, undefined, outcome.code);
    assert.equal(outcome.result.exit, 0, outcome.code);
  }
});

test("apply cleanup preserves non-empty staging and journal directories", async (t) => {
  const sandbox = sandboxFor(t, "p3-nonempty-state-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {"new.txt": "new"}}});
  const skill = planSkill("alpha", {
    ops: [
      contentOp({ sandbox, skill: "alpha", op: "create", rel: "SKILL.md", options: {preimage: null} }),
      contentOp({ sandbox, skill: "alpha", op: "create", rel: "new.txt", options: {preimage: null} }),
    ],
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  for (const directory of ["staging", "journal"]) {
    mkdirSync(path.join(sandbox.stateDir, directory), {recursive: true});
    writeFileSync(path.join(sandbox.stateDir, directory, "keep.txt"), "keep");
  }

  const result = await run({sandbox, plan, record});

  assert.equal(result.exit, 0, JSON.stringify(result.results));
  assert.equal(readFileSync(path.join(sandbox.stateDir, "staging", "keep.txt"), "utf8"), "keep");
  assert.equal(readFileSync(path.join(sandbox.stateDir, "journal", "keep.txt"), "utf8"), "keep");
});

test("disk-space gate writes neither target files nor staging", async (t) => {
  const sandbox = sandboxFor(t, "p3-disk-gate-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {"new.txt": "new"}}});
  const skill = planSkill("alpha", {ops: [contentOp({ sandbox, skill: "alpha", op: "create", rel: "SKILL.md", options: {preimage: null} })]});
  const {plan, record} = makePlan(sandbox, [skill]);
  const result = await run({ sandbox, plan, record, options: {freeBytes: () => 0} });

  assert.equal(result.exit, 3);
  assert.equal(existsSync(path.join(sandbox.target, "alpha")), false);
  assert.equal(existsSync(path.join(sandbox.stateDir, "staging")), false);
  assert.match(result.results[0].error, /Insufficient disk space/);
});

test("a staging hash mismatch reports an error and leaves the target unchanged", async (t) => {
  const sandbox = sandboxFor(t, "p3-staging-hash-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {"value.txt": "new"}}});
  const skillMarkdown = writeDisk({
    sandbox,
    skill: "alpha",
    rel: "SKILL.md",
    content: readFileSync(sourcePath(sandbox, "alpha", "SKILL.md")),
  });
  const value = writeDisk({sandbox, skill: "alpha", rel: "value.txt", content: "old"});
  const skill = planSkill("alpha", {
    ops: [contentOp({sandbox, skill: "alpha", op: "replace", rel: "value.txt"})],
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  const fs = {
    ...fsops,
    copyFileSafe(from, to) {
      fsops.copyFileSafe(from, to);
      if (to.includes(`${path.sep}staging${path.sep}`)) writeFileSync(to, "corrupted");
    },
  };

  const result = await run({sandbox, plan, record, options: {fs}});

  assert.equal(result.exit, 3);
  assert.equal(result.results[0].status, "skipped");
  assert.match(result.results[0].error, /Hash mismatch for staged alpha\/value.txt/);
  assert.equal(readFileSync(value, "utf8"), "old");
  assert.equal(readFileSync(skillMarkdown, "utf8"), readFileSync(sourcePath(sandbox, "alpha", "SKILL.md"), "utf8"));
  assert.deepEqual(readRecord(sandbox.target).record, record);
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
  assert.equal(existsSync(path.join(sandbox.stateDir, "staging", "alpha")), false);
});

test("invalid SKILL.md frontmatter after apply rolls the skill back", async (t) => {
  const sandbox = sandboxFor(t, "p3-frontmatter-rollback-");
  makeSourceRepo(sandbox.repo, {
    alpha: {version: "v1.0.0", files: {"SKILL.md": "invalid frontmatter\n"}},
  });
  const previous = "---\nname: alpha\nmetadata:\n  version: \"v1.0.0\"\n---\nold\n";
  const skillMarkdown = writeDisk({sandbox, skill: "alpha", rel: "SKILL.md", content: previous});
  const skill = planSkill("alpha", {
    ops: [contentOp({sandbox, skill: "alpha", op: "replace", rel: "SKILL.md"})],
  });
  const {plan, record} = makePlan(sandbox, [skill]);

  const result = await run({sandbox, plan, record});

  assert.equal(result.exit, 3);
  assert.equal(result.results[0].status, "rolled-back");
  assert.match(result.results[0].error, /frontmatter/);
  assert.equal(readFileSync(skillMarkdown, "utf8"), previous);
  assert.deepEqual(readRecord(sandbox.target).record, record);
  assert.equal(readJournals(sandbox.stateDir).ok.length, 0);
});

test("adoption snapshots record the version held by the copied folder", async (t) => {
  const sandbox = sandboxFor(t, "p3-adopt-version-");
  writeDisk({
    sandbox,
    skill: "alpha",
    rel: "SKILL.md",
    content: "---\nname: alpha\nmetadata:\n  version: \"v0.8.0\"\n---\nold\n",
  });
  const skill = planSkill("alpha", {
    action: "adopt",
    version: {from: null, to: "v1.1.0", label: "new"},
    snapshots: [{from: "skill", files: ["SKILL.md"], pinned: true, reason: "adopt"}],
  });
  const {plan, record} = makePlan(sandbox, [skill]);

  const result = await run({sandbox, plan, record});

  assert.equal(result.exit, 0);
  assert.equal(listSnapshots(sandbox.stateDir, "alpha")[0].version, "v0.8.0");
});

test("adoption snapshots tolerate malformed SKILL.md frontmatter", async (t) => {
  const sandbox = sandboxFor(t, "p3-adopt-invalid-frontmatter-");
  writeDisk({
    sandbox,
    skill: "alpha",
    rel: "SKILL.md",
    content: "---\nname: alpha\nmetadata:\n",
  });
  const skill = planSkill("alpha", {
    action: "adopt",
    record: "keep",
    version: {from: null, to: "v1.1.0", label: "new"},
    snapshots: [{from: "skill", files: ["SKILL.md"], pinned: true, reason: "adopt"}],
  });
  const {plan, record} = makePlan(sandbox, [skill]);

  const result = await run({sandbox, plan, record});

  assert.equal(result.exit, 0);
  assert.equal(result.results[0].status, "applied");
  assert.equal(listSnapshots(sandbox.stateDir, "alpha")[0].version, null);
});

test("executes skill and pending snapshots, pending replacement, and pending deletion", async (t) => {
  const sandbox = sandboxFor(t, "p3-pending-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.1.0", files: {"value.txt": "upstream"}}});
  writeDisk({ sandbox, skill: "alpha", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "alpha", "SKILL.md")) });
  writeDisk({ sandbox, skill: "alpha", rel: "value.txt", content: "installed" });
  const oldPending = path.join(sandbox.stateDir, "pending", "alpha", "value.txt");
  mkdirSync(path.dirname(oldPending), {recursive: true});
  writeFileSync(oldPending, "old-pending");
  const skill = planSkill("alpha", {
    action: "hold",
    exit: 1,
    ops: [],
    snapshots: [
      {from: "skill", files: ["value.txt"], pinned: true, reason: "save-mine"},
      {from: "pending", files: ["value.txt"], pinned: false, reason: "pending-replaced"},
    ],
    pending: {replace: [{path: "value.txt", src: sourcePath(sandbox, "alpha", "value.txt")}]},
    held: {upstream: "upstream-hash", since: NOW.toISOString(), conflicts: ["value.txt"]},
    baseline: {"value.txt": hashFile(path.join(sandbox.target, "alpha", "value.txt"))},
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  plan.exit = 1;
  const result = await run({ sandbox, plan, record });

  assert.equal(result.exit, 1);
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "value.txt"), "utf8"), "installed");
  assert.equal(readFileSync(path.join(sandbox.stateDir, "pending", "alpha", "value.txt"), "utf8"), "upstream");
  const snapshots = listSnapshots(sandbox.stateDir, "alpha");
  assert.equal(snapshots.length, 2);
  assert.equal(readFileSync(path.join(snapshots.find(({pinned}) => pinned).dir, "files", "value.txt"), "utf8"), "installed");
  assert.equal(readFileSync(path.join(snapshots.find(({pinned}) => !pinned).dir, "files", "value.txt"), "utf8"), "old-pending");
  assert.equal(result.record.skills.alpha.held.upstream, "upstream-hash");

  const removal = planSkill("alpha", {
    action: "remove",
    record: "keep",
    snapshots: [{from: "pending", files: ["value.txt"], pinned: false, reason: "remove-held"}],
    pending: {delete: true},
  });
  const second = makePlan(sandbox, [removal], result.record);
  const removed = await run({ sandbox, plan: second.plan, record: second.record });
  assert.equal(removed.exit, 0);
  assert.equal(existsSync(path.join(sandbox.stateDir, "pending", "alpha")), false);
});

test("a failed pending replacement restores the previous pending folder", async (t) => {
  const sandbox = sandboxFor(t, "p3-pending-rollback-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.1.0", files: {"value.txt": "upstream"}}});
  const oldPending = path.join(sandbox.stateDir, "pending", "alpha", "value.txt");
  mkdirSync(path.dirname(oldPending), {recursive: true});
  writeFileSync(oldPending, "old-pending");
  const skill = planSkill("alpha", {
    action: "hold",
    record: "keep",
    pending: {replace: [{path: "value.txt", src: sourcePath(sandbox, "alpha", "value.txt")}]},
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  const fs = {
    ...fsops,
    renameOver(from, to) {
      if (from.includes(`${path.sep}staging${path.sep}`) && to === path.join(sandbox.stateDir, "pending", "alpha")) {
        throw new Error("injected pending failure");
      }
      fsops.renameOver(from, to);
    },
  };
  const result = await run({ sandbox, plan, record, options: {fs} });

  assert.equal(result.exit, 3);
  assert.equal(result.results[0].status, "rolled-back");
  assert.equal(readFileSync(oldPending, "utf8"), "old-pending");
});

test("a failed protected migration moves earlier files back", async (t) => {
  const sandbox = sandboxFor(t, "p3-migration-rollback-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {}}});
  const first = writeDisk({ sandbox, skill: "old", rel: "presets/a.md", content: "a" });
  const second = writeDisk({ sandbox, skill: "old", rel: "presets/b.md", content: "b" });
  const skill = planSkill("alpha", {
    protected: ["presets/**"],
    migrateFrom: {skill: "old", protectedMoves: ["presets/a.md", "presets/b.md"]},
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  const fs = {
    ...fsops,
    renameOver(from, to) {
      if (from === second && to.includes(`${path.sep}alpha${path.sep}`)) throw new Error("injected migration failure");
      fsops.renameOver(from, to);
    },
  };
  const result = await run({ sandbox, plan, record, options: {fs} });

  assert.equal(result.exit, 3);
  assert.equal(result.results[0].status, "rolled-back");
  assert.equal(readFileSync(first, "utf8"), "a");
  assert.equal(readFileSync(second, "utf8"), "b");
  assert.equal(existsSync(path.join(sandbox.target, "alpha", "presets", "a.md")), false);
});

test("rejects protected writes before staging or target changes", async (t) => {
  const sandbox = sandboxFor(t, "p3-protected-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {"presets/user.md": "upstream"}}});
  const protectedFile = writeDisk({ sandbox, skill: "alpha", rel: "presets/user.md", content: "mine" });
  const skill = planSkill("alpha", {
    protected: ["presets/**"],
    ops: [contentOp({ sandbox, skill: "alpha", op: "replace", rel: "presets/user.md" })],
  });
  const {plan, record} = makePlan(sandbox, [skill]);
  const result = await run({ sandbox, plan, record });

  assert.equal(result.exit, 3);
  assert.equal(readFileSync(protectedFile, "utf8"), "mine");
  assert.equal(existsSync(path.join(sandbox.stateDir, "staging")), false);
});

test("unlink removes only the junction and protected migration moves the declared file", async (t) => {
  const sandbox = sandboxFor(t, "p3-links-migration-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {}}});
  const external = path.join(sandbox.root, "external");
  mkdirSync(external, {recursive: true});
  writeFileSync(path.join(external, "sentinel.txt"), "safe");
  symlinkSync(external, path.join(sandbox.target, "alpha"), process.platform === "win32" ? "junction" : "dir");
  const linked = planSkill("alpha", {
    state: "linked",
    unlink: true,
    ops: [contentOp({ sandbox, skill: "alpha", op: "create", rel: "SKILL.md", options: {preimage: null} })],
  });
  const first = makePlan(sandbox, [linked]);
  const linkedResult = await run({ sandbox, plan: first.plan, record: first.record, options: {caseInsensitive: true} });

  assert.equal(linkedResult.exit, 0);
  assert.equal(readFileSync(path.join(external, "sentinel.txt"), "utf8"), "safe");
  assert.equal(statSync(path.join(sandbox.target, "alpha")).isDirectory(), true);

  const oldPreset = writeDisk({ sandbox, skill: "old", rel: "presets/user.md", content: "mine" });
  const migrated = planSkill("alpha", {
    ops: [],
    migrateFrom: {skill: "old", protectedMoves: ["presets/user.md"]},
    protected: ["presets/**"],
  });
  linkedResult.record.skills.old = recordEntry();
  const second = makePlan(sandbox, [migrated], linkedResult.record);
  const migratedResult = await run({ sandbox, plan: second.plan, record: second.record });
  assert.equal(migratedResult.exit, 0);
  assert.equal(readFileSync(path.join(sandbox.target, "alpha", "presets", "user.md"), "utf8"), "mine");
  assert.equal(existsSync(oldPreset), false);
  assert.equal(migratedResult.record.skills.old, undefined);
});

test("removeEmptyDir removes an empty skill folder and drops its record", async (t) => {
  const sandbox = sandboxFor(t, "p3-remove-");
  const initial = emptyRecord("1.0.0");
  const skillFile = writeDisk({ sandbox, skill: "alpha", rel: "SKILL.md", content: "---\nname: alpha\n---\n" });
  initial.skills.alpha = recordEntry({"SKILL.md": hashFile(skillFile)});
  const skill = planSkill("alpha", {
    action: "remove",
    ops: [contentOp({ sandbox, skill: "alpha", op: "delete", rel: "SKILL.md" })],
    record: "delete",
    removeEmptyDir: true,
  });
  const {plan, record} = makePlan(sandbox, [skill], initial);
  const result = await run({ sandbox, plan, record });

  assert.equal(result.exit, 0);
  assert.equal(existsSync(path.join(sandbox.target, "alpha")), false);
  assert.equal(result.record.skills.alpha, undefined);
});

test("restore re-adds the record entry stored by remove", async (t) => {
  const sandbox = sandboxFor(t, "p2-restore-record-");
  makeSourceRepo(sandbox.repo, {alpha: {version: "v1.0.0", files: {}}});
  const skillMarkdown = sourcePath(sandbox, "alpha", "SKILL.md");
  const removedEntry = {
    ...recordEntry({"SKILL.md": hashFile(skillMarkdown)}),
    source: {commit: "removed-source", dirty: true},
    installed_at: "2026-01-01T00:00:00.000Z",
    setup: {applied: {register: {status: "done"}}, declined: {}},
  };
  const skill = planSkill("alpha", {
    action: "restore",
    version: {from: null, to: "v1.0.0", label: "restore"},
    ops: [contentOp({sandbox, skill: "alpha", op: "create", rel: "SKILL.md", options: {preimage: null}})],
    baseline: removedEntry.files,
    restoreRecord: removedEntry,
  });
  const {plan, record} = makePlan(sandbox, [skill]);

  const result = await run({sandbox, plan, record});

  assert.equal(result.exit, 0, JSON.stringify(result.results));
  assert.deepEqual(result.record.skills.alpha, removedEntry);
  assert.deepEqual(readRecord(sandbox.target).record.skills.alpha, removedEntry);
});

test("hold reuses the existing case-folded record key", async (t) => {
  const sandbox = sandboxFor(t, "r1-14-hold-case-");
  makeSourceRepo(sandbox.repo, {ALPHA: {version: "v2.0.0", files: {}}});
  writeDisk({ sandbox, skill: "ALPHA", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "ALPHA", "SKILL.md")) });
  const initial = emptyRecord("1.0.0");
  initial.skills.alpha = recordEntry({"old.txt": "old-hash"});
  const skill = planSkill("ALPHA", {
    action: "hold",
    version: {from: "v1.0.0", to: "v2.0.0", label: "upgrade"},
    held: {upstream: "new", since: NOW.toISOString(), conflicts: ["old.txt"]},
  });
  const {plan, record} = makePlan(sandbox, [skill], initial);
  const result = await run({ sandbox, plan, record, options: {caseInsensitive: true} });

  assert.equal(result.results[0].status, "applied", JSON.stringify(result.results));
  assert.deepEqual(Object.keys(result.record.skills), ["alpha"]);
  assert.equal(result.record.skills.alpha.version, "v1.0.0");
  assert.deepEqual(result.record.skills.alpha.files, {"old.txt": "old-hash"});
});

test("an incomplete result reuses the existing case-folded record key", async (t) => {
  const sandbox = sandboxFor(t, "r1-14-incomplete-case-");
  makeSourceRepo(sandbox.repo, {ALPHA: {version: "v1.1.0", files: {"value.txt": "new"}}});
  writeDisk({ sandbox, skill: "ALPHA", rel: "SKILL.md", content: readFileSync(sourcePath(sandbox, "ALPHA", "SKILL.md")) });
  writeDisk({ sandbox, skill: "ALPHA", rel: "value.txt", content: "old" });
  const initial = emptyRecord("1.0.0");
  initial.skills.alpha = recordEntry({"value.txt": hashFile(path.join(sandbox.target, "ALPHA", "value.txt"))});
  const skill = planSkill("ALPHA", {ops: [contentOp({ sandbox, skill: "ALPHA", op: "replace", rel: "value.txt" })]});
  const {plan, record} = makePlan(sandbox, [skill], initial);
  const fs = {
    ...fsops,
    copyFileSafe(from, to) {
      if (from.includes(`${path.sep}preimage${path.sep}ALPHA${path.sep}`)) throw new Error("injected rollback failure");
      fsops.copyFileSafe(from, to);
    },
  };
  const result = await run({ sandbox, plan, record, options: {
    fs,
    caseInsensitive: true,
    onOp: () => { throw new Error("force rollback"); },
  } });

  assert.equal(result.results[0].status, "incomplete");
  assert.deepEqual(Object.keys(result.record.skills), ["alpha"]);
  assert.equal(result.record.skills.alpha.incomplete.created, false);
});
