import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { TOOLS } from "./mcp/tools.mjs";
import { DEFAULT_SETTINGS, detectPreset, loadPreset, loadRegistry } from "./resolve.mjs";

const SKILL_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const DOCUMENTS = {
  "SKILL.md": readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8"),
  "rules.md": readFileSync(join(SKILL_DIR, "rules.md"), "utf8"),
  "references/budget.md": readFileSync(join(SKILL_DIR, "references", "budget.md"), "utf8"),
};
const TOOL_BY_NAME = new Map(TOOLS.map((tool) => [tool.name, tool]));
const TOOL_ARGUMENTS = new Set(TOOLS.flatMap((tool) => Object.keys(tool.inputSchema.properties)));
const NON_ARGUMENT_TOKENS = new Set([
  ...Object.keys(DEFAULT_SETTINGS),
  "action_source",
  "budget_exceeded",
  "files_and_contract",
  "level_until",
  "max_active_minutes",
  "request_activity",
  "request_checkpoint",
  "resets_at",
  "resume_at",
  "retry_at",
  "round_trips",
  "usage_source",
  "wall_s",
  "revised_active_minutes",
  "stop_task",
  "substituted_by",
  "waited_s",
]);

function wordCount(text) {
  return text.split(/\s+/u).filter(Boolean).length;
}

test("agent docs name only MCP tools declared in TOOLS", () => {
  for (const [path, text] of Object.entries(DOCUMENTS)) {
    for (const match of text.matchAll(/\bmcp__orchestrate__([a-z]+)\b/g)) {
      assert.ok(TOOL_BY_NAME.has(match[1]), `${path} names unknown tool ${match[0]}`);
    }
  }
});

test("agent docs name only arguments declared by each tool", () => {
  for (const [path, text] of Object.entries(DOCUMENTS)) {
    for (const line of text.split(/\r?\n/)) {
      const toolMatches = [...line.matchAll(/\bmcp__orchestrate__([a-z]+)\b/g)];
      for (const [index, toolMatch] of toolMatches.entries()) {
        const tool = TOOL_BY_NAME.get(toolMatch[1]);
        assert.ok(tool, `${path} names unknown tool ${toolMatch[0]}`);
        const segment = line.slice(toolMatch.index, toolMatches[index + 1]?.index ?? line.length);
        for (const argument of segment.matchAll(/`([a-z][a-z_]*)`\s*(?:=|:)/g)) {
          assert.ok(
            Object.hasOwn(tool.inputSchema.properties, argument[1]),
            `${path} names unknown ${tool.name} argument ${argument[1]}`,
          );
        }
      }
    }
  }

  const rows = DOCUMENTS["references/budget.md"].split(/\r?\n/)
    .filter((line) => line.startsWith("| `mcp__orchestrate__"));
  assert.equal(rows.length, TOOLS.length, "budget.md must list every tool");
  for (const row of rows) {
    const cells = row.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());
    const name = cells[0].match(/mcp__orchestrate__([a-z]+)/)[1];
    const properties = TOOL_BY_NAME.get(name).inputSchema.properties;
    for (const argument of cells[1].matchAll(/`([a-z][a-z_]*)`/g)) {
      assert.ok(Object.hasOwn(properties, argument[1]), `budget.md names unknown ${name} argument ${argument[1]}`);
    }
  }
});

function unknownSnakeCaseTokens(text) {
  return [...text.matchAll(/`([a-z]+_[a-z_]+)`/g)]
    .map((match) => match[1])
    .filter((token) => !token.startsWith("mcp__orchestrate__"))
    .filter((token) => !TOOL_ARGUMENTS.has(token) && !NON_ARGUMENT_TOKENS.has(token));
}

test("R35-6: every snake_case token is a tool argument or explicitly allow-listed", () => {
  for (const [path, text] of Object.entries(DOCUMENTS)) {
    assert.deepEqual(unknownSnakeCaseTokens(text), [], `${path} names an unknown argument-shaped token`);
  }
  assert.deepEqual(unknownSnakeCaseTokens("acquire takes `wait_secs`"), ["wait_secs"]);
});

