import { randomUUID } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statfsSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RETRYABLE_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const IGNORED_EMPTY_DIRECTORY_CODES = new Set(["ENOENT", "ENOTEMPTY", "EEXIST", ...RETRYABLE_CODES]);
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));

function sleep(milliseconds) {
  Atomics.wait(SLEEP_BUFFER, 0, 0, milliseconds);
}

function normalizedPath(target) {
  if (target instanceof URL) return fileURLToPath(target);
  if (Buffer.isBuffer(target)) return target.toString();
  return target;
}

export function isMissingPathError(error) {
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

function pathExists(target) {
  try {
    lstatSync(target);
    return true;
  } catch (error) {
    if (isMissingPathError(error)) return false;
    throw error;
  }
}

function resolvedRealPath(target) {
  let current = path.resolve(normalizedPath(target));
  const missing = [];
  while (!pathExists(current)) {
    const parent = path.dirname(current);
    if (parent === current) throw new Error(`Cannot resolve path: ${target}`);
    missing.unshift(path.basename(current));
    current = parent;
  }
  return path.join(realpathSync(current), ...missing);
}

function comparisonPath(target) {
  return process.platform === "win32" ? target.toLowerCase() : target;
}

function assertResolvedPathInside(root, resolvedTarget) {
  const resolvedRoot = resolvedRealPath(root);
  const remainder = path.relative(comparisonPath(resolvedRoot), comparisonPath(resolvedTarget));
  const escapes = remainder === ".." || remainder.startsWith(`..${path.sep}`) || path.isAbsolute(remainder);
  if (escapes) throw new Error(`Path is outside sandbox root ${resolvedRoot}: ${resolvedTarget}`);
}

export function assertPathInside(root, target) {
  const resolvedTarget = resolvedRealPath(target);
  assertResolvedPathInside(root, resolvedTarget);
  return resolvedTarget;
}

export function assertWritePath(absPath) {
  const root = process.env.SKILLS_SANDBOX_ROOT;
  if (root === undefined) return;
  assertPathInside(root, absPath);
}

function assertWritePathForRemoval(absPath) {
  const root = process.env.SKILLS_SANDBOX_ROOT;
  if (root === undefined) return;
  const normalized = path.resolve(normalizedPath(absPath));
  if (!pathExists(normalized) || !lstatSync(normalized).isSymbolicLink()) {
    assertPathInside(root, normalized);
    return;
  }
  const parent = resolvedRealPath(path.dirname(normalized));
  assertResolvedPathInside(root, path.join(parent, path.basename(normalized)));
}

export function withRetry(operation, { attempts = 6, baseMs = 25 } = {}) {
  if (!Number.isInteger(attempts) || attempts < 1) throw new RangeError("attempts must be a positive integer");
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return operation();
    } catch (error) {
      if (attempt + 1 >= attempts || !RETRYABLE_CODES.has(error.code)) throw error;
      sleep(baseMs * 2 ** attempt);
    }
  }
  throw new Error("retry loop ended unexpectedly");
}

function temporaryPath(absPath) {
  return path.join(path.dirname(absPath), `.${path.basename(absPath)}.${process.pid}.${randomUUID()}.tmp`);
}

export function makeDirectory(absPath, options) {
  assertWritePath(absPath);
  return mkdirSync(absPath, options);
}

export function renameOver(from, to) {
  assertWritePathForRemoval(from);
  assertWritePathForRemoval(to);
  makeDirectory(path.dirname(to), { recursive: true });
  withRetry(() => renameSync(from, to));
}

