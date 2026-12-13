import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import { materialiseSkills, remoteVersions, RemoteError, spawnGit } from "./remote.mjs";

const PROCESS_TIMEOUT_MS = 15_000;
const SKILL_NAMES = ["alpha", "beta", "gamma", "delta", "epsilon"];
const SKILL_COUNTS = [0, 1, 5];
const LOCK_AGE_MS = 60_000;
const SOCKET_CLOSE_TIMEOUT_MS = 5_000;
const GIT_CALLS_BEFORE = {
  remoteVersions: { 0: 7, 1: 9, 5: 17 },
  materialiseSkills: { 0: 4, 1: 8, 5: 24 },
};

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
  for (const name of SKILL_NAMES.slice(2)) writeSkill(work, name, "v3.0.0");
  const commit = commitAll({ work, env }, "fixture");
  const url = pathToFileURL(bare).href;
  git({ cwd: work, env, args: ["push", url, "main"] });
  return { commit, env, root, target, url, work };
}

function isBlobFetch(args) {
  return args.includes("--stdin") && args.includes("fetch");
}

function blobAt({ work, env }, revision) {
  return git({ cwd: work, env, args: ["rev-parse", revision] });
}

test("remoteVersions reads named skill manifests, versions and the installer version", async (t) => {
  const box = fixture(t);
  const result = await remoteVersions({ target: box.target, url: box.url, skills: ["alpha", "beta", "missing"], env: box.env });
  assert.equal(result.commit, box.commit);
  assert.equal(result.installerVersion, "1.4.0");
  assert.deepEqual(result.skills, [
    { name: "alpha", version: "v1.2.3", manifest: { schema: 2, protected: [] } },
    { name: "beta", version: "v2.0.0", manifest: { schema: 2, protected: [] } },
    { name: "missing", version: null, manifest: null },
  ]);
});

test("remoteVersions isolates malformed skill metadata and reports per-skill errors", async (t) => {
  const box = fixture(t);
  write(box.work, "installer/skills/alpha.json", "{ not json\n");
  write(box.work, "skills/beta/SKILL.md", "not frontmatter\n");
  commitAll(box, "malformed metadata");
  git({ cwd: box.work, env: box.env, args: ["push", box.url, "main"] });
  const result = await remoteVersions({ target: box.target, url: box.url, skills: ["alpha", "beta", "missing"], env: box.env });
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

test("remoteVersions rethrows a blob fetch failure as an unreachable remote", async (t) => {
  const box = fixture(t);
  const git = (request) => {
    if (isBlobFetch(request.args)) {
      return Promise.reject(Object.assign(new Error("blob fetch failed"), { stderr: "fatal: blob fetch failed" }));
    }
    return spawnGit(request);
  };
  await assert.rejects(
    remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env, git }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.exit, 3);
      assert.match(error.reason, /blob fetch failed/);
      return true;
    },
  );
});

test("materialiseSkills writes only changed skills and leaves unchanged non-metadata blobs unfetched", async (t) => {
  const box = fixture(t);
  await remoteVersions({ target: box.target, url: box.url, skills: ["alpha", "beta"], env: box.env });
  const unchangedBlob = blobAt(box, `${box.commit}:skills/beta/references/details.md`);
  const changedBlob = blobAt(box, `${box.commit}:skills/alpha/references/details.md`);
  const sourceRoot = await materialiseSkills({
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

test("materialiseSkills reports a recorded commit missing after refetch", async (t) => {
  const box = fixture(t);
  const missing = "a".repeat(40);
  await assert.rejects(
    materialiseSkills({ target: box.target, url: box.url, commit: missing, names: ["alpha"], env: box.env }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.reason, `commit ${missing} is no longer on main; re-run check`);
      return true;
    },
  );
});

test("remoteVersions reuses the bare cache on a second call", async (t) => {
  const box = fixture(t);
  const options = { target: box.target, url: box.url, skills: ["alpha"], env: box.env };
  const first = await remoteVersions(options);
  const sentinel = path.join(box.target, ".skills-installer", "cache", "remote.git", "cache-sentinel");
  writeFileSync(sentinel, "retained");
  const second = await remoteVersions(options);
  assert.equal(second.commit, first.commit);
  assert.equal(readFileSync(sentinel, "utf8"), "retained");
});

test("remoteVersions classifies an ETIMEDOUT process error as a git timeout", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-timeout-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = () => Promise.reject(Object.assign(new Error("process timed out"), { code: "ETIMEDOUT" }));
  const url = pathToFileURL(path.join(root, "remote.git")).href;
  await assert.rejects(
    remoteVersions({ target: path.join(root, "target"), url, skills: [], env: environment(root), git }),
    (error) => error instanceof RemoteError && error.reason === "git timed out",
  );
});

test("remoteVersions reports an unreachable URL with the typed exit-3 error", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-offline-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = pathToFileURL(path.join(root, "missing.git")).href;
  await assert.rejects(
    remoteVersions({ target: path.join(root, "target"), url, skills: ["alpha"], env: environment(root) }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.exit, 3);
      assert.equal(error.message.startsWith(`Cannot reach ${url}: `), true);
      assert.equal(error.message.endsWith(". Use --source <path> for a local checkout."), true);
      return true;
    },
  );
});

