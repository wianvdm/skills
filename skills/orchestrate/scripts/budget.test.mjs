import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { allowsRole, checkAlias, executeCommand, presetAliasModels } from "./budget.mjs";
import { acquire, sessionAliasModels, sessionSettings, sessionSnapshot } from "./core/commands.mjs";
import { readHistory } from "./core/history.mjs";
import { resolveLevel } from "./core/levels.mjs";
import { updateSession } from "./core/sessions.mjs";
import { createContext, renameWithRetry } from "./core/state.mjs";
import { tempStateDir } from "./test-support.mjs";

const SCRIPTS_DIR = dirname(fileURLToPath(import.meta.url));

const NOW = "2026-11-14T12:00:00Z";
const NOW_MS = Date.parse(NOW);
const MINUTE_MS = 60_000;
const CHECKED_AT_MS = NOW_MS - 5 * MINUTE_MS;
const FUTURE_RESET = "2026-11-15T00:00:00Z";
const WINDOW_MINUTES = 300;
const ROLES = ["RECON", "RUNNER", "UNIT", "FEATURE", "REVIEW", "ARCH", "JUDGE"];

const REGISTRY = `# pools
Fixture registry.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | 3 | t3:inst/w1?,w2 | |
| other | 1 | - | |
| held | 1 | - | |
| pool | 1 | - | |
| modelpool | 2 | t3:minst/pw | |

MODEL WINDOWS
| Pool | Model | Usage |
| :--- | :--- | :--- |
| modelpool | fable | t3:minst/mw |
`;

function presetText(name, mainLevel, heldLevel) {
  const routes = {
    RECON: "h1, m1, o1",
    RUNNER: "m1",
    UNIT: "m1, m2, o1",
    FEATURE: "m1, m2, o1",
    REVIEW: "m2, o1",
    ARCH: "h1, o1",
    JUDGE: "h1",
    ESCALATE: "f1",
  };
  return `# ${name}
Fixture preset ${name}.

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| main | ${mainLevel} | |
| other | ok | |
| held | ${heldLevel} | |
| modelpool | ok | |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
| m1 | main | prov | model-a | | |
| m2 | main | prov | model-b | | |
| o1 | other | prov | model-c | | |
| h1 | held | prov | model-d | effort=high | |
| f1 | modelpool | prov | Fable | | |
| s1 | modelpool | prov | sonnet | | |

ROUTES
| Role | Order |
| :--- | :--- |
${Object.entries(routes).map(([role, order]) => `| [${role}] | ${order} |`).join("\n")}
`;
}

function fresh() {
  const { root, stateDir, historyDir } = tempStateDir("budget-");
  const presets = join(root, "presets");
  const cache = join(root, "cache");
  mkdirSync(presets);
  mkdirSync(cache);
  writeFileSync(join(presets, "pools.md"), REGISTRY, "utf8");
  writeFileSync(join(presets, "default.md"), presetText("default", "ok", "reserve"), "utf8");
  writeFileSync(join(presets, "alt.md"), presetText("alt", "save", "ok"), "utf8");
  writeFileSync(join(presets, "detect.json"), "[]", "utf8");
  writeFileSync(join(cache, "minst.json"), JSON.stringify({ usageLimits: { checkedAt: NOW, windows: [{ id: "pw", usedPercent: 1 }] } }), "utf8");
  process.env.ORCHESTRATE_PRESETS_DIR = presets;
  process.env.ORCHESTRATE_REGISTRY = join(presets, "pools.md");
  process.env.ORCHESTRATE_T3_CACHE_DIR = cache;
  return { root, stateDir, historyDir, cache };
}

function freshBase() {
  const env = fresh();
  for (const name of ["default.md", "alt.md", "detect.json"]) rmSync(join(env.root, "presets", name));
  writeFileSync(join(env.root, "presets", "pools.md"), "# pools\n\nNo managed pools.\n", "utf8");
  return env;
}

// Runs the CLI in-process; thrown errors become exit 1 like the real CLI.
async function run(args, { now = NOW, contextOptions } = {}) {
  try {
    const outcome = await executeCommand([...args, "--now", now], contextOptions);
    return { exit: outcome.exit, result: outcome.result, output: outcome.output };
  } catch (error) {
    return { exit: 1, error: error.message, result: null };
  }
}

async function startSession(...words) {
  const { exit, result } = await run(["session", "start", ...words]);
  assert.equal(exit, 0);
  return result.session;
}

function writeCache(env, instance, windows, checkedAtMs = CHECKED_AT_MS) {
  const usageLimits = { checkedAt: new Date(checkedAtMs).toISOString(), windows };
  writeFileSync(join(env.cache, `${instance}.json`), JSON.stringify({ usageLimits }), "utf8");
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function minutesFromNow(minutes) {
  return iso(NOW_MS + minutes * MINUTE_MS);
}

async function levelOf(session, alias = "m1", role = "UNIT", options) {
  const { result } = await run(["check", alias, role, "--session", session], options);
  return result;
}

// ---- pace and measured levels ----

const PACE_CASES = [
  { name: "noise floor: 9% used with no elapsed time stays ok", used: 9, elapsed: 0, level: "ok" },
  { name: "10% used with no elapsed time is a 10 point gap: off", used: 10, elapsed: 0, level: "off" },
  { name: "behind pace stays ok", used: 40, elapsed: 0.5, level: "ok" },
  { name: "a gap of exactly 5 stays ok", used: 55, elapsed: 0.5, level: "ok" },
  { name: "a gap over 5 is off", used: 56, elapsed: 0.5, level: "off" },
  { name: "a gap of exactly 25 is off", used: 75, elapsed: 0.5, level: "off" },
  { name: "a gap over 25 is still off", used: 76, elapsed: 0.5, level: "off" },
  { name: "95% is off even when the pace is behind", used: 95, elapsed: 0.9, level: "off" },
  { name: "88% late in the window is on pace: ok", used: 88, elapsed: 0.9, level: "ok" },
];

for (const { name, used, elapsed, level } of PACE_CASES) {
  test(`pace: ${name}`, async () => {
    const env = fresh();
    const resetsAt = iso(NOW_MS + (1 - elapsed) * WINDOW_MINUTES * MINUTE_MS);
    writeCache(env, "inst", [{ id: "w2", usedPercent: used, resetsAt, windowDurationMins: WINDOW_MINUTES }]);
    const session = await startSession();
    const result = await levelOf(session);
    assert.equal(result.level, level);
    if (level !== "ok") assert.equal(result.source, used >= 95 ? "measured" : "pace");
  });
}

const NO_CLOCK_CASES = [
  { used: 69.9, level: "ok" },
  { used: 70, level: "off" },
  { used: 85, level: "off" },
  { used: 94.9, level: "off" },
  { used: 95, level: "off" },
];

for (const { used, level } of NO_CLOCK_CASES) {
  test(`pace: without window_minutes ${used}% uses the no-clock binary threshold: ${level}`, async () => {
    const env = fresh();
    writeCache(env, "inst", [{ id: "w2", usedPercent: used, resetsAt: FUTURE_RESET }]);
    const session = await startSession();
    assert.equal((await levelOf(session)).level, level);
  });
}

test("pace: a window without resets_at has no clock either", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 72, windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  assert.equal((await levelOf(session)).level, "off");
});

test("FB1: elapsed drift stops 15 minutes after checked_at", async () => {
  const env = fresh();
  const resetsAt = iso(CHECKED_AT_MS + 150 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 70, resetsAt, windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  const fresh5 = await levelOf(session);
  assert.equal(fresh5.level, "off");
  assert.equal(fresh5.source, "pace");
  const later = await run(["status", "--session", session], { now: minutesFromNow(120) });
  const window = later.result.pools.find(({ pool }) => pool === "main").windows[0];
  assert.deepEqual([window.level, window.elapsed_percent, window.gap, window.stale], ["off", 55, 15, true]);
});

test("windows: an optional window absent from the reading is idle and silent, a required one warns", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  const session = await startSession();
  const optionalAbsent = await levelOf(session);
  assert.deepEqual(optionalAbsent.warnings, []);

  writeCache(env, "inst", [{ id: "w1", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  const requiredAbsent = await levelOf(session);
  assert.deepEqual(requiredAbsent.warnings, ["t3:inst window w2 absent"]);
  assert.equal(requiredAbsent.level, "ok");
});

test("windows: the strictest known window binds and a tie takes the later reset", async () => {
  const env = fresh();
  writeCache(env, "inst", [
    { id: "w1", usedPercent: 75, resetsAt: "2026-11-14T18:00:00Z" },
    { id: "w2", usedPercent: 75, resetsAt: FUTURE_RESET },
  ]);
  const result = await levelOf(await startSession());
  assert.equal(result.level, "off");
  assert.equal(result.resets_at, "2026-11-15T00:00:00.000Z");
  assert.match(result.reason, /projected 75% of w2/);
});

test("windows: unknown readings are skipped: past reset, bad reset, non-finite usage, missing source", async () => {
  const env = fresh();
  writeCache(env, "inst", [
    { id: "w1", usedPercent: 99, resetsAt: "2026-11-14T11:00:00Z" },
    { id: "w2", usedPercent: 99, resetsAt: "not a date" },
  ]);
  const session = await startSession();
  const unreadable = await levelOf(session);
  assert.equal(unreadable.level, "ok");
  assert.ok(unreadable.warnings.includes("t3:inst window w2: invalid resets_at"));

  writeCache(env, "inst", [{ id: "w2", usedPercent: "lots" }]);
  assert.equal((await levelOf(session)).level, "ok");

  const missing = await levelOf(await startSession("default"), "m1", "UNIT", { now: NOW });
  assert.equal(missing.level, "ok");
});

test("windows: a pool without a reading keeps the preset level and warns once per source", async () => {
  fresh();
  const session = await startSession();
  const result = await levelOf(session);
  assert.equal(result.level, "ok");
  assert.deepEqual(result.warnings, ["adapter t3 source inst: no usage reported"]);
});

test("windows: a cache older than 15 minutes still applies and is labelled stale", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 90, resetsAt: FUTURE_RESET }], NOW_MS - 16 * MINUTE_MS);
  const result = await levelOf(await startSession());
  assert.equal(result.level, "off");
  assert.equal(result.source, "pace");
});

test("model windows apply only to aliases of their model", async () => {
  const env = fresh();
  writeCache(env, "minst", [
    { id: "pw", usedPercent: 10, resetsAt: FUTURE_RESET },
    { id: "mw", usedPercent: 96, resetsAt: FUTURE_RESET },
  ]);
  const session = await startSession();
  const fable = await levelOf(session, "f1", "UNIT");
  assert.equal(fable.level, "off");
  assert.equal(fable.source, "measured");
  assert.equal((await levelOf(session, "s1", "UNIT")).level, "ok");
  const started = await run(["session", "set", "--session", session, "--mode", "balanced"]);
  assert.deepEqual([started.result.preset, started.result.mode], ["default", "balanced"]);
  const report = await run(["status", "--session", session]);
  assert.equal(report.result.pools.find(({ pool }) => pool === "modelpool").level, "ok");
});

test("an adapter that outlives the timeout leaves the pool unknown and the signal aborted", async () => {
  const env = fresh();
  const adapterDir = join(env.root, "adapters");
  mkdirSync(adapterDir);
  writeFileSync(join(adapterDir, "t3.mjs"), `
export function readUsage(source, { signal }) {
  return new Promise((resolve) => signal.addEventListener("abort", () => { globalThis.__aborted = true; resolve(null); }));
}
`, "utf8");
  const session = await startSession();
  const result = await levelOf(session, "m1", "UNIT", { contextOptions: { adapterDir, adapterTimeoutMs: 50 } });
  assert.equal(result.level, "ok");
  assert.match(result.warnings[0], /adapter t3 source inst: timed out after 50ms/);
});

// ---- levels and role weights ----

test("allowsRole follows the weight table", () => {
  const expected = {
    ok: [...ROLES, "ADVISE", "ESCALATE"],
    save: ["UNIT", "FEATURE", "REVIEW", "ARCH", "JUDGE", "ADVISE", "ESCALATE"],
    reserve: [],
    off: [],
  };
  for (const [level, roles] of Object.entries(expected)) {
    for (const role of [...ROLES, "ADVISE", "ESCALATE"]) assert.equal(allowsRole(level, role), roles.includes(role), `${level} ${role}`);
  }
  assert.equal(allowsRole("reserve", "ARCH", true), true);
  assert.equal(allowsRole("reserve", "ADVISE", true), true);
  assert.equal(allowsRole("reserve", "UNIT", true), false);
});

test("final level is the strictest input; the preset ceiling cannot be loosened by an override", async () => {
  fresh();
  const session = await startSession();
  assert.equal((await run(["set", "held", "save", "--until", "cleared"])).exit, 0);
  const held = await levelOf(session, "h1", "RECON");
  assert.equal(held.level, "reserve");
  assert.equal(held.source, "preset");
  assert.equal(held.allowed, false);
});

test("source ties prefer trip, measured, session, override, then preset", async () => {
  const env = fresh();
  const session = await startSession();
  await run(["set", "main", "save", "--until", "cleared"]);
  assert.equal((await levelOf(session)).source, "override");
  await run(["set", "main", "save", "--here", "--session", session, "--until", "cleared"]);
  assert.equal((await levelOf(session)).source, "session");
  writeCache(env, "inst", [{ id: "w2", usedPercent: 75, resetsAt: FUTURE_RESET }]);
  assert.equal((await levelOf(session)).source, "pace");
  await run(["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]);
  const tripped = await levelOf(session);
  assert.equal(tripped.level, "off");
  assert.equal(tripped.source, "trip");
});

test("a reserve pool needs an approval for heavy roles and never serves light ones", async () => {
  fresh();
  const session = await startSession();
  const needs = await levelOf(session, "h1", "JUDGE");
  assert.equal(needs.allowed, false);
  assert.match(needs.reason, /needs approval/);
  assert.equal(needs.fallback_eligible, false);
  const approved = await run(["approve", "held", "--session", session]);
  assert.equal(approved.exit, 0);
  assert.equal(approved.result.until, "2026-11-15T12:00:00.000Z");
  const now = await levelOf(session, "h1", "JUDGE");
  assert.equal(now.allowed, true);
  assert.equal(now.approved, true);
  const light = await levelOf(session, "h1", "RECON");
  assert.equal(light.allowed, false);
  assert.equal(light.fallback_eligible, true);
});

test("approve is refused for pace-ahead and an override reserve uses the 24h default", async () => {
  const env = fresh();
  const session = await startSession();
  const refused = await run(["approve", "other", "--session", session]);
  assert.equal(refused.exit, 1);
  assert.match(refused.error, /not reserve/);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 90, resetsAt: FUTURE_RESET }]);
  assert.equal((await run(["approve", "main", "--session", session])).exit, 1);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  await run(["set", "main", "reserve", "--until", "cleared"]);
  const approved = await run(["approve", "main", "--session", session]);
  assert.equal(approved.exit, 0, approved.error);
  assert.equal(approved.result.until, "2026-11-15T12:00:00.000Z");
});

test("approve accepts a pool whose alias carries the reserve model override", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main:model-a", "reserve", "--until", "cleared"]);
  assert.equal((await run(["approve", "main", "--session", session])).exit, 0);
});

// ---- overrides ----

test("set rejects ok, unknown targets and loosening an existing override", async () => {
  fresh();
  const ok = await run(["set", "main", "ok"]);
  assert.equal(ok.exit, 1);
  assert.match(ok.error, /use clear/);
  const unknown = await run(["set", "zzz", "save"]);
  assert.equal(unknown.exit, 1);
  assert.match(unknown.error, /unknown target zzz/);
  await run(["set", "main", "off", "--until", "cleared"]);
  const loosen = await run(["set", "main", "save", "--until", "cleared"]);
  assert.equal(loosen.exit, 1);
  assert.match(loosen.error, /already has a stricter global override/);
});

test("without a duration an override lasts until the target's window reset", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  const set = await run(["set", "main", "save"]);
  assert.equal(set.exit, 0);
  assert.equal(set.result.expires_at, "2026-11-15T00:00:00.000Z");
  assert.equal(set.result.duration, "reset");
  const explicit = await run(["set", "main", "off", "--until", "reset"]);
  assert.equal(explicit.result.duration, "reset");
  await run(["clear", "main"]);
  const forHours = await run(["set", "main", "off", "--for", "2h"]);
  assert.equal(forHours.result.expires_at, "2026-11-14T14:00:00.000Z");
  assert.equal(forHours.result.duration, "for");
  const cleared = await run(["set", "main", "off", "--until", "cleared"]);
  assert.equal(cleared.result.expires_at, null);
  assert.equal(cleared.result.duration, "cleared");
});

test("an unmeasured target without a duration is an ASK naming the three forms", async () => {
  fresh();
  const ask = await run(["set", "other", "save"]);
  assert.equal(ask.exit, 2);
  assert.match(ask.result.ask, /--for <n>m\|h\|d, --until reset, or --until cleared/);
  assert.equal(ask.result.candidates.length, 3);
  const noReset = await run(["set", "other", "save", "--until", "reset"]);
  assert.equal(noReset.exit, 1);
});

test("an ambiguous or partial target is an ASK listing candidates", async () => {
  fresh();
  const session = await startSession();
  const ask = await run(["set", "modelp", "save", "--session", session, "--for", "1h"]);
  assert.equal(ask.exit, 2);
  assert.deepEqual(ask.result.candidates.sort(), ["modelpool", "modelpool:fable", "modelpool:sonnet"]);
  const byAlias = await run(["set", "m", "save", "--session", session, "--for", "1h"]);
  assert.equal(byAlias.exit, 2);
  for (const expected of ["main", "m1", "m2", "main:model-a"]) assert.ok(byAlias.result.candidates.includes(expected), expected);
});

test("targets: an out-of-preset pool id asks with in-preset candidates only when a session is given", async () => {
  const env = fresh();
  const presetPath = join(env.root, "presets", "default.md");
  const preset = readFileSync(presetPath, "utf8");
  writeFileSync(presetPath, preset.replace("| m1 | main | prov | model-a | | |", "| pool | main | prov | model-a | | |\n| m1 | main | prov | model-a | | |"), "utf8");
  const session = await startSession();
  const scoped = await run(["set", "pool", "save", "--session", session, "--until", "cleared"]);
  assert.equal(scoped.exit, 2);
  assert.deepEqual(scoped.result.candidates.sort(), ["modelpool", "modelpool:fable", "modelpool:sonnet", "pool"]);
  const global = await run(["set", "pool", "save", "--until", "cleared"]);
  assert.deepEqual([global.exit, global.result.target], [0, "pool"]);
});

test("targets: pool id, session alias to its model key, literal pool:model", async () => {
  fresh();
  const session = await startSession();
  const pool = await run(["set", "main", "save", "--until", "cleared"]);
  assert.equal(pool.result.target, "main");
  const alias = await run(["set", "o1", "save", "--session", session, "--until", "cleared"]);
  assert.equal(alias.result.target, "other:model-c");
  const literal = await run(["set", "main:model-a", "save", "--session", session, "--until", "cleared"]);
  assert.equal(literal.result.target, "main:model-a");
  assert.deepEqual(literal.result.warnings.filter((entry) => entry.includes("not in the session preset")), []);
  assert.equal((await levelOf(session, "m1", "RECON")).source, "override");
  assert.equal((await levelOf(session, "m2", "RECON")).level, "save");
  const unknownModel = await run(["set", "main:nothing", "save", "--session", session, "--until", "cleared"]);
  assert.match(unknownModel.result.warnings.join(" "), /model nothing is not in the session preset/);
});

test("here overrides stay inside their session", async () => {
  fresh();
  const first = await startSession();
  const second = await startSession();
  const set = await run(["set", "o1", "save", "--here", "--session", first, "--for", "1h"]);
  assert.equal(set.result.scope, "session");
  assert.equal((await levelOf(first, "o1", "RECON")).level, "save");
  assert.equal((await levelOf(second, "o1", "RECON")).level, "ok");
  const status = await run(["status"]);
  assert.deepEqual(status.result.pools.find(({ pool }) => pool === "other").overrides, []);
  const own = await run(["status", "--session", first]);
  assert.equal(own.result.pools.find(({ pool }) => pool === "other").overrides[0].scope, first);
  assert.deepEqual(await Promise.all([first, second].map(async (id) => (await run(["clear", "o1", "--here", "--session", id])).result.existed)), [true, false]);
  assert.equal((await run(["set", "o1", "save", "--here", "--for", "1h"])).exit, 1);
});

test("an expired override is ignored; clear removes a live one", async () => {
  const env = fresh();
  const session = await startSession();
  await run(["set", "other", "off", "--for", "30m"]);
  assert.equal((await levelOf(session, "o1", "UNIT")).level, "off");
  assert.equal((await levelOf(session, "o1", "UNIT", { now: minutesFromNow(30) })).level, "ok");
  const cleared = await run(["clear", "other"]);
  assert.deepEqual([cleared.result.cleared, cleared.result.existed], ["other", true]);
  assert.equal((await run(["clear", "other"])).result.existed, false);
  assert.equal(existsSync(join(env.stateDir, "overrides", "other.json")), false);
});

// ---- trips ----

test("rate_limit trips back off 15, 30, 60, 60 minutes and reset after two quiet hours", async () => {
  fresh();
  const steps = [[0, 1, 15], [16, 2, 30], [50, 3, 60], [120, 4, 60], [400, 1, 15]];
  for (const [at, strikes, minutes] of steps) {
    const trip = await run(["trip", "main", "--kind", "rate_limit"], { now: minutesFromNow(at) });
    assert.equal(trip.result.strikes, strikes, `at ${at}`);
    assert.equal(trip.result.until, minutesFromNow(at + minutes), `at ${at}`);
    assert.equal(trip.result.kind, "rate_limit");
  }
});

test("a rate_limit trip on a pool at 95% or more is a quota trip ending at the window reset", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 96, resetsAt: FUTURE_RESET }]);
  const trip = await run(["trip", "main", "--kind", "rate_limit"]);
  assert.equal(trip.result.kind, "quota");
  assert.equal(trip.result.until, "2026-11-15T00:00:00.000Z");
});

test("a quota trip ends at --until, else the latest 95% reset, else after 60 minutes", async () => {
  const env = fresh();
  assert.equal((await run(["trip", "main", "--kind", "quota"])).result.until, minutesFromNow(60));
  await run(["untrip", "main"]);
  assert.equal((await run(["trip", "main", "--kind", "quota", "--until", "2026-11-14T15:00:00Z"])).result.until, "2026-11-14T15:00:00.000Z");
  writeCache(env, "inst", [{ id: "w1", usedPercent: 97, resetsAt: "2026-11-14T20:00:00Z" }, { id: "w2", usedPercent: 50, resetsAt: FUTURE_RESET }]);
  await run(["untrip", "main"]);
  assert.equal((await run(["trip", "main", "--kind", "quota"])).result.until, "2026-11-14T20:00:00.000Z");
});

test("a trip merging with an active one keeps the later until and quota kind", async () => {
  fresh();
  await run(["trip", "main", "--kind", "quota", "--until", "2026-11-14T18:00:00Z"]);
  const merged = await run(["trip", "main", "--kind", "rate_limit"], { now: minutesFromNow(1) });
  assert.equal(merged.result.kind, "quota");
  assert.equal(merged.result.until, "2026-11-14T18:00:00.000Z");
});

test("an expired trip is ignored and untrip reports whether one existed", async () => {
  fresh();
  const session = await startSession();
  await run(["trip", "main", "--kind", "quota", "--until", "2026-11-14T13:00:00Z"]);
  assert.equal((await levelOf(session)).level, "off");
  assert.equal((await levelOf(session, "m1", "UNIT", { now: "2026-11-14T13:00:00Z" })).level, "ok");
  assert.deepEqual((await run(["untrip", "main"])).result, { untripped: "main", existed: true });
  assert.equal((await run(["untrip", "main"])).result.existed, false);
});

// ---- sessions ----

