import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isMissingPathError } from "./fsops.mjs";

export const HASH_ID = "sha256-lf-v1";
const BINARY_PROBE_BYTES = 8192;
const NUL_BYTE = 0;
const UTF8_BYTE_ORDER_MARK = [0xEF, 0xBB, 0xBF];
const CARRIAGE_RETURN = 0x0D;
const LINE_FEED = 0x0A;

export function isBinary(buffer) {
  const length = Math.min(buffer.length, BINARY_PROBE_BYTES);
  for (let index = 0; index < length; index += 1) {
    if (buffer[index] === NUL_BYTE) return true;
  }
  return false;
}

export function hashBuffer(buffer) {
  const content = isBinary(buffer) ? buffer : normalizeTextBytes(buffer);
  return createHash("sha256").update(content).digest("hex");
}

function normalizeTextBytes(buffer) {
  const hasByteOrderMark = UTF8_BYTE_ORDER_MARK.every((byte, index) => buffer[index] === byte);
  const start = hasByteOrderMark ? UTF8_BYTE_ORDER_MARK.length : 0;
  const normalized = Buffer.allocUnsafe(buffer.length - start);
  let output = 0;
  for (let input = start; input < buffer.length; input += 1) {
    if (buffer[input] === CARRIAGE_RETURN && buffer[input + 1] === LINE_FEED) input += 1;
    normalized[output] = buffer[input];
    output += 1;
  }
  return normalized.subarray(0, output);
}

export function hashFile(absolutePath) {
  try {
    return hashBuffer(readFileSync(absolutePath));
  } catch (error) {
    if (isMissingPathError(error)) return null;
    throw error;
  }
}

export function hashTree(files) {
  const lines = Object.keys(files)
    .sort()
    .map((rel) => `${rel}\0${files[rel]}\n`)
    .join("");
  return createHash("sha256").update(lines, "utf8").digest("hex");
}
