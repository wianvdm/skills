import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import {
  copyInstaller, makeCliFixture, makeSandbox, makeSourceRepo, read, readInstalledRecord, write,
} from "./test-support.mjs";

const PROCESS_TIMEOUT_MS = 30_000;
const INITIAL_INSTALLER_VERSION = "1.1.0";
const CACHE_ENTRY = /(^|[\\/])cache([\\/]|$)/;

function processOptions(box) {
  return {
    cwd: box.repo,
    env: { ...box.env, GIT_TERMINAL_PROMPT: "0" },
    encoding: "utf8",
    killSignal: "SIGKILL",
    timeout: PROCESS_TIMEOUT_MS,
    windowsHide: true,
  };
}

function run(box, args) {
  const result = spawnSync(process.execPath, [path.join(box.repo, "installer", "install.mjs"), ...args], processOptions(box));
  assert.equal(result.error, undefined, result.error?.message);
  return {
    ...result,
    json() {
      return JSON.parse(result.stdout);
    },
  };
}

function git(box, args, cwd = box.repo) {
  const result = spawnSync("git", args, { ...processOptions(box), cwd });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commit(box, message) {
  git(box, ["add", "."]);
  git(box, ["commit", "-m", message]);
  return git(box, ["rev-parse", "HEAD"]);
}

function push(box) {
  git(box, ["push", box.url, "main"]);
}

function initialSkills() {
  return {
    alpha: {
      version: "v1.0.0",
      files: { "a.txt": "alpha old", "details/alpha.txt": "alpha detail old", "assets/preset.example.md": "preset example\n" },
    },
    beta: { version: "v2.0.0", files: { "b.txt": "beta same", "details/beta.txt": "beta detail same" } },
  };
}

function fixture(t) {
  const box = makeSandbox("installer-commands-e2e-");
  t.after(box.cleanup);
  copyInstaller(box.repo);
  makeSourceRepo(box.repo, initialSkills());
  box.bare = path.join(box.root, "remote.git");
  box.url = pathToFileURL(box.bare).href;
  git(box, ["init", "-b", "main"]);
  git(box, ["config", "user.name", "Installer Test"]);
  git(box, ["config", "user.email", "installer@example.test"]);
  git(box, ["init", "--bare", box.bare]);
  git(box, ["config", "uploadpack.allowFilter", "true"], box.bare);
  git(box, ["config", "uploadpack.allowAnySHA1InWant", "true"], box.bare);
  commit(box, "initial");
  push(box);
  const installed = run(box, ["install", "--all", "--apply", "--json"]);
  assert.equal(installed.status, 0, installed.stderr);
  return box;
}

function changeAlpha(box) {
  makeSourceRepo(box.repo, {
    alpha: {
      version: "v1.1.0",
      files: { "a.txt": "alpha new", "details/alpha.txt": "alpha detail new", "assets/preset.example.md": "preset example\n" },
    },
  });
  write(box.repo, "package.json", `${JSON.stringify({ version: "1.2.0" })}\n`);
  const commitId = commit(box, "alpha changed");
  push(box);
  write(box.repo, "package.json", `${JSON.stringify({ version: INITIAL_INSTALLER_VERSION })}\n`);
  commit(box, "retain local installer version");
  return commitId;
}

test("check exits 0 when unchanged and 1 with the specified JSON when one skill changes", (t) => {
  const box = fixture(t);
  const recordBefore = read(box.target, ".skills-install.json");
  const unchanged = run(box, ["check", "--remote", box.url, "--json"]);
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.deepEqual(Object.keys(unchanged.json()), ["installer", "source", "skills"]);
  assert.deepEqual(unchanged.json().installer, { local: INITIAL_INSTALLER_VERSION, remote: INITIAL_INSTALLER_VERSION, changed: false });
  assert.deepEqual(unchanged.json().skills.map((skill) => skill.changed), [false, false]);
  assert.equal(unchanged.json().source.url, box.url);
  assert.equal(read(box.target, ".skills-install.json"), recordBefore);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha old");

  const commitId = changeAlpha(box);
  const changed = run(box, ["check", "--remote", box.url, "--json"]);
  assert.equal(changed.status, 1, changed.stderr);
  assert.equal(changed.json().source.commit, commitId);
  assert.deepEqual(changed.json().installer, { local: INITIAL_INSTALLER_VERSION, remote: "1.2.0", changed: true });
  assert.deepEqual(changed.json().skills, [
    { name: "alpha", installed: "v1.0.0", available: "v1.1.0", changed: true },
    { name: "beta", installed: "v2.0.0", available: "v2.0.0", changed: false },
  ]);
  assert.doesNotMatch(changed.stdout, /Checking .* for new versions/);
  assert.doesNotMatch(changed.stderr, /Checking .* for new versions/);

  const human = run(box, ["check", "--remote", box.url]);
  assert.equal(human.status, 1, human.stderr);
  assert.match(human.stderr, /Checking .* for new versions\.\.\./);
  assert.doesNotMatch(human.stdout, /Checking .* for new versions/);
  assert.match(human.stdout, /Installer 1\.1\.0 -> 1\.2\.0 available: npx --yes github:wianvdm\/skills@latest or git pull/);
  assert.match(human.stdout, /beta: up to date \(v2\.0\.0\)/);

  const local = run(box, ["check", "--source", box.repo]);
  assert.equal(local.status, 1, local.stderr);
  assert.ok(local.stderr.includes(`Checking ${path.resolve(box.repo)} for new versions...`), local.stderr);
  assert.doesNotMatch(local.stderr, /Checking https:\/\/github\.com/);
});

test("check exits 0 and prints the notice when only the installer changed", (t) => {
  const box = fixture(t);
  write(box.repo, "package.json", `${JSON.stringify({ version: "1.2.0" })}\n`);
  commit(box, "installer changed remotely");
  push(box);
  write(box.repo, "package.json", `${JSON.stringify({ version: INITIAL_INSTALLER_VERSION })}\n`);
  commit(box, "retain local installer version");

  const json = run(box, ["check", "--remote", box.url, "--json"]);
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(json.json().installer, { local: INITIAL_INSTALLER_VERSION, remote: "1.2.0", changed: true });
  assert.ok(json.json().skills.every((skill) => !skill.changed));
  const human = run(box, ["check", "--remote", box.url]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /Installer 1\.1\.0 -> 1\.2\.0 available:/);
});

test("check reports an unreachable remote with exit 3 and the local-source hint", (t) => {
  const box = fixture(t);
  const missing = pathToFileURL(path.join(box.root, "missing.git")).href;
  const result = run(box, ["check", "--remote", missing]);
  assert.equal(result.status, 3);
  assert.match(result.stderr, new RegExp(`Cannot reach ${missing.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(result.stderr, /Use --source <path> for a local checkout/);
});

test("update plans and applies only changed skills without fetching unchanged blobs", (t) => {
  const box = fixture(t);
  const unchangedBlob = git(box, ["rev-parse", "HEAD:skills/beta/details/beta.txt"]);
  changeAlpha(box);

  const dry = run(box, ["update", "--remote", box.url, "--json"]);
  assert.equal(dry.status, 1, dry.stderr);
  assert.equal(dry.json().plan.command, "update");
  assert.deepEqual(dry.json().plan.skills.map((skill) => skill.name), ["alpha"]);
  assert.equal(dry.json().result, null);
  assert.deepEqual(dry.json().skills.map((skill) => [skill.name, skill.changed]), [["alpha", true], ["beta", false]]);
  assert.equal(dry.json().installer.changed, true);

  const human = run(box, ["update", "--remote", box.url]);
  assert.equal(human.status, 1, human.stderr);
  assert.match(human.stdout, /beta: up to date \(v2\.0\.0\)/);
  assert.match(human.stdout, /Installer 1\.1\.0 -> 1\.2\.0 available:/);

  const cache = path.join(box.target, ".skills-installer", "cache", "remote.git");
  const offline = spawnSync("git", ["-C", cache, "cat-file", "-e", unchangedBlob], {
    ...processOptions(box),
    env: { ...box.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
  });
  assert.notEqual(offline.status, 0, "unchanged skill blob was fetched");

  const applied = run(box, ["update", "--remote", box.url, "-y", "--json"]);
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(applied.json().result.results.map((result) => [result.name, result.status]), [["alpha", "applied"]]);
  assert.deepEqual(applied.json().result.notices, [
    "alpha: copy assets/preset.example.md to presets/<name>.md",
    "Restart Claude Code to load skill changes.",
    "Reconnect Claude Code MCP clients after changing external setup.",
  ]);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha new");
  assert.equal(read(box.target, "beta/b.txt"), "beta same");
  assert.equal(readInstalledRecord(box).skills.alpha.version, "v1.1.0");

  makeSourceRepo(box.repo, { beta: { version: "v2.1.0", files: { "b.txt": "beta local", "details/beta.txt": "beta detail local" } } });
  commit(box, "local beta change");
  const local = run(box, ["update", "--source", box.repo, "--skill", "beta", "--apply", "--json"]);
  assert.equal(local.status, 0, local.stderr);
  assert.equal(local.json().source.path, path.resolve(box.repo));
  assert.equal(local.json().plan.skills[0].name, "beta");
  assert.equal(read(box.target, "beta/b.txt"), "beta local");

  const current = run(box, ["update", "--source", box.repo, "--json"]);
  assert.equal(current.status, 0, current.stderr);
  assert.deepEqual(current.json().plan.skills, []);
  assert.equal(current.json().result, null);
});

test("update skips a managed skill missing remotely and plans the remaining changes", (t) => {
  const box = fixture(t);
  changeAlpha(box);
  git(box, ["rm", "-r", "skills/beta", "installer/skills/beta.json"]);
  commit(box, "remove beta remotely");
  push(box);

  const dry = run(box, ["update", "--remote", box.url, "--json"]);
  assert.equal(dry.status, 1, dry.stderr);
  assert.deepEqual(dry.json().plan.skills.map((skill) => skill.name), ["alpha"]);
  const beta = dry.json().skills.find((skill) => skill.name === "beta");
  assert.equal(beta.changed, false);
  assert.equal(beta.status, "unavailable");
  assert.equal(beta.error, null);
  assert.match(beta.reason, /No version is available/);
  const human = run(box, ["update", "--remote", box.url]);
  assert.equal(human.status, 1, human.stderr);
  assert.match(human.stdout, /beta: unavailable · No version is available/);

  const applied = run(box, ["update", "--remote", box.url, "--apply", "--json"]);
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(applied.json().result.results.map((result) => result.name), ["alpha"]);
  assert.equal(read(box.target, "beta/b.txt"), "beta same");
});

test("update reports malformed remote metadata as unavailable and plans other skills", (t) => {
  const box = fixture(t);
  makeSourceRepo(box.repo, { beta: { version: "v2.1.0", files: { "b.txt": "beta new", "details/beta.txt": "beta detail new" } } });
  write(box.repo, "installer/skills/alpha.json", "{ malformed\n");
  commit(box, "malformed alpha and changed beta");
  push(box);

  const dry = run(box, ["update", "--remote", box.url, "--json"]);
  assert.equal(dry.status, 1, dry.stderr);
  assert.deepEqual(dry.json().plan.skills.map((skill) => skill.name), ["beta"]);
  const alpha = dry.json().skills.find((skill) => skill.name === "alpha");
  assert.equal(alpha.changed, false);
  assert.equal(alpha.status, "unavailable");
  assert.match(alpha.error, /JSON|position|property/i);
  assert.match(alpha.reason, /skipped\.$/);
  assert.ok(alpha.reason.includes(alpha.error));
  const human = run(box, ["update", "--remote", box.url]);
  assert.equal(human.status, 1, human.stderr);
  assert.match(human.stdout, /alpha: unavailable · /);

  const applied = run(box, ["update", "--remote", box.url, "--apply", "--json"]);
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(applied.json().result.results.map((result) => result.name), ["beta"]);
  assert.equal(read(box.target, "alpha/a.txt"), "alpha old");
  assert.equal(read(box.target, "beta/b.txt"), "beta new");
});

test("configure scaffolds once, rejects existing presets and missing examples, and install points managed skills to update", (t) => {
  const box = fixture(t);
  const configured = run(box, ["configure", "alpha", "--json"]);
  assert.equal(configured.status, 0, configured.stderr);
  assert.deepEqual(Object.keys(configured.json()), ["skill", "example", "preset", "created", "exists"]);
  assert.equal(configured.json().created, true);
  assert.equal(configured.json().exists, false);
  assert.equal(read(box.target, "alpha/presets/default.md"), "preset example\n");

  const existing = run(box, ["configure", "alpha", "--json"]);
  assert.equal(existing.status, 2);
  assert.equal(existing.json().created, false);
  assert.equal(existing.json().exists, true);
  assert.match(existing.stderr, /already exists/);
  assert.equal(read(box.target, "alpha/presets/default.md"), "preset example\n");

  const missing = run(box, ["configure", "beta", "--json"]);
  assert.equal(missing.status, 2);
  assert.equal(missing.json().created, false);
  assert.match(missing.stderr, /No preset example/);

  const selected = run(box, ["install", "--skill", "alpha", "--skill", "beta", "--json"]);
  assert.equal(selected.status, 0, selected.stderr);
  assert.deepEqual(selected.json().plan.skills.map((skill) => skill.name), ["alpha", "beta"]);
  for (const skill of selected.json().plan.skills) assert.ok(skill.notices.includes(`${skill.name} is installed; use update`));

  const alternate = path.join(box.root, "alternate-source");
  makeSourceRepo(alternate, { alpha: { version: "v1.2.0", files: { "a.txt": "alternate" } } });
  const sourced = run(box, ["install", "--skill", "alpha", "--source", alternate, "--json"]);
  assert.equal(sourced.status, 1, sourced.stderr);
  assert.equal(sourced.json().plan.skills[0].version.to, "v1.2.0");
  assert.equal(read(box.target, "alpha/a.txt"), "alpha old");
});

test("help lists every command and shared shortcut", (t) => {
  const box = makeSandbox("installer-help-e2e-");
  t.after(box.cleanup);
  copyInstaller(box.repo);
  const result = run(box, ["--help"]);
  assert.equal(result.status, 0, result.stderr);
  for (const command of ["status", "check", "update", "install", "remove", "restore", "configure", "sandbox"]) {
    assert.match(result.stdout, new RegExp(`^  ${command}`, "m"));
  }
  for (const option of ["-y, --apply", "--skill a,b", "--source <path>", "--remote <url>", "--preset <name>"]) {
    assert.ok(result.stdout.includes(option), option);
  }
});


test("human status uses glossary words while --json keeps the internal state values", (t) => {
  const box = fixture(t);
  write(box.target, "beta/b.txt", "beta edited");
  const human = run(box, ["status"]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /alpha\s+installed\s+v1\.0\.0/);
  assert.match(human.stdout, /beta\s+installed, you edited it\s+v2\.0\.0/);
  assert.match(human.stdout, /Saved copies use 0 bytes/);
  assert.doesNotMatch(human.stdout, /\b(clean|snapshot|Snapshot)\b/);
  const json = run(box, ["status", "--json"]).json();
  assert.deepEqual(json.skills.map((skill) => [skill.name, skill.state]), [["alpha", "clean"], ["beta", "edited"]]);
  assert.ok("snapshotBytes" in json && "snapshots" in json);
  assert.ok(json.skills.every((skill) => "held" in skill && "pendingSetup" in skill));
});

test("an up-to-date update plan says everything is up to date and --json keeps its plan values", (t) => {
  const box = fixture(t);
  const human = run(box, ["update", "--source", box.repo]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /Everything is up to date\./);
  const updatePlan = run(box, ["update", "--source", box.repo, "--json"]).json().plan;
  assert.deepEqual([updatePlan.skills, updatePlan.exit], [[], 0]);
  const installPlan = run(box, ["install", "--all", "--json"]).json().plan;
  assert.deepEqual(installPlan.skills.map((skill) => [skill.action, skill.state, skill.reason]), [
    ["none", "clean", "up to date"], ["none", "clean", "up to date"],
  ]);
});

function lowerAlpha(box) {
  makeSourceRepo(box.repo, { alpha: { version: "v0.9.0", files: { "a.txt": "alpha lower" } } });
}

test("update and check skip a lower-version skill whose source manifest is missing and exit 0", (t) => {
  const box = fixture(t);
  lowerAlpha(box);
  fs.rmSync(path.join(box.repo, "installer", "skills", "alpha.json"));
  commit(box, "lower alpha without manifest");

  for (const command of ["check", "update"]) {
    const result = run(box, [command, "--source", box.repo, "--json"]);
    assert.equal(result.status, 0, result.stderr);
    const alpha = result.json().skills.find((skill) => skill.name === "alpha");
    assert.equal(alpha.changed, false);
    assert.equal(alpha.status, "unavailable");
    assert.match(alpha.reason, /alpha\.json: missing manifest.*skipped\.$/);
  }
  const human = run(box, ["update", "--source", box.repo]);
  assert.equal(human.status, 0, human.stderr);
  assert.match(human.stdout, /alpha: unavailable · .*missing manifest/);
});

test("update skips a remote lower-version skill without a manifest and still plans the other changes", (t) => {
  const box = fixture(t);
  lowerAlpha(box);
  makeSourceRepo(box.repo, { beta: { version: "v2.1.0", files: { "b.txt": "beta new", "details/beta.txt": "beta detail new" } } });
  fs.rmSync(path.join(box.repo, "installer", "skills", "alpha.json"));
  commit(box, "lower alpha without manifest and change beta");
  push(box);

  for (const command of ["check", "update"]) {
    const result = run(box, [command, "--remote", box.url, "--json"]);
    assert.equal(result.status, 1, result.stderr);
    const alpha = result.json().skills.find((skill) => skill.name === "alpha");
    assert.equal(alpha.status, "unavailable");
    assert.match(alpha.reason, /missing manifest/);
    if (command === "update") assert.deepEqual(result.json().plan.skills.map((skill) => skill.name), ["beta"]);
  }
});

test("update skips a remote skill whose manifest fails schema validation and still plans the other changes", (t) => {
  const box = fixture(t);
  makeSourceRepo(box.repo, {
    alpha: { version: "v1.5.0", files: { "a.txt": "alpha newer" }, manifest: { schema: 2, bogusKey: 1 } },
    beta: { version: "v2.1.0", files: { "b.txt": "beta new", "details/beta.txt": "beta detail new" } },
  });
  commit(box, "alpha with invalid manifest and change beta");
  push(box);

  for (const command of ["check", "update"]) {
    const result = run(box, [command, "--remote", box.url, "--json"]);
    assert.equal(result.status, 1, result.stderr);
    const alpha = result.json().skills.find((skill) => skill.name === "alpha");
    assert.equal(alpha.status, "unavailable");
    assert.equal(alpha.changed, false);
    assert.match(alpha.reason, /bogusKey/);
    if (command === "update") assert.deepEqual(result.json().plan.skills.map((skill) => skill.name), ["beta"]);
  }
});

test("install of an explicitly selected invalid skill exits 2 and names --skill", (t) => {
  const box = makeSandbox("installer-commands-invalid-");
  t.after(box.cleanup);
  copyInstaller(box.repo);
  makeSourceRepo(box.repo, initialSkills());
  git(box, ["init", "-b", "main"]);
  git(box, ["config", "user.name", "Installer Test"]);
  git(box, ["config", "user.email", "installer@example.test"]);
  commit(box, "initial");
  git(box, ["rm", "installer/skills/alpha.json"]);
  commit(box, "drop alpha manifest");

  const result = run(box, ["install", "--skill", "alpha", "--json"]);
  assert.equal(result.status, 2);
  const skill = result.json().plan.skills.find((entry) => entry.name === "alpha");
  assert.equal(skill.needs.flag, "--skill");
});

test("--on-conflict exits 2 on commands that do not resolve conflicts", (t) => {
  const box = makeSandbox("installer-commands-on-conflict-");
  t.after(box.cleanup);
  copyInstaller(box.repo);
  makeSourceRepo(box.repo, initialSkills());
  git(box, ["init", "-b", "main"]);
  git(box, ["config", "user.name", "Installer Test"]);
  git(box, ["config", "user.email", "installer@example.test"]);
  commit(box, "initial");

  for (const command of ["status", "check", "remove", "configure"]) {
    const result = run(box, [command, "--on-conflict", "override"]);
    assert.equal(result.status, 2, command);
    assert.match(result.stderr, /--on-conflict requires install, update, or restore/);
  }
});

function listTree(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { recursive: true }).sort();
}

async function stalledRemote(t) {
  const connected = Promise.withResolvers();
  const sockets = new Set();
  const server = http.createServer(() => connected.resolve());
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}/remote.git`, connected: connected.promise };
}

function outsideCache(entries) {
  return entries.filter((entry) => !CACHE_ENTRY.test(entry));
}

test("an abort while check or update waits on the remote exits 130 and leaves no source, staging or journal state", async (t) => {
  const { box, run } = await makeCliFixture(t);
  assert.equal((await run(["install", "--all", "--apply", "--json"])).exit, 0);
  const remote = await stalledRemote(t);
  const stateBefore = outsideCache(listTree(box.stateDir));
  const targetBefore = outsideCache(listTree(box.target));
  const cacheRoot = path.join(box.target, ".skills-installer", "cache");
  for (const args of [["check"], ["update", "--apply"]]) {
    const controller = new AbortController();
    const pending = run([...args, "--remote", remote.url, "--json"], { signal: controller.signal });
    await remote.connected;
    controller.abort();
    const result = await pending;
    assert.equal(result.exit, 130, result.stderr);
    assert.deepEqual(outsideCache(listTree(box.stateDir)), stateBefore);
    assert.deepEqual(outsideCache(listTree(box.target)), targetBefore);
    assert.deepEqual(listTree(cacheRoot).filter((entry) => !entry.startsWith("remote.git")), []);
  }
});

test("the numbered fallback prints the static phase line once and --json prints none", async (t) => {
  const { box, run } = await makeCliFixture(t);
  assert.equal((await run(["install", "--all", "--apply", "--json"])).exit, 0);
  const numbered = await run(["check", "--source", box.repo], { answers: [] });
  const phaseLine = `Checking ${path.resolve(box.repo)} for new versions...`;
  const printed = numbered.stdout + numbered.stderr;
  assert.equal(printed.split(phaseLine).length - 1, 1, printed);
  assert.doesNotMatch(printed, /[|/\\-] Checking/);
  const json = await run(["check", "--source", box.repo, "--json"], { answers: [] });
  assert.doesNotMatch(json.stdout + json.stderr, /for new versions/);
});
