import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { makeSandbox } from "../test-support.mjs";
import { readJournals, removeJournal, setAsideJournal, writeJournal } from "./journal.mjs";

const NOW = new Date("2026-03-04T05:06:07.008Z");

function entry(skill) {
  return {
    schema: 1,
    skill,
    started_at: NOW.toISOString(),
    ops: [{ op: "replace", path: "SKILL.md", preimage_hash: "old", planned_hash: "new", preimage_file: "preimage/x/SKILL.md" }],
  };
}

test("journals round-trip per skill and removal is idempotent", (t) => {
  const { stateDir, cleanup } = makeSandbox("journal-test-");
  t.after(cleanup);
  writeJournal(stateDir, entry("alpha"));
  writeJournal(stateDir, entry("beta"));
  assert.deepEqual(readJournals(stateDir), { ok: [entry("alpha"), entry("beta")], corrupt: [] });
  removeJournal(stateDir, "alpha");
  removeJournal(stateDir, "alpha");
  assert.deepEqual(readJournals(stateDir).ok, [entry("beta")]);
  assert.equal(existsSync(path.join(stateDir, "journal")), true);
  removeJournal(stateDir, "beta");
  removeJournal(stateDir, "beta");
  assert.equal(existsSync(path.join(stateDir, "journal")), false);
});

test("journal removal preserves a non-empty journal directory", (t) => {
  const { stateDir, cleanup } = makeSandbox("journal-nonempty-test-");
  t.after(cleanup);
  const directory = path.join(stateDir, "journal");
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "keep.txt"), "keep");

  removeJournal(stateDir, "missing");

  assert.equal(readFileSync(path.join(directory, "keep.txt"), "utf8"), "keep");
});

test("journal unlink op accepts an absolute link target and still rejects unknown ops", (t) => {
  const { stateDir, root, cleanup } = makeSandbox("journal-unlink-test-");
  t.after(cleanup);
  const linked = entry("linked");
  linked.ops = [{op: "unlink", path: "", link_target: path.join(root, "elsewhere")}];
  writeJournal(stateDir, linked);
  assert.deepEqual(readJournals(stateDir), {ok: [linked], corrupt: []});

  const unknown = entry("unknown");
  unknown.ops[0].op = "unknown";
  writeJournal(stateDir, unknown);
  const result = readJournals(stateDir);
  assert.deepEqual(result.ok, [linked]);
  assert.equal(result.corrupt.length, 1);
  assert.equal(result.corrupt[0].skill, "unknown");
});

test("a corrupt journal is attributed to the skill named by its file", (t) => {
  const { stateDir, cleanup } = makeSandbox("journal-corrupt-test-");
  t.after(cleanup);
  writeJournal(stateDir, entry("good"));
  const directory = path.join(stateDir, "journal");
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, "broken.json"), "{truncated");
  const result = readJournals(stateDir);
  assert.deepEqual(result.ok, [entry("good")]);
  assert.deepEqual(result.corrupt, [{ skill: "broken", file: path.join(directory, "broken.json") }]);

  const newPath = setAsideJournal({ stateDir, skill: "broken", now: NOW });
  assert.equal(newPath, path.join(stateDir, "journal-corrupt-20260304T050607008Z", "broken.json"));
  assert.equal(readFileSync(newPath, "utf8"), "{truncated");
  assert.equal(existsSync(path.join(directory, "broken.json")), false);
});
