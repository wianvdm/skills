import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import path from "node:path";

import { makeDirectory, removeFile, removeTree, renameOver, writeFileAtomic } from "./fsops.mjs";
import { parseFrontmatter } from "./source.mjs";

const FETCH_TIMEOUT_MS = 60_000;
const GIT_TIMEOUT_MS = 15_000;
const COMMIT_PATTERN = /^[a-f0-9]{40,64}$/;
const MISSING_COMMIT = /Not a valid object name/;
const REMOTE_MAIN = "origin/main";
const PACKAGE_PATH = "package.json";
const TREE_ENTRY = /^\d+ (\w+) ([a-f0-9]+)\t(.*)$/s;
const STALE_LOCKS = ["shallow.lock", "config.lock", "packed-refs.lock", "HEAD.lock", "refs/remotes/origin/main.lock"];
const LINE_FEED = 0x0a;
const LOCK_CLOCK_TOLERANCE_MS = 2_000;

export class RemoteError extends Error {
  constructor({ url, reason }) {
    super(`Cannot reach ${url}: ${reason}. Use --source <path> for a local checkout.`);
    this.name = "RemoteError";
    this.code = "REMOTE_UNREACHABLE";
    this.exit = 3;
    this.url = url;
    this.reason = reason;
  }
}

export function abortError() {
  const error = new Error("Remote operation aborted.");
  error.name = "AbortError";
  return error;
}

function assertNotAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function errorReason(error) {
  if (error.code === "ENOENT") return "git not found";
  if (error.code === "ETIMEDOUT") return "git timed out";
  const detail = error.stderr?.toString().trim() || error.message || "git failed";
  return detail.replace(/[.\s]+$/u, "");
}

function killProcessTree(child) {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

function collect(stream) {
  const chunks = [];
  stream.on("data", (chunk) => chunks.push(chunk));
  return () => Buffer.concat(chunks);
}

function ignoreBrokenPipe() {}

function decode(bytes, encoding) {
  return encoding === "buffer" ? bytes : bytes.toString("utf8");
}

export function spawnGit({ args, cwd, input, encoding = "utf8", timeout = GIT_TIMEOUT_MS, signal, env = process.env }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError());
      return;
    }
    const child = spawn("git", args, {
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
      detached: process.platform !== "win32",
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdout = collect(child.stdout);
    const stderr = collect(child.stderr);
    let settled = false;
    const settle = (finish, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      finish(value);
    };
    const stop = (error) => {
      if (settled) return;
      killProcessTree(child);
      settle(reject, error);
    };
    const onAbort = () => stop(abortError());
    const timer = setTimeout(() => stop(Object.assign(new Error("git timed out"), { code: "ETIMEDOUT" })), timeout);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.once("error", (error) => settle(reject, error));
    child.once("close", (exitCode) => {
      if (exitCode === 0) {
        settle(resolve, decode(stdout(), encoding));
        return;
      }
      settle(reject, Object.assign(new Error(`git exited with code ${exitCode}`), { exitCode, stderr: stderr() }));
    });
    child.stdin.on("error", ignoreBrokenPipe);
    child.stdin.end(input);
  });
}

