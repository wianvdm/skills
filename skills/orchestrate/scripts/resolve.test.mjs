import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  AskUser,
  DEFAULT_SETTINGS,
  detectPreset,
  listPresets,
  loadBasePreset,
  loadPreset,
  loadRegistry,
  parseArguments,
  parseUsageSource,
  presetHash,
  presetSettingsOf,
  resolvePresetName,
  resolvedSnapshot,
} from "./resolve.mjs";
import { assertSafeTestPath } from "./test-support.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));
const REAL_ROOT = join(SCRIPTS_DIR, "..");
const ADAPTERS_DIR = join(REAL_ROOT, "adapters");
const SHIPPED_ADAPTER = (existsSync(ADAPTERS_DIR) ? readdirSync(ADAPTERS_DIR) : []).find((file) => file.endsWith(".mjs") && !file.endsWith(".test.mjs"))?.slice(0, -".mjs".length);

const VALID_REGISTRY = `# pools
Fixture registry.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | 1 | - | Only pool. |
| metered | 2 | ${SHIPPED_ADAPTER}:inst/five_hour?,seven_day | Metered pool. |

MODEL WINDOWS
| Pool | Model | Usage |
| :--- | :--- | :--- |
| metered | demo | ${SHIPPED_ADAPTER}:inst/demo-weekly |
`;

const VALID_PRESET = `# demo
A demo preset.

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| main | ok | Only pool. |
| metered | save | Metered. |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
| a | main | prov | demo/model | | |

ROUTES
| Role | Order |
| :--- | :--- |
| [RECON] | a |
| [RUNNER] | a |
| [UNIT] | a |
| [FEATURE] | a |
| [ARCH] | a |
| [REVIEW] | a |
| [JUDGE] | a |
`;

function cliEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("ORCHESTRATE_")));
}

// A temp presets dir keeps fixture runs off the real presets.
function makeFixtures({ registry = VALID_REGISTRY, presets = { demo: VALID_PRESET }, detect = "[]" } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "resolve-presets-"));
  if (registry !== null) writeFileSync(join(dir, "pools.md"), registry, "utf8");
  if (detect !== null) writeFileSync(join(dir, "detect.json"), detect, "utf8");
  for (const [name, text] of Object.entries(presets)) writeFileSync(join(dir, `${name}.md`), text, "utf8");
  return dir;
}

function withPresetsDir(dir, fn, registry = join(dir, "pools.md")) {
  const previous = { presets: process.env.ORCHESTRATE_PRESETS_DIR, registry: process.env.ORCHESTRATE_REGISTRY };
  assertSafeTestPath(dir, "ORCHESTRATE_PRESETS_DIR");
  assertSafeTestPath(registry, "ORCHESTRATE_REGISTRY");
  process.env.ORCHESTRATE_PRESETS_DIR = dir;
  process.env.ORCHESTRATE_REGISTRY = registry;
  try {
    return fn();
  } finally {
    restoreEnv("ORCHESTRATE_PRESETS_DIR", previous.presets);
    restoreEnv("ORCHESTRATE_REGISTRY", previous.registry);
  }
}

function restoreEnv(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

// A temp skill root with fixture presets keeps CLI runs off the real presets.
function makeSkillScript({ configured = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), "resolve-skill-"));
  mkdirSync(join(root, "scripts", "core"), { recursive: true });
  cpSync(join(SCRIPTS_DIR, "resolve.mjs"), join(root, "scripts", "resolve.mjs"));
  cpSync(join(SCRIPTS_DIR, "core", "discovery.mjs"), join(root, "scripts", "core", "discovery.mjs"));
  cpSync(join(REAL_ROOT, "schemas"), join(root, "schemas"), { recursive: true });
  if (existsSync(ADAPTERS_DIR)) cpSync(ADAPTERS_DIR, join(root, "adapters"), { recursive: true });
  if (configured) {
    mkdirSync(join(root, "presets"));
    writeFileSync(join(root, "pools.md"), VALID_REGISTRY, "utf8");
    writeFileSync(join(root, "presets", "detect.json"), "[]", "utf8");
    writeFileSync(join(root, "presets", "default.md"), VALID_PRESET, "utf8");
    writeFileSync(join(root, "presets", "anthropic.md"), VALID_PRESET, "utf8");
  }
  return join(root, "scripts", "resolve.mjs");
}

// Two fixture presets, so preset parsing never depends on the shipped presets.
function parseFixtureArguments(argv) {
  return withPresetsDir(makeFixtures({ presets: { demo: VALID_PRESET, default: VALID_PRESET } }), () => parseArguments(argv));
}

test("consumes preset and mode in either order, case-insensitive", () => {
  const presetFirst = parseFixtureArguments(["DEMO", "Fast", "refactor", "auth"]);
  assert.equal(presetFirst.preset, "demo");
  assert.equal(presetFirst.mode, "fast");
  assert.equal(presetFirst.argsCount, 2);

  const modeFirst = parseFixtureArguments(["fast", "demo"]);
  assert.equal(modeFirst.preset, "demo");
  assert.equal(modeFirst.mode, "fast");
  assert.equal(modeFirst.argsCount, 2);
});

