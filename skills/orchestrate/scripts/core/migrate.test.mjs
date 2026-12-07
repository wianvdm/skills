import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { executeCommand } from "../budget.mjs";
import { assertSafeTestPath, tempStateDir } from "../test-support.mjs";

const NOW = "2026-11-14T12:00:00Z";
const RESET = "2026-11-15T00:00:00Z";
const ROLES = ["RECON", "RUNNER", "UNIT", "FEATURE", "REVIEW", "ARCH", "JUDGE"];
const REGISTRY = `# pools
Migration fixture.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | 3 | t3:inst/w1 | |
| other | 1 | - | |
| held | 1 | - | |
| existing | 1 | - | |
| forever | 1 | - | |
`;

function preset(name, models) {
  return `# ${name}
Migration fixture.

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| main | ok | |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
${models.map(([alias, model]) => `| ${alias} | main | prov | ${model} | | |`).join("\n")}

ROUTES
| Role | Order |
| :--- | :--- |
${ROLES.map((role) => `| [${role}] | ${models[0][0]} |`).join("\n")}
`;
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value), "utf8");
}

function fixture() {
  const { root, stateDir } = tempStateDir("migrate-");
  const from = join(root, "v1");
  const presets = join(root, "presets");
  const cache = join(root, "cache");
  mkdirSync(presets);
  mkdirSync(cache);
  writeFileSync(join(presets, "pools.md"), REGISTRY, "utf8");
  writeFileSync(join(presets, "first.md"), preset("first", [["unique", "model-a"], ["shared", "model-b"]]), "utf8");
  writeFileSync(join(presets, "second.md"), preset("second", [["shared", "model-c"]]), "utf8");
  writeFileSync(join(presets, "detect.json"), "[]", "utf8");
  writeJson(join(cache, "inst.json"), { usageLimits: { checkedAt: NOW, windows: [{ id: "w1", usedPercent: 20, resetsAt: RESET }] } });

  const overrides = {
    "main.json": { level: "reserve", set_at: NOW, expires_at: null, reason: "pool" },
    "unique.json": { level: "save", set_at: NOW, expires_at: null, reason: "alias" },
    "forever.json": { level: "off", set_at: NOW, expires_at: null, reason: "no clock" },
    "shared.json": { level: "off", set_at: NOW, expires_at: null, reason: "" },
    "unknown.json": { level: "off", set_at: NOW, expires_at: null, reason: "" },
    "other.json": { level: "ok", set_at: NOW, expires_at: null, reason: "" },
    "held.json": { level: "off", set_at: NOW, expires_at: "2026-11-14T11:00:00Z", reason: "" },
    "existing.json": { level: "save", set_at: NOW, expires_at: RESET, reason: "" },
  };
  for (const [name, value] of Object.entries(overrides)) writeJson(join(from, "overrides", name), value);
  writeFileSync(join(from, "overrides", "bad.json"), "{bad", "utf8");
  writeJson(join(from, "trips", "main.json"), { level: "off", at: NOW, until: RESET, kind: "quota", reason: "quota" });
  writeJson(join(from, "trips", "other.json"), { level: "off", at: NOW, until: RESET, kind: "rate_limit", reason: "limited" });
  writeJson(join(from, "trips", "held.json"), { level: "off", at: NOW, until: "2026-11-14T11:00:00Z", kind: "quota", reason: "old" });
  writeJson(join(from, "trips", "unknown.json"), { level: "off", at: NOW, until: RESET, kind: "quota", reason: "orphan" });
  writeJson(join(from, "approvals", "main.json"), { at: NOW, until: RESET });
  writeJson(join(from, "approvals", "other.json"), { at: NOW, until: "2026-11-14T11:00:00Z" });
  writeJson(join(from, "approvals", "unknown.json"), { at: NOW, until: RESET });

  writeJson(join(stateDir, "overrides", "existing.json"), {
    schema: 1, target: "existing", level: "off", set_at: NOW, expires_at: RESET, duration: "reset", reason: "already here",
  });
  process.env.ORCHESTRATE_PRESETS_DIR = presets;
  process.env.ORCHESTRATE_REGISTRY = join(presets, "pools.md");
  assertSafeTestPath(process.env.ORCHESTRATE_PRESETS_DIR, "ORCHESTRATE_PRESETS_DIR");
  assertSafeTestPath(process.env.ORCHESTRATE_REGISTRY, "ORCHESTRATE_REGISTRY");
  process.env.ORCHESTRATE_T3_CACHE_DIR = cache;
  return { root, from, stateDir };
}

function sourceSnapshot(from) {
  return Object.fromEntries(["overrides", "trips", "approvals"].flatMap((folder) =>
    readdirSync(join(from, folder)).map((name) => [`${folder}/${name}`, readFileSync(join(from, folder, name), "utf8")]),
  ));
}