test("session start reports header, sources, aliases, routes and pools", async () => {
  fresh();
  const started = await run(["session", "start"]);
  assert.equal(started.exit, 0);
  const { result } = started;
  assert.equal(result.header, `orchestrate: preset default (default), mode balanced (default), session ${result.session}`);
  assert.deepEqual([result.args, result.preset, result.preset_source, result.mode, result.mode_source], [0, "default", "default", "balanced", "default"]);
  assert.deepEqual(result.aliases.find(({ alias }) => alias === "h1"), { alias: "h1", pool: "held", provider: "prov", model: "model-d", options: "effort=high", level: "reserve" });
  assert.deepEqual(result.routes.RUNNER, ["m1"]);
  assert.deepEqual(result.pools.find(({ pool }) => pool === "main"), { pool: "main", level: "ok", source: "preset", reason: "preset level ok", resets_at: null, cap: 3 });
});

test("CLI session start detects the T3 harness and stores its thread", async () => {
  const env = fresh();
  const previous = process.env.T3CODE_THREAD_ID;
  process.env.T3CODE_THREAD_ID = "cli-thread";
  try {
    const started = await run(["session", "start"]);
    assert.equal(started.exit, 0, started.error);
    const stored = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${started.result.session}.json`), "utf8"));
    assert.deepEqual(stored.harness, { id: "t3", key: "cli-thread", host_thread: "cli-thread" });
  } finally {
    if (previous === undefined) delete process.env.T3CODE_THREAD_ID;
    else process.env.T3CODE_THREAD_ID = previous;
  }
});

test("report rejects the removed --text option", async () => {
  fresh();
  const report = await run(["report", "--text"]);
  assert.equal(report.exit, 1);
  assert.match(report.error, /report does not accept --text/);
});

test("base session start succeeds without presets or pools and acquire is explicitly unmanaged", async () => {
  const env = freshBase();
  const started = await run(["session", "start"]);
  assert.equal(started.exit, 0, started.error);
  assert.equal(started.result.header, `orchestrate: preset base (base), mode balanced (default), session ${started.result.session}`);
  assert.deepEqual(started.result.aliases, []);
  assert.deepEqual(started.result.routes, {});
  assert.deepEqual(started.result.pools, []);
  assert.equal(started.result.settings.ttl_core_min, 90);
  assert.equal(started.result.warnings.length, 1);
  assert.match(started.result.warnings[0], /budget enforcement, leases and route independence are unavailable/);
  assert.match(started.result.warnings[0], /dispatch host-native/);

  const stored = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${started.result.session}.json`), "utf8"));
  assert.equal(stored.snapshot.preset, "base");
  assert.equal(stored.preset_hash, stored.snapshot.hash);
  const acquired = await run(["acquire", "UNIT", "--session", started.result.session]);
  assert.equal(acquired.exit, 0, acquired.error);
  assert.equal(acquired.result.status, "unmanaged");
  assert.match(acquired.result.message, /dispatch host-native without acquire\/release/);
  assert.equal(acquired.result.lease_id, undefined);
  assert.doesNotMatch(acquired.output, /has no route/);
  assert.deepEqual(readHistory(env.historyDir, "leases").records, []);

  const namedBase = await run(["cmd", "--session", started.result.session, "!preset base"]);
  assert.equal(namedBase.exit, 2);
  assert.deepEqual(namedBase.result.candidates, []);
});

test("base sessions apply registry SETTINGS and resume ASKs after registry edits", async () => {
  const env = freshBase();
  addSettings(env, "pools.md", { ttl_core_min: 11, trivial_ledger: "skip" });
  const started = await run(["session", "start"]);
  assert.equal(started.exit, 0, started.error);
  assert.equal(started.result.settings.ttl_core_min, 11);
  assert.equal(started.result.settings.trivial_ledger, "skip");
  assert.equal(sessionSettings(started.result.session).ttl_core_min, 11);

  const registryPath = join(env.root, "presets", "pools.md");
  writeFileSync(registryPath, readFileSync(registryPath, "utf8").replace("| ttl_core_min | 11 | |", "| ttl_core_min | 12 | |"), "utf8");
  const resumed = await run(["status", "--session", started.result.session]);
  assert.equal(resumed.exit, 2);
  assert.match(resumed.result.ask, /preset or registry changed/);
  assert.deepEqual(resumed.result.candidates, ["keep-original", "start-new"]);
});

test("resume: unchanged preset and registry use the stored snapshot without asking", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.stateDir, "sessions", `${session}.json`);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  const checked = await levelOf(session);
  assert.equal(checked.model, "model-a");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).preset_hash, stored.preset_hash);
});

test("resume: changed preset bytes ASK instead of switching routes", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.root, "presets", "default.md");
  writeFileSync(path, readFileSync(path, "utf8").replace("model-a", "model-new"), "utf8");
  const checked = await run(["check", "m1", "UNIT", "--session", session]);
  assert.equal(checked.exit, 2);
  assert.deepEqual(checked.result.candidates, ["keep-original", "start-new"]);
  assert.match(checked.result.ask, /preset or registry changed/);
});

test("resume: changed registry bytes ASK instead of switching budgets", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.root, "presets", "pools.md");
  writeFileSync(path, `${readFileSync(path, "utf8")}\nRegistry comment changed.\n`, "utf8");
  const checked = await run(["check", "m1", "UNIT", "--session", session]);
  assert.equal(checked.exit, 2);
  assert.deepEqual(checked.result.candidates, ["keep-original", "start-new"]);
});

test("resume: a session without a resolved snapshot errors and leaves its file unchanged", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.stateDir, "sessions", `${session}.json`);
  const corrupted = JSON.parse(readFileSync(path, "utf8"));
  delete corrupted.snapshot;
  delete corrupted.preset_hash;
  const before = JSON.stringify(corrupted);
  writeFileSync(path, before, "utf8");

  const checked = await run(["status", "--session", session]);
  assert.equal(checked.exit, 1);
  assert.match(checked.error, /file has no resolved snapshot and is unsupported; start a new session/);
  assert.equal(readFileSync(path, "utf8"), before);
});

test("resume: decisions reject a session without a resolved snapshot without changing its file", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.stateDir, "sessions", `${session}.json`);
  const corrupted = JSON.parse(readFileSync(path, "utf8"));
  delete corrupted.snapshot;
  delete corrupted.preset_hash;
  const before = JSON.stringify(corrupted);
  writeFileSync(path, before, "utf8");

  for (const decision of ["keep-original", "start-new"]) {
    const resumed = await run(["cmd", "--session", session, `!resume ${decision}`]);
    assert.equal(resumed.exit, 1);
    assert.match(resumed.error, /file has no resolved snapshot and is unsupported; start a new session/);
    assert.equal(readFileSync(path, "utf8"), before);
  }
});

test("resume: keep-original retains stored routes and settings after bytes change", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.root, "presets", "default.md");
  writeFileSync(path, readFileSync(path, "utf8").replace("model-a", "model-new"), "utf8");
  addSettings(env, "default.md", { ttl_core_min: 11 });
  assert.equal((await run(["cmd", "--session", session, "!resume keep-original"])).exit, 0);
  assert.equal((await levelOf(session)).model, "model-a");
  assert.equal(sessionSettings(session, { now: NOW }).ttl_core_min, 90);
});

test("resume: a deleted preset ASKs and keep-original uses the snapshot", async () => {
  const env = fresh();
  const session = await startSession();
  rmSync(join(env.root, "presets", "default.md"));
  const asked = await run(["status", "--session", session]);
  assert.equal(asked.exit, 2);
  assert.match(asked.result.ask, /preset or registry changed/);
  assert.deepEqual(asked.result.candidates, ["keep-original", "start-new"]);
  assert.equal((await run(["cmd", "--session", session, "!resume keep-original"])).exit, 0);
  assert.equal((await levelOf(session)).model, "model-a");
  assert.equal(sessionSettings(session, { now: NOW }).ttl_core_min, 90);
});

test("resume: start-new resolves current routes and settings", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.root, "presets", "default.md");
  writeFileSync(path, readFileSync(path, "utf8").replace("model-a", "model-new"), "utf8");
  addSettings(env, "default.md", { ttl_core_min: 11 });
  assert.equal((await run(["cmd", "--session", session, "!resume start-new"])).exit, 0);
  assert.equal((await levelOf(session)).model, "model-new");
  assert.equal(sessionSettings(session, { now: NOW }).ttl_core_min, 11);
});

test("session start takes a preset and mode as words, and asks on joined or duplicate arguments", async () => {
  fresh();
  const named = await run(["session", "start", "alt", "cheap"]);
  assert.deepEqual([named.result.args, named.result.preset_source, named.result.mode, named.result.mode_source], [2, "argument", "cheap", "argument"]);
  assert.equal(named.result.pools.find(({ pool }) => pool === "main").level, "save");
  const joined = await run(["session", "start", "alt cheap"]);
  assert.equal(joined.exit, 2);
  assert.match(joined.result.ask, /own argument/);
  const twice = await run(["session", "start", "fast", "cheap"]);
  assert.equal(twice.exit, 2);
});

test("session set changes mode and preset for that session only; end keeps the leases", async () => {
  fresh();
  const session = await startSession();
  const other = await startSession();
  const changed = await run(["session", "set", "--session", session, "--preset", "alt", "--mode", "cheap"]);
  assert.deepEqual([changed.result.preset, changed.result.mode], ["alt", "cheap"]);
  assert.deepEqual(Object.keys(changed.result), ["session", "header", "preset", "mode", "settings"]);
  assert.equal((await levelOf(session, "m1", "RECON")).level, "save");
  assert.equal((await levelOf(other, "m1", "RECON")).level, "ok");
  assert.equal((await run(["session", "set", "--session", session, "--mode", "wrong"])).exit, 1);
  assert.equal((await run(["session", "set", "--session", session])).exit, 1);

  const lease = await run(["acquire", "UNIT", "--session", session]);
  assert.equal(lease.exit, 0);
  assert.equal((await run(["session", "end", "--session", session])).result.ended, true);
  assert.equal((await run(["acquire", "UNIT", "--session", session])).exit, 1);
  const status = await run(["status"]);
  assert.equal(status.result.pools.find(({ pool }) => pool === "main").leases.length, 1);
});

// ---- acquire ----

test("acquire ok omits default fields and retains non-default fallbacks and skips", async () => {
  fresh();
  const session = await startSession();
  const plain = await run(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
  assert.equal(plain.result.status, "ok");
  assert.equal(plain.result.fallback, undefined);
  assert.equal(plain.result.skipped, undefined);
  assert.equal(plain.result.next, undefined);
  assert.equal(plain.result.waited_s, undefined);
  const skipped = await run(["acquire", "UNIT", "--session", session, "--not-model", "model-a"]);
  assert.deepEqual(skipped.result.skipped, [{ alias: "m1", reason: "model model-a excluded" }]);
});

test("acquire walks the route in order, skips excluded models and reports why", async () => {
  fresh();
  const session = await startSession();
  const first = await run(["acquire", "UNIT", "--session", session, "--not-model", "model-a", "--task", "T1"]);
  assert.equal(first.exit, 0);
  assert.deepEqual([first.result.status, first.result.alias, first.result.fallback], ["ok", "m2", undefined]);
  assert.deepEqual(first.result.skipped, [{ alias: "m1", reason: "model model-a excluded" }]);
  assert.match(first.result.lease_id, /^main\.0\.[0-9a-f]{8}$/);
  const only = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.equal(only.result.alias, "o1");
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--alias", "nope"])).exit, 1);
  assert.equal((await run(["acquire", "NOPE", "--session", session])).exit, 1);
});

test("lease TTL defaults by role weight and --ttl overrides it", async () => {
  fresh();
  const session = await startSession();
  const ttls = [["RUNNER", 30], ["UNIT", 90], ["JUDGE", 120]];
  const entries = [];
  for (const [role] of ttls) entries.push((await run(["acquire", role, "--session", session, "--alias", "m1"])).result);
  entries.forEach((entry, index) => assert.equal(entry.expires_at, minutesFromNow(ttls[index][1])));
  const custom = await run(["acquire", "UNIT", "--session", session, "--alias", "o1", "--ttl", "7"]);
  assert.equal(custom.result.expires_at, minutesFromNow(7));
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--ttl", "0"])).exit, 1);
});

test("a full pool is a wait: exit 3, session not paused", async () => {
  fresh();
  const session = await startSession();
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--alias", "o1"])).exit, 0);
  const waiting = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.equal(waiting.exit, 3);
  assert.equal(waiting.result.status, "wait");
  assert.match(waiting.result.skipped[0].reason, /pool other at cap \(1\/1\)/);
  const status = await run(["status"]);
  assert.equal(status.result.sessions.find(({ id }) => id === session).paused, null);
  const retry = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.equal(retry.result.status, "wait");
});

test("an expired lease frees its slot", async () => {
  fresh();
  const session = await startSession();
  await run(["acquire", "UNIT", "--session", session, "--alias", "o1", "--ttl", "10"]);
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--alias", "o1"])).exit, 3);
  const later = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"], { now: minutesFromNow(10) });
  assert.equal(later.exit, 0);
  assert.match(later.result.lease_id, /^other\.0\./);
});

test("a blocked acquire pauses the session; paused acquires claim nothing until resume", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", "--for", "2h"]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(blocked.exit, 3);
  assert.equal(blocked.result.status, "blocked");
  assert.equal(blocked.result.role, "RUNNER");
  assert.deepEqual(blocked.result.blocked, [{
    alias: "m1",
    pool: "main",
    level: "off",
    source: "override",
    reason: "pool main is off (override): override off on main until 2026-11-14T14:00:00.000Z",
    resets_at: "2026-11-14T14:00:00.000Z",
  }]);
  assert.equal(blocked.result.resume_at, "2026-11-14T14:00:00.000Z");
  assert.deepEqual(blocked.result.options, ["wait until 2026-11-14T14:00:00.000Z", "!budget main clear", "!preset <name>", "!resume (continue without RUNNER)"]);

  const paused = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.equal(paused.exit, 3);
  assert.equal(paused.result.status, "paused");
  assert.equal(paused.result.paused.role, "RUNNER");
  assert.equal((await run(["status"])).result.pools.find(({ pool }) => pool === "other").leases.length, 0);

  assert.equal((await run(["session", "resume", "--session", session])).result.resumed, true);
  const resumed = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.equal(resumed.exit, 0);
});

test("blocked options offer approval for reserve pools and fallback when one is eligible", async () => {
  fresh();
  const session = await startSession();
  const needsApproval = await run(["acquire", "JUDGE", "--session", session]);
  assert.equal(needsApproval.result.status, "blocked");
  assert.ok(needsApproval.result.options.includes("approve held"));
  assert.equal(needsApproval.result.options.includes("acquire --allow-fallback"), false);
  await run(["session", "resume", "--session", session]);
  await run(["set", "main", "save", "--until", "cleared"]);
  const lightRole = await run(["acquire", "RUNNER", "--session", session]);
  assert.ok(lightRole.result.options.includes("acquire --allow-fallback"));
  assert.ok(lightRole.result.options.includes("!budget main clear"));
});

test("allow-fallback uses a non-off alias the role would not otherwise get, never for cap waits", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "save", "--until", "cleared"]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(blocked.result.status, "blocked");
  await run(["session", "resume", "--session", session]);
  const fallback = await run(["acquire", "RUNNER", "--session", session, "--allow-fallback"]);
  assert.equal(fallback.exit, 0);
  assert.deepEqual([fallback.result.alias, fallback.result.fallback, fallback.result.level], ["m1", true, "save"]);

  await run(["session", "set", "--session", session, "--mode", "fast"]);
  await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  const wait = await run(["acquire", "UNIT", "--session", session, "--alias", "o1", "--allow-fallback"]);
  assert.equal(wait.result.status, "wait");
});

test("allow-fallback needs an approval on a reserve pool and never takes an off pool", async () => {
  fresh();
  const session = await startSession();
  const unapproved = await run(["acquire", "RECON", "--session", session, "--alias", "h1", "--allow-fallback"]);
  assert.equal(unapproved.result.status, "blocked");
  await run(["session", "resume", "--session", session]);
  await run(["approve", "held", "--session", session]);
  const approved = await run(["acquire", "RECON", "--session", session, "--alias", "h1", "--allow-fallback"]);
  assert.deepEqual([approved.exit, approved.result.fallback, approved.result.level], [0, true, "reserve"]);
  await run(["trip", "other", "--kind", "quota", "--until", FUTURE_RESET]);
  const off = await run(["acquire", "RECON", "--session", session, "--alias", "o1", "--allow-fallback"]);
  assert.equal(off.result.status, "blocked");
});

test("a cheap session holds at most 2 leases per pool; other modes use the cap", async () => {
  fresh();
  const cheap = await startSession("cheap");
  const aliases = [];
  for (let index = 0; index < 4; index++) {
    const outcome = await run(["acquire", "FEATURE", "--session", cheap]);
    aliases.push(outcome.result.status === "ok" ? outcome.result.alias : outcome.result.status);
  }
  assert.deepEqual(aliases, ["m1", "m1", "o1", "wait"]);
  const share = await run(["acquire", "FEATURE", "--session", cheap, "--alias", "m2"]);
  assert.match(share.result.skipped[0].reason, /cheap session already holds 2 leases on pool main/);

  const balanced = await startSession();
  const used = [];
  for (let index = 0; index < 2; index++) used.push((await run(["acquire", "FEATURE", "--session", balanced, "--alias", "m1"])).exit);
  assert.deepEqual(used, [0, 3]);
});

// ---- release ----

test("release removes only the lease whose id matches; unknown leases report released false", async () => {
  fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "UNIT", "--session", session, "--alias", "m1"])).result;
  const stranger = await run(["release", "main.0.deadbeef", "--outcome", "done"]);
  assert.equal(stranger.exit, 0);
  assert.equal(stranger.result.released, false);
  assert.match(stranger.result.warnings[0], /not found/);
  assert.equal((await run(["status"])).result.pools.find(({ pool }) => pool === "main").leases.length, 1);
  assert.equal((await run(["release", "nonsense", "--outcome", "done"])).result.released, false);
  const released = await run(["release", lease.lease_id, "--outcome", "done"]);
  assert.deepEqual([released.exit, released.result.released], [0, true]);
  assert.equal((await run(["status"])).result.pools.find(({ pool }) => pool === "main").leases.length, 0);
  assert.equal((await run(["release", lease.lease_id, "--outcome", "bogus"])).exit, 1);
});

test("release with outcome quota writes a trip; rate_limit writes a backoff trip", async () => {
  fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "UNIT", "--session", session, "--alias", "m1"])).result;
  const quota = await run(["release", lease.lease_id, "--outcome", "quota", "--until", "2026-11-14T20:00:00Z", "--reason", "out of tokens"]);
  assert.equal(quota.result.released, true);
  assert.deepEqual([quota.result.trip.pool, quota.result.trip.kind, quota.result.trip.until, quota.result.trip.reason], ["main", "quota", "2026-11-14T20:00:00.000Z", "out of tokens"]);
  const after = await levelOf(session);
  assert.deepEqual([after.level, after.source, after.resets_at], ["off", "trip", "2026-11-14T20:00:00.000Z"]);

  const other = (await run(["acquire", "UNIT", "--session", session, "--alias", "o1"])).result;
  const limited = await run(["release", other.lease_id, "--outcome", "rate_limit"]);
  assert.deepEqual([limited.result.trip.kind, limited.result.trip.strikes, limited.result.trip.until], ["rate_limit", 1, minutesFromNow(15)]);
});

test("release of a hand-made lease without model exits 0, writes the trip and records model null", async () => {
  const env = fresh();
  const directory = join(env.stateDir, "leases", "main");
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "0.json"), JSON.stringify({
    schema: 1,
    lease_id: "main.0.deadbeef",
    pool: "main",
    slot: 0,
    session: "hand",
    alias: "m1",
    role: "UNIT",
    task: null,
    acquired_at: NOW,
    expires_at: minutesFromNow(30),
  }), "utf8");
  const released = await run(["release", "main.0.deadbeef", "--outcome", "quota", "--until", "2026-11-14T20:00:00Z"]);
  assert.deepEqual([released.exit, released.result.released], [0, true]);
  assert.equal(released.result.trip.pool, "main");
  assert.equal(released.result.warnings.filter((warning) => /could not (record release history|append history)/.test(warning)).length, 0);
  const records = readHistory(env.historyDir, "leases").records;
  assert.equal(records.length, 1);
  assert.deepEqual([records[0].event, records[0].model, records[0].outcome], ["release", null, "quota"]);
  const retry = await run(["release", "main.0.deadbeef", "--outcome", "done"]);
  assert.equal(retry.result.released, false);
});

// ---- check and exports ----

