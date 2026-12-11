import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { makeSandbox, makeSourceRepo, write } from "../test-support.mjs";
import {
  changedNames, compareVersions, comparisonDocument, installerNotice, managedNames, sourceForUpdate, UpdateInputError,
} from "./update.mjs";

function fixture(t) {
  const box = makeSandbox("installer-update-unit-");
  t.after(box.cleanup);
  makeSourceRepo(box.repo, {
    alpha: { version: "v1.1.0", files: { "a.txt": "new" } },
    beta: { version: "v2.0.0", files: { "b.txt": "same" } },
  });
  write(box.repo, "package.json", `${JSON.stringify({ version: "1.2.0" })}\n`);
  const record = {
    skills: {
      alpha: { version: "v1.0.0" },
      beta: { version: "v2.0.0" },
    },
  };
  return { box, record };
}

test("managedNames defaults to the record and resolves repeated case-insensitive selections", (t) => {
  const { record } = fixture(t);
  assert.deepEqual(managedNames({ record }), ["alpha", "beta"]);
  assert.deepEqual(managedNames({ record, selection: "BETA,alpha" }), ["beta", "alpha"]);
  assert.throws(() => managedNames({ record, selection: "missing" }), UpdateInputError);
});

test("local source comparison reports skill and installer changes without remote access", (t) => {
  const { box, record } = fixture(t);
  const comparison = compareVersions({
    target: box.target,
    names: managedNames({ record }),
    record,
    sourcePath: box.repo,
    env: box.env,
    installerVersion: "1.1.0",
  });
  assert.deepEqual(comparisonDocument(comparison), {
    installer: { local: "1.1.0", remote: "1.2.0", changed: true },
    source: { path: path.resolve(box.repo), commit: null },
    skills: [
      { name: "alpha", installed: "v1.0.0", available: "v1.1.0", changed: true },
      { name: "beta", installed: "v2.0.0", available: "v2.0.0", changed: false },
    ],
  });
  assert.deepEqual(changedNames(comparison), ["alpha"]);
  assert.equal(sourceForUpdate({ target: box.target, comparison, env: box.env }), comparison.localSource);
  assert.equal(installerNotice(comparison), "Installer 1.1.0 -> 1.2.0 available: npx --yes github:wianvdm/skills@latest or git pull");
});

test("an unchanged local source produces no changed names or installer notice", (t) => {
  const { box, record } = fixture(t);
  const comparison = compareVersions({
    target: box.target,
    names: ["beta"],
    record,
    sourcePath: box.repo,
    env: box.env,
    installerVersion: "1.2.0",
  });
  assert.deepEqual(changedNames(comparison), []);
  assert.equal(installerNotice(comparison), null);
});
