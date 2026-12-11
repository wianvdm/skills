import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { copyInstaller, makeSandbox, makeSourceRepo } from "../test-support.mjs";
import { joinContinuation, tokenize } from "./shell-command.mjs";
import {
  SANDBOX_PREFIX,
  assertInsideSandbox,
  cleanSandbox,
  createSandbox,
  envLines,
  listSandboxes,
  parseSandboxArguments,
  runSandbox,
  sandboxEnv,
  sandboxSetupLines,
} from "./sandbox.mjs";

const GUARD_URL = new URL("./sandbox-guard.mjs", import.meta.url).href;
const SANDBOX_MODULE_URL = new URL("./sandbox.mjs", import.meta.url).href;
const DEFAULT_OPTIONS = { from: null, seed: "real", upstream: null, json: false };

function fixture(t, prefix) {
  const box = makeSandbox(prefix);
  t.after(box.cleanup);
  const tmpRoot = path.join(box.root, "sandboxes");
  fs.mkdirSync(tmpRoot, { recursive: true });
  const env = { ...box.env, TMP: tmpRoot, TEMP: tmpRoot, TMPDIR: tmpRoot };
  return { box, tmpRoot, env };
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function copiedInstaller(box) {
  copyInstaller(box.repo);
  makeSourceRepo(box.repo, { alpha: { version: "v1.0.0", files: { "value.txt": "alpha" } } });
  return path.join(box.repo, "installer", "install.mjs");
}

function runNode(args, env) {
  return spawnSync(process.execPath, args, {
    env,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    timeout: 60000,
    killSignal: "SIGKILL",
    windowsHide: true,
  });
}

test("parseSandboxArguments separates sandbox options from installer arguments", () => {
  assert.deepEqual(parseSandboxArguments([]), {
    action: "create",
    ...DEFAULT_OPTIONS,
    clean: null,
    subcommand: [],
  });
  assert.deepEqual(parseSandboxArguments(["--seed", "empty", "--from", "source", "install", "--all", "--apply"]), {
    action: "create",
    from: "source",
    seed: "empty",
    upstream: null,
    clean: null,
    json: false,
    subcommand: ["install", "--all", "--apply"],
  });
  assert.deepEqual(parseSandboxArguments(["--list"]), {
    action: "list",
    ...DEFAULT_OPTIONS,
    clean: null,
    subcommand: [],
  });
  assert.equal(parseSandboxArguments(["--clean", "all"]).action, "clean");
  assert.deepEqual(parseSandboxArguments(["--json", "--list"]), {
    action: "list",
    ...DEFAULT_OPTIONS,
    json: true,
    clean: null,
    subcommand: [],
  });
  assert.deepEqual(parseSandboxArguments(["--seed", "empty", "--json", "status"]), {
    action: "create",
    ...DEFAULT_OPTIONS,
    seed: "empty",
    json: true,
    clean: null,
    subcommand: ["status"],
  });
  for (const argv of [["--seed", "invalid"], ["--from"], ["--list", "--clean", "all"], ["--clean", "all", "status"]]) {
    assert.throws(() => parseSandboxArguments(argv), (error) => error.exit === 2);
  }
});

test("createSandbox creates empty, real-seeded, and from-seeded layouts", (t) => {
  const { box, tmpRoot, env } = fixture(t, "sandbox-create-");
  const empty = createSandbox({ env, tmpRoot, options: { ...DEFAULT_OPTIONS, seed: "empty" } });
  assert.match(path.basename(empty.root), new RegExp(`^${SANDBOX_PREFIX}[0-9a-f]{8}$`));
  assert.deepEqual(fs.readdirSync(empty.skillsDir), []);
  for (const directory of [empty.configDir, empty.skillsDir, empty.tmpDir]) {
    assert.equal(fs.statSync(directory).isDirectory(), true);
  }
  const emptyMetadata = JSON.parse(fs.readFileSync(path.join(empty.root, "sandbox.json"), "utf8"));
  assert.equal(emptyMetadata.id, empty.id);
  assert.equal(emptyMetadata.seed, "empty");
  assert.equal(emptyMetadata.from, null);
  assert.equal(emptyMetadata.upstream, null);
  assert.equal(Number.isNaN(Date.parse(emptyMetadata.created)), false);

  writeFile(path.join(box.target, "alpha", "SKILL.md"), "real");
  writeFile(path.join(box.target, ".skills-install.json"), "{}\n");
  writeFile(path.join(box.target, ".skills-installer", "state.txt"), "state");
  const real = createSandbox({ env, tmpRoot, options: DEFAULT_OPTIONS });
  assert.equal(fs.readFileSync(path.join(real.skillsDir, "alpha", "SKILL.md"), "utf8"), "real");
  assert.equal(fs.readFileSync(path.join(real.skillsDir, ".skills-install.json"), "utf8"), "{}\n");
  assert.equal(fs.readFileSync(path.join(real.skillsDir, ".skills-installer", "state.txt"), "utf8"), "state");

  const from = path.join(box.root, "from-skills");
  writeFile(path.join(from, "beta", "SKILL.md"), "from");
  const copied = createSandbox({ env, tmpRoot, options: { ...DEFAULT_OPTIONS, from } });
  assert.equal(fs.readFileSync(path.join(copied.skillsDir, "beta", "SKILL.md"), "utf8"), "from");
  assert.equal(fs.existsSync(path.join(copied.skillsDir, "alpha")), false);
});

test("createSandbox seeds linked skills as links with their original targets", (t) => {
  const { box, tmpRoot, env } = fixture(t, "sandbox-linked-seed-");
  const external = path.join(box.root, "external-skill");
  writeFile(path.join(external, "SKILL.md"), "external");
  const linked = path.join(box.target, "linked");
  fs.symlinkSync(external, linked, process.platform === "win32" ? "junction" : "dir");
  const sandbox = createSandbox({ env, tmpRoot, options: DEFAULT_OPTIONS });
  const copied = path.join(sandbox.skillsDir, "linked");
  assert.equal(fs.lstatSync(copied).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(copied), fs.readlinkSync(linked));
  assert.equal(fs.readFileSync(path.join(copied, "SKILL.md"), "utf8"), "external");
});

test("sandboxEnv and envLines isolate config, state, and temporary paths", () => {
  const sandbox = {
    id: "abc123de",
    root: "/tmp/skills-sandbox-abc123de",
    configDir: "/tmp/o'brien/claude",
    tmpDir: "/tmp/o'brien/tmp",
    externalState: [{ env: "DEMO_STATE_DIR", path: "/tmp/o'brien/state" }],
  };
  const env = sandboxEnv(sandbox, { PATH: "bin", CLAUDE_CONFIG_DIR: "original" });
  assert.equal(env.PATH, "bin");
  assert.equal(env.CLAUDE_CONFIG_DIR, sandbox.configDir);
  assert.equal(env.DEMO_STATE_DIR, sandbox.externalState[0].path);
  assert.equal(env.SKILLS_SANDBOX_STATE_ENVS, "DEMO_STATE_DIR");
  assert.equal(env.SKILLS_SANDBOX_ROOT, sandbox.root);
  assert.equal(env.SKILLS_SANDBOX_ID, sandbox.id);
  for (const name of ["TMP", "TEMP", "TMPDIR"]) assert.equal(env[name], sandbox.tmpDir);
  assert.deepEqual(envLines(sandbox), {
    powershell: [
      "$env:CLAUDE_CONFIG_DIR = '/tmp/o''brien/claude'",
      "$env:DEMO_STATE_DIR = '/tmp/o''brien/state'",
      "claude",
    ],
    posix: [
      "export CLAUDE_CONFIG_DIR='/tmp/o'\"'\"'brien/claude'",
      "export DEMO_STATE_DIR='/tmp/o'\"'\"'brien/state'",
      "claude",
    ],
  });
});

test("sandbox setup environment commands wrap at the output width and round-trip", () => {
  const sandbox = {
    configDir: "C:/tmp/skills-sandbox-deadbeefx/claude",
    externalState: [{ env: "DEMO_STATE_DIR", path: "C:/tmp/skills-sandbox-deadbeefx/demo-state" }],
  };
  const width = 79;
  const lines = sandboxSetupLines({
    SKILLS_SANDBOX_ROOT: "C:/tmp/skills-sandbox-deadbeefx",
    CLAUDE_CONFIG_DIR: sandbox.configDir,
    DEMO_STATE_DIR: sandbox.externalState[0].path,
    SKILLS_SANDBOX_STATE_ENVS: "DEMO_STATE_DIR",
  }, { width });
  const powershellLabel = lines.indexOf("PowerShell:");
  const posixLabel = lines.indexOf("POSIX:");
  const powershell = lines.slice(powershellLabel + 1, posixLabel);
  const posix = lines.slice(posixLabel + 1);
  const expected = envLines(sandbox);
  assert.ok(powershellLabel > 0 && posixLabel > powershellLabel);
  assert.ok(powershell.length > 1 && posix.length > 1);
  for (const line of [...powershell, ...posix]) assert.ok(line.length <= width, line);
  assert.deepEqual(
    tokenize(joinContinuation(powershell, "powershell"), "powershell"),
    expected.powershell.slice(0, -1).flatMap((command) => tokenize(command, "powershell")),
  );
  assert.deepEqual(
    tokenize(joinContinuation(posix, "posix"), "posix"),
    expected.posix.slice(0, -1).flatMap((command) => tokenize(command, "posix")),
  );
});

test("sandbox setup warns without environment commands when the config directory is unset", () => {
  const lines = sandboxSetupLines({ SKILLS_SANDBOX_ROOT: "C:/tmp/skills-sandbox-deadbeef" });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Sandbox C:\/tmp\/skills-sandbox-deadbeef:/);
  assert.doesNotMatch(lines[0], /PowerShell|CLAUDE_CONFIG_DIR|DEMO_STATE_DIR/);
});

