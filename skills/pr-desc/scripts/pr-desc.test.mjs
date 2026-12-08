import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./pr-desc.mjs", import.meta.url));
const GENERIC_TEMPLATE = fileURLToPath(new URL("../assets/generic.template.md", import.meta.url));
const TEST_ENV = { ...process.env, GIT_CONFIG_GLOBAL: os.devnull, GIT_CONFIG_SYSTEM: os.devnull };

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pr-desc-"));
}

function utf16le(value) {
  return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, "utf16le")]);
}

function utf8Bom(value) {
  return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(value, "utf8")]);
}

function run(args, cwd = process.cwd()) {
  const completed = spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: "utf8", env: TEST_ENV });
  assert.equal(completed.error, undefined);
  assert.match(completed.stdout, /^[^\n]*\n$/, completed.stderr);
  assert.equal(completed.stderr, "");
  return { status: completed.status, body: JSON.parse(completed.stdout) };
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: TEST_ENV }).trim();
}

function repository(gitignore = ".artifacts/\n") {
  const cwd = tempDir();
  git(cwd, ["init", "--quiet"]);
  git(cwd, ["config", "user.email", "tests@example.invalid"]);
  git(cwd, ["config", "user.name", "Tests"]);
  git(cwd, ["config", "core.autocrlf", "false"]);
  const excludes = path.join(cwd, ".git", "empty-excludes");
  fs.writeFileSync(excludes, "");
  git(cwd, ["config", "core.excludesFile", excludes]);
  fs.writeFileSync(path.join(cwd, ".gitignore"), gitignore);
  git(cwd, ["add", ".gitignore"]);
  git(cwd, ["commit", "--quiet", "-m", "Initial"]);
  return cwd;
}

function commitFiles(cwd, files) {
  for (const [name, contents] of Object.entries(files)) {
    const filePath = path.join(cwd, ...name.split("/"));
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }
  git(cwd, ["add", "."]);
  git(cwd, ["commit", "--quiet", "-m", "Templates"]);
}

describe("scope", () => {
  test("creates a stable ignored artifact directory for a branch", () => {
    const cwd = repository();
    const result = run(["scope", "feature/docs"], cwd);
    assert.equal(result.status, 0);
    assert.deepEqual(result.body, {
      slug: "feature-docs",
      dir: ".artifacts/feature-docs/pr-desc",
      ignored: true,
    });
  });

  test("uses a short commit id for detached HEAD", () => {
    const cwd = repository();
    git(cwd, ["checkout", "--quiet", "--detach"]);
    const shortSha = git(cwd, ["rev-parse", "--short", "HEAD"]);
    const result = run(["scope", "HEAD"], cwd);
    assert.equal(result.status, 0);
    assert.equal(result.body.slug, `detached-${shortSha}`);
    assert.equal(result.body.ignored, true);
  });

  test("exits 2 when the artifact directory is not ignored", () => {
    const result = run(["scope", "main"], repository(""));
    assert.equal(result.status, 2);
    assert.equal(result.body.ignored, false);
  });
});

describe("hash", () => {
  test("hashes raw bytes for every file", () => {
    const cwd = tempDir();
    const first = path.join(cwd, "first.txt");
    const second = path.join(cwd, "second.bin");
    fs.writeFileSync(first, "abc");
    fs.writeFileSync(second, Buffer.from([0, 255, 10]));
    const result = run(["hash", first, second]);
    assert.equal(result.status, 0);
    assert.deepEqual(result.body, {
      files: [
        { path: first, sha256: sha256("abc") },
        { path: second, sha256: sha256(Buffer.from([0, 255, 10])) },
      ],
    });
  });
});

