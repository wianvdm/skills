import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PROCESS_TIMEOUT_MS = 15_000;
const VERSION_CHECK = fileURLToPath(new URL("./version-check.mjs", import.meta.url));

function environment(root) {
  return {
    ...process.env,
    HOME: root,
    USERPROFILE: root,
    CLAUDE_CONFIG_DIR: path.join(root, "claude-config"),
    ORCHESTRATE_STATE_DIR: path.join(root, "state"),
    GIT_TERMINAL_PROMPT: "0",
  };
}

function git({ root, env }, args) {
  return childProcess.execFileSync("git", args, {
    cwd: root,
    env,
    encoding: "utf8",
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: PROCESS_TIMEOUT_MS,
    windowsHide: true,
  }).trim();
}

function write(root, relativePath, contents) {
  const destination = path.join(root, ...relativePath.split("/"));
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, contents);
}

function writeSkill(root, name, version) {
  write(root, `skills/${name}/SKILL.md`, `---\nname: ${name}\nmetadata:\n  version: "${version}"\n---\n\n# ${name}\n`);
}

function commit(box, message) {
  git(box, ["add", "."]);
  git(box, ["commit", "-m", message]);
}

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-version-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = environment(root);
  const box = { root, env };
  git(box, ["init", "-b", "main"]);
  git(box, ["config", "user.name", "Installer Test"]);
  git(box, ["config", "user.email", "installer@example.test"]);
  writeSkill(root, "alpha", "v1.0.0");
  writeSkill(root, "beta", "v2.0.0");
  commit(box, "base");
  git(box, ["branch", "base"]);
  return box;
}

function runCheck(box, base = "base") {
  return childProcess.spawnSync(process.execPath, [VERSION_CHECK, "--base", base], {
    cwd: box.root,
    env: box.env,
    encoding: "utf8",
    killSignal: "SIGKILL",
    timeout: PROCESS_TIMEOUT_MS,
    windowsHide: true,
  });
}

test("a changed skill without a version bump fails", (t) => {
  const box = fixture(t);
  write(box.root, "skills/alpha/references/details.md", "changed without a bump\n");
  commit(box, "change alpha");
  const result = runCheck(box);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /alpha: v1\.0\.0 must be greater than v1\.0\.0/);
});

test("changed paths are NUL-delimited so newlines cannot hide a skill", { skip: process.platform === "win32" }, (t) => {
  const box = fixture(t);
  write(box.root, "skills/alpha/references/line\nbreak.md", "changed without a bump\n");
  commit(box, "change a newline path");
  const result = runCheck(box);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /alpha: v1\.0\.0 must be greater than v1\.0\.0/);
});

test("a bad base is reported as a usage error instead of escaping", (t) => {
  const box = fixture(t);
  const result = runCheck(box, "not-a-ref");
  assert.equal(result.status, 2);
  assert.match(result.stderr, /^version-check: /);
  assert.doesNotMatch(result.stderr, /node:child_process/);
});

test("a changed skill with a greater version passes", (t) => {
  const box = fixture(t);
  writeSkill(box.root, "alpha", "v1.1.0");
  commit(box, "bump alpha");
  const result = runCheck(box);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /version-check: ok/);
});

test("a new skill passes without a base version", (t) => {
  const box = fixture(t);
  writeSkill(box.root, "gamma", "v0.1.0");
  commit(box, "add gamma");
  const result = runCheck(box);
  assert.equal(result.status, 0, result.stderr);
});

test("untouched skills are ignored", (t) => {
  const box = fixture(t);
  write(box.root, "README.md", "unrelated change\n");
  commit(box, "change documentation");
  const result = runCheck(box);
  assert.equal(result.status, 0, result.stderr);
});

test("a version downgrade fails", (t) => {
  const box = fixture(t);
  writeSkill(box.root, "alpha", "v0.9.0");
  commit(box, "downgrade alpha");
  const result = runCheck(box);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /alpha: v0\.9\.0 must be greater than v1\.0\.0/);
});

test("a deleted skill passes", (t) => {
  const box = fixture(t);
  rmSync(path.join(box.root, "skills", "alpha"), { recursive: true });
  commit(box, "delete alpha");
  const result = runCheck(box);
  assert.equal(result.status, 0, result.stderr);
});