test("listSandboxes and cleanSandbox only touch marked direct sandbox children", (t) => {
  const { tmpRoot, env } = fixture(t, "sandbox-clean-");
  const first = createSandbox({ env, tmpRoot, options: DEFAULT_OPTIONS });
  const second = createSandbox({ env, tmpRoot, options: DEFAULT_OPTIONS });
  const unmarked = path.join(tmpRoot, `${SANDBOX_PREFIX}ffffffff`);
  const plain = path.join(tmpRoot, "plain");
  fs.mkdirSync(unmarked);
  fs.mkdirSync(plain);
  assert.deepEqual(listSandboxes({ tmpRoot }).map((sandbox) => sandbox.id).sort(), [first.id, second.id].sort());
  assert.deepEqual(cleanSandbox({ tmpRoot, which: first.id }), [first.id]);
  assert.equal(fs.existsSync(first.root), false);
  assert.equal(fs.existsSync(second.root), true);
  assert.throws(() => cleanSandbox({ tmpRoot, which: "ffffffff" }), (error) => error.exit === 2);
  assert.throws(() => cleanSandbox({ tmpRoot, which: "../plain" }), (error) => error.exit === 2);
  assert.deepEqual(cleanSandbox({ tmpRoot, which: "all" }), [second.id]);
  assert.equal(fs.existsSync(second.root), false);
  assert.equal(fs.existsSync(unmarked), true);
  assert.equal(fs.existsSync(plain), true);
});

