import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { checkRepo, findComments, portabilityErrors } from "./repo-check.mjs";
import { makeSandbox, makeSourceRepo, write } from "./test-support.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function git(sandbox, args, input) {
  return execFileSync("git", args, {
    cwd: sandbox.repo, env: sandbox.env, encoding: "utf8", input,
    timeout: 15000, killSignal: "SIGKILL", windowsHide: true,
  });
}

function withInitializedRepo(skills, run) {
  const sandbox = makeSandbox("repo-check-");
  try {
    git(sandbox, ["init", "-q"]);
    makeSourceRepo(sandbox.repo, skills);
    return run(sandbox);
  } finally {
    sandbox.cleanup();
  }
}

function withRepo(skills, run) {
  return withInitializedRepo(skills, (sandbox) => {
    writeFileSync(join(sandbox.repo, ".gitattributes"), "* text=auto eol=lf\n");
    return run(sandbox);
  });
}

function skill(files = {}, setup) {
  return { version: "v1.0.0", files, setup };
}

test("a clean repo passes and a missing .gitattributes is an error", () => {
  withRepo({ alpha: skill({ "references/a.md": "a" }, { schema: 2 }), beta: skill() }, (sandbox) => {
    assert.deepEqual(checkRepo({ repoRoot: sandbox.repo }), []);
  });
  withInitializedRepo({ alpha: skill() }, (sandbox) => {
    assert.deepEqual(checkRepo({ repoRoot: sandbox.repo }), [".gitattributes is missing"]);
  });
});

test("files that are staged or untracked-and-unignored count, ignored ones do not", () => {
  withRepo({ alpha: skill({ "presets/mine.md": "x" }) }, (sandbox) => {
    assert.equal(checkRepo({ repoRoot: sandbox.repo }).length, 1);
    writeFileSync(join(sandbox.repo, ".gitignore"), "skills/alpha/presets/\n");
    assert.deepEqual(checkRepo({ repoRoot: sandbox.repo }), []);
  });
});

test("protected and keep paths are checked from the manifest", () => {
  const setup = { schema: 2, protected: ["presets/**", "pools.md"], keep: ["assets/support-email.md"] };
  withRepo({ alpha: skill({
    "presets/default.md": "x", "pools.md": "y", "Presets/Other.md": "z", "assets/support-email.md": "x",
  }, setup) }, (sandbox) => {
    const errors = checkRepo({ repoRoot: sandbox.repo });
    assert.equal(errors.length, 4);
    assert.equal(errors.filter((error) => /ships a protected path/.test(error)).length, 3);
    assert.ok(errors.some((error) => /ships a keep path/.test(error)));
  });
});

test("manifest pairing fails for a missing manifest and an orphan manifest", () => {
  withRepo({ alpha: skill(), beta: skill() }, (sandbox) => {
    rmSync(join(sandbox.repo, "installer", "skills", "alpha.json"));
    write(sandbox.repo, "installer/skills/orphan.json", "{ \"schema\": 2 }\n");
    const errors = checkRepo({ repoRoot: sandbox.repo });
    assert.ok(errors.some((error) => /alpha.json: missing manifest/.test(error)));
    assert.ok(errors.some((error) => /orphan.json: manifest has no skills\/orphan/.test(error)));
  });
});

test("invalid manifests and legacy setup files are errors naming their paths", () => {
  withRepo({ alpha: { ...skill(), manifest: { schema: 2, bogus: true } }, beta: skill() }, (sandbox) => {
    writeFileSync(join(sandbox.repo, "skills", "beta", "setup.json"), "{ nope");
    writeFileSync(join(sandbox.repo, "skills", "beta", "setup.mjs"), "export {};\n");
    const errors = checkRepo({ repoRoot: sandbox.repo });
    assert.equal(errors.length, 3);
    assert.ok(errors.some((error) => error.startsWith("installer/skills/alpha.json: ") && error.includes("bogus")));
    assert.ok(errors.some((error) => error.startsWith("skills/beta/setup.json: setup files")));
    assert.ok(errors.some((error) => error.startsWith("skills/beta/setup.mjs: setup files")));
  });
});

test("a skill name token in installer core is rejected case-insensitively", () => {
  withRepo({ orchestrate: skill() }, (sandbox) => {
    write(sandbox.repo, "installer/lib/example.mjs", "const state = \"ORCHESTRATE_STATE_DIR\";\n");
    const errors = checkRepo({ repoRoot: sandbox.repo });
    assert.ok(errors.some((error) => /example.mjs: contains skill name "orchestrate"/.test(error)));
  });
});

