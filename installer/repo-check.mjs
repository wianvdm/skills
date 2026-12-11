#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { findCaseCollisions, isKept, isProtected, validateRelPath } from "./lib/paths.mjs";
import { defaultSetup, validateSetup } from "./lib/setup-schema.mjs";

const SKILLS_PREFIX = "skills/";
const GITATTRIBUTES = ".gitattributes";
const GIT_MAX_BUFFER = 64 * 1024 * 1024;
const GIT_TIMEOUT_MS = 15000;
const INSTALLER_PREFIX = "installer/";
const MANIFEST_PATTERN = /^installer\/skills\/([^/]+)\.json$/;
const GENERIC_WORDS = new Set(["commit", "loop", "skill", "prototype", "standards", "voice"]);
const REGEX_PREFIX_TOKENS = new Set([
  "start", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";",
  "return", "typeof", "case", "do", "else", "new", "delete", "void", "throw", "in", "of",
  "+", "-", "*", "/", "%", "^", "~", ">",
]);
const IDENTIFIER_START = /[A-Za-z_$]/;
const IDENTIFIER_PART = /[A-Za-z0-9_$]/;
const NUMBER_PART = /[A-Za-z0-9_.]/;
const WHITESPACE = /\s/;

function atEnd(state) {
  return state.index >= state.text.length;
}

function current(state) {
  return state.text[state.index];
}

function following(state) {
  return state.text[state.index + 1];
}

function advance(state) {
  const character = current(state);
  state.index += 1;
  if (character === "\r" && current(state) === "\n") state.index += 1;
  if (character === "\r" || character === "\n") {
    state.line += 1;
    state.column = 1;
    return;
  }
  state.column += 1;
}

function recordComment(state, kind) {
  state.comments.push({ line: state.line, column: state.column, kind });
}

function consumeEscape(state) {
  advance(state);
  if (!atEnd(state)) advance(state);
}

function consumeQuotedString(state) {
  const quote = current(state);
  advance(state);
  while (!atEnd(state)) {
    if (current(state) === quote) {
      advance(state);
      return;
    }
    if (current(state) === "\\") {
      consumeEscape(state);
      continue;
    }
    advance(state);
  }
}

function consumeLineComment(state) {
  recordComment(state, "line");
  while (!atEnd(state) && current(state) !== "\n" && current(state) !== "\r") advance(state);
}

function consumeBlockComment(state) {
  recordComment(state, "block");
  advance(state);
  advance(state);
  while (!atEnd(state)) {
    if (current(state) === "*" && following(state) === "/") {
      advance(state);
      advance(state);
      return;
    }
    advance(state);
  }
}

function consumeRegexFlags(state) {
  while (!atEnd(state) && IDENTIFIER_PART.test(current(state))) advance(state);
}

function consumeRegex(state) {
  let inCharacterClass = false;
  advance(state);
  while (!atEnd(state)) {
    if (current(state) === "\\") {
      consumeEscape(state);
      continue;
    }
    if (current(state) === "[") inCharacterClass = true;
    if (current(state) === "]") inCharacterClass = false;
    if (current(state) === "/" && !inCharacterClass) {
      advance(state);
      consumeRegexFlags(state);
      state.previousToken = "value";
      return;
    }
    advance(state);
  }
  state.previousToken = "value";
}

function consumeSlash(state) {
  if (following(state) === "/") {
    consumeLineComment(state);
    return;
  }
  if (following(state) === "*") {
    consumeBlockComment(state);
    return;
  }
  if (REGEX_PREFIX_TOKENS.has(state.previousToken)) {
    consumeRegex(state);
    return;
  }
  advance(state);
  state.previousToken = "/";
}

function consumeIdentifier(state) {
  const start = state.index;
  while (!atEnd(state) && IDENTIFIER_PART.test(current(state))) advance(state);
  const identifier = state.text.slice(start, state.index);
  state.previousToken = REGEX_PREFIX_TOKENS.has(identifier) ? identifier : "value";
}

function consumeNumber(state) {
  while (!atEnd(state) && NUMBER_PART.test(current(state))) advance(state);
  state.previousToken = "value";
}