test("check reports the blocking level and source, exit 3 when not allowed, exit 1 on unknown input", async () => {
  fresh();
  const session = await startSession();
  await run(["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]);
  const blocked = await run(["check", "m1", "UNIT", "--session", session]);
  assert.equal(blocked.exit, 3);
  assert.deepEqual([blocked.result.allowed, blocked.result.level, blocked.result.source, blocked.result.pool, blocked.result.model], [false, "off", "trip", "main", "model-a"]);
  assert.match(blocked.result.reason, /pool main is off \(trip\)/);
  assert.equal((await run(["check", "nope", "UNIT", "--session", session])).exit, 1);
  assert.equal((await run(["check", "m1", "UNIT"])).exit, 1);
  const byPreset = await run(["check", "o1", "UNIT", "--preset", "alt"]);
  assert.equal(byPreset.exit, 0);
});

test("checkAlias and presetAliasModels serve supervise", async () => {
  fresh();
  const viaPreset = await checkAlias({ presetName: "default", alias: "M1", role: "UNIT", now: NOW });
  assert.deepEqual([viaPreset.alias, viaPreset.allowed, viaPreset.fallback_eligible], ["m1", true, true]);
  const session = await startSession("alt");
  const viaSession = await checkAlias({ sessionId: session, alias: "m1", role: "RECON", now: NOW });
  assert.deepEqual([viaSession.level, viaSession.allowed, viaSession.fallback_eligible], ["save", false, true]);
  assert.deepEqual(presetAliasModels("default"), { m1: "model-a", m2: "model-b", o1: "model-c", h1: "model-d", f1: "Fable", s1: "sonnet" });
});

// ---- status ----

test("status reports windows with pace, trips, approvals, leases and sessions", async () => {
  const env = fresh();
  const resetsAt = iso(NOW_MS + 150 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 60, resetsAt, windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  await run(["acquire", "UNIT", "--session", session, "--task", "T9", "--alias", "m1", "--pace", "force"]);
  await run(["trip", "held", "--kind", "quota", "--until", FUTURE_RESET]);
  const { result } = await run(["status", "--session", session]);
  const main = result.pools.find(({ pool }) => pool === "main");
  assert.deepEqual(main.windows, [{
    id: "w2", used_percent: 60, projected_percent: 60, elapsed_percent: 50, gap: 10, pace: "ahead", level: "off", source: "pace", pace_ahead: true, level_until: minutesFromNow(15), resets_at: resetsAt, stale: false,
  }]);
  assert.equal(main.level, "off");
  assert.deepEqual(main.leases.map(({ session: owner, alias, role, task, age_minutes }) => [owner, alias, role, task, age_minutes]), [[session, "m1", "UNIT", "T9", 0]]);
  assert.equal(result.pools.find(({ pool }) => pool === "held").trip.kind, "quota");
  assert.deepEqual(result.sessions.map(({ id, preset, mode, paused, lease_count }) => [id, preset, mode, paused, lease_count]), [[session, "default", "balanced", null, 1]]);
  const text = await run(["status", "--session", session, "--text"]);
  assert.match(text.output, /^status at 2026-11-14T12:00:00.000Z, session /);
  assert.match(text.output, /w2\s+60%\s+60%\s+50%\s+10\s+ahead\s+off\s+false/);
  assert.match(text.output, /level\s+stale\s+level until\s+resets/);
  const stale = await run(["status", "--session", session, "--text"], { now: minutesFromNow(20) });
  assert.match(stale.output, /w2\s+60%\s+60%\s+53.3%\s+6.7\s+ahead\s+off\s+true/);
});

// ---- cmd grammar ----

test("cmd maps every user command and adds the command name", async () => {
  fresh();
  const session = await startSession();
  const cmd = (text) => run(["cmd", "--session", session, text]);
  const set = await cmd("!budget o1 save here for 90m");
  assert.deepEqual([set.exit, set.result.command, set.result.scope, set.result.expires_at], [0, "set", "session", minutesFromNow(90)]);
  const globalSet = await cmd("!budget main off until cleared");
  assert.deepEqual([globalSet.result.scope, globalSet.result.duration], ["global", "cleared"]);
  assert.deepEqual([(await cmd("!budget o1 clear here")).result.command, (await cmd("!budget main clear")).result.existed], ["clear", true]);
  assert.deepEqual((await cmd("!budget main untrip")).result.command, "untrip");
  const mode = await cmd("!mode cheap");
  assert.equal(mode.result.mode, "cheap");
  const preset = await cmd("!preset alt");
  assert.equal(preset.result.preset, "alt");
  assert.deepEqual([(await cmd("!resume")).result.command, (await cmd("!status")).result.command], ["session resume", "status"]);
  assert.equal((await cmd("!budget main save until reset")).exit, 1);
});

test("cmd rejects ok, unknown text and malformed durations", async () => {
  fresh();
  const session = await startSession();
  const cmd = (text) => run(["cmd", "--session", session, text]);
  const unknown = await cmd("!budget zzz ok");
  assert.equal(unknown.exit, 1);
  assert.match(unknown.error, /unknown target zzz/);
  assert.match((await cmd("!budget main ok")).error, /use clear/);
  for (const text of ["!bogus", "!budget main save for 2 weeks", "!budget main", "!mode turbo extra", "hello"]) {
    const ask = await cmd(text);
    assert.equal(ask.exit, 2, text);
    assert.equal(ask.result.candidates.length, 8);
  }
  assert.equal((await run(["cmd", "--session", "nosuch", "!status"])).exit, 1);
});

// ---- pause lifting ----

async function pausedFor(role, setup) {
  const session = await startSession();
  for (const args of setup) assert.equal((await run(args)).exit, 0, args.join(" "));
  const blocked = await run(["acquire", role, "--session", session]);
  assert.equal(blocked.result.status, "blocked");
  return session;
}

async function pausedOf(session) {
  return (await run(["status"])).result.sessions.find(({ id }) => id === session).paused;
}

test("blocked, then acquire --allow-fallback gets the fallback and lifts the pause", async () => {
  fresh();
  const session = await pausedFor("RUNNER", [["set", "main", "save", "--until", "cleared"]]);
  const plain = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(plain.result.status, "paused");
  const fallback = await run(["acquire", "RUNNER", "--session", session, "--allow-fallback"]);
  assert.deepEqual([fallback.exit, fallback.result.status, fallback.result.fallback], [0, "ok", true]);
  assert.equal(await pausedOf(session), null);
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--alias", "o1"])).exit, 0);
});

test("--allow-fallback on a paused session that still has nothing allowed stays blocked and paused", async () => {
  fresh();
  const session = await pausedFor("RUNNER", [["set", "main", "off", "--until", "cleared"]]);
  const again = await run(["acquire", "RUNNER", "--session", session, "--allow-fallback"]);
  assert.equal(again.result.status, "blocked");
  assert.equal((await pausedOf(session)).role, "RUNNER");
});

const LIFTING_OPTIONS = [
  { name: "clear", role: "RUNNER", setup: [["set", "main", "off", "--until", "cleared"]], lift: (session) => ["clear", "main", "--session", session] },
  { name: "untrip", role: "RUNNER", setup: [["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]], lift: (session) => ["untrip", "main", "--session", session] },
  { name: "approve", role: "JUDGE", setup: [], lift: (session) => ["approve", "held", "--session", session] },
  { name: "session set --preset", role: "JUDGE", setup: [], lift: (session) => ["session", "set", "--session", session, "--preset", "alt"] },
  { name: "cmd !budget clear", role: "RUNNER", setup: [["set", "main", "off", "--until", "cleared"]], lift: (session) => ["cmd", "--session", session, "!budget main clear"] },
  { name: "cmd !budget untrip", role: "RUNNER", setup: [["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]], lift: (session) => ["cmd", "--session", session, "!budget main untrip"] },
  { name: "cmd !preset", role: "JUDGE", setup: [], lift: (session) => ["cmd", "--session", session, "!preset alt"] },
];

for (const { name, role, setup, lift } of LIFTING_OPTIONS) {
  test(`pause lifting: ${name} lifts the pause of the given session`, async () => {
    fresh();
    const session = await pausedFor(role, setup);
    const other = await startSession();
    assert.equal((await run(["acquire", role, "--session", other])).result.status, "blocked");
    assert.equal((await run(lift(session))).exit, 0);
    assert.equal(await pausedOf(session), null);
    assert.notEqual(await pausedOf(other), null);
    assert.equal((await run(["acquire", role, "--session", session])).exit, 0);
  });
}

test("pause lifting: a global clear without --session and a mode change leave the pause", async () => {
  fresh();
  const session = await pausedFor("RUNNER", [["set", "main", "off", "--until", "cleared"]]);
  await run(["session", "set", "--session", session, "--mode", "fast"]);
  assert.notEqual(await pausedOf(session), null);
  await run(["clear", "main"]);
  assert.notEqual(await pausedOf(session), null);
});

test("a pause ends at its resume_at; one without resume_at stays until lifted", async () => {
  fresh();
  const timed = await pausedFor("RUNNER", [["set", "main", "off", "--for", "2h"]]);
  const before = await run(["acquire", "RUNNER", "--session", timed], { now: minutesFromNow(119) });
  assert.equal(before.result.status, "paused");
  const after = await run(["acquire", "RUNNER", "--session", timed], { now: minutesFromNow(120) });
  assert.deepEqual([after.exit, after.result.status], [0, "ok"]);
  assert.equal(await pausedOf(timed), null);

  const open = await pausedFor("RUNNER", [["set", "main", "off", "--until", "cleared"]]);
  const later = await run(["acquire", "RUNNER", "--session", open], { now: minutesFromNow(60 * 24 * 30) });
  assert.equal(later.result.status, "paused");
});

// ---- no loosening through expiry ----

test("set refuses a new expiry earlier than an active global override's, for every level pairing", async () => {
  fresh();
  const cases = [
    { existing: ["off", "--until", "cleared"], attempt: ["off", "--for", "30m"], refused: true },
    { existing: ["save", "--for", "2h"], attempt: ["save", "--for", "30m"], refused: true },
    { existing: ["save", "--for", "2h"], attempt: ["off", "--for", "30m"], refused: true },
    { existing: ["off", "--for", "30m"], attempt: ["save", "--for", "2h"], refused: true },
    { existing: ["save", "--for", "2h"], attempt: ["save", "--for", "2h"], refused: false },
    { existing: ["save", "--for", "2h"], attempt: ["off", "--for", "3h"], refused: false },
    { existing: ["save", "--for", "2h"], attempt: ["save", "--until", "cleared"], refused: false },
  ];
  for (const { existing, attempt, refused } of cases) {
    const label = `${existing.join(" ")} then ${attempt.join(" ")}`;
    await run(["clear", "main"]);
    assert.equal((await run(["set", "main", ...existing])).exit, 0, label);
    const outcome = await run(["set", "main", ...attempt]);
    assert.equal(outcome.exit, refused ? 1 : 0, label);
    if (refused) assert.match(outcome.error, /clear it first/);
  }
});

test("a refused shorter override leaves the long one in force an hour later", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", "--until", "cleared"]);
  assert.equal((await run(["set", "main", "off", "--for", "30m"])).exit, 1);
  const later = await levelOf(session, "m1", "UNIT", { now: minutesFromNow(60) });
  assert.deepEqual([later.level, later.source], ["off", "override"]);
});

// ---- blocked detail ----

test("blocked carries skipped, and says so when every alias was excluded", async () => {
  fresh();
  const session = await startSession();
  const excluded = await run(["acquire", "RUNNER", "--session", session, "--not-model", "MODEL-A"]);
  assert.equal(excluded.exit, 3);
  assert.deepEqual([excluded.result.status, excluded.result.blocked], ["blocked", []]);
  assert.deepEqual(excluded.result.skipped, [{ alias: "m1", reason: "model model-a excluded" }]);
  assert.equal(excluded.result.reason, "every alias excluded by --not-model");
  assert.equal(await pausedOf(session), null);

  await run(["set", "main", "off", "--until", "cleared"]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(blocked.result.blocked.length, 1);
  assert.deepEqual(blocked.result.skipped, []);
  assert.equal("reason" in blocked.result, false);
});

// ---- release reasons ----

test("release says busy for a locked slot and not found for a missing one", async () => {
  const env = fresh();
  const stranger = await run(["release", "main.0.deadbeef", "--outcome", "done"]);
  assert.deepEqual([stranger.result.released, stranger.result.reason], [false, "not found"]);
  mkdirSync(join(env.stateDir, "leases", "main", "0.json"), { recursive: true });
  const locked = await run(["release", "main.0.deadbeef", "--outcome", "done"]);
  assert.deepEqual([locked.exit, locked.result.released, locked.result.reason], [0, false, "busy"]);
  assert.match(locked.result.warnings[0], /locked/);
});

// ---- cmd grammar ----

test("cmd accepts here and the duration in either order", async () => {
  fresh();
  const session = await startSession();
  const cmd = (text) => run(["cmd", "--session", session, text]);
  for (const text of ["!budget o1 save here for 90m", "!budget o1 save for 90m here", "!budget o1 save until cleared here"]) {
    const outcome = await cmd(text);
    assert.deepEqual([outcome.exit, outcome.result.scope], [0, "session"], text);
  }
  assert.equal((await cmd("!budget o1 save 90m")).exit, 2);
  assert.equal((await cmd("!budget o1 clear here")).result.existed, true);
  const swapped = await cmd("!budget main off for 2h here");
  assert.deepEqual([swapped.exit, swapped.result.scope, swapped.result.expires_at], [0, "session", minutesFromNow(120)]);
  assert.equal((await cmd("!budget main off here here")).exit, 2);
});

test("!preset with an unknown name is an ASK listing the presets", async () => {
  fresh();
  const session = await startSession();
  const ask = await run(["cmd", "--session", session, "!preset nosuch"]);
  assert.equal(ask.exit, 2);
  assert.deepEqual(ask.result.candidates.sort(), ["alt", "default"]);
});

// ---- here: a session-scoped ceiling ----

const hereArguments = (session, ...rest) => ["--here", "--session", session, ...rest];

test("here ok raises this session above its preset and leaves another session on the same preset alone", async () => {
  fresh();
  const raised = await startSession("alt");
  const other = await startSession("alt");
  assert.equal((await levelOf(raised, "m1", "RECON")).level, "save");
  const set = await run(["set", "main", "ok", ...hereArguments(raised, "--for", "1h")]);
  assert.deepEqual([set.exit, set.result.scope, set.result.level], [0, "session", "ok"]);
  const own = await levelOf(raised, "m1", "RECON");
  assert.deepEqual([own.level, own.source, own.allowed], ["ok", "session", true]);
  assert.equal((await levelOf(other, "m1", "RECON")).level, "save");
  assert.equal((await levelOf(raised, "m1", "RECON", { now: minutesFromNow(60) })).level, "save");
  const changed = await run(["session", "set", "--session", raised, "--mode", "balanced"]);
  assert.equal(changed.result.mode, "balanced");
  assert.equal((await levelOf(raised, "m1", "RECON")).level, "ok");
});

test("here ok never beats a global override, a trip or measured usage", async () => {
  const env = fresh();
  const session = await startSession("alt");
  await run(["set", "main", "ok", ...hereArguments(session, "--until", "cleared")]);
  assert.equal((await levelOf(session)).level, "ok");

  await run(["set", "main", "off", "--for", "2h"]);
  const overridden = await levelOf(session);
  assert.deepEqual([overridden.level, overridden.source], ["off", "override"]);
  await run(["clear", "main"]);

  await run(["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]);
  const tripped = await levelOf(session);
  assert.deepEqual([tripped.level, tripped.source], ["off", "trip"]);
  await run(["untrip", "main"]);

  writeCache(env, "inst", [{ id: "w2", usedPercent: 90, resetsAt: FUTURE_RESET }]);
  const ahead = await levelOf(session);
  assert.deepEqual([ahead.level, ahead.source], ["off", "pace"]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 96, resetsAt: FUTURE_RESET }]);
  assert.equal((await levelOf(session)).level, "off");
});

test("force here lifts pace for that session only; clear restores measurement", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 60, resetsAt: minutesFromNow(150), windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  const other = await startSession();
  const set = await run(["set", "main", "force", ...hereArguments(session, "--for", "1h")]);
  assert.deepEqual([set.exit, set.result.level, set.result.scope], [0, "force", "session"]);
  const saved = await levelOf(session);
  assert.deepEqual([saved.level, saved.source, saved.reason], ["ok", "session", "forced in this session; pace ahead ignored"]);
  assert.deepEqual([(await levelOf(other)).level, (await levelOf(other)).source], ["off", "pace"]);

  writeCache(env, "inst", [{ id: "w2", usedPercent: 90, resetsAt: FUTURE_RESET }]);
  const reserved = await levelOf(session);
  assert.deepEqual([reserved.level, reserved.source, reserved.reason], ["ok", "session", "forced in this session; pace ahead ignored"]);
  assert.equal((await levelOf(other)).level, "off");
  assert.equal((await run(["clear", "main", ...hereArguments(session)])).result.existed, true);
  assert.deepEqual([(await levelOf(session)).level, (await levelOf(session)).source], ["off", "pace"]);
});

test("force still obeys off windows, global overrides and trips", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 90, resetsAt: FUTURE_RESET }]);
  const session = await startSession();
  await run(["set", "main", "force", ...hereArguments(session, "--until", "cleared")]);
  await run(["set", "main", "save", "--until", "cleared"]);
  assert.deepEqual([(await levelOf(session)).level, (await levelOf(session)).source], ["save", "override"]);
  await run(["clear", "main"]);
  await run(["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]);
  assert.deepEqual([(await levelOf(session)).level, (await levelOf(session)).source], ["off", "trip"]);
  await run(["untrip", "main"]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 95, resetsAt: FUTURE_RESET }]);
  assert.deepEqual([(await levelOf(session)).level, (await levelOf(session)).source], ["off", "measured"]);
});

test("force on an ok pool resolves like ok here: no forced reason, no forced history", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: minutesFromNow(150), windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  assert.deepEqual([(await levelOf(session)).level, (await levelOf(session)).source], ["ok", "measured"]);
  await run(["set", "main", "force", ...hereArguments(session, "--until", "cleared")]);
  const decision = await levelOf(session);
  assert.deepEqual([decision.level, decision.source], ["ok", "measured"]);
  assert.doesNotMatch(decision.reason, /forced/);
  assert.equal(Object.hasOwn(decision, "forced"), false);
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--alias", "m1"])).exit, 0);
  const record = readHistory(env.historyDir, "leases").records.find(({ event, session: id }) => event === "acquire" && id === session);
  assert.equal(Object.hasOwn(record, "forced"), false);
});

test("force on an unmeasured preset reserve pool resolves like ok here: no forced reason, no forced history", async () => {
  const env = fresh();
  const session = await startSession();
  await run(["set", "held", "force", ...hereArguments(session, "--until", "cleared")]);
  const decision = await levelOf(session, "h1", "JUDGE");
  assert.deepEqual([decision.level, decision.source, decision.reason], ["ok", "session", "session override ok on held"]);
  assert.equal(Object.hasOwn(decision, "forced"), false);
  assert.equal((await run(["acquire", "JUDGE", "--session", session, "--alias", "h1"])).exit, 0);
  const record = readHistory(env.historyDir, "leases").records.find(({ event, session: id }) => event === "acquire" && id === session);
  assert.equal(Object.hasOwn(record, "forced"), false);
});

test("global force rejects until cleared in the CLI and asks inline", async () => {
  fresh();
  const session = await startSession();
  const direct = await run(["set", "main", "force", "--until", "cleared"]);
  assert.deepEqual([direct.exit, direct.error], [1, "global force requires --for or --until reset"]);
  const inline = await run(["cmd", "--session", session, "!budget main force until cleared"]);
  assert.equal(inline.exit, 2);
  assert.match(inline.result.ask, /for 2h.*until reset/);
  assert.deepEqual(inline.result.candidates, ["for 2h", "until reset"]);
});

test("status shows force and only a forced acquire records forced history", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 60, resetsAt: minutesFromNow(150), windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  const other = await startSession();
  await run(["set", "main", "force", ...hereArguments(session, "--for", "1h")]);
  const status = await run(["status", "--session", session]);
  const override = status.result.pools.find(({ pool }) => pool === "main").overrides[0];
  assert.deepEqual([override.target, override.level, override.scope], ["main", "force", session]);
  const text = await run(["status", "--session", session, "--text"]);
  assert.match(text.output, new RegExp(`main\\s+${session}\\s+force\\s+for`));
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--alias", "m1"])).exit, 0);
  const otherResult = await run(["acquire", "UNIT", "--session", other, "--alias", "m1"]);
  assert.equal(otherResult.result.status, "pace_ahead");
  const records = readHistory(env.historyDir, "leases").records.filter(({ event }) => event === "acquire");
  assert.equal(records.length, 1);
  assert.equal(records[0].forced, true);
});

test("a here model-key override beats a here pool override for that model only", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", ...hereArguments(session, "--until", "cleared")]);
  const keyed = await run(["set", "m1", "ok", ...hereArguments(session, "--until", "cleared")]);
  assert.equal(keyed.result.target, "main:model-a");
  const first = await levelOf(session, "m1", "UNIT");
  assert.deepEqual([first.level, first.source], ["ok", "session"]);
  assert.equal((await levelOf(session, "m2", "UNIT")).level, "off");
});

test("a global ok is rejected, ok is accepted only with here", async () => {
  fresh();
  const session = await startSession();
  const refused = await run(["set", "main", "ok", "--until", "cleared"]);
  assert.equal(refused.exit, 1);
  assert.match(refused.error, /use clear/);
  const viaCommand = await run(["cmd", "--session", session, "!budget main ok for 1h"]);
  assert.equal(viaCommand.exit, 1);
  const here = await run(["cmd", "--session", session, "!budget main ok here for 1h"]);
  assert.deepEqual([here.exit, here.result.level, here.result.scope], [0, "ok", "session"]);
});

test("a here override is replaced by a shorter or looser one, without clearing", async () => {
  fresh();
  const session = await startSession();
  assert.equal((await run(["set", "main", "off", ...hereArguments(session, "--until", "cleared")])).exit, 0);
  assert.equal((await levelOf(session)).level, "off");
  const shorter = await run(["set", "main", "off", ...hereArguments(session, "--for", "30m")]);
  assert.deepEqual([shorter.exit, shorter.result.expires_at], [0, minutesFromNow(30)]);
  const looser = await run(["set", "main", "save", ...hereArguments(session, "--for", "10m")]);
  assert.equal(looser.exit, 0);
  assert.equal((await levelOf(session)).level, "save");
  assert.equal((await levelOf(session, "m1", "UNIT", { now: minutesFromNow(10) })).level, "ok");
});

test("here without a duration lasts until reset; an unmeasured target asks", async () => {
  const env = fresh();
  const session = await startSession("alt");
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  const measured = await run(["set", "main", "ok", ...hereArguments(session)]);
  assert.deepEqual([measured.exit, measured.result.duration, measured.result.expires_at], [0, "reset", "2026-11-15T00:00:00.000Z"]);
  const unmeasured = await run(["set", "other", "ok", ...hereArguments(session)]);
  assert.equal(unmeasured.exit, 2);
  assert.match(unmeasured.result.ask, /--until reset/);
});

test("a paused result carries the options the blocked result offered", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", "--for", "2h"]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  const paused = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(paused.result.status, "paused");
  assert.equal(paused.result.options, undefined);
  assert.deepEqual(paused.result.paused.options, blocked.result.options);
});

// ---- here lifts the pause; session-scoped approvals ----

const HERE_LIFTS = [
  { name: "set --here", lift: (session) => ["set", "main", "ok", ...hereArguments(session, "--until", "cleared")] },
  { name: "cmd !budget ... here", lift: (session) => ["cmd", "--session", session, "!budget main ok here until cleared"] },
  { name: "set force --here", lift: (session) => ["set", "main", "force", ...hereArguments(session, "--until", "cleared")] },
];

for (const { name, lift } of HERE_LIFTS) {
  test(`pause lifting: ${name} lifts the session's pause, so the next acquire is dispatched`, async () => {
    fresh();
    const session = await startSession();
    await run(["set", "main", "off", ...hereArguments(session, "--until", "cleared")]);
    assert.equal((await run(["acquire", "RUNNER", "--session", session])).result.status, "blocked");
    assert.notEqual(await pausedOf(session), null);
    const other = await startSession();
    assert.equal((await run(["acquire", "RUNNER", "--session", other])).exit, 0);
    assert.equal((await run(lift(session))).exit, 0);
    assert.equal(await pausedOf(session), null);
    assert.equal((await run(["acquire", "RUNNER", "--session", session])).exit, 0);
  });
}

test("a global set leaves the pause; only here lifts it", async () => {
  fresh();
  const session = await pausedFor("RUNNER", [["set", "main", "off", "--until", "cleared"]]);
  await run(["set", "main", "off", "--until", "cleared", "--session", session]);
  assert.notEqual(await pausedOf(session), null);
});

test("a block by the preset ceiling offers a here raise to the lowest level that allows the role", async () => {
  fresh();
  const light = await startSession("alt");
  const blockedLight = await run(["acquire", "RUNNER", "--session", light]);
  assert.equal(blockedLight.result.status, "blocked");
  assert.ok(blockedLight.result.options.includes("!budget main ok here"));
  const heavy = await startSession();
  const blockedHeavy = await run(["acquire", "JUDGE", "--session", heavy]);
  assert.ok(blockedHeavy.result.options.includes("!budget held save here"));
  assert.ok(blockedHeavy.result.options.includes("approve held"));

  const raised = await run(["cmd", "--session", light, "!budget main ok here until cleared"]);
  assert.equal(raised.exit, 0);
  assert.equal((await run(["acquire", "RUNNER", "--session", light])).exit, 0);
});

test("a block that a global override or usage also binds offers no here raise", async () => {
  const env = fresh();
  const overridden = await pausedFor("RUNNER", [["set", "main", "off", "--until", "cleared"]]);
  const paused = await run(["acquire", "RUNNER", "--session", overridden]);
  assert.deepEqual(paused.result.paused.options.filter((option) => option.endsWith(" here")), []);
  await run(["clear", "main", "--session", overridden]);
  await run(["clear", "main"]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 96, resetsAt: FUTURE_RESET }]);
  const measured = await startSession("alt");
  const blocked = await run(["acquire", "RUNNER", "--session", measured]);
  assert.equal(blocked.result.status, "blocked");
  assert.deepEqual(blocked.result.options.filter((option) => option.endsWith(" here")), []);
});

const hasSessionApproval = (env, session, pool) => JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8")).approvals?.[pool] !== undefined;

test("approving a reserve raised with here is visible to that session only and writes no machine-wide file", async () => {
  const env = fresh();
  const raised = await startSession();
  const other = await startSession();
  await run(["set", "main", "reserve", ...hereArguments(raised, "--until", "cleared")]);
  await run(["set", "main", "reserve", ...hereArguments(other, "--until", "cleared")]);
  assert.equal((await levelOf(raised, "m1", "JUDGE")).allowed, false);
  const approved = await run(["approve", "main", "--session", raised]);
  assert.deepEqual([approved.exit, approved.result.scope, approved.result.until], [0, "session", "2026-11-15T12:00:00.000Z"]);
  assert.equal(existsSync(join(env.stateDir, "approvals", "main.json")), false);
  assert.equal(hasSessionApproval(env, raised, "main"), true);
  assert.equal(hasSessionApproval(env, other, "main"), false);

  const own = await levelOf(raised, "m1", "JUDGE");
  assert.deepEqual([own.allowed, own.approved], [true, true]);
  assert.equal((await levelOf(other, "m1", "JUDGE")).allowed, false);
  const status = (session) => run(["status", "--session", session]).then(({ result }) => result.pools.find(({ pool }) => pool === "main").approval);
  assert.deepEqual(await status(raised), { scope: raised, at: NOW.replace("Z", ".000Z"), until: "2026-11-15T12:00:00.000Z" });
  assert.equal(await status(other), null);
  assert.equal((await levelOf(raised, "m1", "JUDGE", { now: minutesFromNow(24 * 60) })).allowed, false);
});