export function removeFile(absPath) {
  assertWritePathForRemoval(absPath);
  try {
    withRetry(() => unlinkSync(absPath));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export function removeTree(absPath) {
  assertWritePathForRemoval(absPath);
  withRetry(() => rmSync(absPath, { recursive: true, force: true }));
}

export function removeEmptyDirectory(absPath) {
  assertWritePathForRemoval(absPath);
  try {
    withRetry(() => rmdirSync(absPath));
  } catch (error) {
    if (IGNORED_EMPTY_DIRECTORY_CODES.has(error.code)) return;
    throw error;
  }
}

export function writeFileExclusive(absPath, data) {
  assertWritePath(absPath);
  writeFileSync(absPath, data, { flag: "wx" });
}

export function writeFileAtomic(absPath, data) {
  assertWritePath(absPath);
  makeDirectory(path.dirname(absPath), { recursive: true });
  const temporary = temporaryPath(absPath);
  let renamed = false;
  try {
    writeFileExclusive(temporary, data);
    renameOver(temporary, absPath);
    renamed = true;
  } finally {
    if (!renamed && existsSync(temporary)) removeFile(temporary);
  }
}

export function writeJsonAtomic(absPath, value) {
  writeFileAtomic(absPath, `${JSON.stringify(value, null, 2)}\n`);
}

function isWithin(parent, candidate) {
  const remainder = path.relative(parent, candidate);
  return remainder === "" || (!remainder.startsWith("..") && !path.isAbsolute(remainder));
}

export function removeEmptyDirs(fromDir, stopAt) {
  const stop = path.resolve(stopAt);
  let current = path.resolve(fromDir);
  assertWritePathForRemoval(current);
  if (!isWithin(stop, current)) throw new Error("fromDir must be within stopAt");

  while (path.relative(stop, current) !== "") {
    try {
      withRetry(() => rmdirSync(current));
    } catch (error) {
      if (error.code === "ENOENT") {
        current = path.dirname(current);
        continue;
      }
      if (error.code === "ENOTEMPTY" || error.code === "EEXIST") return;
      throw error;
    }
    current = path.dirname(current);
  }
}

export function renameCaseOnly(dir, fromRel, toRel) {
  const from = path.join(dir, ...fromRel.split("/"));
  const to = path.join(dir, ...toRel.split("/"));
  assertWritePathForRemoval(from);
  assertWritePathForRemoval(to);
  const temporary = temporaryPath(from);
  renameOver(from, temporary);
  try {
    renameOver(temporary, to);
  } catch (error) {
    renameOver(temporary, from);
    throw error;
  }
}

function relativeName(rel, name) {
  return rel ? `${rel}/${name}` : name;
}

function walk(rootDir, rel, context) {
  const { skip, result } = context;
  const entries = readdirSync(path.join(rootDir, ...rel.split("/")), { withFileTypes: true })
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
  for (const entry of entries) {
    const childRel = relativeName(rel, entry.name);
    if (skip(childRel)) continue;
    const absPath = path.join(rootDir, ...childRel.split("/"));
    const stat = lstatSync(absPath);
    if (stat.isSymbolicLink()) {
      result.links.push(childRel);
      continue;
    }
    if (stat.isDirectory()) {
      result.dirs.push(childRel);
      walk(rootDir, childRel, context);
      continue;
    }
    if (stat.isFile()) result.files.push(childRel);
  }
}

export function listFiles(rootDir, { skip = () => false } = {}) {
  const result = { files: [], links: [], dirs: [] };
  walk(rootDir, "", { skip, result });
  return result;
}

export function freeBytes(absPath) {
  const stats = statfsSync(absPath);
  return stats.bavail * stats.bsize;
}

export function copyFileSafe(from, to) {
  assertWritePath(to);
  makeDirectory(path.dirname(to), { recursive: true });
  withRetry(() => copyFileSync(from, to));
}

function windowsLinkType(source) {
  try {
    return statSync(source).isDirectory() ? "junction" : "file";
  } catch (error) {
    if (error.code === "ENOENT") return "junction";
    throw error;
  }
}

function copyLink(from, to, relativePath) {
  const source = path.join(from, ...relativePath.split("/"));
  const destination = path.join(to, ...relativePath.split("/"));
  makeDirectory(path.dirname(destination), { recursive: true });
  assertWritePath(destination);
  const type = process.platform === "win32" ? windowsLinkType(source) : "dir";
  symlinkSync(readlinkSync(source), destination, type);
}

export function copyDirectory(from, to) {
  assertWritePath(to);
  const links = listFiles(from).links;
  cpSync(from, to, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (source) => !lstatSync(source).isSymbolicLink(),
  });
  for (const link of links) copyLink(from, to, link);
}

export function createDirectoryLink(target, absPath) {
  assertWritePath(absPath);
  symlinkSync(target, absPath, process.platform === "win32" ? "junction" : "dir");
}
