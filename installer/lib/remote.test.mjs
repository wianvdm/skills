import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { materialiseSkills, remoteVersions, RemoteError } from "./remote.mjs";

const PROCESS_TIMEOUT_MS = 15_000;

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

function git({ cwd, env, args }) {
  return childProcess.execFileSync("git", args, {
    cwd,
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
  write(root, `skills/${name}/references/details.md`, `${name} details at ${version}\n`);
  write(root, `installer/skills/${name}.json`, `${JSON.stringify({ schema: 2, protected: [] }, null, 2)}\n`);
}

function commitAll({ work, env }, message) {
  git({ cwd: work, env, args: ["add", "."] });
  git({ cwd: work, env, args: ["commit", "-m", message] });
  return git({ cwd: work, env, args: ["rev-parse", "HEAD"] });
}

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = environment(root);
  const bare = path.join(root, "remote.git");
  const work = path.join(root, "work");
  const target = path.join(root, "target");
  mkdirSync(work, { recursive: true });
  mkdirSync(target, { recursive: true });
  git({ cwd: root, env, args: ["init", "--bare", bare] });
  git({ cwd: bare, env, args: ["config", "uploadpack.allowFilter", "true"] });
  git({ cwd: bare, env, args: ["config", "uploadpack.allowAnySHA1InWant", "true"] });
  git({ cwd: work, env, args: ["init", "-b", "main"] });
  git({ cwd: work, env, args: ["config", "user.name", "Installer Test"] });
  git({ cwd: work, env, args: ["config", "user.email", "installer@example.test"] });
  write(work, "package.json", `${JSON.stringify({ version: "1.4.0" }, null, 2)}\n`);
  writeSkill(work, "alpha", "v1.2.3");
  writeSkill(work, "beta", "v2.0.0");
  const commit = commitAll({ work, env }, "fixture");
  const url = pathToFileURL(bare).href;
  git({ cwd: work, env, args: ["push", url, "main"] });
  return { commit, env, root, target, url, work };
}

function blobAt({ work, env }, revision) {
  return git({ cwd: work, env, args: ["rev-parse", revision] });
}

test("remoteVersions reads named skill manifests, versions and the installer version", (t) => {
  const box = fixture(t);
  const result = remoteVersions({ target: box.target, url: box.url, skills: ["alpha", "beta", "missing"], env: box.env });
  assert.equal(result.commit, box.commit);
  assert.equal(result.installerVersion, "1.4.0");
  assert.deepEqual(result.skills, [
    { name: "alpha", version: "v1.2.3", manifest: { schema: 2, protected: [] } },
    { name: "beta", version: "v2.0.0", manifest: { schema: 2, protected: [] } },
    { name: "missing", version: null, manifest: null },
  ]);
});

test("remoteVersions isolates malformed skill metadata and reports per-skill errors", (t) => {
  const box = fixture(t);
  write(box.work, "installer/skills/alpha.json", "{ not json\n");
  write(box.work, "skills/beta/SKILL.md", "not frontmatter\n");
  commitAll(box, "malformed metadata");
  git({ cwd: box.work, env: box.env, args: ["push", box.url, "main"] });
  const result = remoteVersions({ target: box.target, url: box.url, skills: ["alpha", "beta", "missing"], env: box.env });
  assert.equal(result.skills[0].name, "alpha");
  assert.equal(result.skills[0].version, null);
  assert.equal(result.skills[0].manifest, null);
  assert.match(result.skills[0].error, /JSON/);
  assert.equal(result.skills[1].name, "beta");
  assert.equal(result.skills[1].version, null);
  assert.equal(result.skills[1].manifest, null);
  assert.match(result.skills[1].error, /frontmatter/);
  assert.deepEqual(result.skills[2], { name: "missing", version: null, manifest: null });
});

test("remoteVersions rethrows a lazy blob fetch failure as an unreachable remote", (t) => {
  const box = fixture(t);
  const execFileSync = childProcess.execFileSync;
  t.mock.method(childProcess, "execFileSync", (command, args, options) => {
    if (args.at(-1) === "origin/main:skills/alpha/SKILL.md") {
      const error = new Error("lazy blob fetch failed");
      error.stderr = "fatal: lazy blob fetch failed";
      throw error;
    }
    return execFileSync(command, args, options);
  });
  assert.throws(
    () => remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.exit, 3);
      assert.match(error.reason, /lazy blob fetch failed/);
      return true;
    },
  );
});