test("an unknown first word starts the task and resolves the default preset", () => {
  const parsed = parseFixtureArguments(["refactor", "auth"]);
  assert.equal(parsed.preset, null);
  assert.equal(parsed.mode, null);
  assert.equal(parsed.argsCount, 0);
});

test("stops consuming at the first task word", () => {
  const parsed = parseFixtureArguments(["demo", "refactor", "fast"]);
  assert.equal(parsed.preset, "demo");
  assert.equal(parsed.mode, null);
  assert.equal(parsed.argsCount, 1);
});

test("a second mode is still an ASK", () => {
  assert.throws(() => parseFixtureArguments(["fast", "cheap"]), /Two modes given/);
});

test("a second preset is still an ASK", () => {
  assert.throws(() => parseFixtureArguments(["demo", "default"]), /Two presets given/);
});

test("a quoted preset-and-mode argument is an ASK to split the words", () => {
  assert.throws(() => parseFixtureArguments(["demo fast"]), /Pass each word as its own argument: demo fast\./);
  assert.throws(() => parseFixtureArguments(["Fast  demo"]), /Pass each word as its own argument: Fast demo\./);
});

test("every ASK from argument parsing is an exported AskUser", () => {
  for (const argv of [["fast", "cheap"], ["demo", "default"], ["demo fast"]]) {
    assert.throws(() => parseFixtureArguments(argv), (error) => error instanceof AskUser);
  }
});

test("a quoted task sentence without a leading preset or mode stays task text", () => {
  const parsed = parseFixtureArguments(["refactor auth"]);
  assert.equal(parsed.preset, null);
  assert.equal(parsed.mode, null);
  assert.equal(parsed.argsCount, 0);
});

test("detects the preset by provider and by modelPrefix", () => {
  const dir = makeFixtures({ presets: { "detected-a": VALID_PRESET, codex: VALID_PRESET, anthropic: VALID_PRESET } });
  writeFileSync(join(dir, "detect.json"), JSON.stringify([
    { provider: "provider-a", preset: "detected-a" },
    { modelPrefix: "gpt-", preset: "codex" },
    { modelPrefix: "claude-", preset: "anthropic" },
  ]), "utf8");
  withPresetsDir(dir, () => {
    assert.deepEqual(detectPreset("provider-a", null), {
      name: "detected-a",
      source: "detected provider-a",
    });
    assert.deepEqual(detectPreset(null, "gpt-5"), {
      name: "codex",
      source: "detected gpt-5",
    });
    assert.deepEqual(detectPreset(null, "claude-sonnet-5"), {
      name: "anthropic",
      source: "detected claude-sonnet-5",
    });
    assert.equal(detectPreset("unknown", null), null);
  });
});

test("an empty presets directory falls through to base", () => {
  withPresetsDir(makeFixtures({ presets: {} }), () => {
    assert.deepEqual(listPresets(), []);
    assert.deepEqual(resolvePresetName({}), { name: "base", source: "base" });
  });
});

test("an explicitly missing presets directory names ORCHESTRATE_PRESETS_DIR", () => {
  const dir = makeFixtures();
  const missing = join(dir, "missing");
  withPresetsDir(missing, () => {
    assert.throws(listPresets, /ORCHESTRATE_PRESETS_DIR does not exist/);
  }, join(dir, "pools.md"));
});

test("an explicitly missing registry names ORCHESTRATE_REGISTRY", () => {
  const dir = makeFixtures();
  const missing = join(dir, "missing-pools.md");
  withPresetsDir(dir, () => {
    assert.throws(loadRegistry, /ORCHESTRATE_REGISTRY does not exist/);
  }, missing);
});

test("preset names and filenames match case-insensitively", () => {
  const dir = makeFixtures({ presets: { UPPER: VALID_PRESET } });
  withPresetsDir(dir, () => {
    assert.equal(parseArguments(["upper"]).preset, "UPPER");
    assert.equal(loadPreset("upper").name, "UPPER");
  });
});

test("detection beats default and a detection miss reaches default", () => {
  const dir = makeFixtures({
    presets: { default: VALID_PRESET, detected: VALID_PRESET },
    detect: JSON.stringify([{ provider: "fixture", preset: "DETECTED" }]),
  });
  withPresetsDir(dir, () => {
    assert.deepEqual(resolvePresetName({ provider: "fixture", model: "model" }), {
      name: "detected",
      source: "detected fixture/model",
    });
    assert.deepEqual(resolvePresetName({ provider: "other", model: "model" }), {
      name: "default",
      source: "default",
    });
  });
});

test("missing and empty detection files fall through to default or base", () => {
  for (const detect of [null, "[]"]) {
    const withDefault = makeFixtures({ presets: { default: VALID_PRESET }, detect });
    withPresetsDir(withDefault, () => {
      assert.deepEqual(resolvePresetName({ provider: "other", model: "model" }), { name: "default", source: "default" });
    });
    const withoutDefault = makeFixtures({ presets: {}, detect });
    withPresetsDir(withoutDefault, () => {
      assert.deepEqual(resolvePresetName({ provider: "other", model: "model" }), { name: "base", source: "base" });
    });
  }
});

