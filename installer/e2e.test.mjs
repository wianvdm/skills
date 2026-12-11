import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  makeCliFixture as fixture, read, readInstalledRecord as record, replaceSource, write,
} from "./test-support.mjs";

const alpha = (files = { "a.txt": "a" }, version = "v1.0.0", setup) => ({ files, version, setup });

test("fresh install --all --apply works through a real child and honours CLAUDE_CONFIG_DIR", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: alpha({ "a.txt": "a", "nested/b.txt": "b" }),
    beta: alpha({ "x.txt": "x" }, "v2.0.0"),
  });
  const child = spawnSync(process.execPath, [path.join(box.repo, "installer", "install.mjs"), "install", "--all", "--apply", "--json"], {
    cwd: box.repo, env: box.env, encoding: "utf8", shell: false,
  });
  assert.equal(child.status, 0, child.stderr);
  const output = JSON.parse(child.stdout);
  assert.deepEqual(output.result.results.map((result) => result.status), ["applied", "applied"]);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
  assert.equal(read(box.target, "beta/x.txt"), "x");
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "setup.json")), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "setup.mjs")), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "alpha.json")), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "installer", "skills", "alpha.json")), false);
  assert.deepEqual(Object.keys(record(box).skills), ["alpha", "beta"]);

  const status = await run(["status", "--json"]);
  assert.equal(status.exit, 0, status.stderr);
  assert.equal(status.json().source.commit, null);
  assert.deepEqual(status.json().skills.map((skill) => skill.state), ["clean", "clean"]);
  assert.equal(status.json().snapshotBytes, 0);
});

test("update plans and applies replace, delete and create rows", async (t) => {
  const { box, run } = await fixture(t, { alpha: alpha({ "replace.txt": "old", "delete.txt": "gone", "same.txt": "same" }) });
  assert.equal((await run(["install", "--all", "--apply", "--json"])).exit, 0);
  replaceSource(box, { alpha: alpha({ "replace.txt": "new", "same.txt": "same", "create.txt": "created" }, "v1.1.0") });

  const dry = await run(["install", "--skill", "ALPHA", "--json"]);
  assert.equal(dry.exit, 1, dry.stderr);
  const operations = dry.json().plan.skills[0].ops.map((operation) => `${operation.op}:${operation.path}`);
  assert.deepEqual(operations, ["delete:delete.txt", "create:create.txt", "replace:replace.txt", "replace:SKILL.md"]);
  assert.match(dry.stdout, /"fingerprint": "[0-9a-f]{64}"/);

  const applied = await run(["install", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(applied.exit, 0, applied.stderr);
  assert.equal(read(box.target, "alpha/replace.txt"), "new");
  assert.equal(fs.existsSync(path.join(box.target, "alpha/delete.txt")), false);
  assert.equal(read(box.target, "alpha/create.txt"), "created");
});

test("conflict defaults to a pending decision, then override takes upstream", async (t) => {
  const { box, run } = await fixture(t, { alpha: alpha() });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "mine");
  replaceSource(box, { alpha: alpha({ "a.txt": "theirs" }, "v1.1.0") });

  const conflict = await run(["install", "--skill", "alpha", "--json"]);
  assert.equal(conflict.exit, 1);
  assert.equal(conflict.json().plan.skills[0].needs.flag, "--on-conflict");
  assert.equal(read(box.target, "alpha/a.txt"), "mine");

  const applied = await run(["install", "--skill", "alpha", "--on-conflict", "override", "--apply", "--json"]);
  assert.equal(applied.exit, 0, applied.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "theirs");
  assert.equal(applied.json().plan.skills[0].snapshots[0].pinned, false);
});

test("save-mine pins a snapshot and keep-mine holds quietly until upstream changes", async (t) => {
  const { box, run } = await fixture(t, { alpha: alpha(), beta: alpha() });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, "alpha/a.txt", "alpha mine");
  write(box.target, "beta/a.txt", "beta mine");
  replaceSource(box, { alpha: alpha({ "a.txt": "alpha next" }, "v1.1.0") });
  replaceSource(box, { beta: alpha({ "a.txt": "beta next" }, "v1.1.0") });

  const saved = await run(["install", "--skill", "alpha", "--on-conflict", "save-mine", "--apply", "--json"]);
  assert.equal(saved.exit, 0, saved.stderr);
  assert.equal(saved.json().plan.skills[0].snapshots[0].pinned, true);
  const status = await run(["status", "--json"]);
  assert.equal(status.json().skills.find((skill) => skill.name === "alpha").snapshots[0].pinned, true);

  const held = await run(["install", "--skill", "beta", "--apply", "--json"]);
  assert.equal(held.exit, 1, held.stderr);
  assert.equal(record(box).skills.beta.held.conflicts[0], "a.txt");
  assert.equal(read(box.target, ".skills-installer/pending/beta/a.txt"), "beta next");
  assert.equal(read(box.target, "beta/a.txt"), "beta mine");

  const quiet = await run(["install", "--skill", "beta", "--json"]);
  assert.equal(quiet.exit, 1);
  assert.equal(quiet.json().plan.skills[0].reason, "held; upstream unchanged");
  assert.equal(quiet.json().plan.skills[0].needs, null);
});

