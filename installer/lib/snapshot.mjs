import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { copyFileSafe, listFiles, removeTree, writeJsonAtomic } from "./fsops.mjs";
import { hashFile } from "./hash.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const defaultFs = { copyFileSafe, writeJsonAtomic };

function fileTimestamp(now) {
  return now.toISOString().replaceAll("-", "").replaceAll(":", "").replace(".", "");
}

function skillRoot(stateDir, skill) {
  return path.join(stateDir, "snapshots", skill);
}

function snapshotDirectory(stateDir, skill, id) {
  return path.join(skillRoot(stateDir, skill), id);
}

function availableSnapshot({ stateDir, skill, now, pinned }) {
  const base = `${fileTimestamp(now)}${pinned ? "-pinned" : ""}`;
  let id = base;
  for (let suffix = 2; existsSync(snapshotDirectory(stateDir, skill, id)); suffix += 1) id = `${base}-${suffix}`;
  return { id, dir: snapshotDirectory(stateDir, skill, id) };
}

export function createSnapshot({
  stateDir,
  skill,
  fromDir,
  files,
  pinned,
  version,
  reason,
  record,
  now = new Date(),
  fs = {},
}) {
  const operations = { ...defaultFs, ...fs };
  const { id, dir } = availableSnapshot({ stateDir, skill, now, pinned });
  const hashes = {};
  for (const rel of files) {
    const from = path.join(fromDir, ...rel.split("/"));
    const to = path.join(dir, "files", ...rel.split("/"));
    operations.copyFileSafe(from, to);
    hashes[rel] = hashFile(to);
  }
  operations.writeJsonAtomic(path.join(dir, "meta.json"), {
    skill,
    version,
    pinned,
    created_at: now.toISOString(),
    reason,
    files: hashes,
    ...(record ? { record: structuredClone(record) } : {}),
  });
  return { id, dir };
}

function directoryBytes(directory) {
  if (!existsSync(directory)) return 0;
  const listing = listFiles(directory);
  return listing.files.reduce((total, rel) => total + statSync(path.join(directory, ...rel.split("/"))).size, 0);
}

function directoryNames(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

function readSnapshot(stateDir, skill, id) {
  const dir = snapshotDirectory(stateDir, skill, id);
  const metaPath = path.join(dir, "meta.json");
  if (!existsSync(metaPath)) return null;
  const meta = JSON.parse(readFileSync(metaPath, "utf8"));
  return { ...meta, id, bytes: directoryBytes(dir), dir };
}

function snapshotsForSkill(stateDir, skill) {
  return directoryNames(skillRoot(stateDir, skill))
    .map((id) => readSnapshot(stateDir, skill, id))
    .filter((snapshot) => snapshot !== null);
}

export function listSnapshots(stateDir, skill) {
  const skills = skill === undefined ? directoryNames(path.join(stateDir, "snapshots")) : [skill];
  const snapshots = skills.flatMap((name) => snapshotsForSkill(stateDir, name));
  return snapshots.sort((left, right) => {
    if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
    const dateOrder = Date.parse(right.created_at) - Date.parse(left.created_at);
    if (dateOrder !== 0) return dateOrder;
    return `${left.skill}/${left.id}`.localeCompare(`${right.skill}/${right.id}`);
  });
}

export function pruneSnapshots({ stateDir, olderThanDays, includePinned = false, now = new Date() }) {
  const cutoff = now.getTime() - olderThanDays * DAY_MS;
  const removed = [];
  for (const snapshot of listSnapshots(stateDir)) {
    if (Date.parse(snapshot.created_at) >= cutoff) continue;
    if (snapshot.pinned && !includePinned) continue;
    removeTree(snapshot.dir);
    removed.push(snapshot);
  }
  return removed;
}

export function snapshotDiskUse(stateDir) {
  return directoryBytes(path.join(stateDir, "snapshots"));
}