test("assertInsideSandbox accepts contained paths and rejects escapes and symlink targets", (t) => {
  const { box, tmpRoot, env } = fixture(t, "sandbox-containment-");
  const sandbox = createSandbox({ env, tmpRoot, options: DEFAULT_OPTIONS });
  assert.equal(assertInsideSandbox(sandbox.root, sandbox.root), fs.realpathSync(sandbox.root));
  assert.equal(assertInsideSandbox(sandbox.root, path.join(sandbox.root, "new", "file.txt")), path.join(fs.realpathSync(sandbox.root), "new", "file.txt"));
  assert.doesNotThrow(() => assertInsideSandbox(sandbox.root, path.join(sandbox.root, "..keep")));
  assert.throws(() => assertInsideSandbox(sandbox.root, path.join(sandbox.root, "..", "escape")));
  assert.throws(() => assertInsideSandbox(sandbox.root, `${sandbox.root}-sibling`));
  const outside = path.join(box.root, "outside");
  fs.mkdirSync(outside);
  const linked = path.join(sandbox.root, "linked");
  fs.symlinkSync(outside, linked, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => assertInsideSandbox(sandbox.root, path.join(linked, "file.txt")));
  if (process.platform !== "win32") {
    t.skip("case-insensitive comparison is Windows-only");
    return;
  }
  assert.doesNotThrow(() => assertInsideSandbox(sandbox.root.toUpperCase(), sandbox.skillsDir.toLowerCase()));
});