describe("classify", () => {
  test("recognizes an empty body", () => {
    const cwd = tempDir();
    const body = path.join(cwd, "body.md");
    fs.writeFileSync(body, " \r\n\t\n");
    const result = run(["classify", body]);
    assert.equal(result.status, 0);
    assert.deepEqual(result.body, { class: "empty", sha256: sha256(" \r\n\t\n") });
  });

  test("recognizes a native template after CRLF and trailing whitespace normalization", () => {
    const cwd = tempDir();
    const body = path.join(cwd, "body.md");
    const template = path.join(cwd, "template.md");
    fs.writeFileSync(body, "## Summary  \r\nText\r\n\r\n");
    fs.writeFileSync(template, "## Summary\nText");
    const result = run(["classify", body, "--template", template]);
    assert.equal(result.status, 0);
    assert.equal(result.body.class, "native");
  });

  test("recognizes a published body by its raw hash before external", () => {
    const cwd = tempDir();
    const body = path.join(cwd, "body.md");
    fs.writeFileSync(body, "published\r\n");
    const result = run(["classify", body, "--published", sha256("published\r\n")]);
    assert.equal(result.status, 0);
    assert.equal(result.body.class, "published");
  });

  test("classifies a JSON field with a case-insensitive published hash", () => {
    const cwd = tempDir();
    const readback = path.join(cwd, "readback.json");
    fs.writeFileSync(readback, utf16le(JSON.stringify({ body: "published\r\n" })));
    const result = run(["classify", readback, "--field", "body", "--published", sha256("published\r\n").toUpperCase()]);
    assert.equal(result.status, 0);
    assert.deepEqual(result.body, { class: "published", sha256: sha256("published\r\n") });
  });

  test("decodes UTF-16LE and UTF-8 BOMs when classifying a native template", () => {
    const cwd = tempDir();
    const body = path.join(cwd, "body.md");
    const template = path.join(cwd, "template.md");
    fs.writeFileSync(body, utf16le("## Summary  \r\nText\r\n"));
    fs.writeFileSync(template, utf8Bom("## Summary\nText"));
    const result = run(["classify", body, "--template", template]);
    assert.equal(result.status, 0);
    assert.equal(result.body.class, "native");
    assert.equal(result.body.sha256, sha256(utf16le("## Summary  \r\nText\r\n")));
  });

  test("classifies every other body as external", () => {
    const cwd = tempDir();
    const body = path.join(cwd, "body.md");
    fs.writeFileSync(body, "colleague edit\n");
    const result = run(["classify", body, "--published", sha256("original\n")]);
    assert.equal(result.status, 0);
    assert.equal(result.body.class, "external");
  });
});

