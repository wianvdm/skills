import test from "node:test";
import assert from "node:assert/strict";

import { defaultCaseInsensitive, findCaseCollisions, foldKey, isKept, isProtected, matchGlob, validateRelPath } from "./paths.mjs";

test("case folding defaults by platform and can be injected", () => {
  assert.equal(defaultCaseInsensitive("win32"), true);
  assert.equal(defaultCaseInsensitive("darwin"), true);
  assert.equal(defaultCaseInsensitive("linux"), false);
  assert.equal(foldKey("ReadMe.MD", true), "readme.md");
  assert.equal(foldKey("ReadMe.MD", false), "ReadMe.MD");
});

test("validateRelPath accepts portable paths", () => {
  for (const rel of ["SKILL.md", "presets/Default.md", ".hidden/file", "COM10/file", "a".repeat(200)]) {
    assert.equal(validateRelPath(rel), null, rel);
  }
});

test("validateRelPath rejects every unsafe path class", () => {
  const rejected = [
    "/absolute",
    "C:/absolute",
    "../escape",
    "a/../escape",
    "./dot",
    "a//b",
    "a/",
    "",
    "a\\b",
    "con",
    "NUL.txt",
    "lPt9.backup.md",
    "dot.",
    "space ",
    "bad<",
    "bad>",
    "bad:",
    'bad"',
    "bad|",
    "bad?",
    "bad*",
    "bad\0",
    "bad\n",
    "bad\u007F",
    "a".repeat(201),
  ];
  for (const rel of rejected) assert.notEqual(validateRelPath(rel), null, JSON.stringify(rel));
});

test("protected globs are anchored and always case-insensitive", () => {
  assert.equal(matchGlob("Presets/Default.md", "presets/**"), true);
  assert.equal(matchGlob("presets/x/y.md", "presets/**"), true);
  assert.equal(matchGlob("presets", "presets/**"), false);
  assert.equal(matchGlob("x/presets/a.md", "presets/**"), false);
  assert.equal(matchGlob("SKILL.md", "**/SKILL.md"), true);
  assert.equal(matchGlob("a/b/SKILL.md", "**/SKILL.md"), true);
  assert.equal(matchGlob("a/b/c.md", "a/*/c.md"), true);
  assert.equal(matchGlob("a/b/x/c.md", "a/*/c.md"), false);
  assert.equal(isProtected("POOLS.MD", ["pools.md"]), true);
  assert.equal(isProtected("references/models.md", ["references/*.md"]), true);
});

test("keep matching is exact and collisions preserve original path spellings", () => {
  assert.equal(isKept("Assets/Support-Email.md", ["assets/support-email.md"]), true);
  assert.equal(isKept("assets/support-email.md.bak", ["assets/support-email.md"]), false);
  assert.deepEqual(findCaseCollisions(["a/File.md", "b/File.md", "A/file.md"]), [["a/File.md", "A/file.md"]]);
  assert.deepEqual(findCaseCollisions(["a.md", "b.md"]), []);
});
