import childProcess from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { listFiles } from "./fsops.mjs";
import { hashBuffer, hashTree } from "./hash.mjs";
import { defaultCaseInsensitive, findCaseCollisions, foldKey, isKept, isProtected, validateRelPath } from "./paths.mjs";
import { defaultSetup, validateSetup } from "./setup-schema.mjs";

const VERSION_PATTERN = /^v\d+\.\d+\.\d+$/;
const NOT_A_REPOSITORY = "not a git repository";
const GIT_TIMEOUT_MS = 15000;

function scalar(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"')) {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed !== "string") throw new Error("frontmatter value must be a string");
    return parsed;
  }
  if (trimmed.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(trimmed)) throw new Error("invalid quoted frontmatter value");
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  if (!trimmed || /[\r\n]/.test(trimmed)) throw new Error("frontmatter value must be a non-empty scalar");
  return trimmed;
}

function optionalScalar(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"')) {
    if (!/^"(?:[^"\\\u0000-\u001F]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"$/.test(trimmed)) return null;
    return JSON.parse(trimmed);
  }
  if (trimmed.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(trimmed)) return null;
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed || null;
}

export function frontmatterVersion(text) {
  const lines = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").split("\n");
  if (lines[0] !== "---") return null;
  const end = lines.indexOf("---", 1);
  if (end === -1) return null;

  let name = null;
  let version = null;
  let metadata = false;
  for (const line of lines.slice(1, end)) {
    if (/^metadata:\s*$/.test(line)) {
      metadata = true;
      continue;
    }
    if (!/^\s/.test(line)) metadata = false;
    const nameMatch = line.match(/^name:\s*(.+)$/);
    if (nameMatch) name = optionalScalar(nameMatch[1]);
    const versionMatch = line.match(/^ {2}version:\s*(.+)$/);
    if (metadata && versionMatch) version = optionalScalar(versionMatch[1]);
  }
  return name && version ? version : null;
}

export function parseFrontmatter(text) {
  const lines = text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n").split("\n");
  if (lines[0] !== "---") throw new Error("SKILL.md must start with frontmatter");
  const end = lines.indexOf("---", 1);
  if (end === -1) throw new Error("SKILL.md frontmatter is not closed");

  let name;
  let version;
  let metadata = false;
  for (const line of lines.slice(1, end)) {
    if (/^metadata:\s*$/.test(line)) {
      metadata = true;
      continue;
    }
    if (!/^\s/.test(line)) metadata = false;
    const nameMatch = line.match(/^name:\s*(.+)$/);
    if (nameMatch) name = scalar(nameMatch[1]);
    const versionMatch = line.match(/^ {2}version:\s*(.+)$/);
    if (metadata && versionMatch) version = scalar(versionMatch[1]);
  }
  if (!name) throw new Error("SKILL.md frontmatter name is required");
  if (!version) throw new Error("SKILL.md metadata.version is required");
  return { name, version };
}

function isNotWorkTree(error) {
  return typeof error.status === "number" && error.status !== 0 && error.message.includes(NOT_A_REPOSITORY);
}

function gitSource(root) {
  const options = {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: GIT_TIMEOUT_MS,
    killSignal: "SIGKILL", windowsHide: true,
  };
  try {
    childProcess.execFileSync("git", ["-C", root, "rev-parse", "--is-inside-work-tree"], options);
  } catch (error) {
    if (error.code === "ENOENT" || isNotWorkTree(error)) return { commit: null, dirty: false, isGit: false };
    throw error;
  }
  const commit = childProcess.execFileSync("git", ["-C", root, "rev-parse", "HEAD"], options).trim();
  const status = childProcess.execFileSync("git", ["-C", root, "status", "--porcelain", "--", "skills", "installer", "package.json"], options);
  return { commit, dirty: status.trim().length > 0, isGit: true };
}

function emptySkill(name, dir, setup) {
  return { name, dir, version: null, files: {}, sizes: {}, upstream: hashTree({}), setup, errors: [] };
}

function findEntry(files, wanted, caseInsensitive) {
  const key = foldKey(wanted, caseInsensitive);
  return files.find((rel) => foldKey(rel, caseInsensitive) === key);
}