describe("discover", () => {
  test("GitHub returns its sole default template and ignores alternatives", () => {
    const cwd = repository();
    commitFiles(cwd, {
      ".github/PULL_REQUEST_TEMPLATE/alternative.md": "alternative",
      "docs/pull_request_template.md": "default\r\n",
    });
    const result = run(["discover", "github", "--ref", "HEAD"], cwd);
    assert.equal(result.status, 0);
    assert.equal(result.body.template, "docs/pull_request_template.md");
    assert.equal(result.body.sha256, sha256("default\r\n"));
    assert.deepEqual(result.body.candidates, ["docs/pull_request_template.md"]);
  });

  test("GitHub default matching is case-insensitive and returns the real path", () => {
    const cwd = repository();
    const selected = ".github/PULL_REQUEST_TEMPLATE.md";
    commitFiles(cwd, { [selected]: "default\r\n" });
    const result = run(["discover", "github", "--ref", "HEAD"], cwd);
    assert.equal(result.status, 0);
    assert.equal(result.body.template, selected);
    assert.equal(result.body.sha256, sha256("default\r\n"));
    assert.deepEqual(result.body.candidates, [selected]);
  });

  test("GitHub ambiguity exits 2", () => {
    const cwd = repository();
    commitFiles(cwd, {
      ".github/pull_request_template.md": "one",
      "pull_request_template.md": "two",
    });
    const result = run(["discover", "github", "--ref", "HEAD"], cwd);
    assert.equal(result.status, 2);
    assert.equal(result.body.template, null);
    assert.equal(result.body.sha256, null);
    assert.deepEqual(result.body.candidates, [".github/pull_request_template.md", "pull_request_template.md"]);
  });

  test("Azure branch-specific matching is case-insensitive and most specific wins", () => {
    const cwd = repository();
    const selected = ".vsts/PULL_REQUEST_TEMPLATE/BRANCHES/RELEASE/OCTOBER.MD";
    commitFiles(cwd, {
      ".azuredevops/pull_request_template/branches/release.md": "release",
      [selected]: "october\r\n",
      "pull_request_template.md": "default",
    });
    const result = run(["discover", "azure-devops", "--ref", "HEAD", "--target", "release/october/feature"], cwd);
    assert.equal(result.status, 0);
    assert.equal(result.body.template, selected);
    assert.equal(result.body.sha256, sha256("october\r\n"));
    assert.ok(result.body.candidates.includes(selected));
  });

  test("Azure strips refs/heads from the target branch", () => {
    const cwd = repository();
    const selected = ".azuredevops/pull_request_template/branches/main.md";
    commitFiles(cwd, { [selected]: "main" });
    const result = run(["discover", "azure-devops", "--ref", "HEAD", "--target", "refs/heads/main"], cwd);
    assert.equal(result.status, 0);
    assert.equal(result.body.template, selected);
  });

  test("Azure breaks branch specificity ties by location order", () => {
    const cwd = repository();
    const selected = ".azuredevops/pull_request_template/branches/main.md";
    commitFiles(cwd, {
      [selected]: "first",
      "docs/pull_request_template/branches/main.md": "second",
    });
    const result = run(["discover", "azure-devops", "--ref", "HEAD", "--target", "main"], cwd);
    assert.equal(result.status, 0);
    assert.equal(result.body.template, selected);
  });

  test("Azure defaults use location order and equal-choice ambiguity exits 2", () => {
    const cwd = repository();
    commitFiles(cwd, {
      ".azuredevops/pull_request_template.md": "first",
      "docs/pull_request_template.md": "second",
    });
    const selected = run(["discover", "azure-devops", "--ref", "HEAD"], cwd);
    assert.equal(selected.status, 0);
    assert.equal(selected.body.template, ".azuredevops/pull_request_template.md");

    commitFiles(cwd, { ".azuredevops/pull_request_template.txt": "competing" });
    const ambiguous = run(["discover", "azure-devops", "--ref", "HEAD"], cwd);
    assert.equal(ambiguous.status, 2);
    assert.equal(ambiguous.body.template, null);
  });

  test("missing templates return null and a bad ref exits 1", () => {
    const cwd = repository();
    const missing = run(["discover", "github", "--ref", "HEAD"], cwd);
    assert.equal(missing.status, 0);
    assert.deepEqual(missing.body, { template: null, sha256: null, candidates: [] });
    const failed = spawnSync(process.execPath, [SCRIPT, "discover", "github", "--ref", "missing-ref"], { cwd, encoding: "utf8", env: TEST_ENV });
    assert.equal(failed.status, 1);
    assert.equal(failed.stdout, "");
    assert.match(failed.stderr, /^ERROR: /);
  });
});

