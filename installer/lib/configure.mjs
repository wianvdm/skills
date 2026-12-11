import fs from "node:fs";
import path from "node:path";

import { assertPathInside, makeDirectory, writeFileExclusive } from "./fsops.mjs";
import { defaultCaseInsensitive, foldKey, validateRelPath } from "./paths.mjs";

const EXAMPLE_PATH = "assets/preset.example.md";
const DEFAULT_PRESET = "default";

function recordEntry(record, name) {
  const key = Object.keys(record.skills).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === null || key === undefined ? null : { name: key, entry: record.skills[key] };
}

function sourceSkill(source, name) {
  return source.skills.find((skill) => skill.name.toLowerCase() === name.toLowerCase()) ?? null;
}

function exampleRelativePath(skill) {
  const wanted = foldKey(EXAMPLE_PATH, defaultCaseInsensitive());
  return Object.keys(skill?.files ?? {}).find((file) => foldKey(file, defaultCaseInsensitive()) === wanted) ?? null;
}

function documentFor({ name, source, target, preset }) {
  const skill = sourceSkill(source, name);
  const exampleRel = exampleRelativePath(skill) ?? EXAMPLE_PATH;
  return {
    skill: name,
    example: skill ? path.join(skill.dir, ...exampleRel.split("/")) : null,
    preset: path.join(target, name, "presets", `${preset}.md`),
    created: false,
    exists: false,
  };
}

function failure(document, message) {
  return { document, exit: 2, error: message };
}

function validPreset(name, preset) {
  if (!preset || /[\\/]/u.test(preset)) return false;
  return validateRelPath(path.posix.join(name, "presets", `${preset}.md`)) === null;
}

export function configureSkill({ source, record, target, name, preset = DEFAULT_PRESET }) {
  const managed = recordEntry(record, name);
  if (!managed) return failure({ skill: name, example: null, preset: null, created: false, exists: false }, `Skill is not installed: ${name}.`);
  const canonicalName = managed.name;
  const document = {
    ...documentFor({ name: canonicalName, source, target, preset }),
    skill: canonicalName,
  };
  if (!validPreset(canonicalName, preset)) return failure(document, `Invalid preset name: ${preset}.`);
  let installed = false;
  try {
    installed = fs.statSync(path.join(target, canonicalName)).isDirectory();
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (!installed) return failure(document, `Skill is not installed: ${canonicalName}.`);
  const sourceEntry = sourceSkill(source, canonicalName);
  const exampleRel = exampleRelativePath(sourceEntry);
  if (!sourceEntry || !exampleRel) return failure(document, `No preset example for ${canonicalName}.`);
  document.example = path.join(sourceEntry.dir, ...exampleRel.split("/"));
  document.exists = fs.existsSync(document.preset);
  if (document.exists) return failure(document, `Preset already exists: ${document.preset}.`);
  assertPathInside(target, document.preset);
  makeDirectory(path.dirname(document.preset), { recursive: true });
  try {
    writeFileExclusive(document.preset, fs.readFileSync(document.example));
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    document.exists = true;
    return failure(document, `Preset already exists: ${document.preset}.`);
  }
  document.created = true;
  return { document, exit: 0, error: null };
}
