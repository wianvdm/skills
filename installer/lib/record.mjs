import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { renameOver, writeJsonAtomic } from "./fsops.mjs";
import { HASH_ID } from "./hash.mjs";
import { foldKey } from "./paths.mjs";

export const RECORD_SCHEMA = 1;
const RECORD_FILE = ".skills-install.json";

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isStringMap(value) {
  return isObject(value) && Object.values(value).every((entry) => typeof entry === "string");
}

function isValidEntry(entry) {
  return isObject(entry)
    && typeof entry.version === "string"
    && isObject(entry.source)
    && typeof entry.installed_at === "string"
    && isStringMap(entry.files)
    && Array.isArray(entry.protected)
    && Array.isArray(entry.keep)
    && (entry.held === null || isObject(entry.held))
    && (entry.incomplete === null || isObject(entry.incomplete))
    && isObject(entry.setup);
}

function isValidRecord(record) {
  return isObject(record)
    && typeof record.installer === "string"
    && isObject(record.skills)
    && Object.values(record.skills).every(isValidEntry);
}

function fileTimestamp(now) {
  return now.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".", "");
}

export function recordPath(target) {
  return path.join(target, RECORD_FILE);
}

export function findRecordKey({record, name, caseInsensitive}) {
  const foldedName = foldKey(name, caseInsensitive);
  return Object.keys(record.skills ?? {})
    .find((candidate) => foldKey(candidate, caseInsensitive) === foldedName) ?? null;
}

export function emptyRecord(installerVersion) {
  return { schema: RECORD_SCHEMA, hash: HASH_ID, installer: installerVersion, skills: {} };
}

export function readRecord(target) {
  const filePath = recordPath(target);
  let bytes;
  try {
    bytes = readFileSync(filePath);
  } catch (error) {
    if (error.code === "ENOENT") return { status: "absent" };
    throw error;
  }

  const bytesHash = createHash("sha256").update(bytes).digest("hex");
  let record;
  try {
    record = JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    return { status: "corrupt", error: error.message, bytesHash };
  }
  if (!isObject(record) || !Number.isInteger(record.schema)) {
    return { status: "corrupt", error: "record schema is missing or invalid", bytesHash };
  }
  if (record.schema > RECORD_SCHEMA) {
    return { status: "newer", error: `record schema ${record.schema} is newer than ${RECORD_SCHEMA}`, bytesHash };
  }
  if (record.schema !== RECORD_SCHEMA) {
    return { status: "corrupt", error: `record schema ${record.schema} is unsupported`, bytesHash };
  }
  if (record.hash !== HASH_ID) {
    return { status: "unsupported-hash", error: `record hash ${record.hash} is unsupported`, bytesHash };
  }
  if (!isValidRecord(record)) return { status: "corrupt", error: "record shape is invalid", bytesHash };
  return { status: "ok", record, bytesHash };
}

export function writeRecord(target, record) {
  writeJsonAtomic(recordPath(target), record);
}

export function setAsideRecord({ target, stateDir, now = new Date() }) {
  const newPath = path.join(stateDir, `record-corrupt-${fileTimestamp(now)}.json`);
  renameOver(recordPath(target), newPath);
  return newPath;
}
