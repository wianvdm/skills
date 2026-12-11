import fs from "node:fs";
import path from "node:path";
import { hashFile } from "./hash.mjs";
import {
  defaultCaseInsensitive,
  foldKey,
  isKept,
  isProtected,
} from "./paths.mjs";
import { listFiles } from "./fsops.mjs";

const DEFAULT_PROTECTED = ["presets/**"];

export function scanTarget({ target, record, source, caseInsensitive = defaultCaseInsensitive() }) {
  const recordValue = record?.record ?? record;
  const entries = recordValue?.skills ?? {};
  const sourceSkills = source?.skills ?? [];
  const diskFolders = readTargetFolders(target, caseInsensitive);
  const names = collectNames(entries, sourceSkills, caseInsensitive);

  return names.map((name) => {
    const sourceSkill = findByName(sourceSkills, name, caseInsensitive);
    const entry = findEntry(entries, name, caseInsensitive);
    const canonicalName = sourceSkill?.name ?? entry?.name ?? name;
    const diskName = diskFolders.get(foldKey(canonicalName, caseInsensitive));
    const dir = path.join(target, diskName ?? canonicalName);
    const link = readLink(dir);
    const setup = sourceSkill?.setup ?? entry?.value;
    const disk = link || !diskName
      ? { files: {}, dirs: [] }
      : readDisk(dir, setup, caseInsensitive);
    const state = classifyState({ sourceSkill, entry: entry?.value, diskName, link, disk, caseInsensitive });
    const result = { name: canonicalName, state, dir, disk };
    if (link) result.linkTarget = link;
    if (entry) result.entry = entry.value;
    if (sourceSkill) result.source = sourceSkill;
    return result;
  });
}

function collectNames(entries, sourceSkills, caseInsensitive) {
  const names = new Map();
  for (const sourceSkill of sourceSkills) {
    if (!isReserved(sourceSkill.name, caseInsensitive)) {
      names.set(foldKey(sourceSkill.name, caseInsensitive), sourceSkill.name);
    }
  }
  for (const name of Object.keys(entries)) {
    const key = foldKey(name, caseInsensitive);
    if (!isReserved(name, caseInsensitive) && !names.has(key)) names.set(key, name);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b));
}

function readTargetFolders(target, caseInsensitive) {
  const folders = new Map();
  let children;
  try {
    children = fs.readdirSync(target, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return folders;
    throw error;
  }
  for (const child of children) {
    if (!isSkillFolder(child) || isReserved(child.name, caseInsensitive)) continue;
    folders.set(foldKey(child.name, caseInsensitive), child.name);
  }
  return folders;
}

function isSkillFolder(child) {
  return child.isDirectory() || child.isSymbolicLink() || child.isJunction?.();
}

function isReserved(name, caseInsensitive) {
  return name.startsWith(".") || foldKey(name, caseInsensitive) === foldKey("synced", caseInsensitive);
}

function findByName(skills, name, caseInsensitive) {
  const key = foldKey(name, caseInsensitive);
  return skills.find((skill) => foldKey(skill.name, caseInsensitive) === key);
}

function findEntry(entries, name, caseInsensitive) {
  const key = foldKey(name, caseInsensitive);
  const actualName = Object.keys(entries).find((candidate) => foldKey(candidate, caseInsensitive) === key);
  return actualName === undefined ? undefined : { name: actualName, value: entries[actualName] };
}

function readLink(dir) {
  let stat;
  try {
    stat = fs.lstatSync(dir);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  if (!stat.isSymbolicLink()) return null;
  return path.resolve(path.dirname(dir), fs.readlinkSync(dir));
}

function readDisk(dir, setup, caseInsensitive) {
  const protectedGlobs = setup?.protected ?? setup?.setup?.protected ?? DEFAULT_PROTECTED;
  const keep = setup?.keep ?? setup?.setup?.keep ?? [];
  const listing = listFiles(dir, {
    skip: (rel) => isProtected(rel, protectedGlobs)
      || isKept(rel, keep)
      || isProtectedTree(rel, protectedGlobs),
  });
  const files = {};
  for (const rel of listing.files.sort(compareFolded(caseInsensitive))) {
    const hash = hashFile(path.join(dir, ...rel.split("/")));
    if (hash !== null) files[rel] = hash;
  }
  return {
    files,
    dirs: listing.dirs.sort(compareFolded(caseInsensitive)),
  };
}

function isProtectedTree(rel, globs) {
  return globs.some((glob) => {
    const segments = glob.split("/");
    if (segments.at(-1) !== "**") return false;
    const root = segments.slice(0, -1);
    if (root.some((segment) => /[*?]/.test(segment))) return false;
    const prefix = root.join("/").toLowerCase();
    const candidate = rel.toLowerCase();
    return prefix.length > 0 && (candidate === prefix || candidate.startsWith(`${prefix}/`));
  });
}

function compareFolded(caseInsensitive) {
  return (left, right) => foldKey(left, caseInsensitive).localeCompare(foldKey(right, caseInsensitive));
}

function classifyState({ sourceSkill, entry, diskName, link, disk, caseInsensitive }) {
  if (link) return "linked";
  if (entry?.incomplete) return "incomplete";
  if (sourceSkill?.errors?.length) return "invalid";
  if (entry && !sourceSkill) return "retired";
  if (entry && !diskName) return "missing";
  if (!entry && sourceSkill && !diskName) return "absent";
  if (!entry) return "unmanaged";
  if (entry.held) return "held";
  return hasBaselineChanges(entry.files ?? {}, disk.files, caseInsensitive) ? "edited" : "clean";
}

function hasBaselineChanges(baseline, diskFiles, caseInsensitive) {
  const disk = new Map(Object.entries(diskFiles).map(([rel, hash]) => [foldKey(rel, caseInsensitive), hash]));
  return Object.entries(baseline).some(([rel, hash]) => disk.get(foldKey(rel, caseInsensitive)) !== hash);
}