test("remoteVersions reports missing git with the typed exit-3 error", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-no-git-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const url = pathToFileURL(path.join(root, "remote.git")).href;
  const env = { ...environment(root), PATH: "" };
  await assert.rejects(
    remoteVersions({ target: path.join(root, "target"), url, skills: [], env }),
    (error) => {
      assert.ok(error instanceof RemoteError);
      assert.equal(error.exit, 3);
      assert.equal(error.message, `Cannot reach ${url}: git not found. Use --source <path> for a local checkout.`);
      return true;
    },
  );
});

function countingGit() {
  const calls = [];
  const git = (request) => {
    calls.push(request.args);
    return spawnGit(request);
  };
  return { git, calls };
}

test("remoteVersions and materialiseSkills use a git call count independent of the skill count", async (t) => {
  const counts = { remoteVersions: {}, materialiseSkills: {} };
  for (const count of SKILL_COUNTS) {
    const box = fixture(t);
    const names = SKILL_NAMES.slice(0, count);
    const remote = countingGit();
    const versions = await remoteVersions({ target: box.target, url: box.url, skills: names, env: box.env, git: remote.git });
    assert.deepEqual(versions.skills.map((skill) => skill.name), names);
    const source = countingGit();
    await materialiseSkills({ target: box.target, url: box.url, commit: box.commit, names, env: box.env, git: source.git });
    counts.remoteVersions[count] = remote.calls.length;
    counts.materialiseSkills[count] = source.calls.length;
  }
  assert.equal(counts.remoteVersions[5], counts.remoteVersions[1]);
  assert.equal(counts.remoteVersions[1], counts.remoteVersions[0]);
  assert.ok(counts.materialiseSkills[5] - counts.materialiseSkills[1] <= 1, JSON.stringify(counts));
  for (const count of SKILL_COUNTS.slice(1)) {
    assert.ok(counts.remoteVersions[count] <= GIT_CALLS_BEFORE.remoteVersions[count], JSON.stringify(counts));
    assert.ok(counts.materialiseSkills[count] <= GIT_CALLS_BEFORE.materialiseSkills[count], JSON.stringify(counts));
  }
  assert.ok(counts.remoteVersions[5] < GIT_CALLS_BEFORE.remoteVersions[5], JSON.stringify(counts));
  assert.ok(counts.materialiseSkills[5] < GIT_CALLS_BEFORE.materialiseSkills[5], JSON.stringify(counts));
});

test("materialiseSkills writes every file of every requested skill", async (t) => {
  const box = fixture(t);
  const sourceRoot = await materialiseSkills({
    target: box.target,
    url: box.url,
    commit: box.commit,
    names: SKILL_NAMES,
    env: box.env,
  });
  for (const name of SKILL_NAMES) {
    assert.equal(existsSync(path.join(sourceRoot, "skills", name, "SKILL.md")), true);
    assert.equal(existsSync(path.join(sourceRoot, "skills", name, "references", "details.md")), true);
    assert.equal(existsSync(path.join(sourceRoot, "installer", "skills", `${name}.json`)), true);
  }
});

function cacheEntries(target) {
  const cacheRoot = path.join(target, ".skills-installer", "cache");
  if (!existsSync(cacheRoot)) return [];
  return readdirSync(cacheRoot, { recursive: true }).filter((entry) => !entry.startsWith("remote.git"));
}

