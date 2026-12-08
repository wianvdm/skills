import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { compareVersions, discoverCatalogue, filterOptions, parseModelId, parseModelSpec, resolveModelRow } from "./discovery.mjs";

const PARSE_VECTORS = [
  ["claude-opus-5-5", "opus", "5.5", null],
  ["claude-fable-5-2", "fable", "5.2", null],
  ["claude-opus-5", "opus", "5", null],
  ["claude-opus-4-6-20251117", "opus", "4.6", "20251117"],
  ["claude-haiku-4-5", "haiku", "4.5", null],
  ["gemini-4-hydrogen", "hydrogen", "4", null],
  ["gemini-4-carbon", "carbon", "4", null],
  ["gemini-pro-orchestrator-neon", "pro-orchestrator-neon", null, null],
  ["kimi-coding/k3.1-pro", "k-pro", "3.1", null],
  ["kimi-coding/k3", "k", "3", null],
  ["kimi-coding/k3-256k", "k-256k", "3", null],
  ["kimi-coding/k3.1-pro-highspeed", "k-pro-highspeed", "3.1", null],
  ["kimi-coding/kimi-for-coding", "for-coding", null, null],
  ["default", "default", null, null],
  ["gpt-5.1-codex", "codex", "5.1", null],
  ["opus", "opus", null, null],
];

for (const [id, family, version, snapshot] of PARSE_VECTORS) {
  test(`parseModelId reads ${id}`, () => {
    assert.deepEqual(parseModelId(id), { family, version, snapshot });
  });
}

test("parseModelId lowercases and keeps a lone vendor token as the family", () => {
  assert.deepEqual(parseModelId("Claude-Opus-5-5"), { family: "opus", version: "5.5", snapshot: null });
  assert.deepEqual(parseModelId("claude"), { family: "claude", version: null, snapshot: null });
});

test("compareVersions compares numerically per part with missing parts as zero", () => {
  const compare = (left, right) => compareVersions(parseModelId(left), parseModelId(right));
  assert.equal(compare("claude-opus-5", "claude-opus-5.0"), 0);
  assert.equal(compare("claude-opus-5-10", "claude-opus-5-9"), 1);
  assert.equal(compare("claude-opus-5-5", "claude-opus-5-10"), -1);
  assert.equal(compare("claude-opus-5-5", "claude-opus-5"), 1);
});

test("compareVersions breaks a version tie by snapshot, then prefers the undated id", () => {
  const compare = (left, right) => compareVersions(parseModelId(left), parseModelId(right));
  assert.equal(compare("claude-opus-4-6-20251201", "claude-opus-4-6-20251117"), 1);
  assert.equal(compare("claude-opus-4-6-20251117", "claude-opus-4-6-20251201"), -1);
  assert.equal(compare("claude-opus-4-6", "claude-opus-4-6-20251201"), 1);
  assert.equal(compare("claude-opus-4-6-20251201", "claude-opus-4-6"), -1);
  assert.equal(compare("claude-opus-4-6", "claude-opus-4-6"), 0);
});

test("parseModelSpec classifies a cell without @ as bare text", () => {
  assert.deepEqual(parseModelSpec("opus"), { kind: "bare", text: "opus" });
  assert.deepEqual(parseModelSpec("claude-opus-5-5"), { kind: "bare", text: "claude-opus-5-5" });
  assert.deepEqual(parseModelSpec("kimi-coding/k3.1-pro"), { kind: "bare", text: "kimi-coding/k3.1-pro" });
});

test("parseModelSpec reads each constraint form", () => {
  assert.deepEqual(parseModelSpec("opus@latest"), { kind: "constraint", family: "opus", constraint: { type: "latest" } });
  assert.deepEqual(parseModelSpec("opus@>=5.5"), { kind: "constraint", family: "opus", constraint: { type: "min", version: "5.5" } });
  assert.deepEqual(parseModelSpec("opus@>=5"), { kind: "constraint", family: "opus", constraint: { type: "min", version: "5" } });
  assert.deepEqual(parseModelSpec("Opus@5.5"), { kind: "constraint", family: "opus", constraint: { type: "exact", version: "5.5" } });
});