test("approving a preset or global reserve stays machine-wide and other sessions at reserve inherit it", async () => {
  const env = fresh();
  const first = await startSession();
  const second = await startSession();
  const preset = await run(["approve", "held", "--session", first]);
  assert.deepEqual([preset.exit, preset.result.scope], [0, "machine"]);
  assert.equal(existsSync(join(env.stateDir, "approvals", "held.json")), true);
  assert.equal(hasSessionApproval(env, first, "held"), false);
  assert.equal((await levelOf(second, "h1", "JUDGE")).allowed, true);

  await run(["set", "main", "reserve", "--until", "cleared"]);
  const global = await run(["approve", "main", "--session", first]);
  assert.equal(global.result.scope, "machine");
  assert.equal(existsSync(join(env.stateDir, "approvals", "main.json")), true);
  assert.equal((await levelOf(second, "m1", "JUDGE")).allowed, true);
});

test("approval scope: a global reserve plus a here reserve writes a machine-wide approval", async () => {
  const env = fresh();
  const session = await startSession();
  await run(["set", "main", "reserve", "--until", "cleared"]);
  await run(["set", "main", "reserve", "--here", "--session", session, "--until", "cleared"]);
  const approved = await run(["approve", "main", "--session", session]);
  assert.deepEqual([approved.exit, approved.result.scope], [0, "machine"]);
  assert.equal(existsSync(join(env.stateDir, "approvals", "main.json")), true);
  assert.equal(hasSessionApproval(env, session, "main"), false);
});

test("!mode with an unknown mode is an ASK quoting the grammar, not an error", async () => {
  fresh();
  const session = await startSession();
  const ask = await run(["cmd", "--session", session, "!mode turbo"]);
  assert.equal(ask.exit, 2);
  assert.match(ask.result.ask, /!mode <fast\|balanced\|cheap>/);
  assert.equal((await run(["cmd", "--session", session, "!mode cheap"])).exit, 0);
});

// ---- Revision 6: behaviour ----

test("FB1: a pace-ahead result resumes when its gap reaches the band edge", async () => {
  const env = fresh();
  const resetsAt = iso(CHECKED_AT_MS + 150 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 60, resetsAt, windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  const checked = await levelOf(session);
  assert.equal(checked.resets_at, minutesFromNow(10));
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(blocked.result.status, "pace_ahead");
  assert.equal(blocked.result.level_until, minutesFromNow(10));
});

test("FB2: blocked options label !resume as continuing without the role", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", "--until", "cleared"]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  assert.ok(blocked.result.options.includes("!resume (continue without RUNNER)"));
});

test("FB3: wait reports the earliest retry and every holder on full pools", async () => {
  fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "UNIT", "--session", session, "--alias", "o1", "--ttl", "20"])).result;
  const waiting = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.equal(waiting.result.retry_at, lease.expires_at);
  assert.deepEqual(waiting.result.holders, [{ pool: "other", session, alias: "o1", role: "UNIT", expires_at: lease.expires_at }]);
});

test("O2: a paused acquire re-checks the paused role and proceeds when it is allowed", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "save", "--until", "cleared"]);
  assert.equal((await run(["acquire", "RUNNER", "--session", session])).result.status, "blocked");
  await run(["clear", "main"]);
  assert.notEqual(await pausedOf(session), null);
  const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.deepEqual([acquired.exit, acquired.result.status, acquired.result.alias], [0, "ok", "o1"]);
  assert.equal(await pausedOf(session), null);
});

test("FB7: a trip blocker offers the user untrip command", async () => {
  fresh();
  const session = await startSession();
  await run(["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  assert.ok(blocked.result.options.includes("!budget main untrip"));
});

test("FB8: a full fallback pool returns wait with its holders", async () => {
  fresh();
  const holder = await startSession();
  const session = await startSession();
  await run(["set", "main", "save", "--until", "cleared"]);
  for (let index = 0; index < 3; index++) {
    assert.equal((await run(["acquire", "UNIT", "--session", holder, "--alias", "m1"])).exit, 0);
  }
  const waiting = await run(["acquire", "RUNNER", "--session", session, "--allow-fallback"]);
  assert.equal(waiting.result.status, "wait");
  assert.equal(waiting.result.holders.length, 3);
  assert.equal(waiting.result.retry_at, minutesFromNow(90));
  assert.match(waiting.result.skipped[0].reason, /pool main at cap/);
});

test("FB9: cmd joins every positional after the flags", async () => {
  fresh();
  const session = await startSession();
  const result = await run(["cmd", "--session", session, "!budget", "other", "save", "here", "for", "2h"]);
  assert.deepEqual([result.exit, result.result.scope, result.result.expires_at], [0, "session", minutesFromNow(120)]);
});

test("FB10: a here override warns when another binding stays stricter", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", "--until", "cleared"]);
  const raised = await run(["set", "main", "ok", "--here", "--session", session, "--until", "cleared"]);
  assert.equal(raised.exit, 0);
  assert.ok(raised.result.warnings.some((warning) => warning.includes("override keeps it at off")));
  assert.equal((await levelOf(session)).level, "off");
});

test("FB13: session start with an unknown detected preset asks with preset names", async () => {
  const env = fresh();
  rmSync(join(env.root, "presets", "default.md"));
  writeFileSync(join(env.root, "presets", "detect.json"), JSON.stringify([{ provider: "prov", preset: "missing" }]), "utf8");
  const started = await run(["session", "start", "--provider", "prov"]);
  assert.equal(started.exit, 2);
  assert.deepEqual(started.result.candidates, ["alt"]);
});

test("FB14: --not-model matches a family alias to a pinned family member", async () => {
  fresh();
  const session = await startSession();
  const excluded = await run(["acquire", "ESCALATE", "--session", session, "--not-model", "fable-2026-11-01"]);
  assert.equal(excluded.result.reason, "every alias excluded by --not-model");
  assert.deepEqual(excluded.result.skipped, [{ alias: "f1", reason: "model Fable excluded" }]);
});

test("FB15: an unknown refused lease returns a trip hint without writing a trip", async () => {
  fresh();
  const session = await startSession();
  const released = await run(["release", "main.0.deadbeef", "--outcome", "quota"]);
  assert.deepEqual([released.result.released, released.result.reason, released.result.trip], [false, "not found", undefined]);
  assert.match(released.result.warnings[0], /run trip main --kind quota/);
  const report = await run(["status", "--session", session]);
  assert.equal(report.result.pools.find(({ pool }) => pool === "main").trip, null);
});

test("O3: duration ASKs through cmd use user grammar", async () => {
  fresh();
  const session = await startSession();
  const ask = await run(["cmd", "--session", session, "!budget other save here"]);
  assert.equal(ask.exit, 2);
  assert.match(ask.result.ask, /for 2h, until reset, or until cleared/);
  assert.deepEqual(ask.result.candidates, ["for 2h", "until reset", "until cleared"]);
  assert.doesNotMatch(ask.result.ask, /--for|--until/);
});

test("O4: session overrides persist and report duration and reason", async () => {
  const env = fresh();
  const session = await startSession();
  await run(["set", "other", "save", "--here", "--session", session, "--for", "2h", "--reason", "testing"]);
  const stored = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.deepEqual([stored.overrides.other.duration, stored.overrides.other.reason], ["for", "testing"]);
  const report = await run(["status", "--session", session]);
  const override = report.result.pools.find(({ pool }) => pool === "other").overrides[0];
  assert.deepEqual([override.duration, override.reason], ["for", "testing"]);
});

test("Role tokens: acquire and check accept bracketed mixed-case roles", async () => {
  fresh();
  const session = await startSession();
  const acquired = await run(["acquire", "[rUnNeR]", "--session", session]);
  assert.equal(acquired.exit, 0);
  const checked = await run(["check", "m1", "[uNiT]", "--session", session]);
  assert.deepEqual([checked.exit, checked.result.allowed], [0, true]);
});

// ---- Revision 6: output size ----

test("Output size: JSON results and ASKs are compact one-line strings", async () => {
  fresh();
  const started = await run(["session", "start"]);
  assert.equal(started.output, JSON.stringify(started.result));
  assert.doesNotMatch(started.output, /\n/);
  const ask = await run(["session", "start", "fast cheap"]);
  assert.equal(ask.output, JSON.stringify(ask.result));
  assert.doesNotMatch(ask.output, /\n/);
});

test("Output size: session reports contain only preset pools and their warnings", async () => {
  const env = fresh();
  const registry = REGISTRY.replace("| pool | 1 | - |", "| pool | 1 | t3:outside/w |");
  writeFileSync(join(env.root, "presets", "pools.md"), registry, "utf8");
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  writeCache(env, "minst", [{ id: "pw", usedPercent: 20, resetsAt: FUTURE_RESET }, { id: "mw", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  const started = await run(["session", "start"]);
  assert.deepEqual(started.result.warnings, []);
  assert.equal(started.result.pools.some(({ pool }) => pool === "pool"), false);
  const report = await run(["status", "--session", started.result.session]);
  assert.deepEqual(report.result.warnings, []);
  assert.equal(report.result.pools.some(({ pool }) => pool === "pool"), false);
  const global = await run(["status"]);
  assert.ok(global.result.warnings.some((warning) => warning.includes("source outside")));
});

test("Output size: refused aliases and paused options are not duplicated", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", "--until", "cleared"]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(blocked.result.blocked.length, 1);
  assert.deepEqual(blocked.result.skipped, []);
  const paused = await run(["acquire", "RUNNER", "--session", session]);
  assert.equal(paused.result.options, undefined);
  assert.deepEqual(paused.result.paused.options, blocked.result.options);
});

test("Output size: session set returns four fields, five with settings when a preset is set", async () => {
  fresh();
  const session = await startSession();
  const direct = await run(["session", "set", "--session", session, "--mode", "cheap"]);
  assert.deepEqual(Object.keys(direct.result), ["session", "header", "preset", "mode"]);
  const viaCmd = await run(["cmd", "--session", session, "!preset alt"]);
  assert.deepEqual(Object.keys(viaCmd.result), ["session", "header", "preset", "mode", "settings"]);
});

test("Output size: status lists only recent sessions or live lease holders", async () => {
  fresh();
  const live = await startSession();
  const idle = await startSession();
  await run(["acquire", "UNIT", "--session", live, "--ttl", "6000"]);
  const recent = (await run(["session", "start"], { now: minutesFromNow(23 * 60) })).result.session;
  const report = await run(["status"], { now: minutesFromNow(24 * 60 + 1) });
  assert.deepEqual(report.result.sessions.map(({ id }) => id).sort(), [live, recent].sort());
  assert.equal(report.result.sessions.some(({ id }) => id === idle), false);
});

// ---- Revision 7 ----

test("FC1: a pace close time in the past falls back to the raw window reset", async () => {
  const env = fresh();
  const rawReset = iso(NOW_MS + 240 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 60, resetsAt: rawReset, windowDurationMins: WINDOW_MINUTES }], NOW_MS);
  const session = await startSession();
  const checked = await levelOf(session, "m1", "UNIT", { now: minutesFromNow(120) });
  assert.equal(checked.level, "off");
  assert.equal(checked.resets_at, rawReset);
  const blocked = await run(["acquire", "RUNNER", "--session", session], { now: minutesFromNow(120) });
  assert.equal(blocked.result.status, "pace_ahead");
  assert.equal(blocked.result.level_until, rawReset);
});

test("FC2: a cheap-share wait reports only this session's holders and their earliest expiry", async () => {
  fresh();
  const cheap = await startSession("cheap");
  const own = [];
  for (const ttl of [40, 50]) {
    const acquired = await run(["acquire", "FEATURE", "--session", cheap, "--alias", "m1", "--ttl", String(ttl)]);
    assert.equal(acquired.exit, 0);
    own.push(acquired.result);
  }
  const other = await startSession();
  assert.equal((await run(["acquire", "FEATURE", "--session", other, "--alias", "m1", "--ttl", "10"])).exit, 0);
  const waiting = await run(["acquire", "FEATURE", "--session", cheap, "--alias", "m2"]);
  assert.equal(waiting.result.status, "wait");
  assert.equal(waiting.result.retry_at, own[0].expires_at);
  assert.deepEqual(waiting.result.holders, own.map((lease) => ({
    pool: "main", session: cheap, alias: "m1", role: "FEATURE", expires_at: lease.expires_at,
  })));
});

test("FC3: a paused acquire re-checks its stored alias instead of lifting via another route alias", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "held", "off", "--until", "cleared"]);
  const blocked = await run(["acquire", "FEATURE", "--session", session, "--alias", "h1"]);
  assert.equal(blocked.result.status, "blocked");
  assert.equal((await pausedOf(session)).alias, "h1");
  const paused = await run(["acquire", "FEATURE", "--session", session]);
  assert.equal(paused.exit, 3);
  assert.equal(paused.result.status, "paused");
  assert.equal(paused.result.paused.alias, "h1");
});

test("FC3: a paused alias re-check does not require a route for its recorded role", async () => {
  const env = fresh();
  const presetPath = join(env.root, "presets", "default.md");
  const preset = readFileSync(presetPath, "utf8");
  writeFileSync(presetPath, preset.replace("| [ESCALATE] | f1 |\n", ""), "utf8");
  const session = await startSession();
  await run(["set", "modelpool", "off", "--until", "cleared"]);
  assert.equal((await run(["acquire", "ESCALATE", "--session", session, "--alias", "f1"])).result.status, "blocked");
  const paused = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.equal(paused.exit, 3);
  assert.equal(paused.result.status, "paused");
  assert.equal(paused.result.paused.alias, "f1");
});

test("FC5: cmd rejects unquoted flags and says to quote the command text", async () => {
  fresh();
  const session = await startSession();
  const unquoted = await run(["cmd", "--session", session, "!budget", "main", "off", "--for", "2h"]);
  assert.equal(unquoted.exit, 1);
  assert.match(unquoted.error, /--for.*quote the command text/);
  const unknown = await run(["cmd", "--session", session, "!status", "--bogus"]);
  assert.equal(unknown.exit, 1);
  assert.match(unknown.error, /--bogus.*quote the command text/);
  assert.equal((await run(["clear", "main"])).result.existed, false);
});

test("FC6: session start rejects preset and mode flags in favour of leading words", async () => {
  fresh();
  for (const flag of ["--preset", "--mode"]) {
    const value = flag === "--preset" ? "alt" : "cheap";
    const started = await run(["session", "start", flag, value]);
    assert.equal(started.exit, 1);
    assert.match(started.error, new RegExp(`${flag}.*leading words`));
  }
});

test("FC8: until reset without a measured reset never recommends until reset", async () => {
  fresh();
  const session = await startSession();
  const expected = "other has no measured reset: use for <n>m|h|d or until cleared";
  const direct = await run(["set", "other", "off", "--until", "reset"]);
  assert.equal(direct.exit, 1);
  assert.equal(direct.error, expected);
  const viaCmd = await run(["cmd", "--session", session, "!budget other off until reset"]);
  assert.equal(viaCmd.exit, 1);
  assert.equal(viaCmd.error, expected);
});

// ---- state files ----

test("a state file with a newer schema is an error naming the file", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.stateDir, "overrides", "main.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ schema: 2, level: "off" }), "utf8");
  const outcome = await run(["check", "m1", "UNIT", "--session", session]);
  assert.equal(outcome.exit, 1);
  assert.ok(outcome.error.includes(path));
  assert.match(outcome.error, /schema 2/);
});

test("malformed state files are ignored with a warning naming the file", async () => {
  const env = fresh();
  const session = await startSession();
  const entries = {
    "overrides/main.json": "{not json",
    "trips/main.json": JSON.stringify({ schema: 1, level: "off", at: "yesterday", until: "tomorrow", kind: "quota" }),
    "approvals/held.json": JSON.stringify({ schema: 1, at: NOW }),
    "overrides/other.json": JSON.stringify({ level: "off" }),
  };
  for (const [name, content] of Object.entries(entries)) {
    mkdirSync(dirname(join(env.stateDir, name)), { recursive: true });
    writeFileSync(join(env.stateDir, name), content, "utf8");
  }
  const outcome = await levelOf(session);
  assert.equal(outcome.level, "ok");
  assert.ok(outcome.warnings.some((entry) => entry.includes(join(env.stateDir, "overrides", "main.json"))));
  assert.ok(outcome.warnings.some((entry) => entry.includes(join(env.stateDir, "trips", "main.json"))));
  const held = await levelOf(session, "h1", "JUDGE");
  assert.ok(held.warnings.some((entry) => entry.includes(join(env.stateDir, "approvals", "held.json"))));
});

test("state files carry schema 1 and are named by the encoded lowercase key", async () => {
  const env = fresh();
  const session = await startSession();
  await run(["set", "main:model-a", "save", "--until", "cleared", "--reason", "why"]);
  const path = join(env.stateDir, "overrides", "main%3Amodel-a.json");
  const stored = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual(stored, { schema: 1, target: "main:model-a", level: "save", set_at: NOW.replace("Z", ".000Z"), expires_at: null, duration: "cleared", reason: "why" });
  const sessionFile = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.equal(sessionFile.schema, 1);
  assert.deepEqual(Object.keys(sessionFile), ["schema", "id", "preset", "mode", "created_at", "updated_at", "overrides", "paused", "harness", "snapshot", "preset_hash"]);
});

test("renameWithRetry retries transient EPERM, then gives up and removes the temp file", () => {
  const root = mkdtempSync(join(tmpdir(), "budget-rename-"));
  const temporary = join(root, "state.tmp");
  writeFileSync(temporary, "{}", "utf8");
  let failures = 2;
  const flaky = () => {
    if (failures-- > 0) throw Object.assign(new Error("busy"), { code: "EPERM" });
  };
  renameWithRetry(temporary, join(root, "state.json"), flaky);
  assert.equal(failures, -1);

  const always = () => {
    throw Object.assign(new Error("busy"), { code: "EBUSY" });
  };
  assert.throws(() => renameWithRetry(temporary, join(root, "state.json"), always), /busy/);
  assert.equal(existsSync(temporary), false);

  writeFileSync(temporary, "{}", "utf8");
  let calls = 0;
  const fatal = () => {
    calls++;
    throw Object.assign(new Error("gone"), { code: "ENOENT" });
  };
  assert.throws(() => renameWithRetry(temporary, join(root, "state.json"), fatal), /gone/);
  assert.equal(calls, 1);
});

test("state rename survives sustained transient Windows contention", () => {
  let attempts = 0;
  renameWithRetry("temporary", "destination", () => {
    attempts++;
    if (attempts <= 5) throw Object.assign(new Error("busy"), { code: "EPERM" });
  });
  assert.equal(attempts, 6);
});

// ---- Revision 8: model trips, cleanup and approval lifetime ----

test("R8 model-key trips: quota on a fable window trips only that model until its reset and untrips by key", async () => {
  const env = fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "ESCALATE", "--session", session, "--alias", "f1"])).result;
  writeCache(env, "minst", [
    { id: "pw", usedPercent: 20, resetsAt: "2026-11-14T18:00:00Z" },
    { id: "mw", usedPercent: 96, resetsAt: FUTURE_RESET },
  ]);
  const released = await run(["release", lease.lease_id, "--outcome", "quota"]);
  assert.equal(released.result.released, true);
  assert.equal(existsSync(join(env.stateDir, "trips", "modelpool%3Afable.json")), true);
  assert.equal(existsSync(join(env.stateDir, "trips", "modelpool.json")), false);

  const fable = await levelOf(session, "f1", "ESCALATE");
  assert.deepEqual([fable.level, fable.source, fable.resets_at], ["off", "trip", "2026-11-15T00:00:00.000Z"]);
  assert.equal((await levelOf(session, "s1", "UNIT")).allowed, true);
  const blocked = await run(["acquire", "ESCALATE", "--session", session, "--alias", "f1"]);
  assert.ok(blocked.result.options.includes("!budget modelpool:fable untrip"));
  const untripped = await run(["untrip", "modelpool:FABLE", "--session", session]);
  assert.deepEqual([untripped.result.untripped, untripped.result.existed], ["modelpool:fable", true]);
  assert.equal(existsSync(join(env.stateDir, "trips", "modelpool%3Afable.json")), false);
  writeCache(env, "minst", [{ id: "pw", usedPercent: 20, resetsAt: FUTURE_RESET }, { id: "mw", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  assert.equal((await levelOf(session, "f1", "ESCALATE")).allowed, true);
});

test("R8 cleanup: session start removes every expired kind, old temporary files and idle sessions without live leases", async () => {
  const env = fresh();
  const files = {
    "overrides/other.json": { schema: 1, target: "other", level: "off", set_at: NOW, expires_at: "2026-11-14T11:00:00Z", duration: "for", reason: "" },
    "trips/main.json": { schema: 1, level: "off", at: NOW, until: "2026-11-14T11:00:00Z", kind: "quota", strikes: 0, reason: "" },
    "approvals/held.json": { schema: 1, at: NOW, until: "2026-11-14T11:00:00Z" },
  };
  for (const [name, value] of Object.entries(files)) {
    const path = join(env.stateDir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value), "utf8");
  }
  const lease = (session, expiresAt) => ({
    schema: 1, lease_id: `main.0.deadbeef`, pool: "main", slot: 0, session, alias: "m1", model: "model-a", role: "UNIT",
    task: null, acquired_at: NOW, expires_at: expiresAt,
  });
  const leasePaths = [
    ["leases/main/0.json", lease("idle", "2026-11-14T11:00:00Z")],
    ["leases/main/1.json.deadbeef.reclaim", lease("idle", "2026-11-14T11:00:00Z")],
    ["leases/other/0.json", { ...lease("held", FUTURE_RESET), lease_id: "other.0.deadbeef", pool: "other", alias: "o1", model: "model-c" }],
  ];
  for (const [name, value] of leasePaths) {
    const path = join(env.stateDir, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value), "utf8");
  }
  const sessionFile = (id, updatedAt) => ({ schema: 1, id, preset: "default", mode: "balanced", created_at: updatedAt, updated_at: updatedAt, overrides: {}, paused: null });
  mkdirSync(join(env.stateDir, "sessions"), { recursive: true });
  for (const [id, updatedAt] of [["fresh", "2026-11-12T12:00:00Z"], ["idle", "2026-11-10T11:59:59Z"], ["held", "2026-11-09T12:00:00Z"]]) {
    writeFileSync(join(env.stateDir, "sessions", `${id}.json`), JSON.stringify(sessionFile(id, updatedAt)), "utf8");
  }
  const oldTemporary = join(env.stateDir, "overrides", "old.123.tmp");
  const recentTemporary = join(env.stateDir, "overrides", "recent.123.tmp");
  writeFileSync(oldTemporary, "{}", "utf8");
  writeFileSync(recentTemporary, "{}", "utf8");
  utimesSync(oldTemporary, new Date(NOW_MS - 2 * 60 * 60 * 1000), new Date(NOW_MS - 2 * 60 * 60 * 1000));
  utimesSync(recentTemporary, new Date(NOW_MS), new Date(NOW_MS));

  const started = await run(["session", "start"]);
  assert.equal(started.exit, 0, started.error);
  for (const name of [...Object.keys(files), "leases/main/0.json", "leases/main/1.json.deadbeef.reclaim", "sessions/idle.json"]) {
    assert.equal(existsSync(join(env.stateDir, name)), false, name);
  }
  for (const name of ["leases/other/0.json", "sessions/fresh.json", "sessions/held.json"]) {
    assert.equal(existsSync(join(env.stateDir, name)), true, name);
  }
  assert.equal(existsSync(oldTemporary), false);
  assert.equal(existsSync(recentTemporary), true);
});

test("R8 G8: override expiry caps global and session approval lifetimes", async () => {
  fresh();
  const globalSession = await startSession();
  await run(["set", "main", "reserve", "--for", "1h"]);
  const global = await run(["approve", "main", "--session", globalSession, "--until", FUTURE_RESET]);
  assert.deepEqual([global.result.scope, global.result.until], ["machine", "2026-11-14T13:00:00.000Z"]);

  fresh();
  const ownSession = await startSession();
  await run(["set", "main", "reserve", "--here", "--session", ownSession, "--for", "30m"]);
  const own = await run(["approve", "main", "--session", ownSession, "--until", FUTURE_RESET]);
  assert.deepEqual([own.result.scope, own.result.until], ["session", "2026-11-14T12:30:00.000Z"]);
});

// ---- Revision 9 ----