test("the batched blob fetch uses porcelain fetch so every transport works", async (t) => {
  const box = fixture(t);
  const { git, calls } = countingGit();
  await remoteVersions({ target: box.target, url: box.url, skills: ["alpha", "beta"], env: box.env, git });
  const blobFetches = calls.filter(isBlobFetch);
  assert.equal(blobFetches.length, 1);
  assert.equal(calls.some((args) => args.includes("fetch-pack")), false);
  assert.deepEqual(blobFetches[0], [
    "-c", "fetch.negotiationAlgorithm=noop",
    "fetch", box.url, "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin",
  ]);
});

test("an abort keeps a git lock that predates the aborted process", async (t) => {
  const box = fixture(t);
  const cache = path.join(box.target, ".skills-installer", "cache", "remote.git");
  await remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env });
  const heldLock = path.join(cache, "shallow.lock");
  writeFileSync(heldLock, "");
  const past = new Date(Date.now() - LOCK_AGE_MS);
  utimesSync(heldLock, past, past);
  const controller = new AbortController();
  const git = (request) => {
    if (request.args[0] === "fetch") controller.abort();
    return spawnGit(request);
  };
  await assert.rejects(
    remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env, signal: controller.signal, git }),
    (error) => error.name === "AbortError",
  );
  assert.equal(existsSync(heldLock), true);
});

test("an abort during the blob fetch of materialiseSkills leaves no source or staging directory", async (t) => {
  const box = fixture(t);
  await remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env });
  const controller = new AbortController();
  const git = (request) => {
    if (isBlobFetch(request.args)) controller.abort();
    return spawnGit(request);
  };
  await assert.rejects(
    materialiseSkills({
      target: box.target, url: box.url, commit: box.commit, names: ["alpha"], env: box.env, signal: controller.signal, git,
    }),
    (error) => error.name === "AbortError" && !(error instanceof RemoteError),
  );
  assert.deepEqual(cacheEntries(box.target), []);
});

test("an abort during fetch removes stale git locks and rejects with AbortError", async (t) => {
  const box = fixture(t);
  const cache = path.join(box.target, ".skills-installer", "cache", "remote.git");
  const controller = new AbortController();
  const git = (request) => {
    if (request.args[0] !== "fetch") return spawnGit(request);
    writeFileSync(path.join(cache, "shallow.lock"), "");
    controller.abort();
    return spawnGit(request);
  };
  await assert.rejects(
    remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env, signal: controller.signal, git }),
    (error) => error.name === "AbortError",
  );
  assert.equal(existsSync(path.join(cache, "shallow.lock")), false);
  assert.deepEqual(cacheEntries(box.target), []);
  const retried = await remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env });
  assert.equal(retried.commit, box.commit);
});

test("an abort kills a git process blocked on a stalled remote", async (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "installer-remote-stall-"));
  const connected = Promise.withResolvers();
  const socketClosed = Promise.withResolvers();
  const sockets = new Set();
  const server = http.createServer(() => connected.resolve());
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => {
      sockets.delete(socket);
      socketClosed.resolve();
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
    rmSync(root, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}/remote.git`;
  const controller = new AbortController();
  const pending = remoteVersions({
    target: path.join(root, "target"), url, skills: ["alpha"], env: environment(root), signal: controller.signal,
  });
  await connected.promise;
  controller.abort();
  await assert.rejects(pending, (error) => error.name === "AbortError");
  let closeTimer;
  const closedByClient = await Promise.race([
    socketClosed.promise.then(() => true),
    new Promise((resolve) => {
      closeTimer = setTimeout(resolve, SOCKET_CLOSE_TIMEOUT_MS, false);
    }),
  ]);
  clearTimeout(closeTimer);
  assert.equal(closedByClient, true);
  assert.deepEqual(cacheEntries(path.join(root, "target")), []);
});

test("an already aborted signal rejects before any git process starts", async (t) => {
  const box = fixture(t);
  const controller = new AbortController();
  controller.abort();
  const { git, calls } = countingGit();
  await assert.rejects(
    remoteVersions({ target: box.target, url: box.url, skills: ["alpha"], env: box.env, signal: controller.signal, git }),
    (error) => error.name === "AbortError",
  );
  assert.equal(calls.length, 0);
});
