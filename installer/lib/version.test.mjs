import test from "node:test";
import assert from "node:assert/strict";
import { classifyVersion, compareVersions, parseVersion } from "./version.mjs";

test("parseVersion returns numeric parts", () => {
  assert.deepEqual(parseVersion("v1.2.3"), { major: 1, minor: 2, patch: 3 });
  assert.deepEqual(parseVersion("v0.0.0"), { major: 0, minor: 0, patch: 0 });
});

test("parseVersion rejects malformed versions", () => {
  for (const value of ["1.2.3", "v1.2", "v1.2.3.4", "v01.2.3", "v1.-2.3", "v999999999999999999.0.0", "", null, 123]) {
    assert.equal(parseVersion(value), null);
  }
});

test("compareVersions orders each version part", () => {
  assert.equal(compareVersions("v1.2.3", "v1.2.4"), -1);
  assert.equal(compareVersions("v2.0.0", "v1.9.9"), 1);
  assert.equal(compareVersions(parseVersion("v1.2.3"), parseVersion("v1.2.3")), 0);
  assert.throws(() => compareVersions("bad", "v1.2.3"), TypeError);
});

test("classifyVersion identifies new, upgrade and major versions", () => {
  assert.equal(classifyVersion({ installed: null, source: "v1.0.0", sameContent: false }), "new");
  assert.equal(classifyVersion({ installed: "v1.2.3", source: "v1.3.0", sameContent: false }), "upgrade");
  assert.equal(classifyVersion({ installed: "v1.9.9", source: "v2.0.0", sameContent: false }), "major");
});

test("classifyVersion identifies downgrade, same and unversioned changes", () => {
  assert.equal(classifyVersion({ installed: "v2.0.0", source: "v1.9.9", sameContent: false }), "downgrade");
  assert.equal(classifyVersion({ installed: "v1.2.3", source: "v1.2.3", sameContent: true }), "same");
  assert.equal(classifyVersion({ installed: "v1.2.3", source: "v1.2.3", sameContent: false }), "unversioned-change");
  assert.equal(classifyVersion({ installed: "bad", source: "v1.2.3", sameContent: false }), "unversioned-change");
});
