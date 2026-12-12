import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const PROCESS_TIMEOUT_MS = 30_000;
const INSTALLER = fileURLToPath(new URL("./install.mjs", import.meta.url));
const HELP_ARGUMENTS = [
  ["--help"],
  ["-h"],
  ["sandbox", "--help"],
  ["sandbox", "-h"],
  ["sandbox", "--seed", "empty", "status", "--help"],
  ["install", "--help"],
  ["install", "-h", "--apply", "--skill", "x"],
  ["status", "--help"],
  ["configure", "x", "--help"],
];

test("help exits before target resolution and sandbox creation from every argument position", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "installer-help-e2e-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const configDir = path.join(root, "claude");
  const target = path.join(configDir, "skills");
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: configDir,
    ORCHESTRATE_STATE_DIR: path.join(root, "orchestrate-state"),
    TEMP: root,
    TMP: root,
    TMPDIR: root,
  };
  for (const args of HELP_ARGUMENTS) {
    const result = spawnSync(process.execPath, [INSTALLER, ...args], {
      cwd: path.resolve("."),
      env,
      encoding: "utf8",
      timeout: PROCESS_TIMEOUT_MS,
      killSignal: "SIGKILL",
      windowsHide: true,
    });
    assert.equal(result.error, undefined, result.error?.message);
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
    assert.ok(result.stdout.startsWith("Usage: skills"), args.join(" "));
    assert.match(result.stdout, /-h, --help/);
    assert.match(result.stdout, /^  --no-tui {16}Use the numbered prompts instead of the full-screen UI \(or set SKILLS_NO_TUI=1\)$/m);
    assert.equal(result.stderr, "", args.join(" "));
    assert.equal(fs.existsSync(target), false, args.join(" "));
    assert.deepEqual(fs.readdirSync(root).filter((name) => name.startsWith("skills-sandbox-")), []);
  }
});