describe("lint", () => {
  test("reports comments, placeholders, heading order, and empty required sections", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const template = path.join(cwd, "template.md");
    fs.writeFileSync(template, "## Summary\nRequired.\n## Evidence\nRequired.\n");
    fs.writeFileSync(draft, "## Evidence\n<!-- prompt -->\n## Summary\nTODO {item} <value>\n");
    const result = run(["lint", draft, "--template", template]);
    assert.equal(result.status, 2);
    assert.equal(result.body.chars, fs.readFileSync(draft, "utf8").length);
    assert.ok(result.body.findings.some((finding) => finding.rule === "TEMPLATE" && /HTML comment/.test(finding.text)));
    assert.ok(result.body.findings.some((finding) => /\{item\}/.test(finding.text)));
    assert.ok(result.body.findings.some((finding) => /<value>/.test(finding.text)));
    assert.ok(result.body.findings.every((finding) => !/TODO/.test(finding.text)));
    assert.ok(result.body.findings.some((finding) => /out of order/.test(finding.text)));
    assert.ok(result.body.findings.some((finding) => /empty/.test(finding.text)));
    assert.ok(result.body.findings.every((finding) => Object.hasOwn(finding, "line")));
  });

  test("accepts a clean filled generic template with code, HTML, autolinks, and omitted optional sections", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    fs.writeFileSync(draft, [
      "## Changes",
      "",
      "- **Parser:** `retry<value>()` handles `{value}` and `<!-- example -->`.",
      "",
      "## Verification",
      "",
      "- **Check:** `node --test` passes; see <https://example.invalid/results>.",
      "",
      "<details>",
      "<summary>Command output</summary>",
      "",
      "```text",
      "TODO {value} <value> <!-- example -->",
      "```",
      "",
      "</details>",
      "",
      "## Risk and blast radius",
      "",
      "- **Risk:** Low; parser behavior is covered by tests.",
      "- **Blast radius:** Description linting only.",
      "",
    ].join("\n"));
    const result = run(["lint", draft, "--template", GENERIC_TEMPLATE]);
    assert.equal(result.status, 0);
    assert.deepEqual(result.body.findings, []);
  });

  test("accepts required headings in a CRLF draft", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const template = path.join(cwd, "template.md");
    fs.writeFileSync(template, "## Summary\nRequired.\n");
    fs.writeFileSync(draft, "## Summary\r\nComplete.\r\n");
    const result = run(["lint", draft, "--template", template]);
    assert.equal(result.status, 0);
    assert.deepEqual(result.body.findings, []);
  });

  test("recognizes required headings in a CRLF template", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const template = path.join(cwd, "template.md");
    fs.writeFileSync(template, "## Summary\r\nRequired.\r\n");
    fs.writeFileSync(draft, "## Changes\nComplete.\n");
    const result = run(["lint", draft, "--template", template]);
    assert.equal(result.status, 2);
    assert.ok(result.body.findings.some((finding) => /required heading missing: Summary/.test(finding.text)));
  });

  test("masks indented code blocks but not list continuations", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    fs.writeFileSync(draft, "## Summary\nComplete.\n\n    List<string> value = items;\n");
    const clean = run(["lint", draft]);
    assert.equal(clean.status, 0);
    assert.deepEqual(clean.body.findings, []);

    fs.writeFileSync(draft, "## Summary\nComplete.\n\n- Example:\n    <value>\n");
    const continuation = run(["lint", draft]);
    assert.equal(continuation.status, 2);
    assert.ok(continuation.body.findings.some((finding) => /unfilled placeholder: <value>/.test(finding.text)));
  });

  test("decodes UTF-16LE drafts and UTF-8 BOM templates", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const template = path.join(cwd, "template.md");
    fs.writeFileSync(draft, utf16le("## Summary\nComplete.\n"));
    fs.writeFileSync(template, utf8Bom("## Summary\nRequired.\n"));
    const result = run(["lint", draft, "--template", template]);
    assert.equal(result.status, 0);
    assert.deepEqual(result.body.findings, []);
  });

  test("accepts a filled template and enforces the provider maximum", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const template = path.join(cwd, "template.md");
    fs.writeFileSync(template, "## Summary\nRequired.\n");
    fs.writeFileSync(draft, "## Summary\nComplete.\n");
    const clean = run(["lint", draft, "--template", template, "--max", "30"]);
    assert.equal(clean.status, 0);
    assert.deepEqual(clean.body.findings, []);
    const long = run(["lint", draft, "--template", template, "--max", "5"]);
    assert.equal(long.status, 2);
    assert.equal(long.body.findings.at(-1).rule, "PROVIDER");
    assert.equal(long.body.findings.at(-1).line, null);
  });
});

