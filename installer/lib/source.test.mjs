import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { makeSandbox, makeSourceRepo } from "../test-support.mjs";
import { hashBuffer } from "./hash.mjs";
import { loadSource, parseFrontmatter } from "./source.mjs";

const SETUP = {
  schema: 2,
  protected: ["presets/**", "pools.md"],
  keep: ["assets/support-email.md"],
  requires: [],
  companions: [],
  replaces: [],
  externalState: [],
  busy: [],
  steps: [],
};

function sandbox(t) {
  const value = makeSandbox("source-test-");
  t.after(value.cleanup);
  return value;
}

function makeGitError({ code, message, status, stderr }) {
  return Object.assign(new Error(message), { code, status, stderr });
}

test("a missing git executable produces a non-git source", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, { demo: { files: {}, version: "v1.0.0" } });
  t.mock.method(childProcess, "execFileSync", () => {
    throw makeGitError({ code: "ENOENT", message: "spawn git ENOENT" });
  });
  const source = loadSource({ repoRoot: repo });
  assert.equal(source.isGit, false);
  assert.equal(source.commit, null);
  assert.equal(source.dirty, false);
});

test("a folder outside a git work tree produces a non-git source", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, { demo: { files: {}, version: "v1.0.0" } });
  const message = "Command failed: git rev-parse --is-inside-work-tree\nfatal: not a git repository";
  t.mock.method(childProcess, "execFileSync", () => {
    throw makeGitError({ message, status: 128, stderr: "fatal: not a git repository" });
  });
  const source = loadSource({ repoRoot: repo });
  assert.equal(source.isGit, false);
  assert.equal(source.commit, null);
  assert.equal(source.dirty, false);
});

test("an unexpected git failure throws with the git error", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, { demo: { files: {}, version: "v1.0.0" } });
  const message = "Command failed: git rev-parse HEAD\nfatal: bad object HEAD";
  t.mock.method(childProcess, "execFileSync", () => {
    throw makeGitError({ message, status: 128, stderr: "fatal: bad object HEAD" });
  });
  assert.throws(() => loadSource({ repoRoot: repo }), /bad object HEAD/);
});

test("parseFrontmatter handles BOM, CRLF, and quoted metadata", () => {
  assert.deepEqual(parseFrontmatter("\uFEFF---\r\nname: 'demo'\r\ndescription: Fixture.\r\nmetadata:\r\n  version: \"v1.2.3\"\r\n---\r\n"), { name: "demo", version: "v1.2.3" });
  assert.throws(() => parseFrontmatter("# no frontmatter"), /frontmatter/);
  assert.throws(() => parseFrontmatter("---\nname: demo\n---\n"), /version/);
});

test("one invalid skill is reported without blocking valid skills", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, {
    good: { files: { "a.txt": "alpha" }, version: "v1.0.0" },
    broken: { files: { "b.txt": "broken" }, version: "v1.0.0" },
  });
  rmSync(path.join(repo, "skills", "broken", "SKILL.md"));
  const source = loadSource({ repoRoot: repo, caseInsensitive: false });
  assert.equal(source.isGit, false);
  assert.equal(source.commit, null);
  assert.deepEqual(source.errors, []);
  assert.deepEqual(source.skills.map((skill) => skill.name), ["broken", "good"]);
  assert.match(source.skills[0].errors.join("\n"), /missing SKILL.md/);
  const good = source.skills[1];
  assert.deepEqual(good.errors, []);
  assert.equal(good.version, "v1.0.0");
  assert.equal(good.files["a.txt"], hashBuffer(Buffer.from("alpha")));
  assert.equal(good.sizes["a.txt"], 5);
  assert.ok(good.upstream);
  assert.equal(good.setup.schema, 2);
});

test("a partial valid setup receives defaults without making the skill invalid", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, { demo: { files: {}, version: "v1.0.0", setup: { schema: 2 } } });
  const [skill] = loadSource({ repoRoot: repo }).skills;
  assert.deepEqual(skill.errors, []);
  assert.deepEqual(skill.setup.protected, ["presets/**"]);
  assert.deepEqual(skill.setup.keep, []);
});

test("protected and kept source paths are excluded and make only that skill invalid", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, {
    bad: {
      files: {
        "Presets/Default.md": "preset",
        "POOLS.MD": "pools",
        "Assets/Support-Email.md": "keep",
        "ordinary.txt": "ok",
      },
      version: "v1.0.0",
      setup: SETUP,
    },
    good: { files: {}, version: "v1.0.0" },
  });
  const source = loadSource({ repoRoot: repo, caseInsensitive: false });
  const bad = source.skills.find((skill) => skill.name === "bad");
  assert.equal(bad.errors.filter((error) => error.includes("source ships protected path")).length, 3);
  assert.equal(bad.files["Presets/Default.md"], undefined);
  assert.equal(bad.files["POOLS.MD"], undefined);
  assert.equal(bad.files["Assets/Support-Email.md"], undefined);
  assert.ok(bad.files["ordinary.txt"]);
  assert.deepEqual(source.skills.find((skill) => skill.name === "good").errors, []);
});

test("frontmatter name, version, setup, and symlink errors stay per skill", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, {
    invalid: {
      files: { "SKILL.md": "---\nname: other\nmetadata:\n  version: nope\n---\n" },
      version: "v1.0.0",
      manifest: { schema: 999, unknown: true },
    },
    valid: { files: {}, version: "v1.0.0" },
  });
  mkdirSync(path.join(repo, "skills", "linked-target"));
  symlinkSync(path.join(repo, "skills", "valid"), path.join(repo, "skills", "linked"), process.platform === "win32" ? "junction" : "dir");

  const source = loadSource({ repoRoot: repo, caseInsensitive: false });
  const invalid = source.skills.find((skill) => skill.name === "invalid");
  assert.match(invalid.errors.join("\n"), /differs from folder/);
  assert.match(invalid.errors.join("\n"), /invalid version/);
  assert.match(invalid.errors.join("\n"), /invalid installer\/skills\/invalid.json/);
  assert.match(source.skills.find((skill) => skill.name === "linked").errors.join("\n"), /symlink/);
  assert.deepEqual(source.skills.find((skill) => skill.name === "valid").errors, []);
});

test("a missing skills directory is a repo-wide error", (t) => {
  const { root } = sandbox(t);
  const repo = path.join(root, "empty-repo");
  mkdirSync(repo);
  const source = loadSource({ repoRoot: repo });
  assert.equal(source.skills.length, 0);
  assert.equal(source.errors.length, 1);
  assert.match(source.errors[0], /skills directory/);
});

test("a missing manifest is a per-skill validation error", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, { demo: { files: {}, version: "v1.0.0" } });
  rmSync(path.join(repo, "installer", "skills", "demo.json"));
  const [skill] = loadSource({ repoRoot: repo }).skills;
  assert.match(skill.errors.join("\n"), /missing manifest/);
});

test("setup files in skill folders are invalid and binary content is preserved", (t) => {
  const { repo } = sandbox(t);
  makeSourceRepo(repo, {
    demo: { files: { "setup.mjs": "export const x = 1;\n", "bin.dat": Buffer.from([0, 1, 2]) }, version: "v2.0.0" },
  });
  const [skill] = loadSource({ repoRoot: repo }).skills;
  assert.match(skill.errors.join("\n"), /setup files must live outside/);
  assert.equal(skill.version, "v2.0.0");
  assert.equal(skill.sizes["bin.dat"], 3);
});