function consumeHashbang(state) {
  if (state.line !== 1 || state.column !== 1) recordComment(state, "hashbang");
  while (!atEnd(state) && current(state) !== "\n" && current(state) !== "\r") advance(state);
}

function consumeBrace(state) {
  if (current(state) === "{") {
    advance(state);
    state.previousToken = "{";
    return 1;
  }
  if (current(state) === "}") {
    advance(state);
    state.previousToken = "}";
    return -1;
  }
  return 0;
}

function scanInterpolation(state) {
  let braceDepth = 0;
  while (!atEnd(state)) {
    if (current(state) === "}" && braceDepth === 0) {
      advance(state);
      return;
    }
    braceDepth += consumeBrace(state);
    scanCodeToken(state);
  }
}

function consumeTemplate(state) {
  advance(state);
  while (!atEnd(state)) {
    if (current(state) === "`") {
      advance(state);
      state.previousToken = "value";
      return;
    }
    if (current(state) === "\\") {
      consumeEscape(state);
      continue;
    }
    if (current(state) === "$" && following(state) === "{") {
      advance(state);
      advance(state);
      state.previousToken = "start";
      scanInterpolation(state);
      continue;
    }
    advance(state);
  }
  state.previousToken = "value";
}

function scanCodeToken(state) {
  if (WHITESPACE.test(current(state))) {
    advance(state);
    return;
  }
  if (current(state) === "'" || current(state) === "\"") {
    consumeQuotedString(state);
    state.previousToken = "value";
    return;
  }
  if (current(state) === "`") {
    consumeTemplate(state);
    return;
  }
  if (current(state) === "#" && following(state) === "!") {
    consumeHashbang(state);
    return;
  }
  if (current(state) === "/") {
    consumeSlash(state);
    return;
  }
  if (IDENTIFIER_START.test(current(state))) {
    consumeIdentifier(state);
    return;
  }
  if (NUMBER_PART.test(current(state)) && current(state) !== ".") {
    consumeNumber(state);
    return;
  }
  const punctuation = current(state);
  advance(state);
  state.previousToken = punctuation === ")" || punctuation === "]" ? "value" : punctuation;
}

export function findComments(sourceText) {
  const state = { text: sourceText, index: 0, line: 1, column: 1, previousToken: "start", comments: [] };
  while (!atEnd(state)) scanCodeToken(state);
  return state.comments;
}

function isNoCommentsTarget(path) {
  return path.startsWith(INSTALLER_PREFIX) && path.endsWith(".mjs");
}

function noCommentsErrors({ repoRoot, files }) {
  return files.filter(isNoCommentsTarget).flatMap((path) => {
    const source = readFileSync(join(repoRoot, path), "utf8");
    return findComments(source).map(({ line, column }) => `${path}:${line}:${column}`);
  });
}

function listRepoFiles(repoRoot) {
  const output = execFileSync("git", ["-C", repoRoot, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    encoding: "utf8",
    maxBuffer: GIT_MAX_BUFFER,
    timeout: GIT_TIMEOUT_MS,
    killSignal: "SIGKILL",
    windowsHide: true,
  });
  const unique = new Set(output.split("\0").filter(Boolean));
  return [...unique].filter((rel) => existsSync(join(repoRoot, rel)));
}

function groupBySkill(files) {
  const skills = new Map();
  for (const file of files.filter((rel) => rel.startsWith(SKILLS_PREFIX))) {
    const [skill, ...rest] = file.slice(SKILLS_PREFIX.length).split("/");
    if (rest.length === 0) continue;
    if (!skills.has(skill)) skills.set(skill, []);
    skills.get(skill).push(rest.join("/"));
  }
  return skills;
}

export function portabilityErrors(files) {
  const portable = files.filter((rel) => rel.startsWith(SKILLS_PREFIX));
  const nameErrors = portable.map((rel) => ({ rel, problem: validateRelPath(rel) })).filter(({ problem }) => problem);
  const errors = nameErrors.map(({ rel, problem }) => `${rel}: ${problem}`);
  for (const group of findCaseCollisions(portable)) errors.push(`case collision: ${group.join(", ")}`);
  return errors;
}