describe("expect", () => {
  test("maps only local Markdown image paths and hashes the expected body", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const out = path.join(cwd, "expected.md");
    fs.writeFileSync(draft, "![one](images/a.png)\n![two](<images/b.png> \"caption\")\n[file](images/a.png)\n");
    const result = run([
      "expect", draft,
      "--map", "images/a.png=https://example.invalid/a",
      "--map", "images/b.png=https://example.invalid/b?x=1",
      "--out", out,
    ]);
    const expected = "![one](https://example.invalid/a)\n![two](https://example.invalid/b?x=1 \"caption\")\n[file](images/a.png)\n";
    assert.equal(result.status, 0);
    assert.equal(fs.readFileSync(out, "utf8"), expected);
    assert.deepEqual(result.body, { out, sha256: sha256(expected) });
  });
});

describe("compare", () => {
  test("compares exact bytes and exits 2 for a CRLF mismatch", () => {
    const cwd = tempDir();
    const expected = path.join(cwd, "expected.md");
    const readback = path.join(cwd, "readback.md");
    fs.writeFileSync(expected, "line\n");
    fs.writeFileSync(readback, "line\r\n");
    const result = run(["compare", expected, readback]);
    assert.equal(result.status, 2);
    assert.deepEqual(result.body, {
      match: false,
      expected_sha256: sha256("line\n"),
      actual_sha256: sha256("line\r\n"),
    });
  });

  test("decodes UTF-16LE and UTF-8 BOMs in raw and JSON readbacks", () => {
    const cwd = tempDir();
    const expected = path.join(cwd, "expected.md");
    const rawReadback = path.join(cwd, "readback.md");
    const jsonReadback = path.join(cwd, "readback.json");
    fs.writeFileSync(expected, utf8Bom("line\n"));
    fs.writeFileSync(rawReadback, utf16le("line\n"));
    fs.writeFileSync(jsonReadback, utf16le(JSON.stringify({ description: "line\n" })));
    const raw = run(["compare", expected, rawReadback]);
    assert.equal(raw.status, 0);
    assert.equal(raw.body.actual_sha256, sha256("line\n"));
    const json = run(["compare", expected, jsonReadback, "--field", "description"]);
    assert.equal(json.status, 0);
    assert.equal(json.body.match, true);
  });

  test("compares an exact JSON string field", () => {
    const cwd = tempDir();
    const expected = path.join(cwd, "expected.md");
    const readback = path.join(cwd, "readback.json");
    fs.writeFileSync(expected, "line\n");
    fs.writeFileSync(readback, JSON.stringify({ description: "line\n" }));
    const result = run(["compare", expected, readback, "--field", "description"]);
    assert.equal(result.status, 0);
    assert.equal(result.body.match, true);
    assert.equal(result.body.actual_sha256, sha256("line\n"));
  });
});

describe("azure-body", () => {
  test("drops one trailing newline from the title file", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const title = path.join(cwd, "title.txt");
    const out = path.join(cwd, "body.json");
    fs.writeFileSync(draft, "Description\n");
    fs.writeFileSync(title, "Approved title\r\n");
    const result = run(["azure-body", draft, "--title-file", title, out]);
    assert.equal(result.status, 0);
    assert.equal(JSON.parse(fs.readFileSync(out, "utf8")).title, "Approved title");
  });

  test("writes BOM-free UTF-8 JSON from body and title files", () => {
    const cwd = tempDir();
    const draft = path.join(cwd, "draft.md");
    const title = path.join(cwd, "title.txt");
    const out = path.join(cwd, "body.json");
    fs.writeFileSync(draft, utf8Bom("Description\r\nwith £\n"));
    fs.writeFileSync(title, utf16le("A \"title\""));
    const result = run(["azure-body", draft, "--title-file", title, out]);
    assert.equal(result.status, 0);
    const bytes = fs.readFileSync(out);
    assert.notEqual(bytes[0], 0xef);
    assert.deepEqual(JSON.parse(bytes.toString("utf8")), {
      title: "A \"title\"",
      description: "Description\r\nwith £\n",
    });
    assert.deepEqual(result.body, { out, sha256: sha256(bytes) });
  });
});
