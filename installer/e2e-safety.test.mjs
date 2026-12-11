import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { hashBuffer } from "./lib/hash.mjs";
import { acquireLock } from "./lib/lock.mjs";
import {
  makeCliFixture as fixture, read, readInstalledRecord as record, replaceSource, write,
} from "./test-support.mjs";

function makeGitSource(box) {
  const env = {
    ...box.env,
    GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  };
  const run = (args) => execFileSync("git", args, { cwd: box.repo, env, encoding: "utf8" }).trim();
  run(["init", "-q"]);
  run(["add", "--", "skills", "installer", "package.json"]);
  const tree = run(["write-tree"]);
  const commit = run(["commit-tree", tree, "-m", "fixture source"]);
  run(["update-ref", "HEAD", commit]);
  return commit;
}

test("a live lock exits 3 and --break-lock takes over after reporting its holder", async (t) => {
  const { box, run } = await fixture(t);
  const held = acquireLock({ stateDir: box.stateDir, command: "test", isAlive: () => true });
  const blocked = await run(["install", "--all", "--json"]);
  assert.equal(blocked.exit, 3);
  assert.match(blocked.stderr, /Lock held by host/);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);

  const broken = await run(["install", "--all", "--break-lock", "--json"]);
  assert.equal(broken.exit, 1, broken.stderr);
  assert.equal(fs.existsSync(path.join(box.target, "alpha")), false);
  held.release();
});

test("a corrupt record needs --set-aside-record and then adopts safely", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.target, ".skills-install.json", "{ truncated");
  const blocked = await run(["install", "--skill", "alpha", "--json"]);
  assert.equal(blocked.exit, 2);
  assert.match(blocked.stderr, /--set-aside-record/);

  const adopted = await run(["install", "--skill", "alpha", "--set-aside-record", "--apply", "--json"]);
  assert.equal(adopted.exit, 0, adopted.stderr);
  assert.equal(record(box).skills.alpha.version, "v1.0.0");
  assert.ok(fs.readdirSync(box.stateDir).some((name) => name.startsWith("record-corrupt-")));
});

test("a newer record stops before journal recovery without changing either file", async (t) => {
  const { box, run } = await fixture(t);
  const recordText = `${JSON.stringify({ schema: 99, hash: "sha256-lf-v1", installer: "9.0.0", skills: {} })}\n`;
  const journalText = "{ truncated";
  write(box.target, ".skills-install.json", recordText);
  write(box.stateDir, "journal/alpha.json", journalText);

  const result = await run(["install", "--all"]);

  assert.equal(result.exit, 3);
  assert.match(result.stderr, /newer/);
  assert.equal(read(box.target, ".skills-install.json"), recordText);
  assert.equal(read(box.stateDir, "journal/alpha.json"), journalText);
});

test("a corrupt record and journal stop before recovery without --set-aside-record", async (t) => {
  const { box, run } = await fixture(t);
  const recordText = "{ not json";
  const journalText = "{ truncated";
  write(box.target, ".skills-install.json", recordText);
  write(box.stateDir, "journal/alpha.json", journalText);

  const result = await run(["install", "--all"]);

  assert.equal(result.exit, 2);
  assert.match(result.stderr, /--set-aside-record/);
  assert.equal(read(box.target, ".skills-install.json"), recordText);
  assert.equal(read(box.stateDir, "journal/alpha.json"), journalText);
});

test("a corrupt journal exits 3, marks incomplete, and install --repair recovers", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  write(box.stateDir, "journal/alpha.json", "{ nope");
  const before = read(box.target, "alpha/a.txt");
  const corrupt = await run(["install", "--skill", "alpha", "--json"]);
  assert.equal(corrupt.exit, 3);
  assert.equal(read(box.target, "alpha/a.txt"), before);
  assert.ok(record(box).skills.alpha.incomplete);
  assert.ok(fs.readdirSync(box.stateDir).some((name) => name.startsWith("journal-corrupt-")));

  const repaired = await run(["install", "--skill", "alpha", "--repair", "--apply", "--json"]);
  assert.equal(repaired.exit, 0, repaired.stderr);
  assert.equal(record(box).skills.alpha.incomplete, null);
  assert.equal(repaired.json().plan.skills[0].action, "adopt");
});

