import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readUsage } from "./t3.mjs";

function withCacheDir(files, run) {
  const dir = mkdtempSync(join(tmpdir(), "t3-adapter-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, `${name}.json`), content, "utf8");
  const previous = process.env.ORCHESTRATE_T3_CACHE_DIR;
  process.env.ORCHESTRATE_T3_CACHE_DIR = dir;
  return run().finally(() => {
    if (previous === undefined) delete process.env.ORCHESTRATE_T3_CACHE_DIR;
    else process.env.ORCHESTRATE_T3_CACHE_DIR = previous;
  });
}

test("a missing or unreadable cache file reads as null", () => withCacheDir({ broken: "{nope" }, async () => {
  assert.equal(await readUsage("absent"), null);
  assert.equal(await readUsage("broken"), null);
}));

test("absent or unavailable usageLimits read as null", () => withCacheDir({
  bare: JSON.stringify({}),
  down: JSON.stringify({ usageLimits: { windows: [], unavailable: { reason: "unsupported" } } }),
}, async () => {
  assert.equal(await readUsage("bare"), null);
  assert.equal(await readUsage("down"), null);
}));

test("usageLimits fields map to the neutral shape", () => withCacheDir({
  inst: JSON.stringify({
    usageLimits: {
      checkedAt: "2026-11-14T11:55:00Z",
      windows: [
        { id: "five_hour", usedPercent: 42, resetsAt: "2026-11-15T00:00:00Z", windowDurationMins: 300 },
        { id: "seven_day", usedPercent: 10 },
      ],
    },
  }),
}, async () => {
  assert.deepEqual(JSON.parse(JSON.stringify(await readUsage("inst"))), {
    checked_at: "2026-11-14T11:55:00Z",
    windows: [
      { id: "five_hour", used_percent: 42, resets_at: "2026-11-15T00:00:00Z", window_minutes: 300 },
      { id: "seven_day", used_percent: 10 },
    ],
  });
}));