test("R9 FD1: model exhaustion never changes direct or release rate_limit trips", async () => {
  const env = fresh();
  writeCache(env, "minst", [{ id: "pw", usedPercent: 20 }, { id: "mw", usedPercent: 96, resetsAt: FUTURE_RESET }]);
  const direct = await run(["trip", "modelpool", "--kind", "rate_limit"]);
  assert.deepEqual([direct.result.key, direct.result.kind, direct.result.until], ["modelpool", "rate_limit", minutesFromNow(15)]);

  const releaseEnv = fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "ESCALATE", "--session", session, "--alias", "f1"])).result;
  writeCache(releaseEnv, "minst", [{ id: "pw", usedPercent: 20 }, { id: "mw", usedPercent: 96, resetsAt: FUTURE_RESET }]);
  const released = await run(["release", lease.lease_id, "--outcome", "rate_limit"]);
  assert.deepEqual([released.result.trip.key, released.result.trip.kind, released.result.trip.until], ["modelpool", "rate_limit", minutesFromNow(15)]);
});

test("R9 FD2: direct trip targets the named pool or model key without quota auto-selection", async () => {
  const env = fresh();
  writeCache(env, "minst", [{ id: "pw", usedPercent: 20 }, { id: "mw", usedPercent: 97, resetsAt: FUTURE_RESET }]);
  const pool = await run(["trip", "modelpool", "--kind", "quota"]);
  assert.equal(pool.result.key, "modelpool");
  assert.equal(existsSync(join(env.stateDir, "trips", "modelpool.json")), true);
  assert.equal(existsSync(join(env.stateDir, "trips", "modelpool%3Afable.json")), false);
  await run(["untrip", "modelpool"]);

  const model = await run(["trip", "modelpool:FABLE", "--kind", "quota"]);
  assert.deepEqual([model.exit, model.result.key], [0, "modelpool:fable"]);
  assert.equal(existsSync(join(env.stateDir, "trips", "modelpool.json")), false);
  assert.equal(existsSync(join(env.stateDir, "trips", "modelpool%3Afable.json")), true);
});

test("R9 FD3: release names the trip key and status lists model-key trips in JSON and text", async () => {
  const env = fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "ESCALATE", "--session", session, "--alias", "f1"])).result;
  writeCache(env, "minst", [{ id: "pw", usedPercent: 20 }, { id: "mw", usedPercent: 96, resetsAt: FUTURE_RESET }]);
  const released = await run(["release", lease.lease_id, "--outcome", "quota"]);
  assert.equal(released.result.trip.key, "modelpool:fable");
  const report = await run(["status", "--session", session]);
  const pool = report.result.pools.find(({ pool: name }) => name === "modelpool");
  assert.deepEqual(pool.trips, [{ key: "modelpool:fable", kind: "quota", until: "2026-11-15T00:00:00.000Z" }]);
  const text = await run(["status", "--session", session, "--text"]);
  assert.match(text.output, /modelpool:fable\s+quota\s+2026-11-15T00:00:00.000Z/);
});

test("R9 FD4: a session-lock failure after claiming removes the new lease", async () => {
  const env = fresh();
  const session = await startSession();
  const lock = join(env.stateDir, "sessions", `${session}.lock`);
  writeFileSync(lock, "", "utf8");
  const outcome = await run(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
  assert.equal(outcome.exit, 1);
  assert.match(outcome.error, /could not lock session/);
  assert.equal(existsSync(join(env.stateDir, "leases", "main", "0.json")), false);
  rmSync(lock, { force: true });
});

test("R9 FD5: a global reserve expiry caps its machine-wide approval", async () => {
  const env = fresh();
  const measuredSession = await startSession();
  await run(["set", "main", "reserve", "--for", "1h"]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: FUTURE_RESET }]);
  const measured = await run(["approve", "main", "--session", measuredSession, "--until", FUTURE_RESET]);
  assert.equal(measured.exit, 0, measured.error);
  assert.deepEqual([measured.result.scope, measured.result.until], ["machine", "2026-11-14T13:00:00.000Z"]);

  fresh();
  const presetSession = await startSession();
  await run(["set", "main", "reserve", "--until", "cleared"]);
  await run(["set", "main", "reserve", "--here", "--session", presetSession, "--for", "30m"]);
  const machine = await run(["approve", "main", "--session", presetSession, "--until", FUTURE_RESET]);
  assert.deepEqual([machine.result.scope, machine.result.until], ["machine", "2026-11-15T00:00:00.000Z"]);
});

test("R9 FD7: cleanup retains expired rate_limit trips for two hours of strike memory", async () => {
  const env = fresh();
  const path = join(env.stateDir, "trips", "main.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ schema: 1, level: "off", at: NOW, until: "2026-11-14T11:00:00Z", kind: "rate_limit", strikes: 2, reason: "" }), "utf8");
  assert.equal((await run(["session", "start"])).exit, 0);
  assert.equal(existsSync(path), true);
  assert.equal((await run(["session", "start"], { now: minutesFromNow(121) })).exit, 0);
  assert.equal(existsSync(path), false);
});

test("R9 FD10: a mode update does not overwrite a preset changed while waiting for the lock", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.stateDir, "sessions", `${session}.json`);
  const lock = join(env.stateDir, "sessions", `${session}.lock`);
  writeFileSync(lock, "", "utf8");
  const script = fileURLToPath(new URL("./budget.mjs", import.meta.url));
  const child = spawn(process.execPath, [script, "session", "set", "--session", session, "--mode", "cheap", "--now", NOW], { env: process.env });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const pending = new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (status) => resolve(status));
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const stored = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...stored, preset: "alt" }), "utf8");
  rmSync(lock);
  assert.equal(await pending, 0, stderr);
  const after = JSON.parse(readFileSync(path, "utf8"));
  assert.deepEqual([after.preset, after.mode], ["alt", "cheap"]);
});

// ---- Revision 10 ----

test("R10 F1: a pool quota trip ignores exhausted model windows and falls back to 60 minutes", async () => {
  const env = fresh();
  writeCache(env, "minst", [
    { id: "pw", usedPercent: 20, resetsAt: FUTURE_RESET },
    { id: "mw", usedPercent: 97, resetsAt: FUTURE_RESET },
  ]);
  const trip = await run(["trip", "modelpool", "--kind", "quota"]);
  assert.equal(trip.exit, 0, trip.error);
  assert.equal(trip.result.key, "modelpool");
  assert.equal(trip.result.until, minutesFromNow(60));
});

test("R10 F2: an explicit --until earlier than an active trip replaces the until", async () => {
  fresh();
  await run(["trip", "main", "--kind", "quota", "--until", "2026-11-14T18:00:00Z"]);
  const replaced = await run(["trip", "main", "--kind", "quota", "--until", "2026-11-14T15:00:00Z"]);
  assert.equal(replaced.exit, 0, replaced.error);
  assert.equal(replaced.result.until, "2026-11-14T15:00:00.000Z");
  const kept = await run(["trip", "main", "--kind", "quota"], { now: minutesFromNow(1) });
  assert.equal(kept.result.until, "2026-11-14T15:00:00.000Z");
});

test("R10 F4: a trip on an unused model key succeeds with a warning naming the key", async () => {
  fresh();
  const trip = await run(["trip", "modelpool:nope", "--kind", "quota"]);
  assert.equal(trip.exit, 0, trip.error);
  assert.equal(trip.result.key, "modelpool:nope");
  assert.ok(trip.result.warnings.some((warning) => warning.includes("modelpool:nope")));
});

// ---- Revision 11 ----

test("R11 N3: trip knows model keys from every preset and still warns for an unused key", async () => {
  const env = fresh();
  const path = join(env.root, "presets", "alt.md");
  const preset = readFileSync(path, "utf8").replace("| m2 | main | prov | model-b |", "| m2 | main | prov | alt-only |");
  writeFileSync(path, preset, "utf8");
  const known = await run(["trip", "main:alt-only", "--kind", "quota"]);
  assert.equal(known.exit, 0, known.error);
  assert.equal(known.result.warnings.some((warning) => warning.includes("not used by any preset alias")), false);
  const unused = await run(["trip", "main:nope", "--kind", "quota"]);
  assert.equal(unused.exit, 0, unused.error);
  assert.ok(unused.result.warnings.some((warning) => warning.includes("model key main:nope is not used")));
});

test("R11 N4: an explicit trip --until at or before now is rejected without lifting the active trip", async () => {
  const env = fresh();
  await run(["trip", "main", "--kind", "quota", "--until", "2026-11-14T18:00:00Z"]);
  const path = join(env.stateDir, "trips", "main.json");
  const before = readFileSync(path, "utf8");
  for (const until of ["2026-11-14T11:59:59Z", NOW]) {
    const rejected = await run(["trip", "main", "--kind", "quota", "--until", until]);
    assert.equal(rejected.exit, 1);
    assert.equal(rejected.error, "--until must be in the future; use untrip to clear a trip");
    assert.equal(readFileSync(path, "utf8"), before);
  }
});

// ---- Revision 12 ----

test("R12 L3: release validates a past quota until before deleting the lease", async () => {
  const env = fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "UNIT", "--session", session, "--alias", "m1"])).result;
  const path = join(env.stateDir, "leases", "main", "0.json");
  const before = readFileSync(path, "utf8");
  const rejected = await run(["release", lease.lease_id, "--outcome", "quota", "--until", NOW]);
  assert.equal(rejected.exit, 1);
  assert.match(rejected.error, /--until must be in the future/);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(existsSync(join(env.stateDir, "trips", "main.json")), false);
});

test("R12 L3: untrip validates the session before removing a trip", async () => {
  const env = fresh();
  await run(["trip", "main", "--kind", "quota", "--until", FUTURE_RESET]);
  const path = join(env.stateDir, "trips", "main.json");
  const before = readFileSync(path, "utf8");
  const rejected = await run(["untrip", "main", "--session", "nope"]);
  assert.equal(rejected.exit, 1);
  assert.match(rejected.error, /unknown session nope/);
  assert.equal(readFileSync(path, "utf8"), before);
});

test("R12 L4: session end requires --session", async () => {
  fresh();
  const rejected = await run(["session", "end"]);
  assert.deepEqual([rejected.exit, rejected.error], [1, "--session is required"]);
});

test("R12 L5: approve rejects an until at or before now without writing approval", async () => {
  const env = fresh();
  const session = await startSession();
  for (const until of ["2026-11-14T11:59:59Z", NOW]) {
    const rejected = await run(["approve", "held", "--session", session, "--until", until]);
    assert.equal(rejected.exit, 1);
    assert.match(rejected.error, /--until must be in the future/);
    assert.equal(existsSync(join(env.stateDir, "approvals", "held.json")), false);
  }
});

test("R12 L5: set rejects expired durations and accepts a future ISO until", async () => {
  const env = fresh();
  const zero = await run(["set", "main", "off", "--for", "0m"]);
  assert.equal(zero.exit, 1);
  assert.match(zero.error, /--for must be in the future/);
  assert.equal(existsSync(join(env.stateDir, "overrides", "main.json")), false);
  const past = await run(["set", "main", "off", "--until", NOW]);
  assert.equal(past.exit, 1);
  assert.match(past.error, /--until must be in the future/);
  assert.equal(existsSync(join(env.stateDir, "overrides", "main.json")), false);
  const future = await run(["set", "main", "off", "--until", FUTURE_RESET]);
  assert.equal(future.exit, 0, future.error);
  assert.equal(future.result.expires_at, "2026-11-15T00:00:00.000Z");
});

test("R12 L7: cmd durations are case-insensitive", async () => {
  fresh();
  const session = await startSession();
  const set = await run(["cmd", "--session", session, "!budget main off for 3H"]);
  assert.equal(set.exit, 0, set.error);
  assert.equal(set.result.expires_at, minutesFromNow(180));
});

test("R12 L10: out-of-range ttl, for and now name their flags", async () => {
  fresh();
  const session = await startSession();
  const ttl = await run(["acquire", "UNIT", "--session", session, "--ttl", "99999999999999999999"]);
  const duration = await run(["set", "main", "off", "--for", "999999999999d"]);
  const now = await run(["status"], { now: "99999999999999999999" });
  for (const [rejected, flag] of [[ttl, "--ttl"], [duration, "--for"], [now, "--now"]]) {
    assert.equal(rejected.exit, 1);
    assert.ok(rejected.error.includes(flag), rejected.error);
    assert.doesNotMatch(rejected.error, /Invalid time value/);
  }
});

test("R12 L10: a session whose preset is gone ASKs to resume", async () => {
  const env = fresh();
  const session = await startSession();
  rmSync(join(env.root, "presets", "default.md"));
  const asked = await run(["status", "--session", session]);
  assert.equal(asked.exit, 2);
  assert.match(asked.result.ask, /preset or registry changed/);
  assert.deepEqual(asked.result.candidates, ["keep-original", "start-new"]);
});

test("R12 L10: release requires a lease id", async () => {
  fresh();
  const rejected = await run(["release", "--outcome", "done"]);
  assert.deepEqual([rejected.exit, rejected.error], [1, "lease id is required"]);
});

// ---- Revision 13 ----

test("R13 M1: a paused alias missing from the current preset stays paused", async () => {
  const env = fresh();
  const presetPath = join(env.root, "presets", "default.md");
  const preset = readFileSync(presetPath, "utf8");
  writeFileSync(presetPath, preset.replace("| m1 | main | prov | model-a |", "| k256 | main | prov | model-k | | |\n| m1 | main | prov | model-a |"), "utf8");
  const session = await startSession();
  await run(["set", "main", "off", "--until", "cleared"]);
  const blocked = await run(["acquire", "RECON", "--session", session, "--alias", "k256"]);
  assert.equal(blocked.result.status, "blocked");
  const pause = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8")).paused;
  const changed = await run(["session", "set", "--session", session, "--preset", "alt"]);
  assert.equal(changed.exit, 0, changed.error);
  updateSession(createContext({ now: NOW }), session, (entry) => {
    entry.paused = pause;
  });
  const paused = await run(["acquire", "RECON", "--session", session]);
  assert.equal(paused.exit, 3, paused.error);
  assert.equal(paused.result.status, "paused");
  assert.equal(paused.result.paused.alias, "k256");
});

test("R13 M2: a null session override is ignored with a session-file warning", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.stateDir, "sessions", `${session}.json`);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  writeFileSync(path, JSON.stringify({ ...stored, overrides: { main: null } }), "utf8");
  const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
  assert.equal(acquired.exit, 0, acquired.error);
  const report = await run(["status", "--session", session]);
  assert.equal(report.exit, 0, report.error);
  assert.ok(report.result.warnings.some((warning) => warning.includes(path)));
});

test("R13 M2: a trip with non-integer strikes backs off from zero with a warning", async () => {
  const env = fresh();
  const path = join(env.stateDir, "trips", "main.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ schema: 1, level: "off", at: minutesFromNow(-10), until: minutesFromNow(5), kind: "rate_limit", strikes: "x", reason: "" }), "utf8");
  const trip = await run(["trip", "main", "--kind", "rate_limit"]);
  assert.equal(trip.exit, 0, trip.error);
  assert.deepEqual([trip.result.strikes, trip.result.until], [1, minutesFromNow(15)]);
  assert.ok(trip.result.warnings.some((warning) => warning.includes(path)));
});

test("R13 M2: release tolerates non-integer trip strikes and still writes the trip", async () => {
  const env = fresh();
  const session = await startSession();
  const lease = (await run(["acquire", "UNIT", "--session", session, "--alias", "m1"])).result;
  const path = join(env.stateDir, "trips", "main.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ schema: 1, level: "off", at: minutesFromNow(-10), until: minutesFromNow(5), kind: "rate_limit", strikes: "x", reason: "" }), "utf8");
  const released = await run(["release", lease.lease_id, "--outcome", "rate_limit"]);
  assert.equal(released.exit, 0, released.error);
  assert.deepEqual([released.result.released, released.result.trip.strikes], [true, 1]);
  assert.ok(released.result.warnings.some((warning) => warning.includes(path)));
});

test("R13 option strings: cmd accepts the labelled resume option verbatim", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "off", "--until", "cleared"]);
  const blocked = await run(["acquire", "RUNNER", "--session", session]);
  const option = blocked.result.options.find((entry) => entry.startsWith("!resume"));
  assert.equal(option, "!resume (continue without RUNNER)");
  const resumed = await run(["cmd", "--session", session, option]);
  assert.equal(resumed.exit, 0, resumed.error);
  assert.deepEqual([resumed.result.command, resumed.result.resumed], ["session resume", true]);
});

test("R13 missing positionals: commands name the required argument", async () => {
  fresh();
  const session = await startSession();
  const cases = [
    [["approve", "--session", session], "pool is required"],
    [["check", "--session", session], "alias is required"],
    [["check", "m1", "--session", session], "ROLE is required"],
    [["acquire", "--session", session], "ROLE is required"],
    [["trip", "--kind", "quota"], "pool is required"],
    [["untrip"], "pool is required"],
    [["set"], "target is required"],
    [["set", "main"], "level is required"],
    [["clear"], "target is required"],
  ];
  for (const [args, message] of cases) {
    const rejected = await run(args);
    assert.deepEqual([rejected.exit, rejected.error], [1, message], args.join(" "));
  }
});

test("R13 status age: a lease without acquired_at reports null and a dash", async () => {
  const env = fresh();
  const path = join(env.stateDir, "leases", "main", "0.json");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({ schema: 1, lease_id: "main.0.00000000", pool: "main", slot: 0, session: "old", alias: "m1", model: "model-a", role: "UNIT", task: "T1", expires_at: FUTURE_RESET }), "utf8");
  const report = await run(["status"]);
  assert.equal(report.result.pools.find(({ pool }) => pool === "main").leases[0].age_minutes, null);
  const text = await run(["status", "--text"]);
  const cells = text.output.split("\n").find((line) => line.includes("main.0.00000000")).trim().split(/\s+/);
  assert.equal(cells[5], "-");
});

// ---- Revision 14 ----

test("R14 Q1: clear, set and acquire reject surplus positionals without changing state", async () => {
  const env = fresh();
  const session = await startSession();
  await run(["set", "main", "save", "--until", "cleared"]);
  await run(["set", "main", "ok", "--here", "--session", session, "--until", "cleared"]);
  const cases = [
    [["clear", "main", "here", "--session", session], "here"],
    [["set", "main", "off", "here", "--session", session, "--for", "2h"], "here"],
    [["acquire", "UNIT", "RECON", "--session", session], "RECON"],
  ];
  for (const [args, surplus] of cases) {
    const rejected = await run(args);
    assert.equal(rejected.exit, 1);
    assert.match(rejected.error, new RegExp(`unexpected positionals: ${surplus}; flags use --`));
  }
  assert.match((await run(cases[0][0])).error, /use --here/);
  assert.equal(existsSync(join(env.stateDir, "overrides", "main.json")), true);
  const stored = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.equal(stored.overrides.main.level, "ok");
});

test("R14 Q2: status, level resolution and cleanup skip undecodable names with file warnings", async () => {
  const env = fresh();
  const session = await startSession();
  const folders = ["overrides", "trips", "sessions"];
  for (const folder of folders) {
    mkdirSync(join(env.stateDir, folder), { recursive: true });
    writeFileSync(join(env.stateDir, folder, "50%.json"), "{}", "utf8");
  }
  const report = await run(["status", "--session", session]);
  assert.equal(report.exit, 0, report.error);
  assert.equal(report.result.pools.find(({ pool }) => pool === "main").level, "ok");
  for (const folder of folders) {
    assert.ok(report.result.warnings.some((warning) => warning.includes(join(env.stateDir, folder, "50%.json"))), folder);
  }
  assert.equal((await levelOf(session)).allowed, true);
  const cleaned = await run(["session", "start"]);
  assert.equal(cleaned.exit, 0, cleaned.error);
  for (const folder of folders) {
    const path = join(env.stateDir, folder, "50%.json");
    assert.equal(existsSync(path), true);
    assert.ok(cleaned.result.warnings.some((warning) => warning.includes(path)), folder);
  }
});

test("R14 notes: invalid session expiry and non-object paused are ignored with warnings", async () => {
  const env = fresh();
  const session = await startSession();
  const path = join(env.stateDir, "sessions", `${session}.json`);
  const stored = JSON.parse(readFileSync(path, "utf8"));
  stored.overrides.main = { level: "off", set_at: NOW, expires_at: "garbage" };
  stored.paused = "broken";
  writeFileSync(path, JSON.stringify(stored), "utf8");
  const report = await run(["status", "--session", session, "--text"]);
  assert.equal(report.exit, 0, report.error);
  assert.equal(report.result.sessions.find(({ id }) => id === session).paused, null);
  assert.doesNotMatch(report.output, /paused \(undefined\)/);
  assert.ok(report.result.warnings.some((warning) => warning.includes("invalid expires_at") && warning.includes(path)));
  assert.ok(report.result.warnings.some((warning) => warning.includes("malformed paused") && warning.includes(path)));
  assert.equal((await levelOf(session)).allowed, true);
});

test("R14 notes: status text lists machine and session approvals with pool and until", async () => {
  fresh();
  const session = await startSession();
  await run(["set", "main", "reserve", "--here", "--session", session, "--until", "cleared"]);
  assert.equal((await run(["approve", "main", "--session", session, "--until", FUTURE_RESET])).result.scope, "session");
  assert.equal((await run(["approve", "held", "--session", session, "--until", FUTURE_RESET])).result.scope, "machine");
  const text = await run(["status", "--session", session, "--text"]);
  assert.equal(text.exit, 0, text.error);
  assert.match(text.output, /\napprovals\n/);
  const lines = text.output.split("\n");
  const until = iso(Date.parse(FUTURE_RESET));
  assert.ok(lines.some((line) => line.includes("main") && line.includes(session) && line.includes(until)));
  assert.ok(lines.some((line) => line.includes("held") && line.includes("machine") && line.includes(until)));
});

// ---- Revision 16 ----

test("R16 global status: lists two sessions on different presets with levels, here overrides, approvals and matrix", async () => {
  const env = fresh();
  const altPath = join(env.root, "presets", "alt.md");
  const altText = readFileSync(altPath, "utf8")
    .replace("| held | ok | |\n", "")
    .replace("| h1 | held | prov | model-d | effort=high | |\n", "")
    .replace("| [RECON] | h1, m1, o1 |", "| [RECON] | m1, o1 |")
    .replace("| [ARCH] | h1, o1 |", "| [ARCH] | o1 |")
    .replace("| [JUDGE] | h1 |", "| [JUDGE] | o1 |");
  writeFileSync(altPath, altText, "utf8");

  const first = await startSession("default", "balanced");
  const second = await startSession("alt", "cheap");
  await run(["set", "other", "reserve", "--here", "--session", first, "--for", "2h"]);
  await run(["approve", "other", "--session", first, "--until", FUTURE_RESET]);
  await run(["approve", "held", "--session", first, "--until", FUTURE_RESET]);
  await run(["set", "main", "ok", "--here", "--session", second, "--until", "cleared"]);
  await run(["set", "modelpool", "off", "--for", "1h"]);
  await run(["acquire", "ESCALATE", "--session", second]);

  const global = await run(["status"]);
  assert.equal(global.exit, 0, global.error);
  assert.equal(global.result.session, null);
  assert.equal(global.result.pools.find(({ pool }) => pool === "modelpool").overrides[0].scope, "global");
  assert.equal(global.result.pools.find(({ pool }) => pool === "held").approval.scope, "machine");

  const s1 = global.result.sessions.find(({ id }) => id === first);
  const s2 = global.result.sessions.find(({ id }) => id === second);
  assert.deepEqual(s1.levels, {
    main: { level: "ok", source: "preset" },
    other: { level: "reserve", source: "session" },
    held: { level: "reserve", source: "preset" },
    modelpool: { level: "off", source: "override" },
  });
  assert.deepEqual(s1.overrides.map(({ target, scope, level }) => [target, scope, level]), [["other", first, "reserve"]]);
  assert.deepEqual(s1.approvals.map(({ pool, scope }) => [pool, scope]), [["other", first]]);
  assert.deepEqual(s2.levels, {
    main: { level: "ok", source: "session" },
    other: { level: "ok", source: "preset" },
    modelpool: { level: "off", source: "override" },
  });
  assert.equal(s2.levels.held, undefined);
  assert.equal(s2.paused.role, "ESCALATE");
  assert.equal(s2.paused.resume_at, minutesFromNow(60));

  const text = await run(["status", "--text"]);
  assert.equal(text.exit, 0, text.error);
  assert.match(text.output, new RegExp(`${second}\\s+alt\\s+cheap\\s+paused \\(ESCALATE, ${minutesFromNow(60)}\\)`));
  assert.match(text.output, new RegExp(`other\\s+${first}\\s+reserve`));
  assert.match(text.output, new RegExp(`held\\s+machine\\s+2026-11-15T00:00:00\\.000Z`));
  assert.match(text.output, new RegExp(`other\\s+${first}\\s+${minutesFromNow(120).replace(".", "\\.")}`));
  assert.match(text.output, /session levels\n/);
  const matrixLines = text.output.split("session levels\n")[1].split("\n");
  assert.match(matrixLines[0], /session\s+main\s+other\s+held\s+pool\s+modelpool/);
  assert.match(matrixLines.find((line) => line.startsWith(first)), new RegExp(`^${first}\\s+ok\\s+reserve\\s+reserve\\s+-\\s+off$`));
  assert.match(matrixLines.find((line) => line.startsWith(second)), new RegExp(`^${second}\\s+ok\\s+ok\\s+-\\s+-\\s+off$`));

  const scoped = await run(["status", "--session", second]);
  assert.equal(scoped.result.sessions[0].levels, undefined);
  assert.equal(scoped.result.pools.find(({ pool }) => pool === "main").overrides[0].scope, second);
});

