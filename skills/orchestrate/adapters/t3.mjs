// Usage adapter for T3 provider caches. Source = instance id, read from <cache dir>/<source>.json.
// Cache dir: env ORCHESTRATE_T3_CACHE_DIR, else <home>/.t3/caches.
// Reads usageLimits: checkedAt -> checked_at, windows[].id -> id, usedPercent -> used_percent, resetsAt -> resets_at, windowDurationMins -> window_minutes.
// Returns null when the file is missing or unreadable, usageLimits is absent, or usageLimits.unavailable is set.

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

function cacheDir() {
  return process.env.ORCHESTRATE_T3_CACHE_DIR ?? join(homedir(), ".t3", "caches");
}

export async function readUsage(source) {
  let limits;
  try {
    limits = JSON.parse(await readFile(join(cacheDir(), `${source}.json`), "utf8"))?.usageLimits;
  } catch {
    return null;
  }
  if (!limits || limits.unavailable || !Array.isArray(limits.windows)) return null;
  return {
    checked_at: limits.checkedAt,
    windows: limits.windows.map((window) => ({
      id: window.id,
      used_percent: window.usedPercent,
      resets_at: window.resetsAt,
      window_minutes: window.windowDurationMins,
    })),
  };
}
