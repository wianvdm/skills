import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { cleanupState } from "./cleanup.mjs";
import { HISTORY_RETENTION_MONTHS, appendHistory, cleanupHistory, readHistory } from "./history.mjs";
import { createContext } from "./state.mjs";
import { tempStateDir } from "../test-support.mjs";

const NOW = "2026-11-14T12:00:00Z";

test("history: append and read round trip with range filtering", () => {
  const { historyDir } = tempStateDir("history-roundtrip-");
  const context = createContext({ now: NOW });
  appendHistory(context, "samples", { at: "2026-10-31T23:00:00Z", kind: "window", value: 1 });
  appendHistory(context, "samples", { at: NOW, kind: "window", value: 2 });
  const all = readHistory(historyDir, "samples");
  assert.equal(all.skipped, 0);
  assert.deepEqual(all.records.map(({ value, v }) => [value, v]), [[1, 1], [2, 1]]);
  const november = readHistory(historyDir, "samples", { from: "2026-11-01T00:00:00Z" });
  assert.deepEqual(november.records.map(({ value }) => value), [2]);
});

test("history: torn and interleaved lines are skipped and counted", () => {
  const { historyDir } = tempStateDir("history-torn-");
  mkdirSync(historyDir);
  const path = join(historyDir, "leases-2026-11.jsonl");
  const valid = `${JSON.stringify({ v: 1, at: NOW, event: "acquire" })}\n`;
  writeFileSync(path, `${valid}not json\n${valid}{"torn":`, "utf8");
  const result = readHistory(historyDir, "leases");
  assert.equal(result.records.length, 2);
  assert.equal(result.skipped, 2);
});

test("history: an unwritable directory warns and does not throw", () => {
  const { root } = tempStateDir("history-unwritable-");
  const blocker = join(root, "not-a-directory");
  writeFileSync(blocker, "file", "utf8");
  const context = createContext({ now: NOW, historyDir: join(blocker, "history") });
  assert.doesNotThrow(() => appendHistory(context, "leases", { event: "acquire" }));
  assert.equal(context.warnings.length, 1);
  assert.match(context.warnings[0], /could not append history .*leases-2026-11\.jsonl/);
});

test("history: lines that parse to non-objects are skipped and counted", () => {
  const { historyDir } = tempStateDir("history-nonobject-");
  mkdirSync(historyDir);
  const path = join(historyDir, "leases-2026-11.jsonl");
  const valid = JSON.stringify({ v: 1, at: NOW, event: "acquire" });
  writeFileSync(path, `${valid}\n42\nnull\n"str"\n`, "utf8");
  const result = readHistory(historyDir, "leases");
  assert.equal(result.records.length, 1);
  assert.equal(result.skipped, 3);
});

test("state: default dir uses the machine-wide state directory", () => {
  const env = tempStateDir("state-default-");
  delete process.env.ORCHESTRATE_STATE_DIR;
  try {
    assert.equal(createContext({ now: NOW }).stateDir, join(homedir(), ".orchestrate-state"));
  } finally {
    process.env.ORCHESTRATE_STATE_DIR = env.stateDir;
  }
});

test("history: default dir sits inside the resolved state dir", () => {
  const env = tempStateDir("history-default-");
  delete process.env.ORCHESTRATE_HISTORY_DIR;
  try {
    const overridden = join(env.root, "custom-state");
    process.env.ORCHESTRATE_STATE_DIR = overridden;
    assert.equal(createContext({ now: NOW }).historyDir, join(overridden, "history"));
    delete process.env.ORCHESTRATE_STATE_DIR;
    assert.equal(createContext({ now: NOW }).historyDir, join(homedir(), ".orchestrate-state", "history"));
  } finally {
    process.env.ORCHESTRATE_STATE_DIR = env.stateDir;
    process.env.ORCHESTRATE_HISTORY_DIR = env.historyDir;
  }
});