test("malformed detection names detect.json", () => {
  const dir = makeFixtures({ detect: "{not json" });
  withPresetsDir(dir, () => {
    assert.throws(() => resolvePresetName({ provider: "fixture", model: "model" }), /detect\.json/);
  });
});

test("detection mapped to a missing preset still asks", () => {
  const dir = makeFixtures({
    presets: { default: VALID_PRESET },
    detect: JSON.stringify([{ provider: "fixture", preset: "missing" }]),
  });
  withPresetsDir(dir, () => {
    assert.throws(
      () => resolvePresetName({ provider: "fixture", model: "model" }),
      (error) => error instanceof AskUser && /detect\.json maps to "missing"/.test(error.message),
    );
  });
});

test("parseUsageSource returns null for '-' and parses windows with optional '?'", () => {
  assert.equal(parseUsageSource("-"), null);
  assert.deepEqual(parseUsageSource("t3:inst/five_hour?,seven_day"), {
    adapter: "t3",
    source: "inst",
    windows: [
      { id: "five_hour", optional: true },
      { id: "seven_day", optional: false },
    ],
  });
});

test("parseUsageSource throws on text outside the adapter:source/window grammar", () => {
  for (const usage of ["Up:x/y", "up:x", "up:x/y z", "up:a/b/c", "up:x/y,", "up:x/?"]) {
    assert.throws(() => parseUsageSource(usage), /unknown (Usage|window)/, usage);
  }
});

test("loadRegistry parses pools and model windows", { skip: !SHIPPED_ADAPTER }, () => {
  const registry = withPresetsDir(makeFixtures(), loadRegistry);
  assert.deepEqual(registry.pools, [
    { pool: "main", cap: 1, usage: null, notes: "Only pool." },
    {
      pool: "metered",
      cap: 2,
      usage: {
        adapter: SHIPPED_ADAPTER,
        source: "inst",
        windows: [
          { id: "five_hour", optional: true },
          { id: "seven_day", optional: false },
        ],
      },
      notes: "Metered pool.",
    },
  ]);
  assert.deepEqual(registry.modelWindows, [
    {
      pool: "metered",
      model: "demo",
      usage: { adapter: SHIPPED_ADAPTER, source: "inst", windows: [{ id: "demo-weekly", optional: false }] },
    },
  ]);
});

test("loadRegistry works without the optional MODEL WINDOWS section", { skip: !SHIPPED_ADAPTER }, () => {
  const registry = withPresetsDir(makeFixtures({ registry: VALID_REGISTRY.split("MODEL WINDOWS")[0] }), loadRegistry);
  assert.deepEqual(registry.modelWindows, []);
  assert.equal(registry.pools.length, 2);
});

test("loadRegistry rejects a bad cap, a duplicate pool, and an unknown adapter", { skip: !SHIPPED_ADAPTER }, () => {
  const badCap = VALID_REGISTRY.replace("| main | 1 |", "| main | 0 |");
  assert.throws(() => withPresetsDir(makeFixtures({ registry: badCap }), loadRegistry), /pool "main": cap "0" is not a positive integer/);

  const duplicate = VALID_REGISTRY.replace("| metered | 2 |", "| main | 2 |");
  assert.throws(() => withPresetsDir(makeFixtures({ registry: duplicate }), loadRegistry), /duplicate pool "main"/);

  const badAdapter = VALID_REGISTRY.replaceAll(`${SHIPPED_ADAPTER}:`, "nope:");
  assert.throws(() => withPresetsDir(makeFixtures({ registry: badAdapter }), loadRegistry), /unknown adapter nope/);
});

test("loadRegistry validates MODEL WINDOWS rows", { skip: !SHIPPED_ADAPTER }, () => {
  const unknownPool = VALID_REGISTRY.replace("| metered | demo |", "| nowhere | demo |");
  assert.throws(() => withPresetsDir(makeFixtures({ registry: unknownPool }), loadRegistry), /MODEL WINDOWS pool "nowhere" not in POOLS/);

  const badUsage = VALID_REGISTRY.replace(`${SHIPPED_ADAPTER}:inst/demo-weekly`, "bad grammar");
  assert.throws(() => withPresetsDir(makeFixtures({ registry: badUsage }), loadRegistry), /unknown Usage "bad grammar"/);
});

test("the base preset is advisory with no routing and full default settings", () => {
  const base = loadBasePreset();
  assert.equal(base.name, "base");
  assert.deepEqual(base.pools, []);
  assert.deepEqual(base.models, []);
  assert.deepEqual(base.routes, {});
  assert.deepEqual(base.settings, presetSettingsOf(DEFAULT_SETTINGS));
});

