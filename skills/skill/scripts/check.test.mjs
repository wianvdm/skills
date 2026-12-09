import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("./check.mjs", import.meta.url));
const OVERSEER_HOOKS_BLOCK = [
  "hooks:",
  "  PreToolUse:",
  "    - matcher: \"Edit|Write|NotebookEdit|Bash|PowerShell|Agent|Task\"",
  "      hooks:",
  "        - type: command",
  "          command: 'node \"$HOME/.claude/skills/overseer/hooks/guard.mjs\" || node \"${CLAUDE_PROJECT_DIR}/.claude/skills/overseer/hooks/guard.mjs\"'",
].join("\n");

function createSkill(t, files) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "skill-check-"));
  const root = path.join(temporary, "valid");
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, "utf8");
  }
  return root;
}

function validSkill() {
  return {
    "SKILL.md": "---\nname: valid\ndescription: Use on '/valid', or when testing valid skills.\n---\n\n# Valid\n\nApply the contract.\n",
  };
}

function check(root) {
  const result = spawnSync(process.execPath, [scriptPath, root], { encoding: "utf8" });
  return {
    status: result.status,
    findings: JSON.parse(result.stdout),
  };
}

function replaceDescription(files, description) {
  files["SKILL.md"] = files["SKILL.md"].replace(
    "description: Use on '/valid', or when testing valid skills.",
    `description: ${description}`,
  );
}

test("accepts a minimal single-file skill", (t) => {
  const root = createSkill(t, validSkill());
  const result = check(root);
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.deepEqual(result.findings.warnings, []);
});

test("accepts a leading BOM", (t) => {
  const files = validSkill();
  files["SKILL.md"] = `\uFEFF${files["SKILL.md"]}`;
  const root = createSkill(t, files);
  const result = check(root);
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
});

test("rejects missing metadata", (t) => {
  const root = createSkill(t, { "SKILL.md": "---\nname: valid\n---\n# Valid\n" });
  const result = check(root);
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /description is required/);
});

test("enforces the narrow name syntax", (t) => {
  for (const name of ["Valid", "valid_name", "a".repeat(65)]) {
    const files = validSkill();
    files["SKILL.md"] = files["SKILL.md"].replace("name: valid", `name: ${name}`);
    const result = check(createSkill(t, files));
    assert.equal(result.status, 1);
    assert.match(result.findings.errors.join("\n"), /name must match \^\[a-z0-9-\]/);
  }
});

test("warns when the directory and frontmatter name differ", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace("name: valid", "name: relocated");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.equal(result.findings.warnings.length, 1);
  assert.match(result.findings.warnings[0], /directory valid does not match frontmatter name relocated/);
});

test("reports malformed quoted frontmatter values", (t) => {
  for (const description of ['"Use when testing.', "'Use when testing."]) {
    const files = validSkill();
    replaceDescription(files, description);
    const result = check(createSkill(t, files));
    assert.equal(result.status, 1);
    assert.match(result.findings.errors.join("\n"), /malformed quoted value for description/);
  }
});

test("accepts quoted descriptions containing mapping-like text", (t) => {
  for (const description of ['"Use when reviewing: copied skills."', '"{when: testing}"', "'Use when reviewing: copied skills.'"]) {
    const files = validSkill();
    replaceDescription(files, description);
    const result = check(createSkill(t, files));
    assert.equal(result.status, 0);
    assert.deepEqual(result.findings.errors, []);
    assert.deepEqual(result.findings.warnings, []);
  }
});

test("rejects duplicate frontmatter fields", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace(
    "---\n\n# Valid",
    "description: Use when reviewing skills.\n---\n\n# Valid",
  );
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /duplicate frontmatter field description/);
});

test("warns when block scalar descriptions cannot be validated", (t) => {
  for (const marker of ["|", ">-"]) {
    const files = validSkill();
    replaceDescription(files, marker);
    files["SKILL.md"] = files["SKILL.md"].replace("\n---\n", "\n  Use when testing.\n---\n");
    const result = check(createSkill(t, files));
    assert.equal(result.status, 0);
    assert.deepEqual(result.findings.errors, []);
    assert.equal(result.findings.warnings.length, 1);
    assert.match(result.findings.warnings[0], /block-scalar description present but not validated/);
  }
});

test("rejects unsupported frontmatter mapping shapes", (t) => {
  for (const description of ["{when: testing}", "[creating, reviewing]", "\n  when: testing"]) {
    const files = validSkill();
    replaceDescription(files, description);
    const result = check(createSkill(t, files));
    assert.equal(result.status, 1);
    assert.match(result.findings.errors.join("\n"), /unsupported mapping/);
    assert.doesNotMatch(result.findings.errors.join("\n"), /description is required/);
  }
});