test("R16 !status all maps to the global text view while !status stays session-scoped", async () => {
  fresh();
  const first = await startSession("default");
  const second = await startSession("alt");
  const scopedText = await run(["cmd", "--session", second, "--text", "!status"]);
  assert.equal(scopedText.exit, 0, scopedText.error);
  assert.match(scopedText.output, new RegExp(`^status at .*, session ${second}`));
  assert.doesNotMatch(scopedText.output, /session levels/);

  const globalText = await run(["cmd", "--session", second, "--text", "!status all"]);
  assert.equal(globalText.exit, 0, globalText.error);
  assert.doesNotMatch(globalText.output, /, session /);
  assert.match(globalText.output, /session levels/);
  assert.ok(globalText.output.includes(first));
  assert.ok(globalText.output.includes(second));

  const globalJson = await run(["cmd", "--session", second, "!status all"]);
  assert.deepEqual([globalJson.exit, globalJson.result.command, globalJson.result.session], [0, "status", null]);
});

test("R16 rounding: window percentages and gap are rounded to one decimal in JSON and text", async () => {
  const env = fresh();
  const resetsAt = iso(NOW_MS + 190 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 10.837233000000001, resetsAt, windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  const report = await run(["status", "--session", session]);
  const window = report.result.pools.find(({ pool }) => pool === "main").windows[0];
  assert.deepEqual([window.used_percent, window.elapsed_percent, window.gap], [10.8, 36.7, -25.8]);
  const text = await run(["status", "--session", session, "--text"]);
  assert.match(text.output, /w2\s+10\.8%\s+10\.8%\s+36\.7%\s+-25\.8\s+on_pace/);
  assert.doesNotMatch(text.output, /10\.837233/);
});

// ---- Revision 17 ----

test("R17 P2: tempStateDir confines every state path to the system temp dir", () => {
  const { root, stateDir, historyDir } = tempStateDir("test-support-");
  assert.equal(stateDir, join(root, "state"));
  assert.equal(historyDir, join(root, "history"));
  assert.equal(process.env.ORCHESTRATE_STATE_DIR, stateDir);
  assert.equal(process.env.ORCHESTRATE_HISTORY_DIR, historyDir);
  assert.throws(() => tempStateDir(join("..", "orchestrate-state-escape-")), /must be under/);
});

test("R17 T1: a pause written after acquire opens the session survives its dispatch", async () => {
  const env = fresh();
  const session = await startSession();
  const context = createContext({ now: NOW });
  const pausedAt = "2026-11-14T12:00:01.000Z";
  context.openLock = (path, flags) => {
    updateSession(createContext({ now: NOW }), session, (entry) => {
      entry.paused = { at: pausedAt, role: "UNIT", reason: "concurrent block", resume_at: null, blocked: [], options: [] };
    });
    return openSync(path, flags);
  };
  const outcome = await acquire(context, { role: "UNIT", sessionId: session, alias: "o1", notModels: [] });
  assert.equal(outcome.result.status, "ok");
  const stored = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.equal(stored.paused.at, pausedAt);
});

test("R30-4: a re-check lift does not clear a newer pause written concurrently", async () => {
  const env = fresh();
  const session = await startSession();
  updateSession(createContext({ now: NOW }), session, (entry) => {
    entry.paused = { at: NOW, role: "UNIT", alias: "o1", reason: "original block", resume_at: null, blocked: [], options: [] };
  });
  const context = createContext({ now: NOW });
  const pausedAt = "2026-11-14T12:00:01.000Z";
  context.openLock = (path, flags) => {
    updateSession(createContext({ now: NOW }), session, (entry) => {
      entry.paused = { at: pausedAt, role: "UNIT", reason: "concurrent block", resume_at: null, blocked: [], options: [] };
    });
    return openSync(path, flags);
  };
  const outcome = await acquire(context, { role: "UNIT", sessionId: session, alias: "o1", notModels: [] });
  assert.equal(outcome.result.status, "ok");
  const stored = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.equal(stored.paused.at, pausedAt);
});

test("R17 T2: the session lock waits beyond the old two-second budget", () => {
  const env = fresh();
  const context = createContext({ now: NOW });
  const session = "lockwait";
  mkdirSync(join(env.stateDir, "sessions"), { recursive: true });
  writeFileSync(join(env.stateDir, "sessions", `${session}.json`), JSON.stringify({
    schema: 1, id: session, preset: "default", mode: "balanced", created_at: NOW, updated_at: NOW, overrides: {}, paused: null,
  }));
  const lock = join(env.stateDir, "sessions", `${session}.lock`);
  writeFileSync(lock, "", "utf8");
  const realNow = Date.now;
  const started = realNow();
  let fakeNow = started;
  context.openLock = (path, flags) => {
    fakeNow += 1000;
    if (fakeNow >= started + 4000) rmSync(lock, { force: true });
    return openSync(path, flags);
  };
  Date.now = () => fakeNow;
  try {
    updateSession(context, session, (entry) => {
      entry.mode = "cheap";
    });
  } finally {
    Date.now = realNow;
    rmSync(lock, { force: true });
  }
  assert.equal(JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8")).mode, "cheap");
});

test("R17 T2: a five-and-a-half-second-old session lock is not stale yet", () => {
  const env = fresh();
  const context = createContext({ now: NOW });
  const session = "lockstale";
  mkdirSync(join(env.stateDir, "sessions"), { recursive: true });
  writeFileSync(join(env.stateDir, "sessions", `${session}.json`), JSON.stringify({
    schema: 1, id: session, preset: "default", mode: "balanced", created_at: NOW, updated_at: NOW, overrides: {}, paused: null,
  }));
  const lock = join(env.stateDir, "sessions", `${session}.lock`);
  writeFileSync(lock, "", "utf8");
  const realNow = Date.now;
  const started = realNow();
  const old = new Date(started - 5500);
  utimesSync(lock, old, old);
  let fakeNow = started;
  context.openLock = (path, flags) => {
    fakeNow += 1000;
    return openSync(path, flags);
  };
  Date.now = () => fakeNow;
  try {
    assert.throws(() => updateSession(context, session, () => {}), /could not lock session/);
  } finally {
    Date.now = realNow;
    rmSync(lock, { force: true });
  }
});

test("R17 T3: fractional --ttl values round up to whole minutes", async () => {
  for (const [ttl, expected] of [["7.5", 8], ["0.5", 1], ["30", 30], ["30.0", 30]]) {
    fresh();
    const session = await startSession();
    const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "o1", "--ttl", ttl]);
    assert.equal(acquired.exit, 0, acquired.error);
    assert.equal(acquired.result.expires_at, minutesFromNow(expected));
  }
});

test("R17 T3: invalid --ttl values exit 1 naming the flag", async () => {
  fresh();
  const session = await startSession();
  for (const ttl of ["0", "0.0", "-1", "1e3", "0x10", "abc", ""]) {
    const rejected = await run(["acquire", "UNIT", "--session", session, "--ttl", ttl]);
    assert.equal(rejected.exit, 1, ttl);
    assert.match(rejected.error, /--ttl/, ttl);
  }
});

test("R17 P6: an acquire wait performs no session write or lock", async () => {
  const env = fresh();
  const session = await startSession();
  assert.equal((await run(["acquire", "UNIT", "--session", session, "--alias", "o1"])).exit, 0);
  const path = join(env.stateDir, "sessions", `${session}.json`);
  const before = readFileSync(path, "utf8");
  const context = createContext({ now: minutesFromNow(1) });
  let lockAttempts = 0;
  context.openLock = () => {
    lockAttempts += 1;
    return openSync(join(env.stateDir, "sessions", `${session}.lock`), "wx");
  };
  const outcome = await acquire(context, { role: "UNIT", sessionId: session, alias: "o1", notModels: [] });
  assert.equal(outcome.result.status, "wait");
  assert.equal(lockAttempts, 0);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.equal(existsSync(join(env.stateDir, "sessions", `${session}.lock`)), false);
});

test("R17 entry points: budget.mjs runs through a linked scripts directory", (t) => {
  const env = fresh();
  const linked = join(env.root, "linked-scripts");
  try {
    symlinkSync(SCRIPTS_DIR, linked, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    t.skip(`directory link creation is not permitted: ${error.message}`);
    return;
  }
  const args = ["status", "--now", NOW];
  const options = { encoding: "utf8", env: process.env };
  const direct = spawnSync(process.execPath, [join(SCRIPTS_DIR, "budget.mjs"), ...args], options);
  const throughLink = spawnSync(process.execPath, [join(linked, "budget.mjs"), ...args], options);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(throughLink.status, direct.status);
  assert.equal(throughLink.stdout, direct.stdout);
  assert.equal(throughLink.stderr, direct.stderr);
  assert.notEqual(throughLink.stdout, "");
});

// ---- Revision 18 and Revision 19 core history ----

test("R30-1: mixed-case registry pool ids bind pool and model-key session overrides", async () => {
  for (const target of ["OpenAI", "gpt"]) {
    const { root } = tempStateDir("budget-mixed-case-");
    const presets = join(root, "presets");
    mkdirSync(presets);
    writeFileSync(join(presets, "pools.md"), `# pools\n\nPOOLS\n| Pool | Cap | Usage | Notes |\n| :--- | :--- | :--- | :--- |\n| OpenAI | 1 | - | |\n`, "utf8");
    const routes = [...ROLES, "ESCALATE"].map((role) => `| [${role}] | gpt |`).join("\n");
    writeFileSync(join(presets, "default.md"), `# default\n\nPOOLS\n| Pool | Level | Notes |\n| :--- | :--- | :--- |\n| OpenAI | ok | |\n\nMODELS\n| Alias | Pool | Provider | Model | Options | Why pinned |\n| :--- | :--- | :--- | :--- | :--- | :--- |\n| gpt | OpenAI | prov | GPT-4 | | |\n\nROUTES\n| Role | Order |\n| :--- | :--- |\n${routes}\n`, "utf8");
    writeFileSync(join(presets, "detect.json"), "[]", "utf8");
    process.env.ORCHESTRATE_PRESETS_DIR = presets;
    process.env.ORCHESTRATE_REGISTRY = join(presets, "pools.md");
    const session = await startSession();
    const set = await run(["set", target, "off", "--here", "--session", session, "--until", "cleared"]);
    assert.equal(set.exit, 0, set.error);
    const checked = await levelOf(session, "gpt");
    assert.deepEqual([checked.allowed, checked.source], [false, "session"]);
    const acquired = await run(["acquire", "UNIT", "--session", session]);
    assert.equal(acquired.exit, 3);
    assert.equal(acquired.result.blocked[0].source, "session");
  }
});

test("R19 history: acquire ok and release append their documented records", async () => {
  const env = fresh();
  const session = await startSession();
  updateSession(createContext({ now: NOW }), session, (current) => {
    current.harness = { id: "generic", host_thread: null };
  });
  const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "m2", "--ttl", "7.5", "--task", "T1"]);
  assert.equal(acquired.exit, 0, acquired.error);
  let records = readHistory(env.historyDir, "leases").records;
  assert.deepEqual(records[0], {
    v: 1,
    at: iso(NOW_MS),
    event: "acquire",
    session,
    preset: "default",
    mode: "balanced",
    role: "UNIT",
    task: "T1",
    alias: "m2",
    pool: "main",
    model: "main:model-b",
    route_index: 1,
    ttl_min: 8,
    lease_id: acquired.result.lease_id,
    fallback: false,
    waited_s: 0,
    usage_at_acquire: [],
    estimate: { w1: 0, w2: 0 },
  });
  const released = await run(["release", acquired.result.lease_id, "--outcome", "done", "--thread", "child"], { now: minutesFromNow(7.5) });
  assert.equal(released.exit, 0, released.error);
  records = readHistory(env.historyDir, "leases").records;
  assert.deepEqual(records[1], {
    v: 1,
    at: minutesFromNow(7.5),
    event: "release",
    lease_id: acquired.result.lease_id,
    pool: "main",
    model: "main:model-b",
    role: "UNIT",
    task: "T1",
    alias: "m2",
    session,
    outcome: "done",
    held_min: 7.5,
    thread: "child",
    usage: null,
    usage_source: "generic exposes no per-thread usage to this skill",
  });
  await run(["release", acquired.result.lease_id, "--outcome", "done"]);
  assert.equal(readHistory(env.historyDir, "leases").records.length, 2);
});

test("R19 history: acquire wait and blocked append records, paused appends nothing", async () => {
  const env = fresh();
  const holder = await startSession();
  const held = await run(["acquire", "UNIT", "--session", holder, "--alias", "o1"]);
  const waiter = await startSession();
  const wait = await run(["acquire", "UNIT", "--session", waiter, "--alias", "o1", "--task", "W1"]);
  assert.equal(wait.exit, 3);
  const waitRecord = readHistory(env.historyDir, "leases").records.find(({ event }) => event === "wait");
  assert.deepEqual(waitRecord, {
    v: 1, at: iso(NOW_MS), event: "wait", session: waiter, role: "UNIT", task: "W1", pools: ["other"], retry_at: held.result.expires_at, waited_s: 0,
  });
  await run(["set", "other", "off", "--here", "--session", waiter, "--until", "cleared"]);
  await run(["release", held.result.lease_id, "--outcome", "done"]);
  const blocked = await run(["acquire", "UNIT", "--session", waiter, "--alias", "o1", "--task", "B1"]);
  assert.equal(blocked.exit, 3);
  const blockedRecord = readHistory(env.historyDir, "leases").records.find(({ event }) => event === "blocked");
  assert.deepEqual(blockedRecord, {
    v: 1,
    at: iso(NOW_MS),
    event: "blocked",
    session: waiter,
    role: "UNIT",
    task: "B1",
    blockers: [{ alias: "o1", pool: "other", level: "off", source: "session" }],
    resume_at: null,
  });
  const count = readHistory(env.historyDir, "leases").records.length;
  const paused = await run(["acquire", "UNIT", "--session", waiter, "--alias", "o1"]);
  assert.equal(paused.result.status, "paused");
  assert.equal(readHistory(env.historyDir, "leases").records.length, count);
});

test("R19 history: a failing history dir leaves acquire and release outcomes and exits unchanged", async () => {
  const env = fresh();
  const session = await startSession();
  const blocker = join(env.root, "history-blocker");
  writeFileSync(blocker, "file", "utf8");
  process.env.ORCHESTRATE_HISTORY_DIR = join(blocker, "history");
  const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  assert.deepEqual([acquired.exit, acquired.result.status], [0, "ok"]);
  const released = await run(["release", acquired.result.lease_id, "--outcome", "done"]);
  assert.deepEqual([released.exit, released.result.released], [0, true]);
  assert.ok(released.result.warnings.some((warning) => warning.includes("could not append history")));
});

test("R19 release: model-typed --usage is removed and --thread releases", async () => {
  fresh();
  const session = await startSession();
  const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "o1"]);
  const rejected = await run(["release", acquired.result.lease_id, "--outcome", "done", "--usage", '{"input":12}']);
  assert.equal(rejected.exit, 1);
  assert.match(rejected.error, /unknown flag --usage/);
  const released = await run(["release", acquired.result.lease_id, "--outcome", "done", "--thread", "child"]);
  assert.deepEqual([released.exit, released.result.released], [0, true]);
});

// ---- Revision 33: settings ----

const SETTINGS_HEADER = "\nSETTINGS\n| Setting | Value | Notes |\n| :--- | :--- | :--- |\n";

function addSettings(env, file, rows) {
  const path = join(env.root, "presets", file);
  const body = Object.entries(rows).map(([key, value]) => `| ${key} | ${value} | |`).join("\n");
  writeFileSync(path, `${readFileSync(path, "utf8")}${SETTINGS_HEADER}${body}\n`, "utf8");
}

const MACHINE_SETTING_CASES = [
  { name: "pace_save_gap 10 keeps a gap of 8 at ok", settings: { pace_save_gap: 10 }, used: 58, elapsed: 0.5, level: "ok", defaultLevel: "off" },
  { name: "pace_floor_percent 20 ignores a 15 point gap", settings: { pace_floor_percent: 20 }, used: 15, elapsed: 0, level: "ok", defaultLevel: "off" },
  { name: "off_percent 99 leaves 96% as pace off rather than hard off", settings: { off_percent: 99 }, used: 96, elapsed: null, level: "off", source: "pace", defaultLevel: "off", defaultSource: "measured" },
  { name: "save_percent 75 leaves 72% as ok", settings: { save_percent: 75 }, used: 72, elapsed: null, level: "ok", defaultLevel: "off" },
];

for (const { name, settings, used, elapsed, level, source, defaultLevel, defaultSource } of MACHINE_SETTING_CASES) {
  test(`settings: ${name}`, async () => {
    const env = fresh();
    const resetsAt = elapsed === null ? FUTURE_RESET : iso(NOW_MS + (1 - elapsed) * WINDOW_MINUTES * MINUTE_MS);
    const window = { id: "w2", usedPercent: used, resetsAt, ...(elapsed === null ? {} : { windowDurationMins: WINDOW_MINUTES }) };
    writeCache(env, "inst", [window]);
    const before = await levelOf(await startSession());
    assert.equal(before.level, defaultLevel);
    if (defaultSource) assert.equal(before.source, defaultSource);
    addSettings(env, "pools.md", settings);
    const after = await levelOf(await startSession());
    assert.equal(after.level, level);
    if (source) assert.equal(after.source, source);
  });
}

test("settings: stale_minutes decides when a reading counts as stale", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 20, resetsAt: FUTURE_RESET, windowDurationMins: WINDOW_MINUTES }], NOW_MS - 30 * MINUTE_MS);
  const staleOf = async () => (await run(["status"])).result.pools.find(({ pool }) => pool === "main").windows[0].stale;
  assert.equal(await staleOf(), true);
  addSettings(env, "pools.md", { stale_minutes: 60 });
  assert.equal(await staleOf(), false);
});

test("settings: preset-scoped keys change TTL, cheap share and the result for that preset only", async () => {
  const env = fresh();
  addSettings(env, "pools.md", { ttl_heavy_min: 50, trivial_ledger: "skip" });
  addSettings(env, "alt.md", { ttl_core_min: 10, cheap_share: 1, wait_budget_s: 5, trivial_max_files: 3, trivial_path: "RECON,UNIT" });
  const alt = await run(["session", "start", "alt", "cheap"]);
  assert.deepEqual(alt.result.settings, {
    ttl_light_min: 30, ttl_core_min: 10, ttl_heavy_min: 50, cheap_share: 1, wait_budget_s: 5, trivial_max_files: 3, trivial_path: "RECON,UNIT", trivial_ledger: "skip", pace_ahead: "ask",
  });
  const main = await run(["session", "start"]);
  assert.deepEqual(main.result.settings, {
    ttl_light_min: 30, ttl_core_min: 90, ttl_heavy_min: 50, cheap_share: 2, wait_budget_s: null, trivial_max_files: 1, trivial_path: "UNIT", trivial_ledger: "skip", pace_ahead: "ask",
  });
  const unit = await run(["acquire", "UNIT", "--session", alt.result.session, "--alias", "m1"]);
  assert.equal(unit.result.expires_at, minutesFromNow(10));
  const second = await run(["acquire", "FEATURE", "--session", alt.result.session, "--alias", "m1"]);
  assert.match(second.result.skipped[0].reason, /cheap session already holds 1 leases on pool main/);
  const heavy = await run(["acquire", "JUDGE", "--session", alt.result.session]);
  assert.equal(heavy.result.expires_at, minutesFromNow(50));
  const plain = await run(["acquire", "UNIT", "--session", main.result.session, "--alias", "m1"]);
  assert.equal(plain.result.expires_at, minutesFromNow(90));
});

test("settings: session set --preset reports the new preset's settings", async () => {
  const env = fresh();
  addSettings(env, "alt.md", { ttl_core_min: 10 });
  const session = await startSession();
  const changed = await run(["session", "set", "--session", session, "--preset", "alt"]);
  assert.equal(changed.result.settings.ttl_core_min, 10);
});

test("settings: status lists only values that differ from the defaults", async () => {
  const env = fresh();
  const quiet = await run(["status"]);
  assert.deepEqual(quiet.result.settings, { machine: {}, presets: {} });
  assert.doesNotMatch((await run(["status", "--text"])).output, /settings:/);
  addSettings(env, "pools.md", { pace_save_gap: 10, ttl_core_min: 90 });
  addSettings(env, "alt.md", { ttl_core_min: 10 });
  await startSession();
  await startSession("alt");
  const report = await run(["status"]);
  assert.deepEqual(report.result.settings, { machine: { pace_save_gap: 10 }, presets: { alt: { ttl_core_min: 10 } } });
  assert.match((await run(["status", "--text"])).output, /^settings: pace_save_gap=10 alt\.ttl_core_min=10$/m);
});

test("settings: a bad registry value fails every command that loads the registry", async () => {
  const env = fresh();
  addSettings(env, "pools.md", { cheap_share: "two" });
  const outcome = await run(["status"]);
  assert.equal(outcome.exit, 1);
  assert.match(outcome.error, /pools\.md: SETTINGS row "cheap_share": "two" breaks rule "positive integer"/);
});

test("R41-2: CLI status skips another session's invalid preset in both scopes", async () => {
  const env = fresh();
  const main = await startSession();
  const other = await startSession("alt");
  addSettings(env, "alt.md", { cheap_share: "two" });

  const global = await run(["status"]);
  assert.equal(global.exit, 0, global.error);
  assert.deepEqual(global.result.sessions.find(({ id }) => id === other).levels, {});
  assert.equal(global.result.settings.presets.alt, undefined);
  assert.ok(global.result.warnings.some((warning) => warning.includes("alt") && warning.includes("skipping its settings and levels")));

  const scoped = await run(["status", "--session", main, "--text"]);
  assert.equal(scoped.exit, 0, scoped.error);
  assert.match(scoped.output, /warnings[\s\S]*alt/);
  const own = await run(["status", "--session", other]);
  assert.equal(own.exit, 1);
  assert.match(own.error, /Preset "alt" is invalid/);
});

// ---- Revision 38: pace on projected usage (Groups 1-6, 8, 9) ----

const WEEK_MINUTES = 10080;

function addCosts(env, rows) {
  const path = join(env.root, "presets", "pools.md");
  const header = "\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n";
  const body = rows.map(([key, window, points]) => `| ${key} | ${window} | ${points} |`).join("\n");
  writeFileSync(path, `${readFileSync(path, "utf8")}${header}${body}\n`, "utf8");
}

function addCostPreset(env, { name = "r38", pools, models, routes }) {
  const poolRows = pools.map(([pool, level]) => `| ${pool} | ${level} | |`).join("\n");
  const modelRows = models.map(([alias, pool, model, options = ""]) => `| ${alias} | ${pool} | prov | ${model} | ${options} | |`).join("\n");
  const routeRows = [...ROLES, "ESCALATE"].map((role) => `| [${role}] | ${routes[role] ?? models[0][0]} |`).join("\n");
  writeFileSync(
    join(env.root, "presets", `${name}.md`),
    `# ${name}\n\nPOOLS\n| Pool | Level | Notes |\n| :--- | :--- | :--- |\n${poolRows}\n\nMODELS\n| Alias | Pool | Provider | Model | Options | Why pinned |\n| :--- | :--- | :--- | :--- | :--- | :--- |\n${modelRows}\n\nROUTES\n| Role | Order |\n| :--- | :--- |\n${routeRows}\n`,
    "utf8",
  );
}

