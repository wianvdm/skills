import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { makeSandbox, makeSourceRepo, read } from "../test-support.mjs";
import { configureSkill } from "./configure.mjs";
import { loadSource } from "./source.mjs";

function fixture(t) {
  const box = makeSandbox("installer-configure-unit-");
  t.after(box.cleanup);
  makeSourceRepo(box.repo, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a", "assets/preset.example.md": "example preset\n" } },
    beta: { version: "v1.0.0", files: { "b.txt": "b" } },
  });
  fs.mkdirSync(path.join(box.target, "alpha"), { recursive: true });
  fs.mkdirSync(path.join(box.target, "beta"), { recursive: true });
  const source = loadSource({ repoRoot: box.repo });
  const record = { skills: { alpha: { version: "v1.0.0" }, beta: { version: "v1.0.0" } } };
  return { box, source, record };
}

test("configure copies the example to default.md and never overwrites it", (t) => {
  const { box, source, record } = fixture(t);
  const created = configureSkill({ source, record, target: box.target, name: "ALPHA" });
  assert.equal(created.exit, 0);
  assert.equal(created.error, null);
  assert.equal(created.document.skill, "alpha");
  assert.equal(created.document.created, true);
  assert.equal(created.document.exists, false);
  assert.equal(read(box.target, "alpha/presets/default.md"), "example preset\n");

  const existing = configureSkill({ source, record, target: box.target, name: "alpha" });
  assert.equal(existing.exit, 2);
  assert.equal(existing.document.created, false);
  assert.equal(existing.document.exists, true);
  assert.match(existing.error, /already exists/);
  assert.equal(read(box.target, "alpha/presets/default.md"), "example preset\n");
});

test("configure supports a named preset and rejects a skill without an example", (t) => {
  const { box, source, record } = fixture(t);
  const named = configureSkill({ source, record, target: box.target, name: "alpha", preset: "work" });
  assert.equal(named.exit, 0);
  assert.equal(named.document.preset, path.join(box.target, "alpha", "presets", "work.md"));

  const missing = configureSkill({ source, record, target: box.target, name: "beta" });
  assert.equal(missing.exit, 2);
  assert.equal(missing.document.created, false);
  assert.equal(missing.document.exists, false);
  assert.match(missing.error, /No preset example/);
});

test("configure refuses unmanaged skills and unsafe preset names", (t) => {
  const { box, source, record } = fixture(t);
  const unmanaged = configureSkill({ source, record, target: box.target, name: "other" });
  assert.equal(unmanaged.exit, 2);
  assert.match(unmanaged.error, /not installed/);
  const invalid = configureSkill({ source, record, target: box.target, name: "alpha", preset: "../outside" });
  assert.equal(invalid.exit, 2);
  assert.match(invalid.error, /Invalid preset name/);
});

for (const [label, bytes] of [["CRLF", Buffer.from("line one\r\nline two\r\n")], ["LF", Buffer.from("line one\nline two\n")]]) {
  test(`configure copies a ${label} example byte for byte`, (t) => {
    const { box, source, record } = fixture(t);
    fs.writeFileSync(path.join(box.repo, "skills", "alpha", "assets", "preset.example.md"), bytes);
    const created = configureSkill({ source, record, target: box.target, name: "alpha" });
    assert.equal(created.exit, 0);
    assert.ok(fs.readFileSync(path.join(box.target, "alpha", "presets", "default.md")).equals(bytes));
  });
}