test("accepts a metadata block of single-line scalar entries", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace(
    "---\n\n# Valid",
    'metadata:\n  version: "v1.0.0"\n  author: wianvdm\n---\n\n# Valid',
  );
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.deepEqual(result.findings.warnings, []);
});

test("rejects nested maps under metadata", (t) => {
  for (const block of ["metadata:\n  version:\n    major: 1", "metadata:\n  version: {major: 1}"]) {
    const files = validSkill();
    files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", `${block}\n---\n\n# Valid`);
    const result = check(createSkill(t, files));
    assert.equal(result.status, 1);
    assert.match(result.findings.errors.join("\n"), /unsupported mapping/);
  }
});

test("rejects sequences under metadata", (t) => {
  for (const block of ["metadata:\n  - version", "metadata:\n  versions: [one, two]"]) {
    const files = validSkill();
    files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", `${block}\n---\n\n# Valid`);
    const result = check(createSkill(t, files));
    assert.equal(result.status, 1);
    assert.match(result.findings.errors.join("\n"), /unsupported mapping|unsupported mapping or sequence/);
  }
});

test("rejects indented mapping lines outside a metadata block", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", "  when: testing\n---\n\n# Valid");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /unsupported mapping shape/);
});

test("rejects metadata without indented entries", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", "metadata:\n---\n\n# Valid");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /metadata requires at least one indented entry/);
});

test("rejects scalar and inline-map values on the metadata declaration", (t) => {
  for (const value of ["foo", "{a: 1}"]) {
    const files = validSkill();
    files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", `metadata: ${value}\n---\n\n# Valid`);
    const result = check(createSkill(t, files));
    assert.equal(result.status, 1);
    assert.match(result.findings.errors.join("\n"), /unsupported mapping shape/);
  }
});

test("rejects duplicate metadata declarations", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace(
    "---\n\n# Valid",
    "metadata:\n  version: one\nmetadata:\n  version: two\n---\n\n# Valid",
  );
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /duplicate frontmatter field metadata/);
});

test("rejects block scalars under metadata", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace(
    "---\n\n# Valid",
    "metadata:\n  version: |\n    v1.0.0\n---\n\n# Valid",
  );
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /block scalars are unsupported for metadata.version/);
});

test("warns about unknown frontmatter fields without blocking validation", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace(
    "---\n\n# Valid",
    "allowed-tools: Bash\nlicense: MIT\n---\n\n# Valid",
  );
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.equal(result.findings.warnings.length, 2);
  assert.match(result.findings.warnings.join("\n"), /unknown frontmatter field allowed-tools/);
  assert.match(result.findings.warnings.join("\n"), /unknown frontmatter field license/);
});

test("continues validating known fields alongside unknown fields", (t) => {
  const files = validSkill();
  replaceDescription(files, "{when: testing}");
  files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", "license: MIT\n---\n\n# Valid");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /unsupported mapping or sequence shape for description/);
  assert.match(result.findings.warnings.join("\n"), /unknown frontmatter field license/);
});

test("accepts the installed overseer hooks block as opaque frontmatter", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", `${OVERSEER_HOOKS_BLOCK}\n---\n\n# Valid`);
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  const hooksWarnings = result.findings.warnings.filter((warning) => warning.includes("hooks frontmatter"));
  assert.deepEqual(hooksWarnings, [
    "SKILL.md: hooks frontmatter block is harness-specific; not validated",
  ]);
});

test("rejects an inline scalar hooks value", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace("---\n\n# Valid", "hooks: enabled\n---\n\n# Valid");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /hooks frontmatter block requires an empty inline value/);
  assert.deepEqual(result.findings.warnings, []);
});

test("continues parsing fields after a hooks block", (t) => {
  const files = validSkill();
  files["SKILL.md"] = files["SKILL.md"].replace("description:", `${OVERSEER_HOOKS_BLOCK}\ndescription:`);
  files["SKILL.md"] = files["SKILL.md"].replace(
    "---\n\n# Valid",
    "metadata:\n  version: v1.2.0\n---\n\n# Valid",
  );
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  const hooksWarnings = result.findings.warnings.filter((warning) => warning.includes("hooks frontmatter"));
  assert.deepEqual(hooksWarnings, [
    "SKILL.md: hooks frontmatter block is harness-specific; not validated",
  ]);
});

test("counts terminal sentence punctuation without treating URLs as paths", (t) => {
  const files = validSkill();
  replaceDescription(files, "Use on '/valid', or when opening https://example.com/v1.2/skills. Review requests?");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.deepEqual(result.findings.warnings, []);
});

