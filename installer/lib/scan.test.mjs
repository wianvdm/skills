import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { hashBuffer } from "./hash.mjs";
import { scanTarget } from "./scan.mjs";
import { assertSafePath, makeSandbox } from "../test-support.mjs";

const CONTENT_HASH = hashBuffer(Buffer.from("content"));

function sandbox(t) {
  const value = makeSandbox("installer-scan-");
  t.after(value.cleanup);
  return value;
}

function write(root, rel, content = "content") {
  const destination = path.join(root, ...rel.split("/"));
  assertSafePath(destination);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, content);
}

function sourceSkill(name, files = { "SKILL.md": CONTENT_HASH }, extra = {}) {
  return {
    name, dir: path.join("unused", name), version: "v1.0.0", files,
    upstream: "upstream", setup: { protected: ["presets/**"], keep: [], replaces: [] }, errors: [], ...extra,
  };
}

function scanOne({ target, name, source = sourceSkill(name), entry, caseInsensitive = false }) {
  const record = entry ? { skills: { [name]: entry } } : { skills: {} };
  const sourceValue = source ? { skills: [source] } : { skills: [] };
  const result = scanTarget({ target, record, source: sourceValue, caseInsensitive });
  assert.equal(result.length, 1);
  return result[0];
}

test("scan reports absent and creates no disk reads for a missing folder", (t) => {
  const { target } = sandbox(t);
  const result = scanOne({ target, name: "alpha" });
  assert.equal(result.state, "absent");
  assert.deepEqual(result.disk, { files: {}, dirs: [] });
});

test("scan reports clean and preserves source and record entries", (t) => {
  const { target } = sandbox(t);
  write(target, "alpha/SKILL.md");
  const entry = { version: "v1.0.0", files: { "SKILL.md": CONTENT_HASH }, held: null };
  const result = scanOne({ target, name: "alpha", entry });
  assert.equal(result.state, "clean");
  assert.equal(result.entry, entry);
  assert.equal(result.source.name, "alpha");
});

test("scan reports edited for changes and user deletion", (t) => {
  const { target } = sandbox(t);
  write(target, "alpha/SKILL.md", "edited");
  const entry = { files: { "SKILL.md": CONTENT_HASH }, held: null };
  assert.equal(scanOne({ target, name: "alpha", entry }).state, "edited");
  fs.rmSync(path.join(target, "alpha", "SKILL.md"));
  assert.equal(scanOne({ target, name: "alpha", entry }).state, "edited");
});

test("scan reports held, incomplete, invalid and retired with their specific states", (t) => {
  const { target } = sandbox(t);
  write(target, "alpha/SKILL.md");
  assert.equal(scanOne({ target, name: "alpha", entry: { files: {}, held: { upstream: "u" } } }).state, "held");
  assert.equal(scanOne({ target, name: "alpha", entry: { files: {}, incomplete: { reason: "rollback" } } }).state, "incomplete");
  assert.equal(scanOne({ target, name: "alpha", source: sourceSkill("alpha", {}, { errors: ["bad frontmatter"] }) }).state, "invalid");
  assert.equal(scanOne({ target, name: "alpha", source: null, entry: { files: {} } }).state, "retired");
});

test("scan distinguishes unmanaged and managed missing folders", (t) => {
  const { target } = sandbox(t);
  write(target, "alpha/SKILL.md");
  assert.equal(scanOne({ target, name: "alpha" }).state, "unmanaged");
  const other = scanOne({ target, name: "beta", entry: { files: {} } });
  assert.equal(other.state, "missing");
});

test("scan reports a linked folder and resolves but does not scan its target", (t) => {
  const { target, root } = sandbox(t);
  const linkTarget = path.join(root, "elsewhere");
  write(root, "elsewhere/SKILL.md");
  fs.symlinkSync(linkTarget, path.join(target, "alpha"), "junction");
  const result = scanOne({ target, name: "alpha" });
  assert.equal(result.state, "linked");
  assert.equal(result.linkTarget, linkTarget);
  assert.deepEqual(result.disk.files, {});
});

test("scan excludes protected and kept files and empty protected directories", (t) => {
  const { target } = sandbox(t);
  write(target, "alpha/SKILL.md");
  write(target, "alpha/presets/private.md", "secret");
  write(target, "alpha/assets/support.md", "keep");
  write(target, "alpha/other.md", "other");
  const source = sourceSkill("alpha", { "SKILL.md": CONTENT_HASH }, {
    setup: { protected: ["presets/**"], keep: ["assets/support.md"] },
  });
  const result = scanOne({ target, name: "alpha", source });
  assert.deepEqual(Object.keys(result.disk.files).sort(), ["SKILL.md", "other.md"]);
  assert.ok(!result.disk.dirs.includes("presets"));
});

test("scan matches folder, record and file paths case-insensitively", (t) => {
  const { target } = sandbox(t);
  write(target, "Alpha/SKILL.md");
  const entry = { files: { "skill.md": CONTENT_HASH }, held: null };
  const result = scanOne({ target, name: "alpha", entry, caseInsensitive: true });
  assert.equal(result.state, "clean");
  assert.equal(result.dir, path.join(target, "Alpha"));
});

test("scan ignores reserved and disk-only folders", (t) => {
  const { target } = sandbox(t);
  write(target, ".hidden/SKILL.md");
  write(target, "synced/SKILL.md");
  write(target, "unknown/SKILL.md");
  const result = scanTarget({
    target, record: { skills: {} },
    source: { skills: [sourceSkill("synced"), sourceSkill(".hidden"), sourceSkill("known")] },
    caseInsensitive: true,
  });
  assert.deepEqual(result.map((skill) => skill.name), ["known"]);
  assert.equal(result[0].state, "absent");
});