test("createSandbox isolates every manifest externalState declaration", (t) => {
  const { tmpRoot, env } = fixture(t, "sandbox-external-state-");
  const source = {
    skills: [
      {
        name: "alpha",
        setup: {
          externalState: [
            { id: "state", env: "ALPHA_STATE_DIR" },
            { id: "cache", env: "ALPHA_CACHE_DIR" },
          ],
        },
      },
      { name: "beta", setup: { externalState: [{ id: "state", env: "BETA_STATE_DIR" }] } },
    ],
  };
  const sandbox = createSandbox({ env, tmpRoot, options: DEFAULT_OPTIONS, source });
  const childEnv = sandboxEnv(sandbox, env);
  for (const entry of sandbox.externalState) {
    assert.ok(entry.path.startsWith(path.join(sandbox.root, "state") + path.sep));
    assert.equal(fs.statSync(entry.path).isDirectory(), true);
    assert.equal(childEnv[entry.env], entry.path);
  }
  assert.deepEqual(sandbox.externalState.map((entry) => path.basename(entry.path)), ["alpha-state", "alpha-cache", "beta-state"]);
});

test("sandbox guard blocks sync, promise, callback, open, and rename escapes but allows contained writes", (t) => {
  const { box, tmpRoot, env } = fixture(t, "sandbox-guard-");
  const sandbox = createSandbox({ env, tmpRoot, options: DEFAULT_OPTIONS });
  const outside = path.join(box.root, "outside.txt");
  const inside = path.join(sandbox.root, "inside.txt");
  writeFile(outside, "original");
  const childEnv = { ...sandboxEnv(sandbox, env), TEST_OUTSIDE: outside, TEST_INSIDE: inside };
  const script = `
import assert from "node:assert/strict";
import fs, { writeFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
const outside = process.env.TEST_OUTSIDE;
const inside = process.env.TEST_INSIDE;
const blocked = (error) => error.code === "SANDBOX_WRITE_BLOCKED";
assert.throws(() => writeFileSync(outside, "sync"), blocked);
await assert.rejects(writeFile(outside, "promise"), blocked);
assert.throws(() => fs.writeFile(outside, "callback", () => {}), blocked);
assert.throws(() => fs.openSync(outside, "w"), blocked);
assert.throws(() => fs.createWriteStream(outside), blocked);
await assert.rejects(rename(inside, outside), blocked);
const descriptor = fs.openSync(outside, "r");
fs.closeSync(descriptor);
await writeFile(inside, "allowed");
assert.equal(fs.readFileSync(inside, "utf8"), "allowed");
console.log("guard-ok");
`;
  const result = runNode(["--import", GUARD_URL, "--input-type=module", "--eval", script], childEnv);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /guard-ok/);
  assert.match(result.stderr, new RegExp(`sandbox guard: blocked write outside .*${path.basename(outside)}`));
  assert.equal(fs.readFileSync(outside, "utf8"), "original");
  assert.equal(fs.readFileSync(inside, "utf8"), "allowed");
});