test("still warns about Windows machine paths", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nRead `C:\\work\\SKILL.md`.\n";
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.equal(result.findings.warnings.length, 1);
  assert.match(result.findings.warnings[0], /machine- or harness-specific path/);
});

test("rejects missing bundled references", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nRead `references/missing.md` for the workflow.\n";
  const root = createSkill(t, files);
  const result = check(root);
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /missing bundled reference/);
});

test("recognizes missing Markdown-link references", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nRead [the workflow](./references/missing.md#execute).\n";
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /missing bundled reference/);
});

test("resolves normalized references from the skill root", (t) => {
  const files = validSkill();
  files["SKILL.md"] += [
    "\nRead `./references/workflow.md#execute` and `references/workflow.md:12-18`.",
    "Open [asset](./assets/output.md#format), [preset](presets/default.md:4), and [angle](<references/workflow.md#execute>).",
  ].join("\n");
  files["references/workflow.md"] = "# Workflow\n\nUse [the asset](assets/output.md).\n";
  files["assets/output.md"] = "# Output\n";
  files["presets/default.md"] = "# Default\n";
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.deepEqual(result.findings.warnings, []);
});

test("rejects bundled references that are not regular files", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nRead `assets/output` for the format.\n";
  files["assets/output/placeholder.txt"] = "Directory contents.\n";
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /not a regular file/);
});

test("rejects an existing traversal target outside the skill", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nRead `references/../../outside.md` for the workflow.\n";
  const root = createSkill(t, files);
  fs.writeFileSync(path.join(root, "..", "outside.md"), "# Outside\n", "utf8");
  const result = check(root);
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /resolves outside the skill/);
});

test("rejects explicit skill-first artifact placeholders", (t) => {
  for (const artifactPath of [".artifacts/<skill>/<scope>/", "~/.artifacts/<skill>/<scope>/"]) {
    const files = validSkill();
    files["SKILL.md"] += `\nWrite to \`${artifactPath}state.json\`.\n`;
    const result = check(createSkill(t, files));
    assert.equal(result.status, 1);
    assert.match(result.findings.errors.join("\n"), /not skill-first artifact paths/);
  }
});

test("only warns when scope and skill share the same name", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nWrite to `.artifacts/valid/valid/state.json`.\n";
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.equal(result.findings.warnings.length, 1);
  assert.match(result.findings.warnings[0], /ambiguous; confirm scope-first order/);
});

test("rejects literal skill-first paths when the second segment differs", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nWrite to `.artifacts/valid/ticket-123/state.json`.\n";
  const result = check(createSkill(t, files));
  assert.equal(result.status, 1);
  assert.match(result.findings.errors.join("\n"), /not \.artifacts\/valid\/ticket-123/);
});

test("accepts distinct scope-first paths without an ambiguity warning", (t) => {
  const files = validSkill();
  files["SKILL.md"] += "\nWrite to `.artifacts/ticket-123/valid/state.json` or `~/.artifacts/review/valid/state.json`.\n";
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.deepEqual(result.findings.warnings, []);
});

test("warns about copied template remnants in an actual skill", (t) => {
  const files = validSkill();
  files["assets/SKILL.template.md"] = [
    "<!-- Remove every unresolved template placeholder and this guidance before validation. -->",
    "# <Skill name>",
    "<One sentence stating the skill's contract.>",
  ].join("\n");
  files["SKILL.md"] += [
    "<!-- Remove every unresolved template placeholder and this guidance before validation. -->",
    "# <Skill name>",
    "<One sentence stating the skill's contract.>",
  ].join("\n");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.equal(result.findings.warnings.length, 3);
  assert.match(result.findings.warnings.join("\n"), /unresolved template remnant/);
});

test("accepts generic placeholders and deliberate placeholder instructions", (t) => {
  const files = validSkill();
  files["SKILL.md"] += [
    "\nWrite to `.artifacts/<scope>/<skill>/<ticket>.md`.",
    "Replace `<skill-name>` with the package name and `<topic>` with the reference topic.",
    "Use `<conditional work>` as a deliberate placeholder in this instruction.",
  ].join("\n");
  const result = check(createSkill(t, files));
  assert.equal(result.status, 0);
  assert.deepEqual(result.findings.errors, []);
  assert.deepEqual(result.findings.warnings, []);
});

test("warns about external paths and long descriptions", (t) => {
  const description = `Use when ${Array.from({ length: 45 }, () => "testing").join(" ")}.`;
  const files = {
    "SKILL.md": `---\nname: valid\ndescription: ${description}\n---\n\nRead \`~/.claude/CLAUDE.md\`.\n`,
  };
  const root = createSkill(t, files);
  const result = check(root);
  assert.equal(result.status, 0);
  assert.equal(result.findings.warnings.length, 2);
});