test("loadPreset returns the validated preset shape", { skip: !SHIPPED_ADAPTER }, () => {
  const preset = withPresetsDir(makeFixtures(), () => loadPreset("demo"));
  assert.equal(preset.name, "demo");
  assert.equal(preset.description, "A demo preset.");
  assert.deepEqual(preset.pools, [
    { pool: "main", level: "ok", ahead: "-" },
    { pool: "metered", level: "save", ahead: "-" },
  ]);
  assert.deepEqual(preset.models, [{ alias: "a", pool: "main", provider: "prov", model: "demo/model", options: "", tier: 3 }]);
  assert.deepEqual(preset.routes.RECON, ["a"]);
  assert.equal(Object.keys(preset.routes).length, 7);
});

test("loadPreset rejects a pool missing from the registry", { skip: !SHIPPED_ADAPTER }, () => {
  const preset = VALID_PRESET.replace("| main | ok |", "| nowhere | ok |").replace("| a | main |", "| a | nowhere |");
  assert.throws(
    () => withPresetsDir(makeFixtures({ presets: { demo: preset } }), () => loadPreset("demo")),
    /Preset "demo" is invalid:[\s\S]*pool "nowhere" not in registry/,
  );
});

test("loadPreset rejects a MODELS pool missing from the preset POOLS", { skip: !SHIPPED_ADAPTER }, () => {
  const preset = VALID_PRESET.replace("| a | main |", "| a | metered-extra |");
  assert.throws(
    () => withPresetsDir(makeFixtures({ presets: { demo: preset } }), () => loadPreset("demo")),
    /alias a: pool "metered-extra" not in POOLS/,
  );
});

test("loadPreset rejects an unknown level, a missing route, and unknown aliases", { skip: !SHIPPED_ADAPTER }, () => {
  const badLevel = VALID_PRESET.replace("| main | ok |", "| main | plenty |");
  assert.throws(() => withPresetsDir(makeFixtures({ presets: { demo: badLevel } }), () => loadPreset("demo")), /unknown level "plenty"/);

  const missingRoute = VALID_PRESET.replace("| [JUDGE] | a |\n", "");
  assert.throws(() => withPresetsDir(makeFixtures({ presets: { demo: missingRoute } }), () => loadPreset("demo")), /no route for \[JUDGE\]/);

  const badAlias = VALID_PRESET.replace("| [RECON] | a |", "| [RECON] | ghost |");
  assert.throws(() => withPresetsDir(makeFixtures({ presets: { demo: badAlias } }), () => loadPreset("demo")), /unknown aliases ghost/);
});

test("listPresets excludes the pools.md registry", () => {
  assert.deepEqual(withPresetsDir(makeFixtures(), listPresets), ["demo"]);
});

test("zero-config CLI resolves base without a presets directory or registry", () => {
  const run = spawnSync(process.execPath, [makeSkillScript({ configured: false })], { encoding: "utf8", env: cliEnv() });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.ok(run.stdout.startsWith("orchestrate: preset base (base), mode balanced (default)\nARGS: 0\n"));
});

test("ORCHESTRATE_PRESETS_DIR points the CLI at fixture presets", { skip: !SHIPPED_ADAPTER }, () => {
  const dir = makeFixtures();
  const env = { ...cliEnv(), ORCHESTRATE_PRESETS_DIR: dir, ORCHESTRATE_REGISTRY: join(dir, "pools.md") };
  const run = spawnSync(process.execPath, [join(SCRIPTS_DIR, "resolve.mjs"), "demo"], { encoding: "utf8", env });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.match(run.stdout, /^orchestrate: preset demo \(argument\), mode balanced \(default\)\nARGS: 1\n/);
  assert.match(run.stdout, /REGISTRY\n\| Pool \| Cap \| Usage \|/);
  assert.match(run.stdout, /MODEL WINDOWS\n\| Pool \| Model \| Usage \|/);
});

test("every fixture preset resolves with exit 0", () => {
  const dir = makeFixtures({ presets: { demo: VALID_PRESET, other: VALID_PRESET } });
  const env = { ...cliEnv(), ORCHESTRATE_PRESETS_DIR: dir, ORCHESTRATE_REGISTRY: join(dir, "pools.md") };
  for (const name of withPresetsDir(dir, listPresets)) {
    const run = spawnSync(process.execPath, [join(SCRIPTS_DIR, "resolve.mjs"), name], { encoding: "utf8", env });
    assert.equal(run.status, 0, `${name}: ${run.stdout}${run.stderr}`);
  }
});

test("CLI exits 2 with the split-words ASK for a quoted preset and mode", () => {
  const ask = spawnSync(process.execPath, [makeSkillScript(), "anthropic fast"], { encoding: "utf8", env: cliEnv() });
  assert.equal(ask.status, 2);
  assert.match(ask.stdout, /^ASK: Pass each word as its own argument: anthropic fast\./);
});

test("CLI prints header, ARGS line, and tables with exit 0; duplicate modes exit 2", { skip: !SHIPPED_ADAPTER }, () => {
  const script = makeSkillScript();
  const ok = spawnSync(process.execPath, [script], { encoding: "utf8", env: cliEnv() });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /^orchestrate: preset default \(default\), mode balanced \(default\)\nARGS: 0\n\nPOOLS\n/);

  const ask = spawnSync(process.execPath, [script, "fast", "cheap"], { encoding: "utf8", env: cliEnv() });
  assert.equal(ask.status, 2);
  assert.match(ask.stdout, /^ASK: Two modes given/);
});

