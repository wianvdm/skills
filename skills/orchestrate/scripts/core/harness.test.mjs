import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { detectHarness, loadAdapters } from "./harness.mjs";

const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HARNESS_DIR = join(SKILL_DIR, "adapters", "harness");

test("harness adapter folders satisfy the JSON and note contract", () => {
  const adapters = loadAdapters(SKILL_DIR);
  const folders = readdirSync(HARNESS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(adapters.map((adapter) => adapter.id), folders);
  assert.equal(new Set(adapters.map((adapter) => adapter.priority)).size, adapters.length);
  for (const adapter of adapters) {
    assert.equal(adapter.id, folders.find((folder) => folder === adapter.id));
    assert.equal(existsSync(adapter.notePath), true);
    assert.ok(readFileSync(adapter.notePath, "utf8").split(/\r?\n/).length <= 25, `${adapter.id} note exceeds 25 lines`);
    assert.ok(adapter.dispatch.paths.length > 0);
    assert.ok(["completion-only", "activity"].includes(adapter.report.profile));
  }
  const generic = adapters.find((adapter) => adapter.id === "generic");
  assert.deepEqual(generic.identify, { clientNames: [], env: [], tools: [] });
  assert.deepEqual(generic.session, { keyEnv: null, toolTimeoutMs: null, waitBudgetMs: 30000 });
  const t3 = adapters.find((adapter) => adapter.id === "t3");
  assert.deepEqual(t3.usage, { reader: "t3" });
  assert.equal(generic.usage.reader, null);
  assert.match(generic.usage.reason, /no per-thread usage/);
  const claudeCode = adapters.find((adapter) => adapter.id === "claude-code");
  assert.equal(claudeCode.session.keyEnv, "CLAUDE_CODE_SESSION_ID");
  assert.equal(claudeCode.dispatch.paths[0].tool, "Agent");
});

test("detectHarness resolves session and surface independently", () => {
  const adapters = loadAdapters(SKILL_DIR);
  const before = JSON.stringify(adapters);
  const cases = [
    {
      name: "Claude client",
      input: { clientName: "claude-code", env: {} },
      expected: { session: "claude-code", surface: "claude-code", source: "client", surfaceSource: "client", warnings: [] },
    },
    {
      name: "unknown client",
      input: { clientName: "unknown", env: {} },
      expected: { session: "generic", surface: "generic", source: "generic", surfaceSource: "generic", warnings: [] },
    },
    {
      name: "T3 entrypoint over Claude client",
      input: { clientName: "claude-code", env: { CLAUDE_CODE_ENTRYPOINT: "t3-code" } },
      expected: { session: "claude-code", surface: "t3", source: "client", surfaceSource: "env", warnings: [] },
    },
    {
      name: "T3 thread over legacy Claude pin",
      input: { argvHarness: "claude-code", clientName: "claude-code", env: { T3CODE_THREAD_ID: "thread-1" } },
      expected: { session: "claude-code", surface: "t3", source: "argv", surfaceSource: "env", warnings: [] },
    },
    {
      name: "T3 client with a matching surface rule",
      input: { clientName: "t3-code", env: { T3CODE_THREAD_ID: "thread-1" } },
      expected: { session: "t3", surface: "t3", source: "client", surfaceSource: "env", warnings: [] },
    },
    {
      name: "generic pin beats Claude client",
      input: { argvHarness: "generic", clientName: "claude-code", env: {} },
      expected: { session: "generic", surface: "generic", source: "argv", surfaceSource: "argv", warnings: [] },
    },
    {
      name: "unknown pin warns and falls back",
      input: { argvHarness: "missing", clientName: "claude-code", env: {} },
      expected: { session: "generic", surface: "generic", source: "argv", surfaceSource: "argv", warnings: ["unknown harness missing, falling back to generic"] },
    },
  ];
  for (const { name, input, expected } of cases) {
    const detected = detectHarness({ ...input, adapters });
    assert.deepEqual({
      session: detected.session.id,
      surface: detected.surface.id,
      source: detected.source,
      surfaceSource: detected.surfaceSource,
      warnings: detected.warnings,
    }, expected, name);
  }
  assert.equal(JSON.stringify(adapters), before);
});