function loadSetup({ repoRoot, folderName, errors }) {
  const manifestRel = `installer/skills/${folderName}.json`;
  const manifestPath = path.join(repoRoot, ...manifestRel.split("/"));
  try {
    const setup = JSON.parse(readFileSync(manifestPath, "utf8"));
    const setupErrors = validateSetup(setup);
    if (setupErrors.length > 0) {
      errors.push(...setupErrors.map((error) => `invalid ${manifestRel}: ${error}`));
      return defaultSetup();
    }
    return { ...defaultSetup(), ...setup };
  } catch (error) {
    const detail = error.code === "ENOENT" ? "missing manifest" : `invalid manifest: ${error.message}`;
    errors.push(`${manifestRel}: ${detail}`);
    return defaultSetup();
  }
}

function addPathErrors(listing, errors) {
  const rels = [...listing.dirs, ...listing.files, ...listing.links];
  for (const rel of rels) {
    const error = validateRelPath(rel);
    if (error) errors.push(`${rel}: ${error}`);
  }
  for (const collision of findCaseCollisions(rels)) errors.push(`case collision: ${collision.join(", ")}`);
  for (const rel of listing.links) errors.push(`symlink: ${rel}`);
}

function addFrontmatter({ dir, entryRel, folderName, skill }) {
  if (entryRel === undefined) {
    skill.errors.push("missing SKILL.md");
    return;
  }
  try {
    const frontmatter = parseFrontmatter(readFileSync(path.join(dir, ...entryRel.split("/")), "utf8"));
    skill.version = frontmatter.version;
    if (frontmatter.name !== folderName) skill.errors.push(`frontmatter name ${frontmatter.name} differs from folder ${folderName}`);
    if (!VERSION_PATTERN.test(frontmatter.version)) skill.errors.push(`invalid version: ${frontmatter.version}`);
  } catch (error) {
    skill.errors.push(`frontmatter: ${error.message}`);
  }
}

function addSourceFiles({ dir, listing, setup, skill }) {
  for (const rel of listing.files) {
    if (isProtected(rel, setup.protected) || isKept(rel, setup.keep)) {
      skill.errors.push(`source ships protected path: ${rel}`);
      continue;
    }
    const bytes = readFileSync(path.join(dir, ...rel.split("/")));
    skill.files[rel] = hashBuffer(bytes);
    skill.sizes[rel] = bytes.length;
  }
  skill.upstream = hashTree(skill.files);
}

function loadSkill({ repoRoot, dir, folderName, caseInsensitive }) {
  const initialSetup = defaultSetup();
  const skill = emptySkill(folderName, dir, initialSetup);
  const folderError = validateRelPath(folderName);
  if (folderError) skill.errors.push(`${folderName}: ${folderError}`);
  try {
    const listing = listFiles(dir);
    addPathErrors(listing, skill.errors);
    skill.setup = loadSetup({ repoRoot, folderName, errors: skill.errors });
    for (const forbidden of ["setup.json", "setup.mjs"]) {
      if (findEntry(listing.files, forbidden, caseInsensitive) !== undefined) {
        skill.errors.push(`${forbidden}: setup files must live outside the skill folder`);
      }
    }
    const entryRel = findEntry(listing.files, "SKILL.md", caseInsensitive);
    addFrontmatter({ dir, entryRel, folderName, skill });
    addSourceFiles({ dir, listing, setup: skill.setup, skill });
  } catch (error) {
    skill.errors.push(error.message);
  }
  return skill;
}

function sourceEntries(skillsDir) {
  return readdirSync(skillsDir, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink()))
    .sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
}

export function loadSource({ repoRoot, caseInsensitive = defaultCaseInsensitive() }) {
  const root = path.resolve(repoRoot);
  const source = { root, ...gitSource(root), skills: [], errors: [] };
  const skillsDir = path.join(root, "skills");
  let entries;
  try {
    entries = sourceEntries(skillsDir);
  } catch (error) {
    source.errors.push(`cannot read skills directory: ${error.message}`);
    return source;
  }

  for (const entry of entries) {
    const dir = path.join(skillsDir, entry.name);
    if (entry.isSymbolicLink()) {
      const skill = emptySkill(entry.name, dir, defaultSetup());
      skill.errors.push("symlink: skill folder");
      source.skills.push(skill);
      continue;
    }
    source.skills.push(loadSkill({ repoRoot: root, dir, folderName: entry.name, caseInsensitive }));
  }
  return source;
}
