#!/usr/bin/env node
// Parses a debrief subagent RETURN block into JSON and validates it against the matching schema in assets/.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT = { valid: 0, usage: 1, invalid: 3 };

const USAGE = "Usage: parse-return.mjs <evaluator|former> <file|->";
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_FILES = {
  evaluator: "evaluator-return.schema.json",
  former: "assumption-former-return.schema.json",
};
const EVALUATOR_LABELS = ["RETURN", "REQ", "ASSERTION", "STATUS", "CONFIDENCE", "EVIDENCE", "GAP", "LIMITS", "RISK"];
const FORMER_TOP_LABELS = ["RETURN", "COVERAGE"];
const FORMER_BLOCK_LABELS = ["ASSUMPTION", "TEXT", "BASIS", "EVIDENCE", "SPANS", "PROPOSED STATUS", "DIVERGENCE", "TEST RUN", "SETTLED BY"];
const BLOCK_START_LABEL = "ASSUMPTION";
const FENCE_PATTERN = /^\s*```/;

export class UsageError extends Error {}

export function loadSchema(kind) {
  const file = SCHEMA_FILES[kind];
  if (!file) throw new UsageError(`unknown kind ${kind}`);
  return JSON.parse(fs.readFileSync(path.join(SCRIPT_DIR, "..", "assets", file), "utf8"));
}

function keyFor(label) {
  return label.toLowerCase().replaceAll(" ", "_");
}

function labelPattern(labels) {
  const alternatives = [...labels].sort((a, b) => b.length - a.length).map((label) => label.replace(" ", "\\s+"));
  return new RegExp(`^\\s*(${alternatives.join("|")})\\s*:\\s?(.*)$`);
}

function normalizeLabel(raw) {
  return raw.replace(/\s+/g, " ").toUpperCase();
}

// Lines before the first RETURN: line are preamble; code fences are stripped; unlabelled lines continue the previous field.
function labelledLines(text, labels) {
  const pattern = labelPattern(labels);
  const lines = text.replaceAll("\r\n", "\n").split("\n").filter((line) => !FENCE_PATTERN.test(line));
  const start = lines.findIndex((line) => /^\s*RETURN\s*:/.test(line));
  if (start === -1) return { entries: [], errors: ["no RETURN: line"] };
  const entries = [];
  for (const line of lines.slice(start)) {
    const match = line.match(pattern);
    if (match) {
      entries.push({ label: normalizeLabel(match[1]), value: match[2] });
      continue;
    }
    if (entries.length > 0) entries[entries.length - 1].value += `\n${line}`;
  }
  for (const entry of entries) entry.value = entry.value.trim();
  return { entries, errors: [] };
}

function setOnce(target, key, value, errors) {
  if (Object.hasOwn(target, key)) {
    errors.push(`duplicate label ${key.toUpperCase().replaceAll("_", " ")}`);
    return;
  }
  target[key] = value;
}

export function parseEvaluator(text) {
  const { entries, errors } = labelledLines(text, EVALUATOR_LABELS);
  const value = {};
  for (const entry of entries) setOnce(value, keyFor(entry.label), entry.value, errors);
  return { value, errors };
}

function splitSpans(raw) {
  return raw.split(/[,\s]+/).map((span) => span.trim()).filter(Boolean);
}

export function parseFormer(text) {
  const { entries, errors } = labelledLines(text, [...FORMER_TOP_LABELS, ...FORMER_BLOCK_LABELS]);
  const value = { assumptions: [] };
  let block = null;
  for (const entry of entries) {
    const key = keyFor(entry.label);
    if (FORMER_TOP_LABELS.includes(entry.label)) {
      setOnce(value, key, entry.value, errors);
      block = null;
      continue;
    }
    if (entry.label === BLOCK_START_LABEL) {
      block = {};
      value.assumptions.push(block);
    }
    if (!block) {
      errors.push(`${entry.label} outside an ASSUMPTION block`);
      continue;
    }
    setOnce(block, key, key === "spans" ? splitSpans(entry.value) : entry.value, errors);
  }
  return { value, errors };
}

function typeMatches(type, value) {
  if (type === "array") return Array.isArray(value);
  if (type === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
}

function isEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

function checkScalarKeywords(schema, value, at, errors) {
  if (schema.type && !typeMatches(schema.type, value)) errors.push(`${at}: expected ${schema.type}`);
  if (schema.enum && !schema.enum.some((option) => isEqual(option, value))) {
    errors.push(`${at}: must be one of ${schema.enum.join(", ")}`);
  }
  if (Object.hasOwn(schema, "const") && !isEqual(schema.const, value)) errors.push(`${at}: must be ${JSON.stringify(schema.const)}`);
  if (typeof value === "string" && schema.minLength !== undefined && value.length < schema.minLength) {
    errors.push(`${at}: shorter than ${schema.minLength}`);
  }
  if (typeof value === "string" && schema.pattern && !new RegExp(schema.pattern, "u").test(value)) {
    errors.push(`${at}: does not match ${schema.pattern}`);
  }
}

function checkObjectKeywords(schema, value, at, errors) {
  if (!typeMatches("object", value)) return;
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(value, key)) errors.push(`${at}: missing ${key}`);
  }
  const properties = schema.properties ?? {};
  for (const [key, child] of Object.entries(value)) {
    if (properties[key]) {
      errors.push(...validate(properties[key], child, `${at}.${key}`));
      continue;
    }
    if (schema.additionalProperties === false) errors.push(`${at}: unexpected ${key}`);
  }
}

function checkArrayKeywords(schema, value, at, errors) {
  if (!Array.isArray(value)) return;
  if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${at}: fewer than ${schema.minItems} items`);
  if (!schema.items) return;
  value.forEach((item, index) => errors.push(...validate(schema.items, item, `${at}[${index}]`)));
}

function checkComposition(schema, value, at, errors) {
  if (schema.not && validate(schema.not, value, at).length === 0) errors.push(`${at}: must not match ${JSON.stringify(schema.not)}`);
  for (const branch of schema.allOf ?? []) errors.push(...validate(branch, value, at));
  if (!schema.if || validate(schema.if, value, at).length > 0) return;
  if (schema.then) errors.push(...validate(schema.then, value, at));
}

// Minimal JSON Schema subset: the keywords used by assets/*-return.schema.json.
export function validate(schema, value, at = "$") {
  const errors = [];
  checkScalarKeywords(schema, value, at, errors);
  checkObjectKeywords(schema, value, at, errors);
  checkArrayKeywords(schema, value, at, errors);
  checkComposition(schema, value, at, errors);
  return errors;
}

export function parseReturn(kind, text) {
  const schema = loadSchema(kind);
  const parsed = kind === "evaluator" ? parseEvaluator(text) : parseFormer(text);
  const errors = [...parsed.errors, ...validate(schema, parsed.value)];
  return { valid: errors.length === 0, errors, value: parsed.value };
}

function readInput(source) {
  if (source === "-") return fs.readFileSync(0, "utf8");
  if (!fs.existsSync(source)) throw new UsageError(`no such file ${source}`);
  return fs.readFileSync(source, "utf8");
}

function main() {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 2) throw new UsageError("two arguments required");
    const [kind, source] = args;
    if (!SCHEMA_FILES[kind]) throw new UsageError(`kind must be evaluator or former, got ${kind}`);
    const result = parseReturn(kind, readInput(source));
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.valid ? EXIT.valid : EXIT.invalid;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`parse-return: ${error.message}\n${USAGE}`);
    process.exitCode = EXIT.usage;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
