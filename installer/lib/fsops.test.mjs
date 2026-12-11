import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assertSafePath, makeSandbox } from "../test-support.mjs";
import {
  assertWritePath,
  copyDirectory,
  copyFileSafe,
  createDirectoryLink,
  freeBytes,
  listFiles,
  makeDirectory,
  removeEmptyDirectory,
  removeEmptyDirs,
  removeFile,
  removeTree,
  renameCaseOnly,
  renameOver,
  withRetry,
  writeFileAtomic,
  writeFileExclusive,
  writeJsonAtomic,
} from "./fsops.mjs";

function sandbox(t) {
  const value = makeSandbox("fsops-test-");
  t.after(value.cleanup);
  return value;
}

function useSandboxRoot(t, root) {
  const previous = process.env.SKILLS_SANDBOX_ROOT;
  if (root === null) delete process.env.SKILLS_SANDBOX_ROOT;
  else process.env.SKILLS_SANDBOX_ROOT = root;
  t.after(() => {
    if (previous === undefined) delete process.env.SKILLS_SANDBOX_ROOT;
    else process.env.SKILLS_SANDBOX_ROOT = previous;
  });
}

function writeFixture(absPath, content) {
  mkdirSync(path.dirname(absPath), { recursive: true });
  writeFileSync(absPath, content);
}

test("withRetry retries transient filesystem errors and throws other errors immediately", () => {
  let attempts = 0;
  const value = withRetry(() => {
    attempts += 1;
    if (attempts < 3) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return "done";
  }, { baseMs: 0 });
  assert.equal(value, "done");
  assert.equal(attempts, 3);

  attempts = 0;
  assert.throws(() => withRetry(() => {
    attempts += 1;
    throw Object.assign(new Error("bad"), { code: "EINVAL" });
  }), /bad/);
  assert.equal(attempts, 1);
});

test("atomic JSON, copy, remove, and free-space operations work in a sandbox", (t) => {
  const env = sandbox(t);
  const file = path.join(env.root, "nested", "state.json");
  writeJsonAtomic(file, { ok: true });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ok: true });
  writeJsonAtomic(file, { ok: false });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { ok: false });

  const copy = path.join(env.root, "copy", "state.json");
  copyFileSafe(file, copy);
  assert.equal(readFileSync(copy, "utf8"), readFileSync(file, "utf8"));
  assert.ok(freeBytes(env.root) > 0);
  removeFile(copy);
  removeFile(copy);
  assert.equal(existsSync(copy), false);
});

test("listFiles returns POSIX paths, prunes skipped directories, and never follows links", (t) => {
  const env = sandbox(t);
  const root = path.join(env.root, "tree");
  mkdirSync(path.join(root, "a"), { recursive: true });
  mkdirSync(path.join(root, "skip", "nested"), { recursive: true });
  writeFileSync(path.join(root, "a", "file.txt"), "a");
  writeFileSync(path.join(root, "skip", "nested", "hidden.txt"), "hidden");
  const link = path.join(root, "linked");
  symlinkSync(path.join(root, "a"), link, process.platform === "win32" ? "junction" : "dir");

  const result = listFiles(root, { skip: (rel) => rel === "skip" });
  assert.deepEqual(result.files, ["a/file.txt"]);
  assert.deepEqual(result.links, ["linked"]);
  assert.deepEqual(result.dirs, ["a"]);
});

test("case-only rename uses a temporary name and empty directories stop at the requested root", (t) => {
  const env = sandbox(t);
  const root = path.join(env.root, "case");
  mkdirSync(root);
  writeFileSync(path.join(root, "readme.md"), "content");
  renameCaseOnly(root, "readme.md", "README.md");
  assert.equal(readFileSync(path.join(root, "README.md"), "utf8"), "content");

  const stop = path.join(env.root, "stop");
  const nested = path.join(stop, "a", "b");
  mkdirSync(nested, { recursive: true });
  removeEmptyDirs(nested, stop);
  assert.equal(existsSync(stop), true);
  assert.equal(existsSync(path.join(stop, "a")), false);
  writeFileSync(path.join(stop, "keep"), "x");
  removeEmptyDirs(stop, stop);
  assert.equal(readFileSync(path.join(stop, "keep"), "utf8"), "x");
});

test("assertWritePath is a no-op when the sandbox root is unset", (t) => {
  const env = sandbox(t);
  useSandboxRoot(t, null);
  const file = path.join(env.root, "unguarded", "file.txt");
  assert.doesNotThrow(() => assertWritePath(file));
  writeFileAtomic(file, "unchanged behaviour");
  assert.equal(readFileSync(file, "utf8"), "unchanged behaviour");
});