test("materialiseSkills writes only changed skills and leaves unchanged non-metadata blobs unfetched", (t) => {
  const box = fixture(t);
  remoteVersions({ target: box.target, url: box.url, skills: ["alpha", "beta"], env: box.env });
  const unchangedBlob = blobAt(box, `${box.commit}:skills/beta/references/details.md`);
  const changedBlob = blobAt(box, `${box.commit}:skills/alpha/references/details.md`);
  const sourceRoot = materialiseSkills({
    target: box.target,
    url: box.url,
    commit: box.commit,
    names: ["alpha"],
    env: box.env,
  });
  assert.equal(sourceRoot, path.join(box.target, ".skills-installer", "cache", "source", box.commit));
  assert.equal(readFileSync(path.join(sourceRoot, "skills", "alpha", "references", "details.md"), "utf8"), "alpha details at v1.2.3\n");
  assert.equal(existsSync(path.join(sourceRoot, "installer", "skills", "alpha.json")), true);
  assert.equal(existsSync(path.join(sourceRoot, "skills", "beta")), false);
  const cache = path.join(box.target, ".skills-installer", "cache", "remote.git");
  const offline = { ...box.env, GIT_NO_LAZY_FETCH: "1" };
  const unchanged = childProcess.spawnSync("git", ["-C", cache, "cat-file", "-e", unchangedBlob], {
    env: offline,
    encoding: "utf8",
    killSignal: "SIGKILL",
    timeout: PROCESS_TIMEOUT_MS,
    windowsHide: true,
  });
  assert.notEqual(unchanged.status, 0, unchanged.stderr);
  const changedRevisions = [
    `${box.commit}:skills/alpha/SKILL.md`,
    `${box.commit}:skills/alpha/references/details.md`,
    `${box.commit}:installer/skills/alpha.json`,
  ];
  for (const revision of changedRevisions) {
    const oid = revision === `${box.commit}:skills/alpha/references/details.md` ? changedBlob : blobAt(box, revision);
    const changed = childProcess.spawnSync("git", ["-C", cache, "cat-file", "-e", oid], {
      env: offline,
      encoding: "utf8",
      killSignal: "SIGKILL",
      timeout: PROCESS_TIMEOUT_MS,
      windowsHide: true,
    });
    assert.equal(changed.status, 0, changed.stderr);
  }
});

test("materialiseSkills reports a recorded commit missing after refetch", (t) => {
  const box = fixture(t);
  const missing = "a".repeat(40);
  assert.throws(
    () => materialiseSkills({ target: box.target, url: box.url, commit: missing, names: ["alpha"], env: box.env }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.reason, `commit ${missing} is no longer on main; re-run check`);
      return true;
    },
  );
});

test("remoteVersions reuses the bare cache on a second call", (t) => {
  const box = fixture(t);
  const options = { target: box.target, url: box.url, skills: ["alpha"], env: box.env };
  const first = remoteVersions(options);
  const sentinel = path.join(box.target, ".skills-installer", "cache", "remote.git", "cache-sentinel");
  writeFileSync(sentinel, "retained");
  const second = remoteVersions(options);
  assert.equal(second.commit, first.commit);
  assert.equal(readFileSync(sentinel, "utf8"), "retained");
});

test("remoteVersions classifies an ETIMEDOUT process error as a git timeout", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-timeout-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  t.mock.method(childProcess, "execFileSync", () => {
    const error = new Error("process timed out");
    error.code = "ETIMEDOUT";
    error.killed = false;
    throw error;
  });
  const url = pathToFileURL(path.join(root, "remote.git")).href;
  assert.throws(
    () => remoteVersions({ target: path.join(root, "target"), url, skills: [], env: environment(root) }),
    (error) => error instanceof RemoteError && error.reason === "git timed out",
  );
});

test("remoteVersions reports an unreachable URL with the typed exit-3 error", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-offline-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = pathToFileURL(path.join(root, "missing.git")).href;
  assert.throws(
    () => remoteVersions({ target: path.join(root, "target"), url, skills: ["alpha"], env: environment(root) }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.exit, 3);
      assert.equal(error.message.startsWith(`Cannot reach ${url}: `), true);
      assert.equal(error.message.endsWith(". Use --source <path> for a local checkout."), true);
      return true;
    },
  );
});

test("remoteVersions reports missing git with the typed exit-3 error", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-no-git-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = pathToFileURL(path.join(root, "remote.git")).href;
  const env = { ...environment(root), PATH: "" };
  assert.throws(
    () => remoteVersions({ target: path.join(root, "target"), url, skills: [], env }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.exit, 3);
      assert.equal(error.message, `Cannot reach ${url}: git not found. Use --source <path> for a local checkout.`);
      return true;
    },
  );
});
