import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { removeEmptyDirectory, removeFile, renameOver, writeJsonAtomic } from "./fsops.mjs";

export { removeEmptyDirectory };

const JOURNAL_SCHEMA = 1;
const JSON_EXTENSION = ".json";
const OPERATIONS = new Set(["create", "replace", "delete", "rename", "unlink"]);

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNullableString(value) {
  return value === null || typeof value === "string";
}

function isValidOperation(operation) {
  if (!isObject(operation) || !OPERATIONS.has(operation.op)) return false;
  if (operation.op === "unlink") {
    return operation.path === "" && typeof operation.link_target === "string" && path.isAbsolute(operation.link_target);
  }
  return typeof operation.path === "string"
    && (operation.to === undefined || typeof operation.to === "string")
    && isNullableString(operation.preimage_hash)
    && isNullableString(operation.planned_hash)
    && isNullableString(operation.preimage_file);
}

function isValidEntry(entry, skill) {
  return isObject(entry)
    && entry.schema === JOURNAL_SCHEMA
    && entry.skill === skill
    && typeof entry.started_at === "string"
    && Array.isArray(entry.ops)
    && entry.ops.every(isValidOperation);
}

function journalPath(stateDir, skill) {
  return path.join(stateDir, "journal", `${skill}${JSON_EXTENSION}`);
}

function fileTimestamp(now) {
  return now.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".", "");
}

export function writeJournal(stateDir, entry) {
  writeJsonAtomic(journalPath(stateDir, entry.skill), entry);
}

export function readJournals(stateDir) {
  const directory = path.join(stateDir, "journal");
  let names;
  try {
    names = readdirSync(directory).filter((name) => name.endsWith(JSON_EXTENSION)).sort();
  } catch (error) {
    if (error.code === "ENOENT") return { ok: [], corrupt: [] };
    throw error;
  }

  const result = { ok: [], corrupt: [] };
  for (const name of names) {
    const skill = name.slice(0, -JSON_EXTENSION.length);
    const file = path.join(directory, name);
    try {
      const entry = JSON.parse(readFileSync(file, "utf8"));
      if (!isValidEntry(entry, skill)) throw new Error("journal shape is invalid");
      result.ok.push(entry);
    } catch {
      result.corrupt.push({ skill, file });
    }
  }
  return result;
}

export function removeJournal(stateDir, skill) {
  const file = journalPath(stateDir, skill);
  removeFile(file);
  removeEmptyDirectory(path.dirname(file));
}

export function setAsideJournal({ stateDir, skill, now = new Date() }) {
  const newPath = path.join(stateDir, `journal-corrupt-${fileTimestamp(now)}`, `${skill}${JSON_EXTENSION}`);
  renameOver(journalPath(stateDir, skill), newPath);
  return newPath;
}
