// Test-only state directories: keep draft runs away from the live state.

import { mkdtempSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

function isWithin(parent, path) {
  const remainder = relative(parent, path);
  return remainder === "" || (remainder !== ".." && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder));
}

export function assertSafeTestPath(path, label) {
  const resolvedPath = resolve(path);
  const forbidden = [resolve(homedir(), ".orchestrate-state"), resolve(homedir(), ".claude", "skills")];
  for (const parent of forbidden) {
    if (isWithin(parent, resolvedPath)) throw new Error(`${label} must not be under ${parent}`);
  }
  return resolvedPath;
}

function assertSafeStateDir(stateDir) {
  const resolvedState = assertSafeTestPath(stateDir, "temporary state dir");
  const resolvedTemp = resolve(tmpdir());
  if (!isWithin(resolvedTemp, resolvedState)) throw new Error(`temporary state dir must be under ${resolvedTemp}`);
}

export function tempStateDir(prefix) {
  const base = resolve(tmpdir());
  if (!isWithin(base, resolve(base, prefix))) throw new Error(`temporary state dir must be under ${base}`);
  const root = mkdtempSync(join(base, prefix));
  const stateDir = join(root, "state");
  const historyDir = join(root, "history");
  assertSafeStateDir(stateDir);
  assertSafeStateDir(historyDir);
  for (const name of ["ORCHESTRATE_PRESETS_DIR", "ORCHESTRATE_REGISTRY"]) {
    if (process.env[name]) assertSafeTestPath(process.env[name], name);
  }
  process.env.ORCHESTRATE_STATE_DIR = stateDir;
  process.env.ORCHESTRATE_HISTORY_DIR = historyDir;
  return { root, stateDir, historyDir };
}