test("R41/R38 Group 1: unopened window + cost 27 = pace-ahead; no cost = ok; cost 3 = ok (floor)", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 0, resetsAt: null, windowDurationMins: WEEK_MINUTES }]);
  const sessionNoCost = await startSession();
  const checkedNoCost = await run(["check", "m1", "ARCH", "--session", sessionNoCost]);
  assert.deepEqual([checkedNoCost.exit, checkedNoCost.result.level, checkedNoCost.result.allowed], [0, "ok", true]);

  addCosts(env, [["main:model-a", "w2", "27"], ["main:model-b", "w2", "3"]]);
  const session = await startSession();
  const checked27 = await run(["check", "m1", "ARCH", "--session", session]);
  assert.equal(checked27.exit, 3);
  assert.deepEqual([checked27.result.level, checked27.result.source, checked27.result.projected_percent], ["off", "pace", 27]);
  assert.match(checked27.result.reason, /projected 27%/);

  const blocked = await run(["acquire", "ARCH", "--session", session, "--alias", "m1"]);
  assert.equal(blocked.exit, 3);
  assert.equal(blocked.result.status, "pace_ahead");
  assert.equal(blocked.result.options.includes("approve main"), false);

  const checked3 = await run(["check", "m2", "ARCH", "--session", session]);
  assert.equal(checked3.exit, 0);
  assert.deepEqual([checked3.result.level, checked3.result.projected_percent], ["ok", 3]);
});

test("R38 Group 2: a full pool plus an unopened costed pool returns wait or a later alias, never an unapproved costed pool", async () => {
  const env = fresh();
  writeFileSync(
    join(env.root, "presets", "pools.md"),
    `# pools\n\nPOOLS\n| Pool | Cap | Usage | Notes |\n| :--- | :--- | :--- | :--- |\n| pool-a | 1 | - | |\n| pool-b | 2 | t3:inst/window-weekly | |\n| pool-c | 2 | - | |\n\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n| pool-b | window-weekly | 27 |\n`,
    "utf8",
  );
  writeCache(env, "inst", [{ id: "window-weekly", usedPercent: 0, resetsAt: null, windowDurationMins: WEEK_MINUTES }]);
  addCostPreset(env, {
    name: "incident-wait",
    pools: [["pool-a", "ok"], ["pool-b", "ok"]],
    models: [["a-strong", "pool-a", "model-a"], ["b-cost", "pool-b", "model-b"]],
    routes: { ARCH: "a-strong, b-cost" },
  });
  addCostPreset(env, {
    name: "incident-later",
    pools: [["pool-a", "ok"], ["pool-b", "ok"], ["pool-c", "ok"]],
    models: [["a-strong", "pool-a", "model-a"], ["b-cost", "pool-b", "model-b"], ["c-later", "pool-c", "model-c"]],
    routes: { ARCH: "a-strong, b-cost, c-later" },
  });

  const holder = await startSession("incident-wait");
  assert.equal((await run(["acquire", "ARCH", "--session", holder, "--alias", "a-strong"])).exit, 0);

  // The full first pool and unapproved unopened second pool produce a wait.
  const sWait = await startSession("incident-wait");
  const waitOut = await run(["acquire", "ARCH", "--session", sWait]);
  assert.equal(waitOut.exit, 3);
  assert.equal(waitOut.result.status, "wait");
  assert.equal(readHistory(env.historyDir, "leases").records.some((r) => r.event === "acquire" && r.pool === "pool-b"), false);

  // Pace asks instead of silently moving to the later alias; the earlier full pool keeps cap wait handling.
  const sLater = await startSession("incident-later");
  const laterOut = await run(["acquire", "ARCH", "--session", sLater]);
  assert.equal(laterOut.exit, 3);
  assert.equal(laterOut.result.status, "wait");
  assert.equal(readHistory(env.historyDir, "leases").records.some((r) => r.event === "acquire" && r.pool === "pool-b"), false);
  assert.equal(readHistory(env.historyDir, "leases").records.some((r) => r.event === "acquire" && r.pool === "pool-c"), false);

  // Pace-ahead never accepts an approval; a per-claim force is explicit.
  assert.equal((await run(["approve", "pool-b", "--session", sWait])).exit, 1);
  const forced = await run(["acquire", "ARCH", "--session", sWait, "--alias", "b-cost", "--pace", "force"]);
  assert.equal(forced.exit, 0, forced.error);
  assert.equal(forced.result.forced, true);
});

test("R38 Group 3: concurrency projects two 0% leases to 54, staggered leases (baseline 0, used 30) to 54 + own, and earlier windows in full", async () => {
  const env = fresh();
  addCosts(env, [["main", "w2", "27"]]);
  // 5% elapsed of 300m = 285m remaining.
  const firstReset = iso(NOW_MS + 285 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 0, resetsAt: firstReset, windowDurationMins: WINDOW_MINUTES }]);

  const session = await startSession();
  // First claim at 0%: projected 27% at 5% elapsed -> gap 22 -> pace-ahead, explicitly forced for this claim.
  const first = await run(["acquire", "UNIT", "--session", session, "--alias", "m1", "--pace", "force"]);
  assert.equal(first.exit, 0, first.error);
  assert.deepEqual([first.result.level, first.result.projected_percent], ["ok", 27]);

  // Second claim at 0%: max(0, 0 + 27) + 27 = 54%, gap 49 -> pace-ahead.
  const secondCheck = await run(["check", "m1", "UNIT", "--session", session]);
  assert.equal(secondCheck.exit, 3);
  assert.deepEqual([secondCheck.result.level, secondCheck.result.projected_percent], ["off", 54]);

  // Staggered leases: provider updates reading to 30%, second explicit force at 30%: max(30, 0 + 27) + 27 = 57.
  writeCache(env, "inst", [{ id: "w2", usedPercent: 30, resetsAt: firstReset, windowDurationMins: WINDOW_MINUTES }]);
  const second = await run(["acquire", "ARCH", "--session", session, "--alias", "m1", "--pace", "force"]);
  assert.equal(second.exit, 0, second.error);
  assert.equal(second.result.projected_percent, 57);

  // With two live leases (baseline 0, snapshots at 0 and 30, used 30): status shows 54; third claim with own 27 shows 81.
  const stat = await run(["status", "--session", session]);
  const mainWin = stat.result.pools.find(({ pool }) => pool === "main").windows[0];
  assert.equal(mainWin.projected_percent, 54);
  const thirdCheck = await run(["check", "m1", "ARCH", "--session", session]);
  assert.equal(thirdCheck.result.projected_percent, 81);

  // Earlier-window snapshot counts in full (E = 27 + 27 = 54 when resets_at shifts to nextReset).
  const nextReset = iso(NOW_MS + 585 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 10, resetsAt: nextReset, windowDurationMins: WINDOW_MINUTES }]);
  const afterReset = await run(["status", "--session", session]);
  assert.equal(afterReset.result.pools.find(({ pool }) => pool === "main").windows[0].projected_percent, 64); // 10 + 54
});

test("R47-2 projection: one lease that opened the window at 27 projects 27, not 54", async () => {
  const env = fresh();
  addCosts(env, [["main", "w2", "27"]]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 0, resetsAt: null, windowDurationMins: WEEK_MINUTES }]);
  const session = await startSession();
  const acquired = await run(["acquire", "ARCH", "--session", session, "--alias", "m1", "--pace", "force"]);
  assert.equal(acquired.exit, 0, acquired.error);

  const openedAtMs = NOW_MS + 25 * MINUTE_MS;
  const openedReset = iso(NOW_MS + WEEK_MINUTES * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 27, resetsAt: openedReset, windowDurationMins: WEEK_MINUTES }], openedAtMs);
  const status = await run(["status", "--session", session], { now: iso(openedAtMs) });
  const window = status.result.pools.find(({ pool }) => pool === "main").windows[0];
  assert.equal(window.projected_percent, 27);
});