test("adoption is silent for equal files and snapshot-based for differing files", async (t) => {
  const { box, run } = await fixture(t, { alpha: alpha(), beta: alpha() });
  write(box.target, "alpha/SKILL.md", read(box.repo, "skills/alpha/SKILL.md"));
  write(box.target, "alpha/a.txt", "a");
  const equal = await run(["install", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(equal.exit, 0, equal.stderr);
  assert.equal(equal.json().plan.skills[0].action, "adopt");
  assert.deepEqual(equal.json().plan.skills[0].snapshots, []);

  write(box.target, "beta/SKILL.md", read(box.repo, "skills/beta/SKILL.md"));
  write(box.target, "beta/a.txt", "mine");
  const differs = await run(["install", "--skill", "beta", "--json"]);
  assert.equal(differs.exit, 1);
  assert.equal(differs.json().plan.skills[0].needs.flag, "--adopt");
  const adopted = await run(["install", "--skill", "beta", "--adopt", "snapshot", "--apply", "--json"]);
  assert.equal(adopted.exit, 0, adopted.stderr);
  assert.equal(read(box.target, "beta/a.txt"), "a");
  assert.equal(adopted.json().plan.skills[0].snapshots[0].pinned, true);
});

test("downgrade needs a flag and busy probes run before the plan", async (t) => {
  const busySetup = {
    schema: 2,
    externalState: [{ id: "state", env: "ORCHESTRATE_STATE_DIR", default: "~/.orchestrate-state/v2", note: "Session state" }],
    busy: [{ id: "live", kind: "json-glob", root: "state", glob: "heartbeats/*/*.json", match: { field: "ended", equals: [false] }, message: "live session" }],
  };
  const { box, run } = await fixture(t, {
    alpha: alpha({ "a.txt": "new" }, "v2.0.0"),
    beta: alpha({ "a.txt": "old" }, "v1.0.0", busySetup),
  });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, { alpha: alpha({ "a.txt": "old" }, "v1.0.0") });
  const downgrade = await run(["install", "--skill", "alpha", "--json"]);
  assert.equal(downgrade.exit, 2);
  assert.equal(downgrade.json().plan.skills[0].needs.flag, "--allow-downgrade");
  const allowed = await run(["install", "--skill", "alpha", "--allow-downgrade", "--apply"]);
  assert.equal(allowed.exit, 0, allowed.stderr);
  assert.equal(record(box).skills.alpha.version, "v1.0.0");

  replaceSource(box, { beta: alpha({ "a.txt": "new" }, "v1.1.0", busySetup) });
  write(box.orchestrateState, "heartbeats/one/session.json", JSON.stringify({ ended: false }));
  const busy = await run(["install", "--skill", "beta", "--json"]);
  assert.equal(busy.exit, 1);
  assert.equal(busy.json().plan.skills[0].needs.flag, "--even-if-busy");
  const forced = await run(["install", "--skill", "beta", "--even-if-busy", "--apply"]);
  assert.equal(forced.exit, 0, forced.stderr);
  assert.equal(read(box.target, "beta/a.txt"), "new");
});

test("invalid source skills are excluded and explicit selection exits 2", async (t) => {
  const { box, run } = await fixture(t, { alpha: alpha(), broken: alpha() });
  fs.writeFileSync(path.join(box.repo, "skills", "broken", "SKILL.md"), "not frontmatter\n");
  const selected = await run(["install", "--skill", "broken", "--json"]);
  assert.equal(selected.exit, 2);
  assert.match(selected.stderr, /Invalid source skill broken/);
  assert.match(selected.stdout, /invalid source/);

  const valid = await run(["install", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(valid.exit, 0, valid.stderr);
  assert.equal(record(box).skills.broken, undefined);
  const all = await run(["install", "--all", "--json"]);
  assert.equal(all.exit, 0, all.stderr);
  assert.equal(all.json().plan.skills.find((skill) => skill.name === "broken").action, "skip");
});

test("--plan-id refuses target drift before writing", async (t) => {
  const { box, run } = await fixture(t, { alpha: alpha() });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, { alpha: alpha({ "a.txt": "next" }, "v1.1.0") });
  const planned = await run(["install", "--skill", "alpha", "--on-conflict", "override", "--json"]);
  const id = planned.json().plan.fingerprint;
  write(box.target, "alpha/a.txt", "changed after planning");
  const drift = await run(["install", "--skill", "alpha", "--on-conflict", "override", "--plan-id", id, "--apply", "--json"]);
  assert.equal(drift.exit, 3);
  assert.match(drift.stderr, /Plan id does not match/);
  assert.equal(read(box.target, "alpha/a.txt"), "changed after planning");
});

test("protected and keep paths survive an update and preset hints are reported", async (t) => {
  const setup = { schema: 1, protected: ["presets/**"], keep: ["assets/support-email.md"] };
  const { box, run } = await fixture(t, { alpha: alpha({ "a.txt": "old", "assets/preset.example.md": "example" }, "v1.0.0", setup) });
  const installed = await run(["install", "--all", "--apply", "--json"]);
  assert.equal(installed.exit, 0);
  assert.match(installed.json().result.notices.join("\n"), /copy assets\/preset.example.md to presets\/<name>.md/);
  write(box.target, "alpha/presets/mine.md", "protected");
  write(box.target, "alpha/assets/support-email.md", "kept");
  replaceSource(box, { alpha: alpha({ "a.txt": "new", "assets/preset.example.md": "example" }, "v1.1.0", setup) });
  const updated = await run(["install", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(updated.exit, 0, updated.stderr);
  assert.equal(read(box.target, "alpha/presets/mine.md"), "protected");
  assert.equal(read(box.target, "alpha/assets/support-email.md"), "kept");
  assert.doesNotMatch(updated.json().result.notices.join("\n"), /copy assets\/preset.example.md/);
});

test("non-TTY write commands print exactly one Exit line equal to the process exit code", async (t) => {
  const { run } = await fixture(t, { alpha: alpha() });
  const installDry = await run(["install", "--skill", "alpha"]);
  assert.equal(installDry.stdout.match(/^Exit:/gm)?.length, 1, installDry.stdout);
  assert.match(installDry.stdout, new RegExp(`Exit: ${installDry.exit}\\n$`));

  const installed = await run(["install", "--skill", "alpha", "--apply"]);
  assert.equal(installed.stdout.match(/^Exit:/gm)?.length, 1, installed.stdout);
  assert.match(installed.stdout, new RegExp(`Exit: ${installed.exit}\\n$`));

  const removeDry = await run(["remove", "--skill", "alpha"]);
  assert.equal(removeDry.stdout.match(/^Exit:/gm)?.length, 1, removeDry.stdout);
  assert.match(removeDry.stdout, new RegExp(`Exit: ${removeDry.exit}\\n$`));

  const removed = await run(["remove", "--skill", "alpha", "--apply"]);
  assert.equal(removed.exit, 0, removed.stderr);
  assert.equal(removed.stdout.match(/^Exit:/gm)?.length, 1, removed.stdout);
  assert.match(removed.stdout, /Exit: 0\n$/);
});

test("non-TTY Next output names the configure command, not a menu item", async (t) => {
  const { run } = await fixture(t, { alpha: alpha({ "a.txt": "a", "assets/preset.example.md": "preset\n" }) });
  const installed = await run(["install", "--skill", "alpha", "--apply"]);
  assert.match(installed.stdout, /Optional: alpha has a preset example\. Run `skills configure alpha` to copy it\./);
  assert.doesNotMatch(installed.stdout, /Choose Configure/);
});

test("non-TTY CliError paths print one Exit line, and --json prints none", async (t) => {
  const { run } = await fixture(t, { alpha: alpha() });
  const missing = await run(["remove"]);
  assert.equal(missing.exit, 2);
  assert.equal(missing.stdout, "Exit: 2\n");
  const both = await run(["install", "--skill", "alpha", "--all"]);
  assert.equal(both.exit, 2);
  assert.equal(both.stdout, "Exit: 2\n");
  const json = await run(["remove", "--json"]);
  assert.equal(json.exit, 2);
  assert.doesNotMatch(json.stdout, /Exit:/);
});

test("check against an older source marks [downgrade] and exits 0", async (t) => {
  const { box, run } = await fixture(t, { alpha: alpha({ "a.txt": "a" }, "v2.0.0") });
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  replaceSource(box, { alpha: alpha({ "a.txt": "a" }, "v1.0.0") });
  const check = await run(["check", "--source", box.repo]);
  assert.match(check.stdout, /alpha: v2\.0\.0 -> v1\.0\.0 \[downgrade\]/);
  assert.equal(check.exit, 0, check.stdout);
});
