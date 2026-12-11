import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createSnapshot } from "./lib/snapshot.mjs";
import {
  makeCliFixture as fixture, read, readInstalledRecord as record, replaceSource, write,
} from "./test-support.mjs";

const CURRENT_SETUP = {
  schema: 2,
  steps: [{
    id: "register", type: "external", description: "register fixture",
    probe: {
      kind: "json-key", file: "{claudeJson}", keyPath: ["mcpServers", "alpha"],
      expect: { command: "{node}", args: ["{skillDir}/scripts/server.mjs"] },
    },
    command: ["claude", "mcp", "add", "alpha", "--", "{node}", "{skillDir}/scripts/server.mjs"],
    undo: ["claude", "mcp", "remove", "alpha", "-s", "user"],
  }],
};

function snapshot(box, { id }) {
  const directory = path.join(box.stateDir, "snapshots", "alpha");
  return fs.existsSync(path.join(directory, id));
}

function fileBytes(box, relativePaths) {
  return Object.fromEntries(relativePaths.map((rel) => [
    rel,
    fs.readFileSync(path.join(box.target, ...rel.split("/"))),
  ]));
}

function removeSnapshot(box, skill) {
  const directory = path.join(box.stateDir, "snapshots", skill);
  const id = fs.readdirSync(directory).find((candidate) => {
    const meta = JSON.parse(fs.readFileSync(path.join(directory, candidate, "meta.json"), "utf8"));
    return meta.reason === "remove";
  });
  const meta = JSON.parse(fs.readFileSync(path.join(directory, id, "meta.json"), "utf8"));
  return { id, directory, meta };
}

test("remove and restore round-trip every managed file and the record entry", async (t) => {
  const managedFiles = ["SKILL.md", "assets/preset.example.md"];
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "assets/preset.example.md": "preset\n" } },
  });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/SKILL.md", `${read(box.target, "alpha/SKILL.md")}mine\n`);
  const before = fileBytes(box, managedFiles.map((rel) => `alpha/${rel}`));

  const removed = await run(["remove", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(removed.exit, 0, removed.stderr);
  assert.ok(removed.json().plan.skills[0].snapshots.every((item) => !("record" in item)));
  assert.equal(record(box).skills.alpha, undefined);
  const saved = removeSnapshot(box, "alpha");
  assert.deepEqual(Object.keys(saved.meta.files).sort(), managedFiles);

  const restored = await run([
    "restore", "--skill", "alpha", "--snapshot", saved.id, "--apply", "--json",
  ]);
  assert.equal(restored.exit, 0, restored.stderr);
  assert.ok(!("restoreRecord" in restored.json().plan.skills[0]));
  assert.ok(!("record" in (await run(["status", "--json"])).json().snapshots[0]));
  assert.deepEqual(fileBytes(box, managedFiles.map((rel) => `alpha/${rel}`)), before);
  const status = await run(["status", "--json"]);
  const alpha = status.json().skills.find((skill) => skill.name === "alpha");
  assert.equal(alpha.state, "edited");
  assert.equal(alpha.edited, true);
  assert.equal(alpha.version.installed, "v1.0.0");
  assert.equal(record(box).skills.alpha.version, restored.json().plan.skills[0].version.to);
  assert.deepEqual(record(box).skills.alpha.files, saved.meta.record.files);
  assert.deepEqual(record(box).skills.alpha.source, saved.meta.record.source);
});

test("restore of a remove snapshot gates a reinstalled skill without writing", async (t) => {
  const managedFiles = ["SKILL.md", "assets/preset.example.md"];
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "assets/preset.example.md": "preset\n" } },
  });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/SKILL.md", `${read(box.target, "alpha/SKILL.md")}mine\n`);
  assert.equal((await run(["remove", "--skill", "alpha", "--apply"])).exit, 0);
  const saved = removeSnapshot(box, "alpha");
  assert.equal((await run(["install", "--skill", "alpha", "--apply"])).exit, 0);
  const before = fileBytes(box, managedFiles.map((rel) => `alpha/${rel}`));
  const recordBefore = read(box.target, ".skills-install.json");
  const snapshotsBefore = fs.readdirSync(saved.directory);

  const blocked = await run([
    "restore", "--skill", "alpha", "--snapshot", saved.id, "--apply", "--json",
  ]);

  assert.equal(blocked.exit, 2, blocked.stderr);
  assert.equal(blocked.json().plan.skills[0].needs.flag, "--on-conflict");
  assert.equal(blocked.json().result, null);
  assert.deepEqual(fileBytes(box, managedFiles.map((rel) => `alpha/${rel}`)), before);
  assert.equal(read(box.target, ".skills-install.json"), recordBefore);
  assert.deepEqual(fs.readdirSync(saved.directory), snapshotsBefore);
});

