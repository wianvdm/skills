import childProcess from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { makeDirectory, removeTree, writeFileAtomic } from "./fsops.mjs";
import { parseFrontmatter } from "./source.mjs";

const FETCH_TIMEOUT_MS = 60_000;
const GIT_TIMEOUT_MS = 15_000;
const COMMIT_PATTERN = /^[a-f0-9]{40,64}$/;
const MISSING_PATH = /path '.+' (?:does not exist in|exists on disk, but not in)|Not a valid object name/;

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

function errorReason(error) {
  if (error.code === "ENOENT") return "git not found";
  if (error.code === "ETIMEDOUT" || error.killed) return "git timed out";
  const detail = error.stderr?.toString().trim() || error.message || "git failed";
  return detail.replace(/[.\s]+$/u, "");
}

function runGit({ cache, args, url, env = process.env, timeout = GIT_TIMEOUT_MS, encoding = "utf8" }) {
  const command = cache === undefined ? args : ["-C", cache, ...args];
  try {
    return childProcess.execFileSync("git", command, {
      encoding,
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
      killSignal: "SIGKILL",
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
      windowsHide: true,
    });
  } catch (error) {
    if (error instanceof RemoteError) throw error;
    throw new RemoteError({ url, reason: errorReason(error) });
  }
}

function cachePath(target) {
  return path.join(path.resolve(target), ".skills-installer", "cache", "remote.git");
}

function configureRemote({ cache, url, env }) {
  runGit({ cache, url, env, args: ["config", "remote.origin.url", url] });
  runGit({ cache, url, env, args: ["config", "remote.origin.promisor", "true"] });
  runGit({ cache, url, env, args: ["config", "remote.origin.partialclonefilter", "blob:none"] });
}

function ensureCache({ target, url, env }) {
  const cache = cachePath(target);
  makeDirectory(path.dirname(cache), { recursive: true });
  if (!existsSync(path.join(cache, "HEAD"))) {
    runGit({ url, env, args: ["init", "--bare", cache] });
  }
  configureRemote({ cache, url, env });
  return cache;
}

function fetchMain({ cache, url, env }) {
  runGit({
    cache,
    url,
    env,
    timeout: FETCH_TIMEOUT_MS,
    args: ["fetch", "--depth", "1", "--filter=blob:none", "--no-tags", url, "+refs/heads/main:refs/remotes/origin/main"],
  });
}

function readOptional({ cache, revision, url, env, encoding = "utf8" }) {
  try {
    return runGit({ cache, url, env, encoding, args: ["cat-file", "-p", revision] });
  } catch (error) {
    if (error instanceof RemoteError && MISSING_PATH.test(error.reason)) return null;
    throw error;
  }
}

function readManifest(context, name) {
  const text = readOptional({ ...context, revision: `origin/main:installer/skills/${name}.json` });
  return text === null ? null : JSON.parse(text);
}

function readSkillVersion(context, name) {
  const text = readOptional({ ...context, revision: `origin/main:skills/${name}/SKILL.md` });
  return text === null ? null : parseFrontmatter(text).version;
}

function readSkill(context, name) {
  try {
    return { name, version: readSkillVersion(context, name), manifest: readManifest(context, name) };
  } catch (error) {
    if (error instanceof RemoteError) throw error;
    return { name, version: null, manifest: null, error: error.message };
  }
}

export function remoteVersions({ target, url, skills, env = process.env }) {
  const cache = ensureCache({ target, url, env });
  fetchMain({ cache, url, env });
  const context = { cache, url, env };
  const commit = runGit({ ...context, args: ["rev-parse", "origin/main"] }).trim();
  const packageText = readOptional({ ...context, revision: "origin/main:package.json" });
  const installerVersion = packageText === null ? null : JSON.parse(packageText).version ?? null;
  return {
    commit,
    installerVersion,
    skills: skills.map((name) => readSkill(context, name)),
  };
}

function hasCommit({ cache, commit, url, env }) {
  try {
    runGit({ cache, url, env, args: ["cat-file", "-e", `${commit}^{commit}`] });
    return true;
  } catch (error) {
    if (error instanceof RemoteError && MISSING_PATH.test(error.reason)) return false;
    throw error;
  }
}

function ensureCommit({ target, url, commit, env }) {
  const cache = ensureCache({ target, url, env });
  if (hasCommit({ cache, commit, url, env })) return cache;
  fetchMain({ cache, url, env });
  if (!hasCommit({ cache, commit, url, env })) {
    throw new RemoteError({ url, reason: `commit ${commit} is no longer on main; re-run check` });
  }
  return cache;
}

function listSkillPaths({ cache, commit, name, url, env }) {
  const output = runGit({
    cache,
    url,
    env,
    args: ["ls-tree", "-r", "--name-only", commit, "--", `skills/${name}`, `installer/skills/${name}.json`],
  });
  return output.split("\n").filter(Boolean);
}

function materialPath(sourceRoot, relativePath) {
  const destination = path.resolve(sourceRoot, ...relativePath.split("/"));
  const remainder = path.relative(sourceRoot, destination);
  if (remainder === ".." || remainder.startsWith(`..${path.sep}`) || path.isAbsolute(remainder)) {
    throw new Error(`Remote path escapes source cache: ${relativePath}`);
  }
  return destination;
}

function materialisePath({ cache, commit, relativePath, sourceRoot, url, env }) {
  const bytes = readOptional({
    cache,
    url,
    env,
    encoding: "buffer",
    revision: `${commit}:${relativePath}`,
  });
  if (bytes === null) throw new Error(`Remote path disappeared: ${relativePath}`);
  writeFileAtomic(materialPath(sourceRoot, relativePath), bytes);
}

export function materialiseSkills({ target, url, commit, names, env = process.env }) {
  if (!COMMIT_PATTERN.test(commit)) throw new TypeError("materialiseSkills requires a full commit id");
  const cache = ensureCommit({ target, url, commit, env });
  const sourceRoot = path.join(path.resolve(target), ".skills-installer", "cache", "source", commit);
  removeTree(sourceRoot);
  const paths = new Set();
  for (const name of new Set(names)) {
    for (const relativePath of listSkillPaths({ cache, commit, name, url, env })) paths.add(relativePath);
  }
  for (const relativePath of paths) {
    materialisePath({ cache, commit, relativePath, sourceRoot, url, env });
  }
  return sourceRoot;
}