test("generic skill names only match entire string literal values", () => {
  withRepo({ loop: skill() }, (sandbox) => {
    write(sandbox.repo, "installer/lib/example.mjs", "const running = loop ? 1 : 0;\n");
    assert.deepEqual(checkRepo({ repoRoot: sandbox.repo }), []);
    write(sandbox.repo, "installer/lib/example.mjs", "const command = 'loop';\n");
    const errors = checkRepo({ repoRoot: sandbox.repo });
    assert.ok(errors.some((error) => /contains skill name "loop"/.test(error)));
    write(sandbox.repo, "installer/lib/example.mjs", "const command = `loop`;\n");
    const templateErrors = checkRepo({ repoRoot: sandbox.repo });
    assert.ok(templateErrors.some((error) => /contains skill name "loop"/.test(error)));
    write(sandbox.repo, "installer/lib/example.mjs", "const command = `loop${action}`;\n");
    assert.deepEqual(checkRepo({ repoRoot: sandbox.repo }), []);
  });
});

test("non-portable names and case collisions under skills are errors", () => {
  withRepo({ alpha: skill({ "notes/aux.md": "x", "docs/con.txt": "y" }) }, (sandbox) => {
    mkdirSync(join(sandbox.repo, "elsewhere"));
    writeFileSync(join(sandbox.repo, "elsewhere", "aux.md"), "x");
    const errors = checkRepo({ repoRoot: sandbox.repo }).sort();
    assert.equal(errors.length, 2);
    assert.ok(errors[0].startsWith("skills/alpha/docs/con.txt: "));
    assert.ok(errors[1].startsWith("skills/alpha/notes/aux.md: "));
  });
  const errors = portabilityErrors(["skills/alpha/Notes.md", "skills/alpha/notes.md", "skills/alpha/other.md"]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^case collision: /);
});

test("findComments reports line and block comments with one-based positions", () => {
  assert.deepEqual(findComments("// first\n  /* second */"), [
    { line: 1, column: 1, kind: "line" },
    { line: 2, column: 3, kind: "block" },
  ]);
});

test("findComments ignores comment markers in strings, templates and URLs", () => {
  const source = [
    "const single = '//';",
    'const double = "/* not a comment */";',
    "const template = `// ${'//'} ${1 + 1}`;",
    'const url = "https://example.com/a//b";',
  ].join("\n");
  assert.deepEqual(findComments(source), []);
});

test("findComments scans interpolation code and supports nested templates", () => {
  const source = "const value = `outer ${`inner ${'//'}`} ${/* real */ 1} // raw`;";
  assert.deepEqual(findComments(source), [{ line: 1, column: 43, kind: "block" }]);
});

test("findComments ignores escaped slashes and slashes in regex character classes", () => {
  const source = String.raw`const escaped = /\/\//; const characterClass = /[/]/;`;
  assert.deepEqual(findComments(source), []);
});

test("findComments does not treat division as a regex", () => {
  assert.deepEqual(findComments("const quotient = a / b / c;"), []);
});

test("findComments allows only a leading hashbang", () => {
  const source = "#!/usr/bin/env node\nconst okay = true;\n#!/usr/bin/env node\n";
  assert.deepEqual(findComments(source), [{ line: 3, column: 1, kind: "hashbang" }]);
});

test("repo-check exits 1 when an installer module contains a comment", () => {
  withRepo({ alpha: skill() }, (sandbox) => {
    const installer = join(sandbox.repo, "installer");
    mkdirSync(join(installer, "lib"), { recursive: true });
    for (const path of ["repo-check.mjs", "lib/paths.mjs", "lib/setup-schema.mjs"]) {
      copyFileSync(join(REPO_ROOT, "installer", path), join(installer, path));
    }
    writeFileSync(join(installer, "commented.mjs"), "// forbidden\n");
    const result = spawnSync(process.execPath, [join(installer, "repo-check.mjs")], {
      encoding: "utf8", timeout: 20000, killSignal: "SIGKILL", windowsHide: true,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /installer\/commented\.mjs:1:1/);
  });
});

test("this repository passes, as a function and as a command", () => {
  assert.deepEqual(checkRepo({ repoRoot: REPO_ROOT }), []);
  const result = spawnSync(process.execPath, [join(REPO_ROOT, "installer", "repo-check.mjs")], {
    encoding: "utf8", timeout: 20000, killSignal: "SIGKILL", windowsHide: true,
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /repo-check: ok/);
});
