import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  claudeJsonPath, isReservedTargetName, RECONNECT_NOTICE, RESTART_NOTICE, resolveTarget,
} from "./claude-code.mjs";

test("resolveTarget uses the explicit skills directory", () => {
  const target = path.resolve("sandbox", "custom-skills");
  const result = resolveTarget({ targetFlag: target, env: {}, home: path.resolve("sandbox", "home") });
  assert.deepEqual(result, { configDir: path.dirname(target), skillsDir: target, explicit: true });
});

test("resolveTarget honours CLAUDE_CONFIG_DIR", () => {
  const configDir = path.resolve("sandbox", "profile");
  assert.deepEqual(resolveTarget({ targetFlag: null, env: { CLAUDE_CONFIG_DIR: configDir }, home: "ignored" }), {
    configDir, skillsDir: path.join(configDir, "skills"), explicit: false,
  });
});

test("resolveTarget uses the supplied home without a config override", () => {
  const home = path.resolve("sandbox", "home");
  const result = resolveTarget({ targetFlag: null, env: {}, home });
  assert.deepEqual(result, { configDir: path.join(home, ".claude"), skillsDir: path.join(home, ".claude", "skills"), explicit: false });
});

test("claudeJsonPath follows the selected profile and otherwise the sandbox home", () => {
  const configDir = path.resolve("sandbox", "profile");
  const home = path.resolve("sandbox", "home");
  assert.equal(claudeJsonPath(configDir, { CLAUDE_CONFIG_DIR: configDir, HOME: home }), path.join(configDir, ".claude.json"));
  assert.equal(claudeJsonPath(path.join(home, ".claude"), { HOME: home }), path.join(home, ".claude.json"));
});

test("reserved target entries and restart notices are stable", () => {
  assert.equal(isReservedTargetName(".skills-installer"), true);
  assert.equal(isReservedTargetName("SYNCED"), true);
  assert.equal(isReservedTargetName("orchestrate"), false);
  assert.match(RESTART_NOTICE, /Restart Claude Code/);
  assert.match(RECONNECT_NOTICE, /Reconnect/);
});
