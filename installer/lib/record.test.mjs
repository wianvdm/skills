import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { makeSandbox } from "../test-support.mjs";
import {
  emptyRecord, findRecordKey, readRecord, recordPath, setAsideRecord, writeRecord,
} from "./record.mjs";

const NOW = new Date("2026-02-03T04:05:06.007Z");

function sandbox(t) {
  const value = makeSandbox("record-test-");
  t.after(value.cleanup);
  return value;
}

function populatedRecord() {
  const record = emptyRecord("1.0.0");
  record.skills.example = {
    version: "v1.2.0",
    source: { commit: null, dirty: false },
    installed_at: NOW.toISOString(),
    files: { "SKILL.md": "abc" },
    protected: ["presets/**"],
    keep: [],
    held: null,
    incomplete: null,
    setup: { applied: {}, declined: {} },
  };
  return record;
}

test("record round-trip includes its raw-byte hash", (t) => {
  const { target } = sandbox(t);
  assert.equal(readRecord(target).status, "absent");
  writeRecord(target, populatedRecord());
  const result = readRecord(target);
  assert.equal(result.status, "ok");
  assert.deepEqual(result.record, populatedRecord());
  assert.equal(result.bytesHash, createHash("sha256").update(readFileSync(recordPath(target))).digest("hex"));
});

test("corrupt, newer, and unsupported-hash records are distinguished", (t) => {
  const { target } = sandbox(t);
  writeFileSync(recordPath(target), "{broken");
  assert.equal(readRecord(target).status, "corrupt");
  assert.ok(readRecord(target).bytesHash);

  const newer = { ...populatedRecord(), schema: 2 };
  writeFileSync(recordPath(target), JSON.stringify(newer));
  assert.equal(readRecord(target).status, "newer");

  writeFileSync(recordPath(target), JSON.stringify({ ...populatedRecord(), hash: "other" }));
  assert.equal(readRecord(target).status, "unsupported-hash");
});

test("findRecordKey returns the existing folded key or null", () => {
  const record = populatedRecord();
  assert.equal(findRecordKey({record, name: "EXAMPLE", caseInsensitive: true}), "example");
  assert.equal(findRecordKey({record, name: "EXAMPLE", caseInsensitive: false}), null);
  assert.equal(findRecordKey({record, name: "missing", caseInsensitive: true}), null);
});

test("setAsideRecord moves the corrupt file to the timestamped state path", (t) => {
  const { target, stateDir } = sandbox(t);
  writeFileSync(recordPath(target), "bad");
  const newPath = setAsideRecord({ target, stateDir, now: NOW });
  assert.equal(newPath, path.join(stateDir, "record-corrupt-20260203T040506007Z.json"));
  assert.equal(readFileSync(newPath, "utf8"), "bad");
  assert.equal(existsSync(recordPath(target)), false);
});