test("runSandbox JSON create, list and clean each emit one document and isolate the target", (t) => {
  const { box, tmpRoot, env } = fixture(t, "sandbox-run-");
  const installerPath = copiedInstaller(box);
  const driver = `
const { runSandbox } = await import(process.env.TEST_SANDBOX_MODULE);
process.exitCode = await runSandbox({
  argv: ["--seed", "empty", "--json", "status"],
  env: process.env,
  io: process,
  installerPath: process.env.TEST_INSTALLER,
});
`;
  const driverEnv = { ...env, TEST_SANDBOX_MODULE: SANDBOX_MODULE_URL, TEST_INSTALLER: installerPath };
  const result = runNode(["--input-type=module", "--eval", driver], driverEnv);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /id: [0-9a-f]{8}/);
  assert.match(result.stderr, /PowerShell:/);
  assert.match(result.stderr, /POSIX:/);
  const status = JSON.parse(result.stdout);
  assert.equal(status.target, status.sandbox.env.CLAUDE_CONFIG_DIR + path.sep + "skills");
  assert.equal(status.sandbox.root, path.join(tmpRoot, `${SANDBOX_PREFIX}${status.sandbox.id}`));
  assert.match(result.stdout, /^\{\n  "command": "status"/);

  const listed = runNode([installerPath, "sandbox", "--json", "--list"], env);
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).sandboxes.map((sandbox) => sandbox.id), [status.sandbox.id]);
  const cleaned = runNode([installerPath, "sandbox", "--json", "--clean", "all"], env);
  assert.equal(cleaned.status, 0, cleaned.stderr);
  assert.deepEqual(JSON.parse(cleaned.stdout), { cleaned: [status.sandbox.id] });
  assert.equal(fs.existsSync(status.sandbox.root), false);
});

test("runSandbox preserves a child input error when its stdout is empty", (t) => {
  const { box, env } = fixture(t, "sandbox-empty-stdout-");
  const installerPath = copiedInstaller(box);
  const result = runNode([installerPath, "sandbox", "--seed", "empty", "--json", "configure"], env);
  assert.equal(result.status, 2, result.stderr);
  const document = JSON.parse(result.stdout);
  assert.equal(document.exit, 2);
  assert.equal(document.sandbox.env.CLAUDE_CONFIG_DIR, path.join(document.sandbox.root, "claude"));
});

test("guarded status and install --apply write only inside the sandbox", (t) => {
  const { box, tmpRoot, env } = fixture(t, "sandbox-install-");
  const installerPath = copiedInstaller(box);
  const sandbox = createSandbox({ env, tmpRoot, options: { ...DEFAULT_OPTIONS, seed: "empty" } });
  const childEnv = sandboxEnv(sandbox, env);
  const outside = path.join(box.root, "outside-sentinel.txt");
  writeFile(outside, "unchanged");
  const status = runNode(["--import", GUARD_URL, installerPath, "status", "--json"], childEnv);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).target, sandbox.skillsDir);
  const install = runNode(["--import", GUARD_URL, installerPath, "install", "--all", "--apply"], childEnv);
  assert.equal(install.status, 0, install.stderr);
  assert.equal(fs.readFileSync(path.join(sandbox.skillsDir, "alpha", "value.txt"), "utf8"), "alpha");
  assert.equal(fs.readFileSync(outside, "utf8"), "unchanged");
  assert.equal(fs.existsSync(path.join(box.configDir, ".skills-install.json")), false);
});