function readSetup({ repoRoot, skill }) {
  const relative = `installer/skills/${skill}.json`;
  const path = join(repoRoot, ...relative.split("/"));
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { setup: null, errors: [`${relative}: not valid JSON: ${error.message}`] };
  }
  const errors = validateSetup(parsed).map((problem) => `${relative}: ${problem}`);
  return { setup: errors.length === 0 ? { ...defaultSetup(), ...parsed } : null, errors };
}

function ownershipErrors({ skill, files, setup }) {
  return files.flatMap((rel) => {
    if (isProtected(rel, setup.protected)) return [`skills/${skill}/${rel}: ships a protected path, user-owned files never ship`];
    if (isKept(rel, setup.keep)) return [`skills/${skill}/${rel}: ships a keep path, user-owned files never ship`];
    return [];
  });
}

function directoryNames(path) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function manifestNames(files) {
  return files.map((file) => file.match(MANIFEST_PATTERN)?.[1]).filter(Boolean);
}

function legacySetupErrors(files) {
  return files.filter((file) => file.startsWith(SKILLS_PREFIX) && /(?:^|\/)setup\.(?:json|mjs)$/i.test(file))
    .map((file) => `${file}: setup files must live in installer/skills/<name>.json`);
}

function escapedName(name) {
  return name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function namePatterns(name) {
  const escaped = escapedName(name);
  if (GENERIC_WORDS.has(name.toLowerCase())) return [new RegExp(`(["'\x60])${escaped}\\1`, "gi")];
  return [new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, "gi")];
}

function coreFiles(files) {
  return files.filter((file) => file === "installer/install.mjs"
    || (file.startsWith("installer/lib/") && !file.endsWith(".test.mjs")));
}

function skillNameErrors({ repoRoot, files, skills }) {
  const errors = [];
  for (const file of coreFiles(files)) {
    const source = readFileSync(join(repoRoot, ...file.split("/")), "utf8");
    for (const skill of skills) {
      for (const pattern of namePatterns(skill)) {
        if (pattern.test(source)) errors.push(`${file}: contains skill name "${skill}" in installer core`);
      }
    }
  }
  return errors;
}

function manifestPairErrors({ repoRoot, files, skillGroups }) {
  const errors = [];
  const skills = new Set([...directoryNames(join(repoRoot, "skills")), ...skillGroups.keys()]);
  const manifests = new Set(manifestNames(files));
  for (const skill of skills) {
    if (!manifests.has(skill)) {
      errors.push(`installer/skills/${skill}.json: missing manifest for skills/${skill}/`);
      continue;
    }
    const { setup, errors: validation } = readSetup({ repoRoot, skill });
    errors.push(...validation);
    if (setup) errors.push(...ownershipErrors({ skill, files: skillGroups.get(skill) ?? [], setup }));
  }
  for (const manifest of manifests) {
    if (skills.has(manifest)) continue;
    errors.push(`installer/skills/${manifest}.json: manifest has no skills/${manifest}/ folder`);
    errors.push(...readSetup({ repoRoot, skill: manifest }).errors);
  }
  return { errors: [...errors, ...legacySetupErrors(files)], skills: [...skills] };
}

export function checkRepo({ repoRoot }) {
  const files = listRepoFiles(repoRoot);
  const errors = [];
  if (!files.includes(GITATTRIBUTES)) errors.push(`${GITATTRIBUTES} is missing`);
  errors.push(...portabilityErrors(files));
  errors.push(...noCommentsErrors({ repoRoot, files }));
  const pairs = manifestPairErrors({ repoRoot, files, skillGroups: groupBySkill(files) });
  errors.push(...pairs.errors);
  errors.push(...skillNameErrors({ repoRoot, files, skills: pairs.skills }));
  return errors;
}

function main() {
  const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));
  const errors = checkRepo({ repoRoot });
  for (const error of errors) console.error(`ERROR: ${error}`);
  if (errors.length === 0) console.log("repo-check: ok");
  process.exitCode = errors.length === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