test("assertWritePath accepts contained paths and rejects escapes, siblings, and links", (t) => {
  const env = sandbox(t);
  const root = path.join(env.root, "allowed");
  const outside = path.join(env.root, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  useSandboxRoot(t, root);
  assert.doesNotThrow(() => assertWritePath(root));
  assert.doesNotThrow(() => assertWritePath(path.join(root, "new", "file.txt")));
  assert.throws(() => assertWritePath(path.join(root, "..", "escape")), /outside sandbox root/);
  assert.throws(() => assertWritePath(`${root}-sibling`), /outside sandbox root/);
  const link = path.join(root, "linked");
  symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => assertWritePath(path.join(link, "file.txt")), /outside sandbox root/);
});

test("every write helper rejects an outside path before changing it", (t) => {
  const env = sandbox(t);
  const root = path.join(env.root, "allowed");
  const outside = path.join(env.root, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  const insideSource = path.join(root, "source.txt");
  writeFixture(insideSource, "source");
  const outsideAtomic = path.join(outside, "atomic.txt");
  const outsideExclusive = path.join(outside, "exclusive.txt");
  const outsideJson = path.join(outside, "state.json");
  const outsideDelete = path.join(outside, "delete.txt");
  const outsideRename = path.join(outside, "rename.txt");
  const outsideCase = path.join(outside, "case", "old.txt");
  const outsideTree = path.join(outside, "tree", "keep.txt");
  const outsideNested = path.join(outside, "empty", "a", "b");
  const outsideEmpty = path.join(outside, "empty-directory");
  for (const file of [outsideAtomic, outsideExclusive, outsideJson, outsideDelete, outsideRename, outsideCase, outsideTree]) {
    writeFixture(file, "original");
  }
  mkdirSync(outsideNested, { recursive: true });
  mkdirSync(outsideEmpty);
  useSandboxRoot(t, root);

  const cases = [
    ["makeDirectory", () => makeDirectory(path.join(outside, "new")), () => !existsSync(path.join(outside, "new"))],
    ["writeFileAtomic", () => writeFileAtomic(outsideAtomic, "changed"), () => readFileSync(outsideAtomic, "utf8") === "original"],
    ["writeFileExclusive", () => writeFileExclusive(outsideExclusive, "changed"), () => readFileSync(outsideExclusive, "utf8") === "original"],
    ["writeJsonAtomic", () => writeJsonAtomic(outsideJson, { changed: true }), () => readFileSync(outsideJson, "utf8") === "original"],
    ["copyFileSafe", () => copyFileSafe(insideSource, path.join(outside, "copy.txt")), () => !existsSync(path.join(outside, "copy.txt"))],
    ["copyDirectory", () => copyDirectory(root, path.join(outside, "copy")), () => !existsSync(path.join(outside, "copy"))],
    ["renameOver destination", () => renameOver(insideSource, path.join(outside, "moved.txt")), () => readFileSync(insideSource, "utf8") === "source"],
    ["renameOver source", () => renameOver(outsideRename, path.join(root, "moved.txt")), () => readFileSync(outsideRename, "utf8") === "original"],
    ["removeFile", () => removeFile(outsideDelete), () => readFileSync(outsideDelete, "utf8") === "original"],
    ["removeTree", () => removeTree(path.dirname(outsideTree)), () => readFileSync(outsideTree, "utf8") === "original"],
    ["removeEmptyDirectory", () => removeEmptyDirectory(outsideEmpty), () => existsSync(outsideEmpty)],
    ["removeEmptyDirs", () => removeEmptyDirs(outsideNested, path.join(outside, "empty")), () => existsSync(outsideNested)],
    ["renameCaseOnly", () => renameCaseOnly(path.dirname(outsideCase), "old.txt", "new.txt"), () => readFileSync(outsideCase, "utf8") === "original"],
    ["createDirectoryLink", () => createDirectoryLink(root, path.join(outside, "link")), () => !existsSync(path.join(outside, "link"))],
  ];
  for (const [name, operation, unchanged] of cases) {
    assert.throws(operation, /outside sandbox root/, name);
    assert.ok(unchanged(), `${name} changed an outside path`);
  }
});

test("every write helper succeeds inside the sandbox root", (t) => {
  const env = sandbox(t);
  const root = path.join(env.root, "allowed");
  mkdirSync(root);
  useSandboxRoot(t, root);
  const directory = path.join(root, "directory");
  makeDirectory(directory, { recursive: true });
  const file = path.join(directory, "file.txt");
  writeFileExclusive(file, "first");
  writeFileAtomic(file, "second");
  assert.equal(readFileSync(file, "utf8"), "second");
  const json = path.join(root, "state.json");
  writeJsonAtomic(json, { ok: true });
  assert.deepEqual(JSON.parse(readFileSync(json, "utf8")), { ok: true });
  const copy = path.join(root, "copy.txt");
  copyFileSafe(file, copy);
  assert.equal(readFileSync(copy, "utf8"), "second");
  const copiedDirectory = path.join(root, "copied");
  copyDirectory(directory, copiedDirectory);
  assert.equal(readFileSync(path.join(copiedDirectory, "file.txt"), "utf8"), "second");
  const renamed = path.join(root, "nested", "renamed.txt");
  renameOver(copy, renamed);
  assert.equal(readFileSync(renamed, "utf8"), "second");
  const caseDir = path.join(root, "case");
  makeDirectory(caseDir);
  writeFileExclusive(path.join(caseDir, "old.txt"), "case");
  renameCaseOnly(caseDir, "old.txt", "new.txt");
  assert.equal(readFileSync(path.join(caseDir, "new.txt"), "utf8"), "case");
  const link = path.join(root, "link");
  createDirectoryLink(directory, link);
  assert.equal(readFileSync(path.join(link, "file.txt"), "utf8"), "second");
  removeFile(renamed);
  assert.equal(existsSync(renamed), false);
  removeTree(copiedDirectory);
  assert.equal(existsSync(copiedDirectory), false);
  const empty = path.join(root, "empty");
  makeDirectory(empty);
  removeEmptyDirectory(empty);
  assert.equal(existsSync(empty), false);
  const stop = path.join(root, "prune");
  const nested = path.join(stop, "a", "b");
  makeDirectory(nested, { recursive: true });
  removeEmptyDirs(nested, stop);
  assert.equal(existsSync(stop), true);
  assert.equal(existsSync(path.join(stop, "a")), false);
});

test("copyDirectory preserves broken links without following their targets", (t) => {
  const env = sandbox(t);
  const source = path.join(env.root, "source");
  const destination = path.join(env.root, "copied");
  mkdirSync(source);
  const broken = path.join(source, "broken");
  symlinkSync(path.join(env.root, "missing"), broken, process.platform === "win32" ? "junction" : "dir");
  copyDirectory(source, destination);
  const copied = path.join(destination, "broken");
  assert.equal(lstatSync(copied).isSymbolicLink(), true);
  assert.equal(readlinkSync(copied), readlinkSync(broken));
  assert.equal(existsSync(copied), false);
});

test("linked skill copies stay verbatim and link removal and rename stay inside the sandbox", (t) => {
  const env = sandbox(t);
  const source = path.join(env.root, "source");
  const external = path.join(env.root, "external-skill");
  const allowed = path.join(env.root, "allowed");
  mkdirSync(source, { recursive: true });
  writeFixture(path.join(external, "SKILL.md"), "external");
  for (const name of ["linked-remove", "linked-unlink", "linked-rename"]) {
    symlinkSync(external, path.join(source, name), process.platform === "win32" ? "junction" : "dir");
  }
  const seeded = path.join(allowed, "seeded");
  copyDirectory(source, seeded);
  for (const name of ["linked-remove", "linked-unlink", "linked-rename"]) {
    const copied = path.join(seeded, name);
    assert.equal(lstatSync(copied).isSymbolicLink(), true);
    assert.equal(readlinkSync(copied), readlinkSync(path.join(source, name)));
  }

  useSandboxRoot(t, allowed);
  removeTree(path.join(seeded, "linked-remove"));
  removeFile(path.join(seeded, "linked-unlink"));
  const renamed = path.join(allowed, "renamed-link");
  renameOver(path.join(seeded, "linked-rename"), renamed);
  assert.equal(existsSync(path.join(seeded, "linked-remove")), false);
  assert.equal(existsSync(path.join(seeded, "linked-unlink")), false);
  assert.equal(lstatSync(renamed).isSymbolicLink(), true);
  assert.equal(readFileSync(path.join(external, "SKILL.md"), "utf8"), "external");
});

test("test-support rejects paths under the real user configuration and state", () => {
  const home = os.userInfo().homedir;
  assert.throws(() => assertSafePath(path.join(home, ".claude", "skills", "x")), /unsafe test path/);
  assert.throws(() => assertSafePath(path.join(home, ".orchestrate-state", "v2")), /unsafe test path/);
  assert.throws(() => assertSafePath(path.join(home, ".claude.json")), /unsafe test path/);
});
