#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const RULE = Object.freeze({
  externalLink: "external-link",
  externalScript: "external-script",
  cssImport: "css-import",
  remoteUrl: "remote-url",
  network: "network",
  storage: "storage",
  placeholder: "placeholder",
  chromeBlock: "chrome-block",
  protoBar: "proto-bar",
});
const LINE_RULES = [
  { rule: RULE.externalLink, pattern: /<link\b/i },
  { rule: RULE.cssImport, pattern: /@import/i },
  { rule: RULE.remoteUrl, pattern: /url\(\s*['"]?(?:https?:|\/\/)/i },
  { rule: RULE.remoteUrl, pattern: /\b(?:src|srcset|poster|data|action|xlink:href)\s*=\s*["']?\s*(?:https?:|\/\/)|<(?:image|use)\b[^>]*\bhref\s*=\s*["']?\s*(?:https?:|\/\/)/i },
  { rule: RULE.network, pattern: /fetch\s*\(|XMLHttpRequest|WebSocket|EventSource|navigator\.sendBeacon|import\s*\(|\bimport\b[^;\n]*\bfrom\s*["'](?:https?:|\/\/)|new\s+(?:Shared)?Worker\s*\(/ },
  { rule: RULE.storage, pattern: /localStorage|sessionStorage|indexedDB/ },
  { rule: RULE.placeholder, pattern: /<!--\s*PROTOTYPE_(?:HEAD|STYLES|BODY|SCRIPTS)\s*-->|\{\{TITLE\}\}/ },
];
const EXTERNAL_SCRIPT_PATTERN = /<script\b[^>]*\bsrc\s*=/gi;
const CLASS_ATTRIBUTE_PATTERN = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const MAX_ERROR_TEXT = 120;
const CHROME_MARKER = "PROTOTYPE CHROME ONLY";
const PROTO_BAR_CLASS = "proto-bar";
const USAGE = "Usage: prototype.mjs check <file> | prototype.mjs next <dir> <feature> <artifact>";

function lineErrors(line, lineNumber) {
  const text = line.trim().slice(0, MAX_ERROR_TEXT);
  return LINE_RULES.filter(({ pattern }) => pattern.test(line))
    .map(({ rule }) => ({ rule, line: lineNumber, text }));
}

function hasProtoBar(text) {
  for (const match of text.matchAll(CLASS_ATTRIBUTE_PATTERN)) {
    const classes = match[1] ?? match[2] ?? match[3];
    if (classes.split(/\s+/).includes(PROTO_BAR_CLASS)) return true;
  }
  return false;
}

export function checkHtml(text) {
  const lines = text.split(/\r\n|\n|\r/);
  const errors = lines.flatMap((line, index) => lineErrors(line, index + 1));
  for (const match of text.matchAll(EXTERNAL_SCRIPT_PATTERN)) {
    const line = text.slice(0, match.index).split(/\r\n|\n|\r/).length;
    errors.push({ rule: RULE.externalScript, line, text: lines[line - 1].trim().slice(0, MAX_ERROR_TEXT) });
  }
  if (!text.includes(CHROME_MARKER)) {
    errors.push({ rule: RULE.chromeBlock, line: 1, text: lines[0].trim().slice(0, MAX_ERROR_TEXT) });
  }
  if (!hasProtoBar(text)) {
    errors.push({ rule: RULE.protoBar, line: 1, text: lines[0].trim().slice(0, MAX_ERROR_TEXT) });
  }
  return errors;
}

function validateName(value, label) {
  if (!NAME_PATTERN.test(value)) {
    throw new Error(`${label} must contain lowercase letters, numbers, and single hyphens`);
  }
}

export function nextRound(names, feature, artifact) {
  validateName(feature, "feature");
  validateName(artifact, "artifact");
  const filePattern = new RegExp(`^${feature}-${artifact}-r(\\d+)(?:-[a-z0-9-]+)?\\.html$`, "i");
  let maximum = 0;
  for (const name of names) {
    const match = name.match(filePattern);
    if (match) maximum = Math.max(maximum, Number(match[1]));
  }
  const round = maximum + 1;
  return { round, name: `${feature}-${artifact}-r${round}.html` };
}

function runCheck(filePath) {
  let text;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    throw new Error(`Cannot read ${filePath}: ${error.message}`);
  }
  const errors = checkHtml(text);
  console.log(JSON.stringify({ file: filePath, ok: errors.length === 0, errors }));
  if (errors.length > 0) process.exitCode = 1;
}

function listFiles(directory) {
  try {
    return fs.readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw new Error(`Cannot list ${directory}: ${error.message}`);
  }
}

function runNext(directory, feature, artifact) {
  console.log(JSON.stringify(nextRound(listFiles(directory), feature, artifact)));
}

function main() {
  const [command, ...args] = process.argv.slice(2);
  if (command === "check" && args.length === 1) return runCheck(args[0]);
  if (command === "next" && args.length === 3) return runNext(args[0], args[1], args[2]);
  throw new Error(USAGE);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`ERROR: ${error.message}`);
    process.exitCode = 2;
  }
}