test("preflight rolls back a journaled operation after a simulated crash", async (t) => {
  const { box, run } = await fixture(t);
  assert.equal((await run(["install", "--all", "--apply"])).exit, 0);
  const oldHash = hashBuffer(Buffer.from("a"));
  const newHash = hashBuffer(Buffer.from("new"));
  write(box.stateDir, "preimage/alpha/0/a.txt", "a");
  write(box.stateDir, "journal/alpha.json", `${JSON.stringify({
    schema: 1, skill: "alpha", started_at: new Date().toISOString(),
    ops: [{ op: "replace", path: "a.txt", preimage_hash: oldHash, planned_hash: newHash, preimage_file: "preimage/alpha/0/a.txt" }],
  })}\n`);
  write(box.target, "alpha/a.txt", "new");

  const recovered = await run(["install", "--skill", "alpha", "--json"]);
  assert.equal(recovered.exit, 0, recovered.stderr);
  assert.equal(read(box.target, "alpha/a.txt"), "a");
  assert.equal(fs.existsSync(path.join(box.stateDir, "journal", "alpha.json")), false);
});

test("an in-process abort rolls back the current skill and returns 130", async (t) => {
  const { box, run } = await fixture(t);
  const controller = new AbortController();
  const interrupted = await run(["install", "--skill", "alpha", "--apply", "--json"], {
    signal: controller.signal,
    onOp: () => controller.abort(),
  });
  assert.equal(interrupted.exit, 130, interrupted.stderr);
  assert.equal(interrupted.json().result.interrupted, true);
  assert.equal(fs.existsSync(path.join(box.target, ".skills-install.json")), false);
  assert.equal(fs.existsSync(path.join(box.target, "alpha", "a.txt")), false);
});

test("a dirty git source is refused unless explicitly allowed and its commit is reported", async (t) => {
  const { box, run } = await fixture(t);
  const commit = makeGitSource(box);
  replaceSource(box, { alpha: { version: "v1.1.0", files: { "a.txt": "dirty", "b.txt": "b" } } });
  const refused = await run(["install", "--all", "--json"]);
  assert.equal(refused.exit, 3);
  assert.match(refused.stderr, /Source checkout is dirty/);

  const allowed = await run(["install", "--all", "--allow-dirty-source", "--json"]);
  assert.equal(allowed.exit, 1, allowed.stderr);
  assert.equal(allowed.json().plan.source.commit, commit);
  assert.equal(allowed.json().plan.source.dirty, true);
  const status = await run(["status", "--json"]);
  assert.equal(status.exit, 0);
  assert.equal(status.json().source.commit, commit);
});

test("first-time install without a selection exits 2 and a missing config exits 3", async (t) => {
  const { box, run } = await fixture(t);
  const selection = await run(["install", "--json"]);
  assert.equal(selection.exit, 2);
  const missing = await run(["status", "--target", path.join(box.root, "missing", "skills")]);
  assert.equal(missing.exit, 3);
});

test("notices require applied changes and external state is named only for its own removal", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "a" } },
    orchestrate: {
      version: "v1.0.0", files: { "o.txt": "o" },
      setup: {
        schema: 2,
        externalState: [{
          id: "state", env: "ORCHESTRATE_STATE_DIR", default: "~/.orchestrate-state/v2", note: "Session state",
        }],
      },
    },
  });
  assert.equal((await run(["install", "--all", "--apply", "--json"])).exit, 0);

  const unchanged = await run(["install", "--all", "--apply", "--json"]);
  assert.equal(unchanged.exit, 0, unchanged.stderr);
  assert.deepEqual(unchanged.json().result.notices, []);

  const other = await run(["remove", "--skill", "alpha", "--apply", "--json"]);
  assert.equal(other.exit, 0, other.stderr);
  assert.doesNotMatch(other.json().result.notices.join("\n"), /External state left untouched/);

  const orchestrate = await run(["remove", "--skill", "orchestrate", "--apply", "--json"]);
  assert.equal(orchestrate.exit, 0, orchestrate.stderr);
  assert.match(orchestrate.json().result.notices.join("\n"), /External state left untouched: .* \(Session state\)/);
  assert.ok(orchestrate.json().result.notices.includes(`External state left untouched: ${box.env.ORCHESTRATE_STATE_DIR} (Session state)`));
});

test("a missing package falls back but invalid package metadata fails fast", async (t) => {
  const { box } = await fixture(t);
  const cliPath = path.join(box.repo, "installer", "lib", "cli.mjs");
  const { pathToFileURL } = await import("node:url");
  fs.rmSync(path.join(box.repo, "package.json"));
  const missingPackage = await import(`${pathToFileURL(cliPath)}?missing-package`);
  let stdout = "";
  const exit = await missingPackage.main(["--version"], { stdout: { write: (chunk) => { stdout += chunk; } } });
  assert.equal(exit, 0);
  assert.equal(stdout, "1.0.0\n");

  write(box.repo, "package.json", "{ invalid");
  await assert.rejects(
    import(`${pathToFileURL(cliPath)}?invalid-package`),
    /Invalid installer package metadata/,
  );
});