test("R17 entry points: resolve.mjs runs through a linked scripts directory", { skip: !SHIPPED_ADAPTER }, (t) => {
  const script = makeSkillScript();
  const root = mkdtempSync(join(tmpdir(), "resolve-link-"));
  const linked = join(root, "linked-scripts");
  try {
    symlinkSync(dirname(script), linked, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    t.skip(`directory link creation is not permitted: ${error.message}`);
    return;
  }
  const direct = spawnSync(process.execPath, [script], { encoding: "utf8", env: cliEnv() });
  const throughLink = spawnSync(process.execPath, [join(linked, "resolve.mjs")], { encoding: "utf8", env: cliEnv() });
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(throughLink.status, direct.status);
  assert.equal(throughLink.stdout, direct.stdout);
  assert.equal(throughLink.stderr, direct.stderr);
  assert.notEqual(throughLink.stdout, "");
});
// ---- Revision 33: settings ----

const SETTINGS_HEADER = "\nSETTINGS\n| Setting | Value | Notes |\n| :--- | :--- | :--- |\n";

function settingsText(rows) {
  return SETTINGS_HEADER + Object.entries(rows).map(([key, value]) => `| ${key} | ${value} | |`).join("\n") + "\n";
}

test("a settings-only preset keeps base advisory dispatch", () => {
  const settingsOnly = `# settings\nSettings only.\n${settingsText({ cheap_share: 4 })}`;
  withPresetsDir(makeFixtures({ presets: { settings: settingsOnly } }), () => {
    const preset = loadPreset("settings");
    assert.deepEqual(preset.pools, []);
    assert.deepEqual(preset.models, []);
    assert.deepEqual(preset.routes, {});
    assert.equal(preset.settings.cheap_share, 4);
  });
});

test("presetHash changes with preset content and registry bytes", () => {
  const dir = makeFixtures();
  withPresetsDir(dir, () => {
    const original = loadPreset("demo");
    const originalHash = presetHash(original);
    writeFileSync(join(dir, "demo.md"), VALID_PRESET.replace("A demo preset.", "Changed preset."), "utf8");
    assert.notEqual(presetHash(loadPreset("demo")), originalHash);
    writeFileSync(join(dir, "demo.md"), VALID_PRESET, "utf8");
    assert.equal(presetHash(loadPreset("demo")), originalHash);
    writeFileSync(join(dir, "pools.md"), `${VALID_REGISTRY}\nRegistry comment only.\n`, "utf8");
    assert.notEqual(presetHash(loadPreset("demo")), originalHash);
  });
});

test("resolvedSnapshot returns the resolved fields, real source and hash", () => {
  withPresetsDir(makeFixtures(), () => {
    const snapshot = resolvedSnapshot("demo", "default");
    assert.equal(snapshot.preset, "demo");
    assert.equal(snapshot.source, "default");
    assert.equal(snapshot.hash, presetHash(loadPreset("demo")));
    assert.deepEqual(snapshot.routes.RECON, ["a"]);
    assert.equal(resolvedSnapshot("demo", "detected fixture/model").source, "detected fixture/model");
    assert.deepEqual(resolvedSnapshot("base").source, "base");
  });
});

test("settings: no SETTINGS section resolves to the defaults", () => {
  const dir = makeFixtures();
  withPresetsDir(dir, () => {
    assert.equal(loadRegistry().settings.off_percent, 95);
    assert.deepEqual(loadPreset("demo").settings, {
      ttl_light_min: 30, ttl_core_min: 90, ttl_heavy_min: 120, cheap_share: 2, wait_budget_s: null, trivial_max_files: 1, trivial_path: "UNIT", trivial_ledger: "keep", pace_ahead: "ask",
    });
  });
});

test("settings: a preset row overrides a registry row for preset-scoped keys; a dash keeps the inherited value", () => {
  const dir = makeFixtures({
    registry: VALID_REGISTRY + settingsText({ ttl_core_min: 60, cheap_share: 3, wait_budget_s: "7.5", trivial_max_files: 0 }),
    presets: { demo: VALID_PRESET + settingsText({ ttl_core_min: 15, cheap_share: "-", trivial_path: "RECON,UNIT,RUNNER", trivial_ledger: "skip" }) },
  });
  withPresetsDir(dir, () => {
    const { settings } = loadPreset("demo");
    assert.deepEqual([settings.ttl_core_min, settings.cheap_share, settings.wait_budget_s, settings.trivial_max_files], [15, 3, 7.5, 0]);
    assert.deepEqual([settings.trivial_path, settings.trivial_ledger], ["RECON,UNIT,RUNNER", "skip"]);
  });
});

const REGISTRY_SETTING_ERRORS = [
  ["unknown key", { turbo: 1 }, /pools\.md: SETTINGS row "turbo": unknown setting/],
  ["wrong type", { stale_minutes: "soon" }, /SETTINGS row "stale_minutes": "soon" breaks rule "positive integer"/],
  ["fractional integer", { ttl_core_min: "1.5" }, /SETTINGS row "ttl_core_min": "1.5" breaks rule "positive integer"/],
  ["zero where positive", { cheap_share: 0 }, /SETTINGS row "cheap_share"/],
  ["bad choice", { trivial_path: "RUNNER" }, /SETTINGS row "trivial_path": "RUNNER" breaks rule "one of UNIT, RECON,UNIT/],
  ["bad ledger", { trivial_ledger: "maybe" }, /SETTINGS row "trivial_ledger": "maybe" breaks rule "keep or skip"/],
  ["duplicate key", { off_percent: 90, "off_percent ": 91 }, /SETTINGS row "off_percent": duplicate/],
  ["duplicate key after a dash", { cheap_share: "-", "cheap_share ": 3 }, /SETTINGS row "cheap_share": duplicate/],
  ["save not below off", { save_percent: 95 }, /SETTINGS: breaks rule "save_percent < off_percent <= 100"/],
  ["off above 100", { off_percent: 101 }, /breaks rule "save_percent < off_percent <= 100"/],
  ["off not above save", { off_percent: 70 }, /breaks rule "save_percent < off_percent <= 100"/],
  ["floor not below off", { pace_floor_percent: 95 }, /breaks rule "0 <= pace_floor_percent < off_percent"/],
  ["save gap at 100", { pace_save_gap: 100 }, /breaks rule "0 <= pace_save_gap < 100"/],
];

for (const [name, rows, pattern] of REGISTRY_SETTING_ERRORS) {
  test(`settings: registry error for ${name}`, () => {
    const dir = makeFixtures({ registry: VALID_REGISTRY + settingsText(rows) });
    withPresetsDir(dir, () => assert.throws(() => loadRegistry(), pattern));
  });
}

test("settings: a machine-wide key in a preset is an error naming the rule", () => {
  const dir = makeFixtures({ presets: { demo: VALID_PRESET + settingsText({ off_percent: 90 }) } });
  withPresetsDir(dir, () => assert.throws(() => loadPreset("demo"), /Preset "demo" is invalid:\n  SETTINGS row "off_percent": machine-wide, set it in pools\.md/));
});

test("settings: a bad or unknown preset row is reported with the preset's other problems", () => {
  const dir = makeFixtures({ presets: { demo: VALID_PRESET + settingsText({ cheap_share: "x", nonsense: 1 }) } });
  withPresetsDir(dir, () => assert.throws(
    () => loadPreset("demo"),
    (error) => /"cheap_share": "x" breaks rule "positive integer"/.test(error.message) && /"nonsense": unknown setting/.test(error.message),
  ));
});

test("R41-6: integer settings are safe integers and TTLs pass the --ttl range check", () => {
  for (const key of ["stale_minutes", "ttl_core_min", "cheap_share", "trivial_max_files"]) {
    const dir = makeFixtures({ registry: VALID_REGISTRY + settingsText({ [key]: "9007199254740992" }) });
    withPresetsDir(dir, () => assert.throws(() => loadRegistry(), new RegExp(`SETTINGS row "${key}".*breaks rule`), key));
  }
  const dir = makeFixtures({ registry: VALID_REGISTRY + settingsText({ ttl_core_min: "1000000000000" }) });
  withPresetsDir(dir, () => assert.throws(() => loadRegistry(), (error) => {
    assert.match(error.message, /SETTINGS row "ttl_core_min": out of range/);
    assert.doesNotMatch(error.message, /--ttl/);
    return true;
  }));
});

test("R42-info: number settings reject overflowing values as non-finite", () => {
  const overflowing = "9".repeat(310);
  const dir = makeFixtures({ registry: VALID_REGISTRY + settingsText({ wait_budget_s: overflowing }) });
  withPresetsDir(dir, () => assert.throws(() => loadRegistry(), (error) => {
    assert.match(error.message, /SETTINGS row "wait_budget_s": "9+" breaks rule "non-negative number"/);
    assert.doesNotMatch(error.message, /Infinity|null/);
    return true;
  }));
});

test("R42-4: SETTINGS accepts padded header and separator cells", () => {
  const section = "\nSETTINGS\n| Setting    | Value  | Notes |\n| :---       | :---   | :---  |\n| cheap_share | 3 | |\n";
  const dir = makeFixtures({ registry: VALID_REGISTRY + section });
  withPresetsDir(dir, () => assert.equal(loadRegistry().settings.cheap_share, 3));
});

const STRICT_SETTINGS_ERRORS = [
  ["missing header", "\nSETTINGS\n| :--- | :--- | :--- |\n| cheap_share | 3 | |\n", /must start with \| Setting \| Value \| Notes \|/],
  ["missing separator", "\nSETTINGS\n| Setting | Value | Notes |\n| cheap_share | 3 | |\n", /needs a separator row/],
  ["non-table line", `${SETTINGS_HEADER}| cheap_share | 3 | |\nnot a table row\n`, /rows must start and end with \|/],
  ["unterminated row", `${SETTINGS_HEADER}| ttl_core_min | 10\n`, /rows must start and end with \|/],
  ["repeated heading", `${SETTINGS_HEADER}| cheap_share | 3 | |\nSETTINGS\n| Setting | Value | Notes |\n| :--- | :--- | :--- |\n`, /heading is repeated/],
];

for (const [name, section, pattern] of STRICT_SETTINGS_ERRORS) {
  test(`R41-1: registry SETTINGS rejects a ${name} with its file and line`, () => {
    const dir = makeFixtures({ registry: VALID_REGISTRY + section });
    withPresetsDir(dir, () => assert.throws(() => loadRegistry(), (error) => {
      assert.match(error.message, /pools\.md: line \d+: SETTINGS/);
      assert.match(error.message, pattern);
      return true;
    }));
  });
}

test("R41-1: preset SETTINGS shape errors name the preset file and line", () => {
  const preset = VALID_PRESET + "\nSETTINGS\n| cheap_share | 3 | |\n";
  const dir = makeFixtures({ presets: { demo: preset } });
  withPresetsDir(dir, () => assert.throws(
    () => loadPreset("demo"),
    /Preset "demo" is invalid:[\s\S]*demo\.md: line \d+: SETTINGS must start with/,
  ));
});

test("settings: an empty fixture registry resolves to every built-in default", () => {
  withPresetsDir(makeFixtures({ registry: "", presets: {} }), () => {
    const registry = loadRegistry();
    assert.deepEqual(registry, {
      pools: [],
      modelWindows: [],
      costs: [],
      settings: DEFAULT_SETTINGS,
      explicitSettings: {},
      warnings: [],
    });
  });
});

// ---- Revision 38: COSTS ----

const COSTS_HEADER = "\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n";

function costsText(rows) {
  return COSTS_HEADER + rows.map(([key, window, points]) => `| ${key} | ${window} | ${points} |`).join("\n") + "\n";
}

test("R38 COSTS: accepts valid pool and pool:model costs", () => {
  const dir = makeFixtures({
    registry: VALID_REGISTRY + costsText([
      ["metered", "seven_day", "12.5"],
      ["metered:demo", "demo-weekly", "8"],
    ]),
  });
  withPresetsDir(dir, () => {
    const registry = loadRegistry();
    assert.deepEqual(registry.costs, [
      { key: "metered", pool: "metered", model: null, window: "seven_day", points: 12.5 },
      { key: "metered:demo", pool: "metered", model: "demo", window: "demo-weekly", points: 8 },
    ]);
  });
});

const COSTS_ERRORS = [
  ["unknown pool key", [["nowhere", "seven_day", "10"]], /unknown key "nowhere"/],
  ["empty model key", [["metered:", "seven_day", "10"]], /unknown key "metered:"/],
  ["unbound window", [["metered", "demo-weekly", "10"]], /unknown window "demo-weekly" for "metered"/],
  ["zero points", [["metered", "seven_day", "0"]], /points "0" must be a positive number < 100/],
  ["negative points", [["metered", "seven_day", "-5"]], /points "-5" must be a positive number < 100/],
  ["points >= 100", [["metered", "seven_day", "100"]], /points "100" must be a positive number < 100/],
  ["non-numeric points", [["metered", "seven_day", "high"]], /points "high" must be a positive number < 100/],
  ["duplicate key+window", [["metered", "seven_day", "10"], ["metered", "seven_day", "20"]], /duplicate "metered" window "seven_day"/],
];

for (const [name, rows, pattern] of COSTS_ERRORS) {
  test(`R38 COSTS: rejects ${name} naming file and line`, () => {
    const dir = makeFixtures({ registry: VALID_REGISTRY + costsText(rows) });
    withPresetsDir(dir, () => assert.throws(() => loadRegistry(), (error) => {
      assert.match(error.message, /pools\.md: line \d+: COSTS/);
      assert.match(error.message, pattern);
      return true;
    }));
  });
}

const STRICT_COSTS_ERRORS = [
  ["missing header", "\nCOSTS\n| :--- | :--- | :--- |\n| metered | seven_day | 10 |\n", /must start with \| Key \| Window \| Points \|/],
  ["missing separator", "\nCOSTS\n| Key | Window | Points |\n| metered | seven_day | 10 |\n", /needs a separator row/],
  ["non-table line", `${COSTS_HEADER}| metered | seven_day | 10 |\nnot a row\n`, /rows must start and end with \|/],
  ["wrong column count", `${COSTS_HEADER}| metered | seven_day |\n`, /row must have 3 columns/],
  ["repeated heading", `${COSTS_HEADER}| metered | seven_day | 10 |\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n`, /heading is repeated/],
];

for (const [name, section, pattern] of STRICT_COSTS_ERRORS) {
  test(`R38 COSTS: rejects ${name} with strict table shape error`, () => {
    const dir = makeFixtures({ registry: VALID_REGISTRY + section });
    withPresetsDir(dir, () => assert.throws(() => loadRegistry(), (error) => {
      assert.match(error.message, /pools\.md: line \d+: COSTS/);
      assert.match(error.message, pattern);
      return true;
    }));
  });
}

test("R38 COSTS: rejected inside preset files", () => {
  const dir = makeFixtures({ presets: { demo: VALID_PRESET + costsText([["metered", "seven_day", "10"]]) } });
  withPresetsDir(dir, () => assert.throws(
    () => loadPreset("demo"),
    /Preset "demo" is invalid:[\s\S]*demo\.md: line \d+: COSTS is machine-wide, set it in pools\.md/,
  ));
});

// ---- Revision 41: retired settings, tiers and Ahead ----

test("R41 retired settings load with one warning each and do not participate in validation", () => {
  const dir = makeFixtures({
    registry: VALID_REGISTRY + settingsText({ reserve_percent: "not-a-number", pace_reserve_gap: 100 }),
  });
  withPresetsDir(dir, () => {
    const registry = loadRegistry();
    assert.equal(registry.settings.reserve_percent, undefined);
    assert.equal(registry.settings.pace_reserve_gap, undefined);
    assert.deepEqual(registry.warnings, [
      'pools.md: SETTINGS row "reserve_percent": retired; ignored',
      'pools.md: SETTINGS row "pace_reserve_gap": retired; ignored',
    ]);
  });
});

test("R41 preset MODELS Tier and POOLS Ahead parse by column name; missing values inherit", () => {
  const preset = VALID_PRESET
    .replace("| Pool | Level | Notes |\n| :--- | :--- | :--- |", "| Pool | Level | Ahead | Notes |\n| :--- | :--- | :--- | :--- |")
    .replace("| main | ok | Only pool. |", "| main | ok | fallback | Only pool. |")
    .replace("| metered | save | Metered. |", "| metered | save | - | Metered. |")
    .replace("| Alias | Pool | Provider | Model | Options | Why pinned |\n| :--- | :--- | :--- | :--- | :--- | :--- |", "| Alias | Pool | Provider | Model | Options | Tier | Why pinned |\n| :--- | :--- | :--- | :--- | :--- | :--- | :--- |")
    .replace("| a | main | prov | demo/model | | |", "| a | main | prov | demo/model | | 1 | |");
  const dir = makeFixtures({ presets: { demo: preset } });
  withPresetsDir(dir, () => {
    const loaded = loadPreset("demo");
    assert.deepEqual(loaded.pools.map(({ ahead }) => ahead), ["fallback", "-"]);
    assert.equal(loaded.models[0].tier, 1);
  });
});

test("R41 validates Tier integers 1..3 and Ahead actions", () => {
  const badTier = VALID_PRESET
    .replace("| Alias | Pool | Provider | Model | Options | Why pinned |", "| Alias | Pool | Provider | Model | Options | Tier | Why pinned |")
    .replace("| a | main | prov | demo/model | | |", "| a | main | prov | demo/model | | 4 | |");
  withPresetsDir(makeFixtures({ presets: { demo: badTier } }), () => {
    assert.throws(() => loadPreset("demo"), /alias a: Tier "4" must be an integer from 1 to 3/);
  });
  const badAhead = VALID_PRESET
    .replace("| Pool | Level | Notes |", "| Pool | Level | Ahead | Notes |")
    .replace("| main | ok | Only pool. |", "| main | ok | sometimes | Only pool. |");
  withPresetsDir(makeFixtures({ presets: { demo: badAhead } }), () => {
    assert.throws(() => loadPreset("demo"), /pool main: unknown Ahead "sometimes"/);
  });
});

// ---- model cells ----

test("loadPreset rejects a malformed Model cell constraint", () => {
  for (const cell of ["opus@>5", "@latest", "opus@", "opus5@latest"]) {
    const bad = VALID_PRESET.replace("| a | main | prov | demo/model | | |", `| a | main | prov | ${cell} | | |`);
    withPresetsDir(makeFixtures({ presets: { demo: bad } }), () => {
      assert.throws(() => loadPreset("demo"), /alias a: model "[^"]*"/, cell);
    });
  }
});

test("resolvedSnapshot resolves Model cells against a catalogue and hashes the unresolved preset", () => {
  const family = VALID_PRESET.replace("| a | main | prov | demo/model | | |", "| a | main | prov | opus | | |");
  const models = ["claude-opus-5-5", "claude-opus-5-6"].map((id) => ({ id, aliases: [], options: {} }));
  const catalogue = new Map([["prov", { source: "t3", checked_at: "2026-11-14T12:00:00Z", kind: "catalogue", models }]]);
  withPresetsDir(makeFixtures({ presets: { demo: family } }), () => {
    const plain = resolvedSnapshot("demo");
    const resolved = resolvedSnapshot("demo", "argument", catalogue);
    assert.equal(plain.models[0].model, "opus");
    assert.equal(plain.discovery, undefined);
    assert.deepEqual([resolved.models[0].model, resolved.models[0].model_spec], ["claude-opus-5-6", "opus"]);
    assert.deepEqual(resolved.discovery.sources, ["t3"]);
    assert.equal(resolved.hash, plain.hash);
  });
});