test("R41/R38 Group 4: fit and off (80%+27 = pace overrun, 80%+0 = ok, 94%+27 = pace overrun, 95% = hard off)", async () => {
  const env = fresh();
  const resetsAt = iso(NOW_MS + 60 * MINUTE_MS); // 80% elapsed
  writeCache(env, "inst", [{ id: "w2", usedPercent: 80, resetsAt, windowDurationMins: WINDOW_MINUTES }]);
  const sessionNoCost = await startSession();
  const okNoCost = await run(["check", "m1", "UNIT", "--session", sessionNoCost]);
  assert.deepEqual([okNoCost.exit, okNoCost.result.level, okNoCost.result.projected_percent], [0, "ok", 80]);

  addCosts(env, [["main", "w2", "27"]]);
  const session = await startSession();
  const overrun80 = await run(["check", "m1", "UNIT", "--session", session]);
  assert.equal(overrun80.exit, 3);
  assert.equal(overrun80.result.level, "off");
  assert.equal(overrun80.result.source, "pace");
  assert.equal(overrun80.result.projected_percent, 107);
  assert.match(overrun80.result.reason, /pace ahead: projected 107% of w2/);

  // 94% elapsed / 94% used + 27 = 121 -> reserve overrun.
  writeCache(env, "inst", [{ id: "w2", usedPercent: 94, resetsAt: iso(NOW_MS + 18 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  const overrun94 = await run(["check", "m1", "UNIT", "--session", session]);
  assert.deepEqual([overrun94.exit, overrun94.result.level, overrun94.result.projected_percent], [3, "off", 121]);

  // Measured 95% -> off.
  writeCache(env, "inst", [{ id: "w2", usedPercent: 95, resetsAt: iso(NOW_MS + 15 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  const off95 = await run(["check", "m1", "ARCH", "--session", session]);
  assert.deepEqual([off95.exit, off95.result.level, off95.result.source], [3, "off", "measured"]);
});

test("R41/R38 Group 5: force lifts projected pace below off (forced, projected_percent); measured off still binds", async () => {
  const env = fresh();
  addCosts(env, [["main", "w2", "27"]]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 80, resetsAt: iso(NOW_MS + 60 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  assert.equal((await run(["set", "main", "force", "--here", "--session", session, "--until", "cleared"])).exit, 0);

  const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
  assert.equal(acquired.exit, 0, acquired.error);
  assert.equal(acquired.result.forced, true);
  assert.equal(acquired.result.source, "session");
  assert.equal(acquired.result.projected_percent, 107);
  assert.equal(readHistory(env.historyDir, "leases").records[0].forced, true);

  writeCache(env, "inst", [{ id: "w2", usedPercent: 95, resetsAt: iso(NOW_MS + 15 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  const checkedOff = await run(["check", "m1", "UNIT", "--session", session]);
  assert.deepEqual([checkedOff.exit, checkedOff.result.level, checkedOff.result.source], [3, "off", "measured"]);
});

test("R41 Group 6: approvals answer preset reserve and are never offered for pace-ahead", async () => {
  const env = fresh();
  addCosts(env, [["main", "w2", "27"]]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 0, resetsAt: null, windowDurationMins: WEEK_MINUTES }]);
  const paceSession = await startSession();
  const refused = await run(["approve", "main", "--session", paceSession]);
  assert.equal(refused.exit, 1);
  assert.match(refused.error, /not reserve/);

  const session = await startSession();
  const approved = await run(["approve", "held", "--session", session]);
  assert.equal(approved.exit, 0, approved.error);
  assert.equal(approved.result.scope, "machine");
  assert.equal(approved.result.until, iso(NOW_MS + 24 * 60 * MINUTE_MS));
  const acquired = await run(["acquire", "JUDGE", "--session", session, "--alias", "h1"]);
  assert.equal(acquired.exit, 0, acquired.error);
  assert.deepEqual([acquired.result.level, acquired.result.source], ["reserve", "preset"]);
});

test("R41/R47-3: an unopened non-overrun pace-ahead has no timed resume or approval", async () => {
  const env = fresh();
  addCosts(env, [["main", "w2", "27"]]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 0, resetsAt: null, windowDurationMins: WEEK_MINUTES }]);
  const session = await startSession();
  const first = await run(["acquire", "ARCH", "--session", session, "--alias", "m1"]);
  assert.equal(first.result.status, "pace_ahead");
  assert.equal(first.result.level_until, null);
  assert.equal(first.result.options.some((option) => option.startsWith("wait until ")), false);

  const later = await run(["acquire", "ARCH", "--session", session, "--alias", "m1", "--allow-fallback"], { now: minutesFromNow(240) });
  assert.equal(later.result.status, "pace_ahead");
  assert.equal(later.result.level_until, null);
  assert.equal(later.result.options.some((option) => option.startsWith("wait until ")), false);

  assert.equal((await run(["approve", "main", "--session", session])).exit, 1);
  const acquired = await run(["acquire", "ARCH", "--session", session, "--alias", "m1", "--pace", "force"]);
  assert.equal(acquired.exit, 0, acquired.error);
  const status = await run(["status", "--session", session]);
  const main = status.result.pools.find(({ pool }) => pool === "main");
  assert.equal(main.windows[0].level, "off");
  assert.equal(main.windows[0].source, "pace");
  assert.equal(main.windows[0].level_until, null);
  assert.equal(main.resets_at, null);
});

test("R38 Group 8: status shows level_until vs resets_at, projected_percent, costs, and CLI projection refusal records waited_s 0", async () => {
  const env = fresh();
  addCosts(env, [["main", "w2", "27"]]);
  mkdirSync(env.historyDir, { recursive: true });
  writeFileSync(join(env.historyDir, "estimates.json"), JSON.stringify({
    v: 1,
    updated_at: NOW,
    entries: { "main:model-b|": { w2: { samples: [4], estimate: 4 } } },
  }), "utf8");
  const realReset = iso(NOW_MS + 240 * MINUTE_MS); // 20% elapsed of 300m
  writeCache(env, "inst", [{ id: "w2", usedPercent: 50, resetsAt: realReset, windowDurationMins: WINDOW_MINUTES }]);

  const session = await startSession();
  const stat = await run(["status", "--session", session]);
  const main = stat.result.pools.find(({ pool }) => pool === "main");
  const win = main.windows[0];
  assert.equal(win.resets_at, realReset);
  assert.notEqual(win.level_until, win.resets_at);
  assert.equal(main.resets_at, win.level_until);
  assert.equal(win.projected_percent, 50);
  assert.deepEqual(main.costs.declared, [{ key: "main", window: "w2", points: 27 }]);
  assert.deepEqual(main.costs.learned, [{ key: "main:model-b|", window: "w2", estimate: 4, samples: [4] }]);

  const text = await run(["status", "--session", session, "--text"]);
  assert.match(text.output, /pool\s+cap\s+level\s+source\s+leases\s+trip until\s+level until/);
  assert.match(text.output, /used\s+projected\s+elapsed\s+gap\s+pace\s+level\s+stale\s+level until\s+resets/);
  assert.match(text.output, /\ncosts\n  main: main\/w2=27 \(declared\), main:model-b\|\/w2=4 \(learned: 4\)/);

  // CLI projection refusal: 80% used at 80% elapsed + cost 27 -> pace_ahead with waited_s 0.
  const overrunReset = iso(NOW_MS + 60 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 80, resetsAt: overrunReset, windowDurationMins: WINDOW_MINUTES }]);
  const blocked = await run(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
  assert.equal(blocked.exit, 3);
  assert.equal(blocked.result.status, "pace_ahead");
  assert.equal(blocked.result.level_until, overrunReset);
  assert.equal(blocked.result.waited_s, 0);
  const blockedHistory = readHistory(env.historyDir, "leases").records.at(-1);
  assert.equal(blockedHistory.event, "pace_ahead");
  assert.equal(blockedHistory.waited_s, 0);
});

test("test isolation: no test reads live state or installed preset and registry files", () => {
  const skillRoot = join(SCRIPTS_DIR, "..");
  const testFiles = readdirSync(skillRoot, { recursive: true })
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => join(skillRoot, name));
  const liveStateToken = [".orchestrate", "state"].join("-");
  const installedConfig = /process\.env\.ORCHESTRATE_(?:PRESETS_DIR|REGISTRY)\s*=\s*(?:realPresets|join\((?:SCRIPTS_DIR|REAL_ROOT))/;
  assert.ok(testFiles.length > 0);
  for (const path of testFiles) {
    const source = readFileSync(path, "utf8");
    const readsLiveState = source.split(/\r?\n/).some((line) => line.includes(liveStateToken) && !line.trimStart().startsWith("assert."));
    assert.equal(readsLiveState, false, `${path} reads live orchestrate state`);
    assert.equal(installedConfig.test(source), false, `${path} reads the installed preset or registry`);
  }
});

// ---- Revision 41: binary pace, actions, tiers and global force ----

function writePaceUsage(env, used = 56) {
  writeCache(env, "inst", [{ id: "w2", usedPercent: used, resetsAt: iso(NOW_MS + 150 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
}

function setPoolAhead(env, action, file = "default.md") {
  const path = join(env.root, "presets", file);
  const text = readFileSync(path, "utf8")
    .replace("| Pool | Level | Notes |\n| :--- | :--- | :--- |", "| Pool | Level | Ahead | Notes |\n| :--- | :--- | :--- | :--- |")
    .replace("| main | ok | |", `| main | ok | ${action} | |`);
  writeFileSync(path, text, "utf8");
}

test("R41 binary pace: gap 6 and no-clock 70 are pace off, gap 5 has no limit, and 95 stays hard off", async () => {
  const env = fresh();
  writePaceUsage(env, 55);
  const session = await startSession();
  assert.deepEqual([await levelOf(session)].map(({ level, source }) => [level, source]), [["ok", "measured"]]);

  writePaceUsage(env, 56);
  const ahead = await levelOf(session);
  assert.deepEqual([ahead.level, ahead.source, ahead.pace_ahead], ["off", "pace", true]);
  assert.match(ahead.reason, /w2/);
  assert.match(ahead.reason, /56%/);
  assert.match(ahead.reason, /6 points/);

  writeCache(env, "inst", [{ id: "w2", usedPercent: 70, resetsAt: FUTURE_RESET }]);
  assert.deepEqual([await levelOf(session)].map(({ level, source }) => [level, source]), [["off", "pace"]]);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 95, resetsAt: iso(NOW_MS + 15 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  const hardOff = await levelOf(session);
  assert.deepEqual([hardOff.level, hardOff.source, hardOff.pace_ahead], ["off", "measured", undefined]);
});

test("R41 default ask pauses with exact options and acquire --pace force completes the choice", async () => {
  const env = fresh();
  writePaceUsage(env);
  const session = await startSession();
  const asked = await run(["acquire", "UNIT", "--session", session, "--task", "P1"]);
  assert.equal(asked.exit, 3);
  assert.equal(asked.result.status, "pace_ahead");
  assert.equal(asked.result.waited_s, 0);
  assert.deepEqual(asked.result.pace, { pool: "main", alias: "m1", action: "ask", action_source: "default" });
  assert.deepEqual(asked.result.options, [
    "!budget main force here for 1h",
    `wait until ${asked.result.level_until}`,
    "fallback to o1",
    "!resume (continue without UNIT)",
  ]);
  assert.match(asked.result.next, /relay to user: main pace ahead/);
  const paused = await run(["acquire", "UNIT", "--session", session]);
  assert.equal(paused.result.status, "paused");

  const forced = await run(["acquire", "UNIT", "--session", session, "--pace", "force"]);
  assert.equal(forced.exit, 0, forced.error);
  assert.equal(forced.result.alias, "m1");
  assert.equal(forced.result.forced, true);
  assert.equal(forced.result.pace.action, "force");
  const history = readHistory(env.historyDir, "leases").records;
  assert.equal(history.find((record) => record.event === "pace_ahead").pace_action, "ask");
  assert.equal(history.find((record) => record.event === "pace_ahead").task, "P1");
  const claim = history.find((record) => record.event === "acquire");
  assert.deepEqual([claim.forced, claim.pace_action, claim.action_source], [true, "force", "session"]);
});

test("R41 acquire --pace fallback carries out an ask without a second pace action", async () => {
  const env = fresh();
  writePaceUsage(env);
  const session = await startSession();
  assert.equal((await run(["acquire", "UNIT", "--session", session])).result.status, "pace_ahead");
  const fallback = await run(["acquire", "UNIT", "--session", session, "--pace", "fallback"]);
  assert.equal(fallback.exit, 0, fallback.error);
  assert.equal(fallback.result.alias, "o1");
  assert.deepEqual(fallback.result.pace, { pool: "main", alias: "m1", action: "fallback", action_source: "session", substituted_by: "o1" });
  assert.match(fallback.result.next, /fell back from m1 to o1/);
});

test("R41 pool fallback skips further pace-ahead aliases and records substituted_by", async () => {
  const env = fresh();
  writePaceUsage(env);
  setPoolAhead(env, "fallback");
  const session = await startSession();
  const result = await run(["acquire", "UNIT", "--session", session]);
  assert.equal(result.exit, 0, result.error);
  assert.equal(result.result.alias, "o1");
  assert.deepEqual(result.result.pace, { pool: "main", alias: "m1", action: "fallback", action_source: "pool", substituted_by: "o1" });
  assert.equal(result.result.skipped.filter((entry) => entry.source === "pace").length, 1);
  const claim = readHistory(env.historyDir, "leases").records.at(-1);
  assert.deepEqual([claim.pace_action, claim.action_source], ["fallback", "pool"]);
});

test("R41 action precedence is session, pool, preset, registry, default; wait is immediate", async () => {
  const env = fresh();
  writePaceUsage(env);
  addSettings(env, "pools.md", { pace_ahead: "wait" });
  const registrySession = await startSession();
  const expected = (await levelOf(registrySession)).resets_at;
  const registry = await run(["acquire", "UNIT", "--session", registrySession]);
  assert.equal(registry.result.status, "wait");
  assert.equal(registry.result.retry_at, expected);
  assert.equal(registry.result.waited_s, 0);
  assert.deepEqual([registry.result.pace.action_source, registry.result.pace.action], ["registry", "wait"]);
  assert.equal(readHistory(env.historyDir, "leases").records.at(-1).waited_s, 0);

  addSettings(env, "default.md", { pace_ahead: "force" });
  const preset = await run(["acquire", "UNIT", "--session", await startSession()]);
  assert.equal(preset.exit, 0, preset.error);
  assert.deepEqual([preset.result.pace.action_source, preset.result.pace.action], ["preset", "force"]);

  setPoolAhead(env, "fallback");
  const session = await startSession();
  assert.equal((await run(["cmd", "--session", session, "!pace ask"])).exit, 0);
  const chosen = await run(["acquire", "UNIT", "--session", session]);
  assert.equal(chosen.result.status, "pace_ahead");
  assert.deepEqual([chosen.result.pace.action_source, chosen.result.pace.action], ["session", "ask"]);
  await run(["cmd", "--session", session, "!pace default"]);
  const pool = await run(["acquire", "UNIT", "--session", session]);
  assert.equal(pool.result.pace.action_source, "pool");
});

test("R41 tier-filtered fallback falls back to ask when only a weaker alias remains", async () => {
  const env = fresh();
  writePaceUsage(env);
  addCostPreset(env, {
    name: "tiers",
    pools: [["main", "ok"], ["other", "ok"]],
    models: [["m1", "main", "model-a"], ["o1", "other", "model-c"]],
    routes: { UNIT: "m1, o1" },
  });
  const path = join(env.root, "presets", "tiers.md");
  const tiered = readFileSync(path, "utf8")
    .replace("| Pool | Level | Notes |\n| :--- | :--- | :--- |", "| Pool | Level | Ahead | Notes |\n| :--- | :--- | :--- | :--- |")
    .replace("| main | ok | |", "| main | ok | fallback | |")
    .replace("| Alias | Pool | Provider | Model | Options | Why pinned |\n| :--- | :--- | :--- | :--- | :--- | :--- |", "| Alias | Pool | Provider | Model | Options | Tier | Why pinned |\n| :--- | :--- | :--- | :--- | :--- | :--- | :--- |")
    .replace("| m1 | main | prov | model-a |  | |", "| m1 | main | prov | model-a |  | 1 | |")
    .replace("| o1 | other | prov | model-c |  | |", "| o1 | other | prov | model-c |  | 3 | |");
  writeFileSync(path, tiered, "utf8");
  const session = await startSession("tiers");
  const result = await run(["acquire", "UNIT", "--session", session]);
  assert.equal(result.result.status, "pace_ahead");
  assert.equal(result.result.pace.action, "fallback");
  assert.equal(result.result.options.some((option) => option.startsWith("fallback to ")), false);
  assert.equal(result.result.pace.substituted_by, undefined);
});

test("R41 global force lifts pace for every session, validates duration and replacement, and leaves hard off and trips binding", async () => {
  const env = fresh();
  writePaceUsage(env);
  const first = await startSession();
  const second = await startSession();
  assert.match((await run(["set", "main", "force"])).error, /requires a duration/);
  const cleared = await run(["cmd", "--session", first, "!budget main force until cleared"]);
  assert.equal(cleared.exit, 2);
  assert.match(cleared.result.ask, /for 2h.*until reset/);
  assert.deepEqual(cleared.result.candidates, ["for 2h", "until reset"]);
  assert.match((await run(["set", "main", "force", "--until", "cleared"])).error, /--until reset/);
  const untilReset = await run(["set", "main", "force", "--until", "reset"]);
  assert.equal(untilReset.exit, 0, untilReset.error);
  assert.equal(untilReset.result.expires_at, minutesFromNow(150));
  await run(["clear", "main"]);
  assert.equal((await run(["set", "main", "force", "--for", "1h"])).exit, 0);
  for (const session of [first, second]) {
    const acquired = await run(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
    assert.equal(acquired.exit, 0, acquired.error);
    assert.equal(acquired.result.forced, true);
  }
  const status = await run(["status", "--text"]);
  assert.match(status.output, /main forced globally until 2026-11-14T13:00:00\.000Z/);

  writeCache(env, "inst", [{ id: "w2", usedPercent: 95, resetsAt: iso(NOW_MS + 15 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  assert.equal((await levelOf(first)).source, "measured");
  writePaceUsage(env);
  await run(["trip", "main", "--kind", "rate_limit", "--until", minutesFromNow(60)]);
  assert.equal((await levelOf(first)).source, "trip");
  await run(["untrip", "main", "--session", first]);

  assert.equal((await run(["set", "main", "reserve", "--for", "1h"])).exit, 0);
  assert.match((await run(["set", "main", "force", "--for", "1h"])).error, /stricter global override.*clear it first/);
  assert.equal((await run(["set", "main", "off", "--for", "1h"])).exit, 0);
  assert.equal((await levelOf(first)).level, "off");
});

test("R41 retired settings warn once per key through command results", async () => {
  const env = fresh();
  addSettings(env, "pools.md", { reserve_percent: "invalid-but-ignored", pace_reserve_gap: 100 });
  const report = await run(["status"]);
  assert.equal(report.exit, 0, report.error);
  assert.deepEqual(report.result.warnings.filter((warning) => warning.includes("retired")), [
    'pools.md: SETTINGS row "reserve_percent": retired; ignored',
    'pools.md: SETTINGS row "pace_reserve_gap": retired; ignored',
  ]);
  assert.equal(report.result.settings.machine.reserve_percent, undefined);
  assert.equal(report.result.settings.machine.pace_reserve_gap, undefined);
});

test("R41 overflow guard still waits when an earlier pool is full and pace force would overflow", async () => {
  const env = fresh();
  writeFileSync(
    join(env.root, "presets", "pools.md"),
    `# pools\n\nPOOLS\n| Pool | Cap | Usage | Notes |\n| :--- | :--- | :--- | :--- |\n| pool-a | 1 | - | |\n| pool-b | 2 | t3:inst/window-weekly | |\n\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n| pool-b | window-weekly | 27 |\n`,
    "utf8",
  );
  writeCache(env, "inst", [{ id: "window-weekly", usedPercent: 0, resetsAt: null, windowDurationMins: WEEK_MINUTES }]);
  addCostPreset(env, {
    name: "pace-overflow",
    pools: [["pool-a", "ok"], ["pool-b", "ok"]],
    models: [["a-strong", "pool-a", "model-a"], ["b-cost", "pool-b", "model-b"]],
    routes: { ARCH: "a-strong, b-cost" },
  });
  const path = join(env.root, "presets", "pace-overflow.md");
  writeFileSync(path, readFileSync(path, "utf8")
    .replace("| Pool | Level | Notes |\n| :--- | :--- | :--- |", "| Pool | Level | Ahead | Notes |\n| :--- | :--- | :--- | :--- |")
    .replace("| pool-b | ok | |", "| pool-b | ok | force | |"), "utf8");
  const holder = await startSession("pace-overflow");
  assert.equal((await run(["acquire", "ARCH", "--session", holder, "--alias", "a-strong"])).exit, 0);
  const session = await startSession("pace-overflow");
  const guarded = await run(["acquire", "ARCH", "--session", session]);
  assert.equal(guarded.result.status, "wait");
  assert.equal(guarded.result.pace.action, "force");
  assert.equal(guarded.result.holders[0].pool, "pool-a");
  assert.equal(readHistory(env.historyDir, "leases").records.some((record) => record.event === "acquire" && record.pool === "pool-b"), false);
});

// ---- Revision 42: review R50 ----

test("R50-2 reserve approvals survive claims until their stored expiry", async () => {
  const env = fresh();
  const session = await startSession();
  const approved = await run(["approve", "held", "--session", session]);
  assert.equal(approved.exit, 0, approved.error);
  const acquired = await run(["acquire", "JUDGE", "--session", session, "--alias", "h1"]);
  assert.equal(acquired.exit, 0, acquired.error);
  assert.equal(existsSync(join(env.stateDir, "approvals", "held.json")), true);
  assert.equal((await levelOf(session, "h1", "JUDGE")).allowed, true);
});

test("R50-3 pace choices do not lift a blocked-role pause", async () => {
  fresh();
  const session = await pausedFor("RUNNER", [["set", "main", "off", "--until", "cleared"]]);
  const acquireWithPace = await run(["acquire", "REVIEW", "--session", session, "--pace", "fallback"]);
  assert.deepEqual([acquireWithPace.exit, acquireWithPace.result.status], [3, "paused"]);
  assert.equal(acquireWithPace.result.paused.role, "RUNNER");
  const setPace = await run(["cmd", "--session", session, "!pace fallback"]);
  assert.equal(setPace.exit, 0, setPace.error);
  assert.equal((await pausedOf(session)).role, "RUNNER");
});

test("R50-4 pace force retains the first alias and reports a preset reserve refusal", async () => {
  const env = fresh();
  writePaceUsage(env);
  const path = join(env.root, "presets", "default.md");
  const text = readFileSync(path, "utf8")
    .replace("| Pool | Level | Notes |\n| :--- | :--- | :--- |", "| Pool | Level | Ahead | Notes |\n| :--- | :--- | :--- | :--- |")
    .replace("| main | ok | |", "| main | reserve | force | |");
  writeFileSync(path, text, "utf8");
  const result = await run(["acquire", "UNIT", "--session", await startSession()]);
  assert.equal(result.exit, 0, result.error);
  assert.equal(result.result.alias, "o1");
  assert.equal(result.result.pace.alias, "m1");
  assert.match(result.result.skipped.find(({ alias }) => alias === "m1").reason, /reserve/);
  assert.match(result.result.next, /reserve/);
  assert.doesNotMatch(result.result.next, /had no free slot/);
});

test("R50-5 pace wait includes earlier cap holders and uses their earlier expiry", async () => {
  const env = fresh();
  writePaceUsage(env);
  addCostPreset(env, {
    name: "pace-wait",
    pools: [["main", "ok"], ["other", "ok"]],
    models: [["m1", "main", "model-a"], ["o1", "other", "model-c"]],
    routes: { UNIT: "o1, m1" },
  });
  setPoolAhead(env, "wait", "pace-wait.md");
  const holderSession = await startSession("pace-wait");
  const held = await run(["acquire", "UNIT", "--session", holderSession, "--alias", "o1", "--ttl", "1"]);
  assert.equal(held.exit, 0, held.error);
  const waiting = await run(["acquire", "UNIT", "--session", await startSession("pace-wait")]);
  assert.deepEqual([waiting.exit, waiting.result.status], [3, "wait"]);
  assert.equal(waiting.result.retry_at, held.result.expires_at);
  assert.equal(waiting.result.holders.length, 1);
  assert.equal(waiting.result.holders[0].alias, "o1");
  const waitRecord = readHistory(env.historyDir, "leases").records.find(({ event }) => event === "wait");
  assert.deepEqual(waitRecord.pools, ["other"]);
});

test("R50-7 preset retired settings warn once per key through command results", async () => {
  const env = fresh();
  addSettings(env, "default.md", { pace_reserve_gap: 100 });
  const started = await run(["session", "start"]);
  assert.equal(started.exit, 0, started.error);
  const expected = ['default.md: SETTINGS row "pace_reserve_gap": retired; ignored'];
  assert.deepEqual(started.result.warnings.filter((warning) => warning.includes("retired")), expected);
  const report = await run(["status", "--session", started.result.session]);
  assert.deepEqual(report.result.warnings.filter((warning) => warning.includes("retired")), expected);
});

test("R50-8 an equal-level global override binds over pace and controls blocked timing", async () => {
  const env = fresh();
  writePaceUsage(env);
  const session = await startSession();
  const until = minutesFromNow(120);
  assert.equal((await run(["set", "main", "off", "--for", "2h"])).exit, 0);
  const checked = await levelOf(session);
  assert.deepEqual([checked.level, checked.source, checked.resets_at], ["off", "override", until]);
  const blocked = await run(["acquire", "UNIT", "--session", session, "--alias", "m1"]);
  assert.equal(blocked.result.status, "blocked");
  assert.equal(blocked.result.resume_at, until);
  assert.ok(blocked.result.options.includes(`wait until ${until}`));
  assert.ok(blocked.result.options.includes("!budget main clear"));
});

test("R50-9 global force asks in user grammar and hard off retains its pace gap", async () => {
  const env = fresh();
  const session = await startSession();
  const ask = await run(["cmd", "--session", session, "!budget main force"]);
  assert.equal(ask.exit, 2);
  assert.match(ask.result.ask, /for 2h.*until reset/);
  assert.doesNotMatch(ask.result.ask, /--for|--until/);
  assert.deepEqual(ask.result.candidates, ["for 2h", "until reset"]);
  writePaceUsage(env, 95);
  const hardOff = await levelOf(session);
  assert.deepEqual([hardOff.level, hardOff.source], ["off", "measured"]);
  assert.match(hardOff.reason, /, 45 points ahead of pace$/);
});

// ---- Revision 43: review R52 ----

function forceAheadPreset(env) {
  writePaceUsage(env);
  const path = join(env.root, "presets", "default.md");
  const text = readFileSync(path, "utf8")
    .replace("| Pool | Level | Notes |\n| :--- | :--- | :--- |", "| Pool | Level | Ahead | Notes |\n| :--- | :--- | :--- | :--- |")
    .replace("| main | ok | |", "| main | reserve | force | |");
  writeFileSync(path, text, "utf8");
}

test("R52-1 a blocked pace refusal never offers approve for a reserve-bound pool", async () => {
  const env = fresh();
  forceAheadPreset(env);
  const session = await startSession();
  const blocked = await run(["acquire", "JUDGE", "--session", session, "--alias", "m1"]);
  assert.deepEqual([blocked.exit, blocked.result.status], [3, "blocked"]);
  assert.equal(blocked.result.options.includes("approve main"), false);
  assert.ok(blocked.result.options.includes("!resume (continue without JUDGE)"));
  assert.doesNotMatch(blocked.result.blocked[0].reason, /forced for this claim/);
  const approve = await run(["approve", "main", "--session", session]);
  assert.equal(approve.exit, 1);
  assert.match(approve.error, /not reserve/);
  writePaceUsage(env, 40);
  const reserved = await run(["acquire", "JUDGE", "--session", await startSession(), "--alias", "m1"]);
  assert.equal(reserved.result.status, "blocked");
  assert.ok(reserved.result.options.includes("approve main"));
});

test("R52-2 a blocked result after a pace refusal names the real binding reason", async () => {
  const env = fresh();
  forceAheadPreset(env);
  const blocked = await run(["acquire", "JUDGE", "--session", await startSession(), "--alias", "m1"]);
  assert.equal(blocked.result.status, "blocked");
  assert.match(blocked.result.next, /m1/);
  assert.match(blocked.result.next, /reserve/);
});

test("R52-4 force until cleared asks in user grammar and the CLI keeps its error", async () => {
  fresh();
  const session = await startSession();
  const ask = await run(["cmd", "--session", session, "!budget main force until cleared"]);
  assert.equal(ask.exit, 2);
  assert.match(ask.result.ask, /for 2h.*until reset/);
  assert.doesNotMatch(ask.result.ask, /--for|--until/);
  assert.deepEqual(ask.result.candidates, ["for 2h", "until reset"]);
  const cli = await run(["set", "main", "force", "--until", "cleared"]);
  assert.equal(cli.exit, 1);
  assert.match(cli.error, /--for or --until reset/);
});

test("R52-5 hard off names the pace gap only when the gap is positive", async () => {
  const env = fresh();
  writeCache(env, "inst", [{ id: "w2", usedPercent: 95, resetsAt: iso(NOW_MS + 3 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession();
  const behind = await levelOf(session);
  assert.deepEqual([behind.level, behind.source], ["off", "measured"]);
  assert.doesNotMatch(behind.reason, /ahead of pace/);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 95, resetsAt: iso(NOW_MS + 150 * MINUTE_MS), windowDurationMins: WINDOW_MINUTES }]);
  const ahead = await levelOf(session);
  assert.match(ahead.reason, /, 45 points ahead of pace$/);
});

// ---- model discovery ----

const DISCOVERY_EMAIL = "private.person@example.invalid";

function discoveryModel(slug, aliases = []) {
  return { slug, aliases, capabilities: { optionDescriptors: [{ id: "effort", type: "select", options: [{ id: "low" }, { id: "high" }] }] } };
}

function writeDiscoveryCache(env, slugs, windows = [{ id: "pw", usedPercent: 20 }, { id: "mw", usedPercent: 20, resetsAt: FUTURE_RESET }]) {
  const cache = {
    instanceId: "minst",
    enabled: true,
    status: "ready",
    auth: { status: "authenticated", email: DISCOVERY_EMAIL },
    checkedAt: NOW,
    models: slugs.map((slug) => discoveryModel(slug)),
    usageLimits: { checkedAt: NOW, windows },
  };
  writeFileSync(join(env.cache, "minst.json"), JSON.stringify(cache), "utf8");
}

const DISCOVERY_PRESET = `# disc
Fixture preset with discovered models.

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| main | ok | |
| other | ok | |
| modelpool | ok | |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
| d1 | main | minst | opus | effort=high | |
| d2 | main | minst | opus@>=5.5 | effort=ultra | |
| d3 | other | minst | claude-opus-4-6 | | pinned for repeatability |
| d4 | other | minst | claude-sonnet-4-1 | | |
| d5 | other | minst | kimi | | |
| d6 | modelpool | minst | fable | | |

ROUTES
| Role | Order |
| :--- | :--- |
${[...ROLES, "ESCALATE"].map((role) => `| [${role}] | d1, d5, d6 |`).join("\n")}
`;

const DISCOVERY_SLUGS = ["claude-opus-5-5", "claude-opus-4-6", "claude-sonnet-5-5", "claude-fable-5-2"];

function freshDiscovery() {
  const env = fresh();
  writeFileSync(join(env.root, "presets", "disc.md"), DISCOVERY_PRESET, "utf8");
  writeDiscoveryCache(env, DISCOVERY_SLUGS);
  return env;
}

test("discovery: session start resolves Model cells, prints the models line and snapshots resolved ids", async () => {
  freshDiscovery();
  const started = await run(["session", "start", "disc"]);
  assert.equal(started.exit, 0, started.error);
  const [firstLine, modelsLine] = started.result.header.split("\n");
  assert.match(firstLine, /^orchestrate: preset disc \(argument\), mode balanced \(default\), session [0-9a-f]+$/);
  assert.equal(modelsLine, [
    "models: opus -> claude-opus-5-5 (t3)",
    "opus@>=5.5 -> claude-opus-5-5 (t3)",
    "claude-opus-4-6 (pinned, t3; newer claude-opus-5-5 available)",
    "claude-sonnet-4-1 -> claude-sonnet-5-5 (t3; pinned claude-sonnet-4-1 not offered by minst; using claude-sonnet-5-5 (family sonnet))",
    "kimi -> unavailable: not discovered (t3)",
    "fable -> claude-fable-5-2 (t3)",
  ].join(", "));
  const byAlias = Object.fromEntries(started.result.aliases.map((row) => [row.alias, row]));
  assert.deepEqual(Object.fromEntries(Object.entries(byAlias).map(([alias, row]) => [alias, row.model])), {
    d1: "claude-opus-5-5", d2: "claude-opus-5-5", d3: "claude-opus-4-6", d4: "claude-sonnet-5-5", d5: "kimi", d6: "claude-fable-5-2",
  });
  assert.deepEqual([byAlias.d5.level, byAlias.d5.reason], ["off", "model not discovered"]);
  assert.equal(byAlias.d1.spec, "opus");
  assert.equal(byAlias.d1.resolution.source, "t3");
  assert.ok(started.result.warnings.includes("alias d2: option effort=ultra not offered by minst/claude-opus-5-5; dropped"));
  assert.ok(started.result.warnings.some((warning) => warning.includes("pinned claude-sonnet-4-1 not offered by minst")));
  const snapshot = sessionSnapshot(started.result.session).snapshot;
  assert.deepEqual(snapshot.models.map((row) => row.model), ["claude-opus-5-5", "claude-opus-5-5", "claude-opus-4-6", "claude-sonnet-5-5", "kimi", "claude-fable-5-2"]);
  assert.equal(snapshot.models[1].options, "");
  assert.equal(JSON.stringify([started.result, snapshot]).includes(DISCOVERY_EMAIL), false);
});

test("discovery: session set and start-new resume forward discovery warnings", async () => {
  freshDiscovery();
  const session = (await run(["session", "start", "disc"])).result.session;
  const warning = "alias d2: option effort=ultra not offered by minst/claude-opus-5-5; dropped";
  const changed = await run(["session", "set", "--session", session, "--preset", "disc"]);
  assert.equal(changed.exit, 0, changed.error);
  assert.ok(changed.result.warnings.includes(warning));
  const resumed = await run(["cmd", "--session", session, "!resume start-new"]);
  assert.equal(resumed.exit, 0, resumed.error);
  assert.ok(resumed.result.warnings.includes(warning));
});

test("discovery: a later cache change keeps the stored ids and never asks to resume", async () => {
  const env = freshDiscovery();
  const session = (await run(["session", "start", "disc"])).result.session;
  writeDiscoveryCache(env, ["claude-opus-6-0", "claude-sonnet-6-0", "claude-fable-6-0"]);
  const checked = await run(["check", "d1", "UNIT", "--session", session]);
  assert.equal(checked.exit, 0, checked.error);
  assert.equal(checked.result.model, "claude-opus-5-5");
  assert.equal(checked.result.allowed, true);
  const status = await run(["status", "--session", session]);
  assert.equal(status.exit, 0, status.error);
  assert.deepEqual(sessionAliasModels(session)?.d6, "claude-fable-5-2");
});

test("discovery: a route skips an alias whose model is not discovered", async () => {
  freshDiscovery();
  const session = (await run(["session", "start", "disc"])).result.session;
  const unavailable = await run(["check", "d5", "UNIT", "--session", session]);
  assert.equal(unavailable.result.level, "off");
  assert.equal(unavailable.result.source, "discovery");
  assert.equal(unavailable.result.allowed, false);
});

test("discovery: a MODEL WINDOWS row keyed fable binds to the resolved id", async () => {
  const env = freshDiscovery();
  writeDiscoveryCache(env, DISCOVERY_SLUGS, [{ id: "pw", usedPercent: 20 }, { id: "mw", usedPercent: 96, resetsAt: FUTURE_RESET }]);
  const session = (await run(["session", "start", "disc"])).result.session;
  const bound = await run(["check", "d6", "UNIT", "--session", session]);
  assert.equal(bound.result.model, "claude-fable-5-2");
  assert.equal(bound.result.level, "off");
  assert.equal(bound.result.source, "measured");
  const unbound = await run(["check", "d1", "UNIT", "--session", session]);
  assert.equal(unbound.result.level, "ok");
});

test("discovery: a preset without a discovery source keeps its literal Model cells", async () => {
  fresh();
  const started = await run(["session", "start"]);
  assert.equal(started.result.header.includes("\n"), false);
  assert.equal(started.result.aliases.find(({ alias }) => alias === "f1").model, "Fable");
  assert.equal(started.result.aliases.some((row) => row.resolution), false);
});

test("discovery: model-cell overrides and trips bind resolved ids and their specs", async () => {
  fresh();
  const literalSession = await startSession();
  await run(["set", "modelpool:fable", "off", "--until", "cleared"]);
  const literalOverride = await run(["check", "f1", "UNIT", "--session", literalSession]);
  assert.deepEqual([literalOverride.result.level, literalOverride.result.source], ["off", "override"]);
  await run(["trip", "modelpool:fable", "--kind", "quota", "--until", FUTURE_RESET]);
  const literalTrip = await run(["check", "f1", "UNIT", "--session", literalSession]);
  assert.deepEqual([literalTrip.result.level, literalTrip.result.source], ["off", "trip"]);

  freshDiscovery();
  const resolvedSession = await startSession("disc");
  await run(["set", "main:opus", "off", "--until", "cleared"]);
  const resolvedOverride = await run(["check", "d1", "UNIT", "--session", resolvedSession]);
  assert.deepEqual([resolvedOverride.result.level, resolvedOverride.result.source], ["off", "override"]);
  await run(["trip", "modelpool:fable", "--kind", "quota", "--until", FUTURE_RESET]);
  const resolvedTrip = await run(["check", "d6", "UNIT", "--session", resolvedSession]);
  assert.deepEqual([resolvedTrip.result.level, resolvedTrip.result.source], ["off", "trip"]);
});

test("discovery: matching model and spec keys read a global override once", async () => {
  fresh();
  const set = await run(["set", "main:opus", "off", "--until", "cleared"]);
  assert.equal(set.exit, 0, set.error);
  const result = resolveLevel(createContext({ now: NOW }), { pool: "main", model: "opus", spec: "opus" });
  assert.equal(result.binding.filter(({ source }) => source === "override").length, 1);
});

test("discovery: an in-flight lease keeps the spec needed by its declared pin cost", async () => {
  const env = freshDiscovery();
  const presetPath = join(env.root, "presets", "disc.md");
  const preset = DISCOVERY_PRESET.replace(
    "| d3 | other | minst | claude-opus-4-6 | | pinned for repeatability |",
    "| d3 | main | minst | claude-opus-4-6 | | |",
  );
  writeFileSync(presetPath, preset, "utf8");
  writeDiscoveryCache(env, ["claude-opus-5-5", "claude-fable-5-2"]);
  addCosts(env, [["main:claude-opus-4-6", "w2", "27"]]);
  const firstReset = iso(NOW_MS + 285 * MINUTE_MS);
  writeCache(env, "inst", [{ id: "w2", usedPercent: 0, resetsAt: firstReset, windowDurationMins: WINDOW_MINUTES }]);
  const session = await startSession("disc");

  const first = await run(["acquire", "ARCH", "--session", session, "--alias", "d3", "--pace", "force"]);
  assert.equal(first.result.projected_percent, 27);
  const second = await run(["acquire", "ARCH", "--session", session, "--alias", "d3", "--pace", "force"]);
  assert.equal(second.result.projected_percent, 54);
  const acquireRow = readHistory(env.historyDir, "leases").records.find((record) => record.event === "acquire");
  assert.equal(acquireRow.model_spec, "claude-opus-4-6");
});

test("session end records the harness surface on the runs history row", async () => {
  const env = fresh();
  const session = await startSession();
  updateSession(createContext({ now: NOW }), session, (current) => {
    current.harness = { id: "claude-code", surface: "t3", host_thread: "t3-thread-1" };
  });
  const ended = await run(["session", "end", "--session", session]);
  assert.equal(ended.exit, 0, ended.error);
  const runRow = readHistory(env.historyDir, "runs").records[0];
  assert.equal(runRow.surface, "t3");
});