async function migrate(env, dryRun = false) {
  const args = ["migrate", "--from", env.from, "--now", NOW, ...(dryRun ? ["--dry-run"] : [])];
  const { exit, result } = await executeCommand(args, { stateDir: env.stateDir });
  assert.equal(exit, 0);
  return result;
}

test("R8 migrate: dry-run and real run map v1 state, report every skip, preserve sources and rerun idempotently", async () => {
  const env = fixture();
  const before = sourceSnapshot(env.from);
  const dry = await migrate(env, true);
  assert.deepEqual(new Set(dry.migrated.map(({ file }) => file)), new Set([
    "overrides/main.json", "overrides/unique.json", "overrides/forever.json",
    "trips/main.json", "trips/other.json", "approvals/main.json",
  ]));
  assert.deepEqual(dry.migrated.find(({ file }) => file === "overrides/main.json"), {
    file: "overrides/main.json", key: "main", level: "reserve", expires_at: "2026-11-15T00:00:00.000Z",
  });
  assert.deepEqual(dry.migrated.find(({ file }) => file === "trips/main.json"), {
    file: "trips/main.json", key: "main", level: "off", expires_at: RESET,
  });
  assert.deepEqual(dry.migrated.find(({ file }) => file === "approvals/main.json"), {
    file: "approvals/main.json", key: "main", level: "reserve", expires_at: RESET,
  });
  assert.equal(existsSync(join(env.stateDir, "overrides", "main.json")), false);
  const skips = Object.fromEntries(dry.skipped.map(({ file, reason }) => [file, reason]));
  assert.deepEqual(skips, {
    "overrides/bad.json": "malformed",
    "overrides/existing.json": "exists",
    "overrides/held.json": "expired",
    "overrides/other.json": "would loosen",
    "overrides/shared.json": "ambiguous alias",
    "overrides/unknown.json": "unknown",
    "trips/held.json": "expired",
    "trips/unknown.json": "unknown",
    "approvals/other.json": "expired",
    "approvals/unknown.json": "unknown",
  });
  assert.ok(dry.warnings.some((warning) => warning.includes("overrides/forever.json") && warning.includes("until cleared")));

  const real = await migrate(env);
  assert.deepEqual(real.migrated, dry.migrated);
  const pool = JSON.parse(readFileSync(join(env.stateDir, "overrides", "main.json"), "utf8"));
  const alias = JSON.parse(readFileSync(join(env.stateDir, "overrides", "main%3Amodel-a.json"), "utf8"));
  const forever = JSON.parse(readFileSync(join(env.stateDir, "overrides", "forever.json"), "utf8"));
  assert.deepEqual([pool.target, pool.expires_at, pool.duration], ["main", "2026-11-15T00:00:00.000Z", "reset"]);
  assert.deepEqual([alias.target, alias.expires_at, alias.duration], ["main:model-a", "2026-11-15T00:00:00.000Z", "reset"]);
  assert.deepEqual([forever.expires_at, forever.duration], [null, "cleared"]);
  const rateLimit = JSON.parse(readFileSync(join(env.stateDir, "trips", "other.json"), "utf8"));
  assert.deepEqual([rateLimit.schema, rateLimit.strikes, rateLimit.kind], [1, 1, "rate_limit"]);
  assert.equal(JSON.parse(readFileSync(join(env.stateDir, "approvals", "main.json"), "utf8")).until, RESET);
  assert.deepEqual(sourceSnapshot(env.from), before);

  const rerun = await migrate(env);
  assert.deepEqual(rerun.migrated, []);
  assert.ok(rerun.skipped.filter(({ reason }) => reason === "exists").length >= 7);
  assert.deepEqual(sourceSnapshot(env.from), before);
});

test("migrate: zero presets map no aliases and do not load a base file", async () => {
  const env = fixture();
  const presets = join(env.root, "presets");
  for (const name of readdirSync(presets).filter((file) => file.endsWith(".md") && file !== "pools.md")) {
    rmSync(join(presets, name));
  }
  const result = await migrate(env);
  assert.ok(result.migrated.some(({ file, key }) => file === "overrides/main.json" && key === "main"));
  const skipped = Object.fromEntries(result.skipped.map(({ file, reason }) => [file, reason]));
  assert.equal(skipped["overrides/unique.json"], "unknown");
  assert.equal(skipped["overrides/shared.json"], "unknown");
});

test("R9 FD9: migrate rejects a missing --from directory", async () => {
  const env = fixture();
  const missing = join(env.root, "missing");
  await assert.rejects(
    executeCommand(["migrate", "--from", missing, "--now", NOW], { stateDir: env.stateDir }),
    new RegExp(`migration source does not exist: ${missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`),
  );
});