function isLockFrom(lockPath, startedAt) {
  try {
    return statSync(lockPath).mtimeMs >= startedAt - LOCK_CLOCK_TOLERANCE_MS;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function clearStaleLocks({ cache, startedAt }) {
  if (cache === undefined) return;
  for (const lock of STALE_LOCKS) {
    const lockPath = path.join(cache, ...lock.split("/"));
    if (isLockFrom(lockPath, startedAt)) removeFile(lockPath);
  }
}

async function runGit({ git, cache, args, input, encoding, timeout, url, env, signal }) {
  assertNotAborted(signal);
  const startedAt = Date.now();
  try {
    return await git({ args, cwd: cache, input, encoding, timeout, signal, env });
  } catch (error) {
    const aborted = signal?.aborted || error.name === "AbortError";
    if (aborted || error.code === "ETIMEDOUT") clearStaleLocks({ cache, startedAt });
    if (aborted) throw abortError();
    if (error instanceof RemoteError) throw error;
    throw new RemoteError({ url, reason: errorReason(error) });
  }
}

function cachePath(target) {
  return path.join(path.resolve(target), ".skills-installer", "cache", "remote.git");
}

function remoteSettings(url) {
  return [
    ["remote.origin.url", url],
    ["remote.origin.promisor", "true"],
    ["remote.origin.partialclonefilter", "blob:none"],
  ];
}

async function configuredSettings(context) {
  const listing = await runGit({ ...context, args: ["config", "--local", "--list"] });
  return new Set(listing.split(/\r?\n/));
}

async function configureRemote(context, present) {
  for (const [key, value] of remoteSettings(context.url)) {
    if (present.has(`${key}=${value}`)) continue;
    await runGit({ ...context, args: ["config", key, value] });
  }
}

async function initCache(context) {
  const { cache } = context;
  const stagingCache = `${cache}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await runGit({ ...context, cache: undefined, args: ["init", "--bare", stagingCache] });
    removeTree(cache);
    renameOver(stagingCache, cache);
  } catch (error) {
    removeTree(stagingCache);
    throw error;
  }
}

async function ensureCache({ target, url, env, signal, git }) {
  const cache = cachePath(target);
  makeDirectory(path.dirname(cache), { recursive: true });
  const context = { cache, url, env, signal, git };
  const initialised = existsSync(path.join(cache, "HEAD"));
  if (!initialised) await initCache(context);
  await configureRemote(context, initialised ? await configuredSettings(context) : new Set());
  return context;
}

function fetchMain(context) {
  return runGit({
    ...context,
    timeout: FETCH_TIMEOUT_MS,
    args: ["fetch", "--depth", "1", "--filter=blob:none", "--no-tags", context.url, "+refs/heads/main:refs/remotes/origin/main"],
  });
}

function lines(values) {
  return `${values.join("\n")}\n`;
}

async function listBlobs({ revision, pathspecs, ...context }) {
  const output = await runGit({
    ...context,
    args: ["--literal-pathspecs", "ls-tree", "-r", "-z", revision, "--", ...pathspecs],
  });
  return output
    .split("\0")
    .map((entry) => TREE_ENTRY.exec(entry))
    .filter((match) => match?.[1] === "blob")
    .map(([, , oid, filePath]) => ({ oid, path: filePath }));
}

async function fetchMissingBlobs({ oids, ...context }) {
  if (oids.length === 0) return;
  const report = await runGit({
    ...context,
    env: { ...context.env, GIT_NO_LAZY_FETCH: "1" },
    args: ["cat-file", "--batch-check"],
    input: lines(oids),
  });
  const missing = report.split("\n").filter((line) => line.endsWith(" missing")).map((line) => line.split(" ")[0]);
  if (missing.length === 0) return;
  await runGit({
    ...context,
    env: { ...context.env, GIT_NO_LAZY_FETCH: "1" },
    timeout: FETCH_TIMEOUT_MS,
    args: [
      "-c", "fetch.negotiationAlgorithm=noop",
      "fetch", context.url, "--no-tags", "--no-write-fetch-head", "--recurse-submodules=no", "--filter=blob:none", "--stdin",
    ],
    input: lines(missing),
  });
}

function parseBatch(output) {
  const entries = [];
  let offset = 0;
  while (offset < output.length) {
    const headerEnd = output.indexOf(LINE_FEED, offset);
    const [id, type, size] = output.toString("utf8", offset, headerEnd).split(" ");
    offset = headerEnd + 1;
    if (type === "missing") {
      entries.push({ id, bytes: null });
      continue;
    }
    entries.push({ id, bytes: output.subarray(offset, offset + Number(size)) });
    offset += Number(size) + 1;
  }
  return entries;
}

async function readBlobs({ revision, oids, ...context }) {
  await fetchMissingBlobs({ ...context, oids });
  const output = await runGit({
    ...context,
    encoding: "buffer",
    args: ["cat-file", "--batch"],
    input: lines([revision, ...oids]),
  });
  const [head, ...blobs] = parseBatch(output);
  return { commit: head.id, blobs: new Map(blobs.map(({ id, bytes }) => [id, bytes])) };
}

function skillFilePath(name) {
  return `skills/${name}/SKILL.md`;
}

function manifestFilePath(name) {
  return `installer/skills/${name}.json`;
}

function textReader({ files, blobs }) {
  return (filePath) => {
    const bytes = blobs.get(files.get(filePath));
    return bytes ? bytes.toString("utf8") : null;
  };
}

function readSkill(name, textAt) {
  try {
    const skillText = textAt(skillFilePath(name));
    const version = skillText === null ? null : parseFrontmatter(skillText).version;
    const manifestText = textAt(manifestFilePath(name));
    return { name, version, manifest: manifestText === null ? null : JSON.parse(manifestText) };
  } catch (error) {
    return { name, version: null, manifest: null, error: error.message };
  }
}

export async function remoteVersions({ target, url, skills, env = process.env, signal, git = spawnGit }) {
  const context = await ensureCache({ target, url, env, signal, git });
  await fetchMain(context);
  const pathspecs = [PACKAGE_PATH, ...skills.flatMap((name) => [skillFilePath(name), manifestFilePath(name)])];
  const entries = await listBlobs({ ...context, revision: REMOTE_MAIN, pathspecs });
  const files = new Map(entries.map(({ path: filePath, oid }) => [filePath, oid]));
  const { commit, blobs } = await readBlobs({ ...context, revision: REMOTE_MAIN, oids: [...new Set(files.values())] });
  const textAt = textReader({ files, blobs });
  const packageText = textAt(PACKAGE_PATH);
  return {
    commit,
    installerVersion: packageText === null ? null : JSON.parse(packageText).version ?? null,
    skills: skills.map((name) => readSkill(name, textAt)),
  };
}

async function hasCommit({ commit, ...context }) {
  try {
    await runGit({ ...context, args: ["cat-file", "-e", `${commit}^{commit}`] });
    return true;
  } catch (error) {
    if (error instanceof RemoteError && MISSING_COMMIT.test(error.reason)) return false;
    throw error;
  }
}

async function ensureCommit({ commit, ...options }) {
  const context = await ensureCache(options);
  if (await hasCommit({ ...context, commit })) return context;
  await fetchMain(context);
  if (!await hasCommit({ ...context, commit })) {
    throw new RemoteError({ url: context.url, reason: `commit ${commit} is no longer on main; re-run check` });
  }
  return context;
}

function materialPath(sourceRoot, relativePath) {
  const destination = path.resolve(sourceRoot, ...relativePath.split("/"));
  const remainder = path.relative(sourceRoot, destination);
  if (remainder === ".." || remainder.startsWith(`..${path.sep}`) || path.isAbsolute(remainder)) {
    throw new Error(`Remote path escapes source cache: ${relativePath}`);
  }
  return destination;
}

function installSourceTree({ target, commit, files, blobs }) {
  const sourceCache = path.join(path.resolve(target), ".skills-installer", "cache", "source");
  const sourceRoot = path.join(sourceCache, commit);
  const stagingRoot = path.join(sourceCache, `.${commit}.${process.pid}.${randomUUID()}.tmp`);
  try {
    makeDirectory(stagingRoot, { recursive: true });
    for (const { oid, path: relativePath } of files) {
      const bytes = blobs.get(oid);
      if (!bytes) throw new Error(`Remote path disappeared: ${relativePath}`);
      writeFileAtomic(materialPath(stagingRoot, relativePath), bytes);
    }
    removeTree(sourceRoot);
    renameOver(stagingRoot, sourceRoot);
  } catch (error) {
    removeTree(stagingRoot);
    throw error;
  }
  return sourceRoot;
}

export async function materialiseSkills({ target, url, commit, names, env = process.env, signal, git = spawnGit }) {
  if (!COMMIT_PATTERN.test(commit)) throw new TypeError("materialiseSkills requires a full commit id");
  const context = await ensureCommit({ target, url, commit, env, signal, git });
  const pathspecs = [...new Set(names)].flatMap((name) => [`skills/${name}`, manifestFilePath(name)]);
  const files = pathspecs.length === 0 ? [] : await listBlobs({ ...context, revision: commit, pathspecs });
  const { blobs } = await readBlobs({ ...context, revision: commit, oids: [...new Set(files.map(({ oid }) => oid))] });
  assertNotAborted(signal);
  return installSourceTree({ target, commit, files, blobs });
}