test("agent documentation meets Revision 26 word caps", () => {
  const sessionWords = wordCount(DOCUMENTS["SKILL.md"]) + wordCount(DOCUMENTS["rules.md"]);
  const budgetWords = wordCount(DOCUMENTS["references/budget.md"]);
  assert.ok(sessionWords <= 2125, `SKILL.md + rules.md has ${sessionWords} words`);
  assert.ok(budgetWords <= 1150, `references/budget.md has ${budgetWords} words`);
});

test("SKILL.md declares metadata.version v1.2.0", () => {
  const frontmatter = DOCUMENTS["SKILL.md"].match(/^---\r?\n([\s\S]*?)\r?\n---/);
  assert.ok(frontmatter, "SKILL.md frontmatter is missing");
  assert.match(frontmatter[1], /^metadata:\r?\n {2}version: "v1\.2\.0"\r?$/m);
});

test("base workflow docs contain no harness-specific dispatch names", () => {
  const prohibited = [
    ["`Agent` tool", /`Agent`/],
    ["delegate_task", /\bdelegate_task\b/],
    ["spawn_agent", /\bspawn_agent\b/],
    ["orchestrator_capabilities", /\borchestrator_capabilities\b/],
    ["T3", /\bT3\b/i],
    ["Claude Code", /\bClaude Code\b/i],
  ];
  for (const path of ["SKILL.md", "rules.md"]) {
    for (const [label, pattern] of prohibited) {
      assert.doesNotMatch(DOCUMENTS[path], pattern, `${path} contains ${label}`);
    }
  }
});

test("harness adapter notes stay within their word cap", () => {
  const harnessDir = join(SKILL_DIR, "adapters", "harness");
  const folders = readdirSync(harnessDir, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  assert.ok(folders.length > 0);
  for (const folder of folders) {
    const path = join(harnessDir, folder.name, "note.md");
    const words = wordCount(readFileSync(path, "utf8"));
    assert.ok(words <= 220, `${folder.name}/note.md has ${words} words`);
  }
});

test("example preset, registry and detection parse after adapter substitution", () => {
  const temporary = mkdtempSync(join(tmpdir(), "orchestrate-docs-"));
  const presetsDir = join(temporary, "presets");
  const registryPath = join(temporary, "pools.md");
  const previousPresets = process.env.ORCHESTRATE_PRESETS_DIR;
  const previousRegistry = process.env.ORCHESTRATE_REGISTRY;
  mkdirSync(presetsDir);
  const presetText = readFileSync(join(SKILL_DIR, "assets", "preset.example.md"), "utf8");
  const registryText = readFileSync(join(SKILL_DIR, "assets", "pools.example.md"), "utf8")
    .replaceAll("example:provider", "t3:provider");
  const detectText = readFileSync(join(SKILL_DIR, "assets", "detect.example.json"), "utf8");
  writeFileSync(join(presetsDir, "example.md"), presetText);
  writeFileSync(join(presetsDir, "settings-only.md"), `# settings-only\nPlaceholder settings overlay.\n${presetText.slice(presetText.indexOf("\nSETTINGS"))}`);
  writeFileSync(join(presetsDir, "detect.json"), detectText);
  writeFileSync(registryPath, registryText);
  process.env.ORCHESTRATE_PRESETS_DIR = presetsDir;
  process.env.ORCHESTRATE_REGISTRY = registryPath;
  try {
    const registry = loadRegistry();
    const preset = loadPreset("example");
    const settingsOnly = loadPreset("settings-only");
    const detected = detectPreset("provider", "model-core");
    assert.equal(registry.pools[0].pool, "main");
    assert.deepEqual(preset.routes.RECON, ["light", "core"]);
    assert.deepEqual(settingsOnly.routes, {});
    assert.equal(detected.name, "example");
    assert.match(detected.source, /^detected provider\/model-core$/);
  } finally {
    if (previousPresets === undefined) delete process.env.ORCHESTRATE_PRESETS_DIR;
    else process.env.ORCHESTRATE_PRESETS_DIR = previousPresets;
    if (previousRegistry === undefined) delete process.env.ORCHESTRATE_REGISTRY;
    else process.env.ORCHESTRATE_REGISTRY = previousRegistry;
    rmSync(temporary, { recursive: true, force: true });
  }
});
