import childProcess from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseFrontmatter } from "./lib/source.mjs";
import { compareVersions } from "./lib/version.mjs";

const GIT_TIMEOUT_MS = 15_000;
const MISSING_PATH = /path '.+' (?:does not exist in|exists on disk, but not in)|Not a valid object name/;
const REPO_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function runGit({ repoRoot, args, env }) {
  return childProcess.execFileSync("git", ["-C", repoRoot, ...args], {
    encoding: "utf8",
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: GIT_TIMEOUT_MS,
    windowsHide: true,
  });
}

function readOptional({ repoRoot, revision, env }) {
  try {
    return runGit({ repoRoot, env, args: ["show", revision] });
  } catch (error) {
    const detail = `${error.stderr?.toString() ?? ""}\n${error.message ?? ""}`;
    if (MISSING_PATH.test(detail)) return null;
    throw error;
  }
}

function changedSkills({ repoRoot, base, env }) {
  const output = runGit({ repoRoot, env, args: ["diff", "-z", "--name-only", `${base}...HEAD`, "--", "skills"] });
  const names = output.split("\0").map((file) => /^skills\/([^/]+)\//.exec(file)?.[1]).filter(Boolean);
  return [...new Set(names)].sort();
}

function skillOffence({ repoRoot, base, skill, env }) {
  const headText = readOptional({ repoRoot, env, revision: `HEAD:skills/${skill}/SKILL.md` });
  if (headText === null) return null;
  const baseText = readOptional({ repoRoot, env, revision: `${base}:skills/${skill}/SKILL.md` });
  if (baseText === null) return null;
  try {
    const headVersion = parseFrontmatter(headText).version;
    const baseVersion = parseFrontmatter(baseText).version;
    if (compareVersions(headVersion, baseVersion) <= 0) {
      return `${skill}: ${headVersion} must be greater than ${baseVersion}`;
    }
    return null;
  } catch (error) {
    return `${skill}: ${error.message}`;
  }
}

export function checkVersionBumps({ repoRoot = REPO_ROOT, base, env = process.env }) {
  runGit({ repoRoot, env, args: ["rev-parse", "--verify", `${base}^{commit}`] });
  return changedSkills({ repoRoot, base, env })
    .map((skill) => skillOffence({ repoRoot, base, skill, env }))
    .filter(Boolean);
}

function baseArgument(argv) {
  if (argv.length !== 2 || argv[0] !== "--base" || argv[1].length === 0) return null;
  return argv[1];
}

export function main(argv, { repoRoot = process.cwd(), env = process.env, stdout = process.stdout, stderr = process.stderr } = {}) {
  const base = baseArgument(argv);
  if (base === null) {
    stderr.write("Usage: node installer/version-check.mjs --base <ref>\n");
    return 2;
  }
  let offenders;
  try {
    offenders = checkVersionBumps({ repoRoot, base, env });
  } catch (error) {
    stderr.write(`version-check: ${error.message}\n`);
    return 2;
  }
  for (const offender of offenders) stderr.write(`version-check: ${offender}\n`);
  if (offenders.length > 0) return 1;
  stdout.write("version-check: ok\n");
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = main(process.argv.slice(2));
}