test("remove preserves user files, pins edits, and requires --leave-setup for external undo", async (t) => {
  const setup = { ...CURRENT_SETUP, protected: ["presets/**"], keep: ["assets/support-email.md"] };
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" }, setup },
  });
  write(box.configDir, ".claude.json", JSON.stringify({
    mcpServers: {
      alpha: {
        command: process.execPath,
        args: [path.join(box.target, "alpha", "scripts", "server.mjs")],
      },
    },
  }));
  const installed = await run(["install", "--all", "--apply", "--json"]);
  assert.equal(installed.exit, 0, installed.stderr);
  assert.ok(record(box).skills.alpha.setup.applied.register);
  write(box.target, "alpha/a.txt", "mine");
  write(box.target, "alpha/presets/mine.md", "protected");
  write(box.target, "alpha/assets/support-email.md", "kept");
  write(box.target, "alpha/extra.txt", "extra");

  const dry = await run(["remove", "--skill", "alpha", "--json"]);
  assert.equal(dry.exit, 2, dry.stderr);
  assert.equal(dry.json().plan.skills[0].needs.flag, "--leave-setup");
  assert.equal(dry.json().result.setup.alpha.external[0].status, "pending");
  assert.equal(read(box.target, "alpha/a.txt"), "mine");

  const blocked = await run(["remove", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(blocked.exit, 2, blocked.stderr);
  assert.equal(blocked.json().result.setup.alpha.external[0].status, "pending");
  assert.equal(read(box.target, "alpha/a.txt"), "mine");
  assert.ok(record(box).skills.alpha);

  const removed = await run(["remove", "--skill", "alpha", "--leave-setup", "--apply", "--json"]);
  assert.equal(removed.exit, 0, removed.stderr);
  assert.equal(removed.json().result.setup.alpha.external[0].status, "left");
  assert.equal(record(box).skills.alpha, undefined);
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "SKILL.md")), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "a.txt")), false);
  assert.equal(read(box.target, "alpha/presets/mine.md"), "protected");
  assert.equal(read(box.target, "alpha/assets/support-email.md"), "kept");
  assert.equal(read(box.target, "alpha/extra.txt"), "extra");
  const snapshots = (await run(["status", "--json"])).json().snapshots;
  assert.ok(snapshots.some((item) => item.pinned && item.reason === "remove"));
});

test("remove of a held skill snapshots and deletes pending upstream copies", async (t) => {
  const { box, run } = await fixture(t, { alpha: { version: "v1.0.0", files: { "a.txt": "a" } } });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "mine");
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "upstream" } } });
  const held = await run(["install", "--skill", "alpha", "--apply"]);
  assert.equal(held.exit, 1, held.stderr);
  assert.equal(read(box.target, ".skills-installer/pending/alpha/a.txt"), "upstream");

  const removed = await run(["remove", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(removed.exit, 0, removed.stderr);
  assert.equal(fs.existsSync(path.join(box.stateDir, "pending", "alpha")), false);
  assert.equal(record(box).skills.alpha, undefined);
  const snapshots = (await run(["status", "--json"])).json().snapshots;
  assert.ok(snapshots.some((item) => item.reason === "remove held" && !item.pinned));
});

test("non-interactive restore without --snapshot names the required option", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  createSnapshot({
    stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"), files: ["a.txt"],
    pinned: true, version: "v1.0.0", reason: "restore selection",
  });

  const result = await run(["restore", "--skill", "alpha"]);

  assert.equal(result.exit, 2);
  assert.match(result.stderr, /--snapshot/);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
});