test("history: state cleanup never walks history inside the state dir", () => {
  const root = mkdtempSync(join(tmpdir(), "history-state-cleanup-"));
  const stateDir = join(root, "state");
  const historyDir = join(stateDir, "history");
  const stateTmp = join(stateDir, "sessions", "old.123.tmp");
  const historyTmp = join(historyDir, "old.123.tmp");
  const historyFile = join(historyDir, "samples-2026-11.jsonl");
  mkdirSync(join(stateDir, "sessions"), { recursive: true });
  mkdirSync(historyDir, { recursive: true });
  writeFileSync(stateTmp, "old\n", "utf8");
  writeFileSync(historyTmp, "keep\n", "utf8");
  writeFileSync(historyFile, "keep\n", "utf8");
  const context = createContext({ now: NOW, stateDir, historyDir });
  context.statFile = () => ({ mtimeMs: 0 });
  cleanupState(context);
  assert.equal(existsSync(stateTmp), false);
  assert.equal(readFileSync(historyTmp, "utf8"), "keep\n");
  assert.equal(readFileSync(historyFile, "utf8"), "keep\n");
});

test("history: ORCHESTRATE_HISTORY_DIR beats the state-dir default", () => {
  const explicit = mkdtempSync(join(tmpdir(), "history-explicit-"));
  const env = tempStateDir("history-env-");
  process.env.ORCHESTRATE_HISTORY_DIR = explicit;
  try {
    assert.equal(createContext({ now: NOW }).historyDir, explicit);
  } finally {
    process.env.ORCHESTRATE_HISTORY_DIR = env.historyDir;
  }
});

test("history: appendHistory returns true on write and false on failure", () => {
  const { historyDir } = tempStateDir("history-boolean-");
  const context = createContext({ now: NOW });
  assert.equal(appendHistory(context, "leases", { event: "acquire" }), true);
  assert.equal(appendHistory(context, "leases", { event: "release" }), true);
  mkdirSync(join(context.historyDir, "samples-2026-11.jsonl"), { recursive: true });
  assert.equal(appendHistory(context, "samples", { kind: "window" }), false);
  assert.equal(context.warnings.length, 1);
  assert.equal(readHistory(historyDir, "leases").records.length, 2);
});

test("R32-8 history: a multi-record append writes the whole batch or none of it", () => {
  const { historyDir } = tempStateDir("history-batch-");
  const context = createContext({ now: NOW });
  const batch = [{ kind: "reset", value: 1 }, { kind: "window", value: 2 }];
  assert.equal(appendHistory(context, "samples", batch), true);
  assert.deepEqual(readHistory(historyDir, "samples").records.map(({ value }) => value), [1, 2]);

  const failed = tempStateDir("history-batch-fail-");
  const failedContext = createContext({ now: NOW });
  mkdirSync(join(failed.historyDir, "samples-2026-11.jsonl"), { recursive: true });
  assert.equal(appendHistory(failedContext, "samples", batch), false);
  assert.equal(failedContext.warnings.length, 1);
});

test("history: file names use the record's UTC month", () => {
  const { historyDir } = tempStateDir("history-month-");
  const context = createContext({ now: NOW });
  appendHistory(context, "samples", { at: "2026-12-01T00:30:00+01:00", kind: "window" });
  assert.equal(existsSync(join(historyDir, "samples-2026-11.jsonl")), true);
  assert.equal(existsSync(join(historyDir, "samples-2026-12.jsonl")), false);
});

test("history: session cleanup deletes only stream files more than three whole months old", () => {
  const { historyDir } = tempStateDir("history-retention-");
  mkdirSync(historyDir);
  const names = [
    "samples-2026-07.jsonl",
    "leases-2026-06.jsonl",
    "runs-2026-06.jsonl",
    "samples-2026-08.jsonl",
    "leases-2026-11.jsonl",
    "samples-2026-07.jsonl.bak",
    "notes.txt",
  ];
  for (const name of names) writeFileSync(join(historyDir, name), "keep\n", "utf8");
  assert.equal(HISTORY_RETENTION_MONTHS, 3);
  cleanupState(createContext({ now: NOW }));
  assert.equal(existsSync(join(historyDir, "samples-2026-07.jsonl")), false);
  assert.equal(existsSync(join(historyDir, "leases-2026-06.jsonl")), false);
  assert.equal(existsSync(join(historyDir, "runs-2026-06.jsonl")), false);
  for (const name of names.slice(3)) assert.equal(readFileSync(join(historyDir, name), "utf8"), "keep\n");
  writeFileSync(join(historyDir, "samples-2026-07.jsonl"), "old\n", "utf8");
  cleanupHistory(createContext({ now: NOW }));
  assert.equal(existsSync(join(historyDir, "samples-2026-07.jsonl")), false);
});
