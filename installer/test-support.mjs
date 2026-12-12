import fs, { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { pathToFileURL } from "node:url";

const TEST_TERMINAL = "xterm-256color";

function isWithin(parent, candidate) {
  const remainder = path.relative(parent, candidate);
  return remainder === "" || (!remainder.startsWith("..") && !path.isAbsolute(remainder));
}

export function assertSafePath(filePath) {
  const resolved = path.resolve(filePath);
  const realHome = path.resolve(os.userInfo().homedir);
  const forbiddenDirectories = [path.join(realHome, ".claude"), path.join(realHome, ".orchestrate-state")];
  for (const forbidden of forbiddenDirectories) {
    if (isWithin(forbidden, resolved)) throw new Error(`unsafe test path: ${resolved}`);
  }
  if (resolved === path.join(realHome, ".claude.json")) throw new Error(`unsafe test path: ${resolved}`);
  return resolved;
}

function makeDirectory(directory) {
  assertSafePath(directory);
  mkdirSync(directory, { recursive: true });
}

export function makeSandbox(prefix = "skills-installer-") {
  const root = mkdtempSync(path.join(os.tmpdir(), prefix));
  const home = path.join(root, "home");
  const configDir = path.join(home, ".claude");
  const target = path.join(configDir, "skills");
  const stateDir = path.join(target, ".skills-installer");
  const orchestrateState = path.join(home, ".orchestrate-state");
  const repo = path.join(root, "repo");
  for (const directory of [home, configDir, target, stateDir, orchestrateState, repo]) makeDirectory(directory);
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    CLAUDE_CONFIG_DIR: configDir,
    ORCHESTRATE_STATE_DIR: orchestrateState,
    TERM: TEST_TERMINAL,
  };
  delete env.NO_COLOR;
  return {
    root,
    home,
    configDir,
    target,
    stateDir,
    orchestrateState,
    repo,
    env,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function writeFixtureFile({ repoRoot, name, rel, content }) {
  const filePath = path.join(repoRoot, "skills", name, ...rel.split("/"));
  assertSafePath(filePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
}

export function write(root, relativePath, content) {
  const destination = path.join(root, ...relativePath.split("/"));
  assertSafePath(destination);
  mkdirSync(path.dirname(destination), { recursive: true });
  writeFileSync(destination, content);
}

export function read(root, relativePath) {
  return fs.readFileSync(path.join(root, ...relativePath.split("/")), "utf8");
}

export function writeTargetFile({ sandbox, skill, rel, content }) {
  const filePath = path.join(sandbox.target, skill, ...rel.split("/"));
  assertSafePath(filePath);
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, content);
  return filePath;
}

function skillEntry(name, version) {
  return `---\nname: ${name}\ndescription: Test fixture.\nmetadata:\n  version: "${version}"\n---\n\n# ${name}\n`;
}

export function makeSourceRepo(root, skills) {
  const repoRoot = assertSafePath(root);
  for (const [name, definition] of Object.entries(skills)) {
    const files = { ...definition.files };
    if (!Object.hasOwn(files, "SKILL.md")) files["SKILL.md"] = skillEntry(name, definition.version);
    for (const [rel, content] of Object.entries(files)) writeFixtureFile({ repoRoot, name, rel, content });
    const manifest = definition.manifest ?? { ...(definition.setup ?? {}), schema: 2 };
    write(repoRoot, `installer/skills/${name}.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return repoRoot;
}

export function replaceSource(box, skills) {
  for (const name of Object.keys(skills)) {
    fs.rmSync(path.join(box.repo, "skills", name), { recursive: true, force: true });
  }
  makeSourceRepo(box.repo, skills);
}

export function readInstalledRecord(sandbox) {
  return JSON.parse(read(sandbox.target, ".skills-install.json"));
}

export function copyInstaller(repo) {
  const destination = path.join(repo, "installer");
  mkdirSync(destination, { recursive: true });
  fs.copyFileSync("installer/install.mjs", path.join(destination, "install.mjs"));
  for (const directory of ["lib", "targets"]) {
    fs.cpSync(path.join("installer", directory), path.join(destination, directory), {
      recursive: true, filter: (source) => !source.endsWith(".test.mjs"),
    });
  }
  fs.copyFileSync("package.json", path.join(repo, "package.json"));
}

function promptNeedsAnswer(chunk) {
  const text = String(chunk);
  return text.endsWith("> ") || text.endsWith(": ") || text.endsWith("[y/N] ") || text.endsWith("[Y/n] ");
}

const DEFAULT_FIXTURE_SKILLS = {
  alpha: { version: "v1.0.0", files: { "a.txt": "a", "b.txt": "b" } },
};

export async function makeCliFixture(testContext, skills = DEFAULT_FIXTURE_SKILLS, prefix = "installer-e2e-") {
  const box = makeSandbox(prefix);
  testContext.after(box.cleanup);
  copyInstaller(box.repo);
  makeSourceRepo(box.repo, skills);
  const { main } = await import(pathToFileURL(path.join(box.repo, "installer", "lib", "cli.mjs")));

  async function run(args, options = {}) {
    const { answers, initialInput, answerDelayMs = 0, ...mainOptions } = options;
    const remainingAnswers = [...(answers ?? [])];
    const stdin = answers === undefined ? { isTTY: false } : new PassThrough();
    if (answers !== undefined) stdin.isTTY = true;
    if (initialInput !== undefined) setImmediate(() => stdin.write(initialInput));
    let stdout = "";
    let stderr = "";
    const output = {
      write(chunk) {
        stdout += chunk;
        if (answers === undefined || !promptNeedsAnswer(chunk)) return;
        if (remainingAnswers.length === 0) {
          stdin.destroy(new Error(`No interactive answer for prompt: ${chunk}`));
          return;
        }
        const answer = remainingAnswers.shift();
        if (answerDelayMs > 0) {
          setTimeout(() => stdin.write(`${answer}\n`), answerDelayMs);
          return;
        }
        setImmediate(() => stdin.write(`${answer}\n`));
      },
    };
    const exit = await main(args, {
      env: box.env,
      cwd: box.repo,
      stdin,
      stdout: output,
      stderr: { write: (chunk) => { stderr += chunk; } },
      prompterOptions: { staleInputWindowMs: 0 },
      ...mainOptions,
    });
    if (remainingAnswers.length > 0) throw new Error(`Unused interactive answers: ${remainingAnswers.join(", ")}`);
    return { exit, stdout, stderr, json: () => JSON.parse(stdout) };
  }

  return { box, run };
}