test("non-interactive restore rejects a missing --snapshot before journal recovery", async (t) => {
  const { box, run } = await fixture(t);
  const journalText = "{ truncated";
  write(box.stateDir, "journal/alpha.json", journalText);

  const result = await run(["restore", "--skill", "alpha"]);

  assert.equal(result.exit, 2);
  assert.match(result.stderr, /--snapshot/);
  assert.equal(read(box.stateDir, "journal/alpha.json"), journalText);
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
});

test("restore needs --allow-cross-version and preserves protected and keep paths", async (t) => {
  const setup = { schema: 1, protected: ["presets/**"], keep: ["assets/support-email.md"] };
  const { box, run } = await fixture(t, { alpha: { version: "v1.0.0", files: { "a.txt": "one" }, setup } });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const saved = createSnapshot({
    stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"),
    files: ["SKILL.md", "a.txt"], pinned: true, version: "v1.0.0", reason: "test restore",
    now: new Date("2026-01-01T00:00:00.000Z"),
  });
  write(box.target, "alpha/presets/mine.md", "protected");
  write(box.target, "alpha/assets/support-email.md", "kept");
  replaceSource(box, { alpha: { version: "v2.0.0", files: { "a.txt": "two", "new.txt": "new layout" }, setup } });
  const updated = await run(["install", "--skill", "alpha", "--allow-major", "--apply"]);
  assert.equal(updated.exit, 0, updated.stderr);

  const blocked = await run(["restore", "--skill", "alpha", "--snapshot", saved.id, "--apply", "--json"]);
  assert.equal(blocked.exit, 2);
  assert.equal(read(box.target, "alpha/a.txt"), "two");
  const restored = await run(["restore", "--skill", "alpha", "--snapshot", saved.id, "--allow-cross-version", "--apply", "--json"]);
  assert.equal(restored.exit, 0, restored.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "one");
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "new.txt")), false);
  assert.equal(read(box.target, "alpha/presets/mine.md"), "protected");
  assert.equal(read(box.target, "alpha/assets/support-email.md"), "kept");
  assert.equal(record(box).skills.alpha.version, "v2.0.0");
  const status = await run(["status", "--json"]);
  assert.equal(status.json().skills.find((skill) => skill.name === "alpha").edited, true);
});

test("restore --prune removes old unpinned snapshots and only includes pinned on request", async (t) => {
  const { box, run } = await fixture(t, { alpha: { version: "v1.0.0", files: { "a.txt": "a" } } });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const old = new Date("2020-01-01T00:00:00.000Z");
  const unpinned = createSnapshot({
    stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"), files: ["a.txt"],
    pinned: false, version: "v1.0.0", reason: "old", record: { version: "v1.0.0" }, now: old,
  });
  const pinned = createSnapshot({
    stateDir: box.stateDir, skill: "alpha", fromDir: path.join(box.target, "alpha"), files: ["a.txt"],
    pinned: true, version: "v1.0.0", reason: "old pinned", now: new Date("2020-01-01T00:00:01.000Z"),
  });
  const dry = await run(["restore", "--prune", "--older-than", "1", "--json"]);
  assert.equal(dry.exit, 1);
  assert.equal(dry.json().plan.prune.candidates.length, 1);
  assert.equal("record" in dry.json().plan.prune.candidates[0], false);
  assert.equal("dir" in dry.json().plan.prune.candidates[0], false);

  const pruned = await run(["restore", "--prune", "--older-than", "1", "--apply", "--json"]);
  assert.equal(pruned.exit, 0, pruned.stderr);
  assert.equal(JSON.stringify(pruned.json()).includes('"record"'), false);
  assert.equal(snapshot(box, unpinned), false);
  assert.equal(snapshot(box, pinned), true);
  const all = await run(["restore", "--prune", "--older-than", "1", "--include-pinned", "--apply", "--json"]);
  assert.equal(all.exit, 0, all.stderr);
  assert.equal(snapshot(box, pinned), false);
});
