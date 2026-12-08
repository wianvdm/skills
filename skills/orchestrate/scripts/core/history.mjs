// Append-only monthly usage history. Writes are best-effort; reads tolerate partial lines.

import { appendFileSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { isObject, toIso, warn } from "./state.mjs";

export const HISTORY_RETENTION_MONTHS = 3;
const HISTORY_VERSION = 1;
const MONTH_FILE_PATTERN = /^(samples|leases|runs)-(\d{4})-(\d{2})\.jsonl$/;
const MONTHS_PER_YEAR = 12;
const FIRST_MONTH = 1;
const NEXT_MONTH = 1;

function monthOf(at) {
  return toIso(Date.parse(at)).slice(0, 7);
}

function historyPath(dir, stream, month) {
  return join(dir, `${stream}-${month}.jsonl`);
}

// Appends one record or one same-month batch in a single write; never throws.
export function appendHistory(context, stream, record) {
  let path = context.historyDir;
  try {
    const records = Array.isArray(record) ? record : [record];
    if (records.length === 0) return true;
    const entries = records.map((entry) => ({ v: HISTORY_VERSION, at: toIso(context.now), ...entry }));
    const months = new Set(entries.map((entry) => monthOf(entry.at)));
    if (months.size !== 1) throw new Error("a history batch must use one UTC month");
    path = historyPath(context.historyDir, stream, monthOf(entries[0].at));
    mkdirSync(context.historyDir, { recursive: true });
    appendFileSync(path, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(""), { encoding: "utf8", flag: "a" });
    return true;
  } catch (error) {
    warn(context, `could not append history ${path}: ${error.message}`);
    return false;
  }
}

function monthBounds(year, month) {
  const start = Date.UTC(year, month - 1);
  return { start, end: Date.UTC(year, month - 1 + NEXT_MONTH) };
}

function overlaps(month, fromMs, toMs) {
  const { start, end } = monthBounds(Number(month.slice(0, 4)), Number(month.slice(5)));
  return end > fromMs && start <= toMs;
}

function inRange(at, fromMs, toMs) {
  const ms = Date.parse(at);
  return !Number.isFinite(ms) || (ms >= fromMs && ms <= toMs);
}

export function readHistory(dir, stream, { from, to } = {}) {
  const fromMs = from === undefined ? -Infinity : Date.parse(from);
  const toMs = to === undefined ? Infinity : Date.parse(to);
  let names;
  try {
    names = readdirSync(dir);
  } catch (error) {
    if (error.code === "ENOENT") return { records: [], skipped: 0 };
    throw error;
  }
  const records = [];
  let skipped = 0;
  for (const name of names.sort()) {
    const match = MONTH_FILE_PATTERN.exec(name);
    if (!match || match[1] !== stream || !overlaps(`${match[2]}-${match[3]}`, fromMs, toMs)) continue;
    const text = readFileSync(join(dir, name), "utf8");
    const lines = text.split("\n");
    if (lines.at(-1) === "") lines.pop();
    for (const line of lines) {
      if (!line.trim()) {
        skipped++;
        continue;
      }
      try {
        const record = JSON.parse(line);
        if (!isObject(record)) {
          skipped++;
          continue;
        }
        if (inRange(record.at, fromMs, toMs)) records.push(record);
      } catch {
        skipped++;
      }
    }
  }
  return { records, skipped };
}

export function cleanupHistory(context) {
  let names;
  try {
    names = readdirSync(context.historyDir);
  } catch (error) {
    if (error.code !== "ENOENT") warn(context, `could not read history ${context.historyDir}: ${error.message}`);
    return;
  }
  const current = new Date(context.now);
  const currentMonth = current.getUTCFullYear() * MONTHS_PER_YEAR + current.getUTCMonth();
  for (const name of names) {
    const match = MONTH_FILE_PATTERN.exec(name);
    if (!match) continue;
    const fileMonth = Number(match[2]) * MONTHS_PER_YEAR + Number(match[3]) - FIRST_MONTH;
    if (currentMonth - fileMonth <= HISTORY_RETENTION_MONTHS) continue;
    const path = join(context.historyDir, name);
    try {
      unlinkSync(path);
    } catch (error) {
      if (error.code !== "ENOENT") warn(context, `could not delete history ${path}: ${error.message}`);
    }
  }
}