test("async process SIGINT during apply interrupts between ops, rolls back current skill, and keeps earlier skills", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha-v1" } },
    beta: { version: "v1.0.0", files: { "b1.txt": "beta-v1-1", "b2.txt": "beta-v1-2" } },
  });
  assert.equal((await run(["install", "--all", "--apply", "--json"])).exit, 0);
  const betaPreimage = {
    b1: hashBuffer(Buffer.from("beta-v1-1")),
    b2: hashBuffer(Buffer.from("beta-v1-2")),
  };
  replaceSource(box, {
    alpha: { version: "v1.1.0", files: { "a.txt": "alpha-v2" } },
    beta: { version: "v1.1.0", files: { "b1.txt": "beta-v2-1", "b2.txt": "beta-v2-2" } },
  });

  let signaled = false;
  const interrupted = await run(["install", "--all", "--apply", "--json"], {
    onOp: ({ skill }) => {
      if (skill === "beta" && !signaled) {
        signaled = true;
        setImmediate(() => process.emit("SIGINT"));
      }
    },
  });

  assert.equal(interrupted.exit, 130, interrupted.stderr);
  const payload = interrupted.json();
  assert.equal(payload.result.interrupted, true);
  assert.equal(payload.result.results.find((item) => item.name === "alpha").status, "applied");
  assert.equal(payload.result.results.find((item) => item.name === "beta").status, "interrupted");
  assert.equal(read(box.target, "alpha/a.txt"), "alpha-v2");
  assert.equal(hashBuffer(fs.readFileSync(path.join(box.target, "beta", "b1.txt"))), betaPreimage.b1);
  assert.equal(hashBuffer(fs.readFileSync(path.join(box.target, "beta", "b2.txt"))), betaPreimage.b2);
  assert.equal(record(box).skills.alpha.version, "v1.1.0");
  assert.equal(record(box).skills.beta.version, "v1.0.0");
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "staging", "beta")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "preimage", "beta")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "staging")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "journal")), false);
});

test("async process SIGINT between skills keeps applied skills and marks remaining skills interrupted", async (t) => {
  const { box, run } = await fixture(t, {
    alpha: { version: "v1.0.0", files: { "a.txt": "alpha-v1" } },
    beta: { version: "v1.0.0", files: { "b.txt": "beta-v1" } },
    gamma: { version: "v1.0.0", files: { "g.txt": "gamma-v1" } },
  });
  assert.equal((await run(["install", "--all", "--apply", "--json"])).exit, 0);
  replaceSource(box, {
    alpha: { version: "v1.1.0", files: { "a.txt": "alpha-v2" } },
    beta: { version: "v1.1.0", files: { "b.txt": "beta-v2" } },
    gamma: { version: "v1.1.0", files: { "g.txt": "gamma-v2" } },
  });
  const planned = (await run(["install", "--all", "--json"])).json().plan;
  const alphaLastOp = planned.skills.find((item) => item.name === "alpha").ops.length - 1;
  const seenSkills = [];

  const interrupted = await run(["install", "--all", "--apply", "--json"], {
    onOp: ({ skill, index }) => {
      seenSkills.push(skill);
      if (skill !== "alpha" || index !== alphaLastOp) return;
      setImmediate(() => setImmediate(() => process.emit("SIGINT")));
    },
  });

  assert.equal(interrupted.exit, 130, interrupted.stderr);
  const payload = interrupted.json();
  assert.equal(payload.result.interrupted, true);
  const alphaResult = payload.result.results.find((item) => item.name === "alpha");
  const betaResult = payload.result.results.find((item) => item.name === "beta");
  const gammaResult = payload.result.results.find((item) => item.name === "gamma");
  assert.equal(alphaResult.status, "applied");
  assert.deepEqual(betaResult, { name: "beta", status: "interrupted", error: "Interrupted before apply." });
  assert.deepEqual(gammaResult, { name: "gamma", status: "interrupted" });
  assert.deepEqual([...new Set(seenSkills)], ["alpha"]);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha-v2");
  assert.equal(read(box.target, "beta/b.txt"), "beta-v1");
  assert.equal(read(box.target, "gamma/g.txt"), "gamma-v1");
  assert.equal(record(box).skills.alpha.version, "v1.1.0");
  assert.equal(record(box).skills.beta.version, "v1.0.0");
  assert.equal(record(box).skills.gamma.version, "v1.0.0");
  assert.equal(fs.existsSync(path.join(box.stateDir, "lock")), false);
  for (const skill of ["alpha", "beta", "gamma"]) {
    assert.equal(fs.existsSync(path.join(box.stateDir, "staging", skill)), false);
    assert.equal(fs.existsSync(path.join(box.stateDir, "preimage", skill)), false);
  }
  assert.equal(fs.existsSync(path.join(box.stateDir, "staging")), false);
  assert.equal(fs.existsSync(path.join(box.stateDir, "journal")), false);
});