test("parseModelSpec rejects malformed constraints", () => {
  for (const cell of ["opus@>5", "@latest", "opus@", "opus@>=", "opus@x", "opus5@latest", "opus@>=5.", "opus@5.5.x"]) {
    assert.throws(() => parseModelSpec(cell), /model "/, cell);
  }
});

const CLAUDE_CATALOGUE = {
  source: "t3",
  checked_at: "2026-12-07T10:00:00.000Z",
  kind: "catalogue",
  models: [
    { id: "claude-opus-5-5", aliases: ["opus", "opus-5.5", "claude-opus-5.5"], options: { effort: ["low", "high"] } },
    { id: "claude-opus-5-6", aliases: [], options: {} },
    { id: "claude-opus-4-6", aliases: ["claude-opus-4-6-20251117"], options: {} },
    { id: "claude-sonnet-5-5", aliases: ["sonnet"], options: {} },
    { id: "claude-fable-5-2", aliases: [], options: {} },
  ],
};
const row = (model) => ({ alias: "a", pool: "main", provider: "claudeAgent", model, options: "effort=high", tier: 1 });

test("resolveModelRow leaves a row untouched when the provider was not discovered", () => {
  const input = row("opus");
  assert.equal(resolveModelRow(input, null), input);
  assert.equal(resolveModelRow(input, undefined), input);
});

test("resolveModelRow resolves a family to its newest member, ignoring a stale alias", () => {
  const resolved = resolveModelRow(row("opus"), CLAUDE_CATALOGUE);
  assert.equal(resolved.model, "claude-opus-5-6");
  assert.equal(resolved.model_spec, "opus");
  assert.deepEqual(resolved.resolution, { source: "t3", kind: "family" });
  assert.equal(resolved.unavailable, undefined);
  assert.equal(resolved.pool, "main");
});

test("resolveModelRow treats @latest like a bare family", () => {
  const resolved = resolveModelRow(row("opus@latest"), CLAUDE_CATALOGUE);
  assert.equal(resolved.model, "claude-opus-5-6");
  assert.equal(resolved.model_spec, "opus@latest");
  assert.equal(resolved.resolution.kind, "family");
});

test("resolveModelRow applies a minimum-version constraint", () => {
  assert.equal(resolveModelRow(row("opus@>=5.5"), CLAUDE_CATALOGUE).model, "claude-opus-5-6");
  assert.equal(resolveModelRow(row("opus@>=5.6"), CLAUDE_CATALOGUE).model, "claude-opus-5-6");
  const none = resolveModelRow(row("opus@>=5.7"), CLAUDE_CATALOGUE);
  assert.equal(none.unavailable, "not discovered");
  assert.equal(none.model, "opus@>=5.7");
});

test("resolveModelRow applies an exact-version constraint", () => {
  const resolved = resolveModelRow(row("opus@5.5"), CLAUDE_CATALOGUE);
  assert.equal(resolved.model, "claude-opus-5-5");
  assert.equal(resolveModelRow(row("opus@5"), CLAUDE_CATALOGUE).unavailable, "not discovered");
});

test("resolveModelRow keeps an offered pin and notes a newer family member", () => {
  const resolved = resolveModelRow(row("claude-opus-5-5"), CLAUDE_CATALOGUE);
  assert.equal(resolved.model, "claude-opus-5-5");
  assert.deepEqual(resolved.resolution, { source: "t3", kind: "pin", note: "newer claude-opus-5-6 available" });
});

test("resolveModelRow keeps the newest pin without a note", () => {
  const resolved = resolveModelRow(row("claude-opus-5-6"), CLAUDE_CATALOGUE);
  assert.deepEqual(resolved.resolution, { source: "t3", kind: "pin" });
});

test("resolveModelRow resolves an alias pin to its model", () => {
  const resolved = resolveModelRow(row("claude-opus-4-6-20251117"), CLAUDE_CATALOGUE);
  assert.equal(resolved.model, "claude-opus-4-6");
  assert.equal(resolved.resolution.kind, "pin");
  assert.match(resolved.resolution.note, /newer claude-opus-5-6 available/);
});

test("resolveModelRow falls back from a stale pin to the family with a warning note", () => {
  const resolved = resolveModelRow(row("claude-opus-4-1"), CLAUDE_CATALOGUE);
  assert.equal(resolved.model, "claude-opus-5-6");
  assert.equal(resolved.model_spec, "claude-opus-4-1");
  assert.equal(resolved.resolution.kind, "pin");
  assert.equal(resolved.resolution.note, "pinned claude-opus-4-1 not offered by claudeAgent; using claude-opus-5-6 (family opus)");
});

test("resolveModelRow marks a family absent from a discovered provider unavailable", () => {
  const resolved = resolveModelRow(row("haiku"), CLAUDE_CATALOGUE);
  assert.equal(resolved.unavailable, "not discovered");
  assert.equal(resolved.model, "haiku");
  assert.equal(resolved.model_spec, "haiku");
  assert.equal(resolved.resolution.source, "t3");
});

test("resolveModelRow marks every cell unavailable when the provider offers nothing", () => {
  const disabled = { source: "t3", checked_at: null, kind: "catalogue", models: [], reason: "disabled" };
  const resolved = resolveModelRow(row("opus"), disabled);
  assert.equal(resolved.unavailable, "not discovered");
  assert.equal(resolved.resolution.note, "provider disabled");
});

test("resolveModelRow matches namespaced pins and letter-prefixed families", () => {
  const kimi = {
    source: "t3",
    checked_at: null,
    kind: "catalogue",
    models: [
      { id: "kimi-coding/k3.1-pro", aliases: [], options: {} },
      { id: "kimi-coding/k3", aliases: [], options: {} },
      { id: "kimi-coding/k3-256k", aliases: [], options: {} },
    ],
  };
  const pinned = resolveModelRow({ ...row("kimi-coding/k3"), provider: "pi" }, kimi);
  assert.equal(pinned.model, "kimi-coding/k3");
  assert.equal(pinned.resolution.note, undefined);
  assert.equal(resolveModelRow({ ...row("k-pro@>=3.1"), provider: "pi" }, kimi).model, "kimi-coding/k3.1-pro");
  assert.equal(resolveModelRow({ ...row("k@>=3"), provider: "pi" }, kimi).model, "kimi-coding/k3");
  assert.equal(resolveModelRow({ ...row("k"), provider: "pi" }, kimi).model, "kimi-coding/k3");
});

const ALIAS_CATALOGUE = {
  source: "claude-code",
  checked_at: null,
  kind: "aliases",
  models: ["opus", "sonnet", "haiku", "fable"].map((id) => ({ id, aliases: [id], options: {} })),
};

test("resolveModelRow passes a family through an alias catalogue unchanged", () => {
  const resolved = resolveModelRow(row("opus"), ALIAS_CATALOGUE);
  assert.equal(resolved.model, "opus");
  assert.deepEqual(resolved.resolution, { source: "claude-code", kind: "family" });
});

test("resolveModelRow warns that an alias catalogue cannot check a constraint", () => {
  const resolved = resolveModelRow(row("opus@>=5.5"), ALIAS_CATALOGUE);
  assert.equal(resolved.model, "opus");
  assert.equal(resolved.model_spec, "opus@>=5.5");
  assert.equal(resolved.resolution.note, "constraint unchecked: harness resolves opus");
});

test("resolveModelRow replaces an alias by the concrete id the catalogue maps it to", () => {
  const mapped = { ...ALIAS_CATALOGUE, models: [{ id: "claude-opus-5-5", aliases: ["opus"], options: {} }, ...ALIAS_CATALOGUE.models.slice(1)] };
  const resolved = resolveModelRow(row("opus"), mapped);
  assert.equal(resolved.model, "claude-opus-5-5");
  assert.equal(resolved.model_spec, "opus");
});

test("resolveModelRow leaves an unknown pin literal under an alias catalogue", () => {
  const input = row("claude-opus-4-1");
  assert.equal(resolveModelRow(input, ALIAS_CATALOGUE), input);
});

test("resolveModelRow marks an unmatched bare family unavailable under an alias catalogue", () => {
  const resolved = resolveModelRow(row("mistyped"), ALIAS_CATALOGUE);
  assert.equal(resolved.unavailable, "not discovered");
  assert.equal(resolved.model, "mistyped");
  assert.equal(resolved.model_spec, "mistyped");
  assert.equal(resolved.resolution.kind, "family");
});

test("filterOptions keeps offered select and explicit boolean options", () => {
  const offered = { effort: ["low", "high"], fast: "boolean" };
  assert.deepEqual(filterOptions("effort=high, fast=true", offered), { options: "effort=high, fast=true", dropped: [] });
  assert.deepEqual(filterOptions("effort=low, fast", offered), { options: "effort=low", dropped: ["fast"] });
});

test("filterOptions drops unknown keys and values", () => {
  const offered = { effort: ["low", "high"], fast: "boolean" };
  assert.deepEqual(filterOptions("effort=ultra, fast=maybe, thinking=high", offered), { options: "", dropped: ["effort=ultra", "fast=maybe", "thinking=high"] });
  assert.deepEqual(filterOptions("effort=low,thinking=high", offered), { options: "effort=low", dropped: ["thinking=high"] });
});

test("filterOptions leaves options untouched without descriptors or options", () => {
  assert.deepEqual(filterOptions("effort=ultra", {}), { options: "effort=ultra", dropped: [] });
  assert.deepEqual(filterOptions("effort=ultra", undefined), { options: "effort=ultra", dropped: [] });
  assert.deepEqual(filterOptions("", { effort: ["low"] }), { options: "", dropped: [] });
  assert.deepEqual(filterOptions("-", { effort: ["low"] }), { options: "-", dropped: [] });
});

function contextFor(adapterDir) {
  return { adapterDir, warnings: [], now: Date.now() };
}

function writeAdapter(dir, name, body) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${name}.mjs`), body, "utf8");
}

test("discoverCatalogue asks adapters in priority order, once per provider, and keeps answers only", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "discovery-")), "adapters");
  writeAdapter(dir, "t3", `
    export async function discover(provider) {
      globalThis.__t3Calls = [...(globalThis.__t3Calls ?? []), provider];
      return provider === "known" ? { source: "t3", checked_at: null, kind: "catalogue", models: [{ id: "m-1", aliases: [], options: {} }] } : null;
    }`);
  writeAdapter(dir, "claude-code", `
    export async function discover(provider) {
      return provider === "fallback" ? { source: "claude-code", checked_at: null, kind: "aliases", models: [{ id: "opus", aliases: ["opus"], options: {} }] } : null;
    }`);
  globalThis.__t3Calls = [];
  const context = contextFor(dir);
  const found = await discoverCatalogue(context, ["known", "known", "fallback", "nobody", ""]);
  assert.deepEqual([...found.keys()].sort(), ["fallback", "known"]);
  assert.equal(found.get("known").source, "t3");
  assert.equal(found.get("fallback").source, "claude-code");
  assert.deepEqual([...globalThis.__t3Calls].sort(), ["fallback", "known", "nobody"]);
  assert.deepEqual(context.warnings, []);
  delete globalThis.__t3Calls;
});

test("discoverCatalogue skips adapters without a discover export and missing adapters", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "discovery-")), "adapters");
  writeAdapter(dir, "t3", "export async function readUsage() { return null; }");
  const context = contextFor(dir);
  const found = await discoverCatalogue(context, ["a"]);
  assert.equal(found.size, 0);
  assert.deepEqual(context.warnings, []);
});

test("discoverCatalogue warns and ignores an adapter that throws, times out or returns a bad shape", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "discovery-")), "adapters");
  writeAdapter(dir, "t3", `
    export async function discover(provider) {
      if (provider === "boom") throw new Error("cache exploded");
      if (provider === "slow") return new Promise(() => {});
      return { source: "t3", models: "nope" };
    }`);
  const context = { ...contextFor(dir), adapterTimeoutMs: 30 };
  const found = await discoverCatalogue(context, ["boom", "slow", "shape"]);
  assert.equal(found.size, 0);
  assert.equal(context.warnings.length, 3);
  assert.ok(context.warnings.some((warning) => /boom.*cache exploded/.test(warning)));
  assert.ok(context.warnings.some((warning) => /slow.*timed out/.test(warning)));
  assert.ok(context.warnings.some((warning) => /shape.*invalid/.test(warning)));
});
