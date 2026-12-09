#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";

const REFERENCE_ROOTS = "(?:references|presets|templates|assets|scripts|domains|subagents)";
const BACKTICK_REFERENCE_PATTERN = new RegExp("`((?:\\./)?" + REFERENCE_ROOTS + "/[^`]+)`", "g");
const MARKDOWN_LINK_PATTERN = /\[[^\]]*\]\(\s*(<[^>]+>|[^\s)]+)(?:\s+[^)]*)?\)/g;
const REFERENCE_PREFIX_PATTERN = new RegExp(`^(?:\\./)?${REFERENCE_ROOTS}/`);
const EXTERNAL_PATH_PATTERN = /(~\/\.claude|\.claude[\\/]skills|(?<![A-Za-z0-9+.-])[A-Za-z]:[\\/]|\/Users\/|\/home\/|\/tmp\/)/;
const SKILL_FIRST_ARTIFACT_PATTERN = /(?:~\/)?\.artifacts\/<skill>\/<scope>\//;
const NAME_PATTERN = /^[a-z0-9-]{1,64}$/;
const FRONTMATTER_FIELDS = new Set(["name", "description", "argument-hint", "metadata", "hooks"]);
const DESCRIPTION_WORD_WARNING = 40;
const SKILL_LINE_WARNING = 160;
const REFERENCE_LINE_WARNING = 250;

function read(filePath) {
  return fs.readFileSync(filePath, "utf8").replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
}

function walk(root) {
  const files = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (["evals", "node_modules", ".git"].includes(entry.name)) continue;
    const target = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...walk(target));
    if (entry.isFile()) files.push(target);
  }
  return files;
}

function relative(root, filePath) {
  return path.relative(root, filePath).replaceAll(path.sep, "/");
}

function parseQuotedValue(field, value, errors) {
  const quote = value[0];
  const pattern = quote === '"' ? /^"(?:[^"\\]|\\.)*"$/ : /^'(?:[^']|'')*'$/;
  if (!pattern.test(value)) {
    errors.push(`SKILL.md: malformed quoted value for ${field}`);
    return null;
  }
  const unquoted = value.slice(1, -1);
  return quote === "'" ? unquoted.replaceAll("''", "'") : unquoted;
}

function parseFrontmatterValue(field, value, metadata) {
  if (/^[|>]/.test(value)) {
    if (field === "description") {
      metadata.warnings.push("SKILL.md: block-scalar description present but not validated");
      metadata.unvalidated.add(field);
      return value;
    }
    metadata.errors.push(`SKILL.md: block scalars are unsupported for ${field}; use a single-line value`);
    return null;
  }
  if (/^['"]/.test(value)) return parseQuotedValue(field, value, metadata.errors);
  if (/^[{[]/.test(value) || /:\s/.test(value) || /^[-?]\s/.test(value)) {
    metadata.errors.push(`SKILL.md: unsupported mapping or sequence shape for ${field}; use a single-line scalar or quote prose containing ': '`);
    return null;
  }
  return value;
}

function parseMetadataLine(line, metadata) {
  const match = line.match(/^  ([A-Za-z][A-Za-z0-9-]*):[\t ]*(.*)$/);
  if (!match) {
    metadata.errors.push("SKILL.md: unsupported mapping shape in metadata; use two-space-indented single-line scalar entries");
    return;
  }
  const [, field, rawValue] = match;
  const value = rawValue.trim();
  if (!value) {
    metadata.errors.push(`SKILL.md: unsupported mapping shape for metadata.${field}; use a single-line scalar`);
    return;
  }
  const parsed = parseFrontmatterValue(`metadata.${field}`, value, metadata);
  if (parsed !== null) metadata.fields.metadata[field] = parsed;
}

function parseFrontmatterLine(line, metadata, seen) {
  if (!line.trim() || line.trimStart().startsWith("#")) return false;
  const match = line.match(/^([A-Za-z][A-Za-z0-9-]*):[\t ]*(.*)$/);
  if (!match) {
    metadata.errors.push("SKILL.md: unsupported mapping shape in frontmatter; use single-line scalar fields");
    return false;
  }
  const [, field, rawValue] = match;
  const blockScalar = /^[|>]/.test(rawValue.trim());
  if (!FRONTMATTER_FIELDS.has(field)) {
    metadata.warnings.push(`SKILL.md: unknown frontmatter field ${field}; ignoring it`);
    return blockScalar;
  }
  if (seen.has(field)) {
    metadata.errors.push(`SKILL.md: duplicate frontmatter field ${field}`);
    return false;
  }
  seen.add(field);
  if (field === "hooks") {
    if (rawValue.trim()) {
      metadata.errors.push("SKILL.md: hooks frontmatter block requires an empty inline value");
      return false;
    }
    metadata.warnings.push("SKILL.md: hooks frontmatter block is harness-specific; not validated");
    return "hooks";
  }
  if (field === "metadata") {
    if (rawValue.trim()) {
      metadata.errors.push("SKILL.md: unsupported mapping shape in frontmatter; metadata must contain indented single-line scalar entries");
      return false;
    }
    metadata.fields.metadata = {};
    return "metadata";
  }
  const value = parseFrontmatterValue(field, rawValue.trim(), metadata);
  if (value !== null) metadata.fields[field] = value;
  return blockScalar;
}

function frontmatter(text) {
  const metadata = { fields: {}, end: -1, errors: [], warnings: [], unvalidated: new Set(), seen: new Set() };
  const lines = text.split("\n");
  if (lines[0] !== "---") return metadata;
  const end = lines.indexOf("---", 1);
  if (end === -1) return metadata;
  metadata.end = end;
  const seen = metadata.seen;
  let blockScalar = false;
  let metadataBlock = false;
  let hooksBlock = false;
  let metadataEntries = 0;
  for (const line of lines.slice(1, end)) {
    if (hooksBlock && (!line.trim() || /^ {2}/.test(line))) continue;
    hooksBlock = false;
    if (blockScalar && (!line.trim() || /^\s/.test(line))) continue;
    if (metadataBlock && (!line.trim() || line.trimStart().startsWith("#"))) continue;
    if (metadataBlock && /^\s/.test(line)) {
      metadataEntries += 1;
      parseMetadataLine(line, metadata);
      continue;
    }
    if (metadataBlock && metadataEntries === 0) {
      metadata.errors.push("SKILL.md: metadata requires at least one indented entry");
    }
    metadataBlock = false;
    const mode = parseFrontmatterLine(line, metadata, seen);
    metadataBlock = mode === "metadata";
    hooksBlock = mode === "hooks";
    blockScalar = mode === true;
  }
  if (metadataBlock && metadataEntries === 0) {
    metadata.errors.push("SKILL.md: metadata requires at least one indented entry");
  }
  return metadata;
}

function checkFrontmatter(metadata, findings, root) {
  findings.errors.push(...metadata.errors);
  findings.warnings.push(...metadata.warnings);
  if (metadata.end === -1) {
    findings.errors.push("SKILL.md: valid YAML frontmatter is required");
    return;
  }
  const { name, description } = metadata.fields;
  if (!name && !metadata.seen.has("name")) findings.errors.push("SKILL.md: name is required");
  if (name && !NAME_PATTERN.test(name)) {
    findings.errors.push("SKILL.md: name must match ^[a-z0-9-]{1,64}$");
  }
  if (name && path.basename(root) !== name) {
    findings.warnings.push(`SKILL.md: directory ${path.basename(root)} does not match frontmatter name ${name}`);
  }
  if (!description) {
    if (!metadata.seen.has("description")) findings.errors.push("SKILL.md: description is required");
    return;
  }
  if (metadata.unvalidated.has("description")) return;
  const sentences = (description.match(/[.!?](?=\s|$)/g) || []).length;
  const words = description.trim().split(/\s+/).length;
  if (sentences > 2) findings.warnings.push("SKILL.md: description exceeds two sentences");
  if (words > DESCRIPTION_WORD_WARNING) {
    findings.warnings.push(`SKILL.md: description has ${words} words; keep only invocation guidance`);
  }
}

function referenceTargets(text) {
  const targets = [];
  for (const match of text.matchAll(BACKTICK_REFERENCE_PATTERN)) targets.push(match[1]);
  for (const match of text.matchAll(MARKDOWN_LINK_PATTERN)) {
    const target = match[1].replace(/^<|>$/g, "");
    if (REFERENCE_PREFIX_PATTERN.test(target)) targets.push(target);
  }
  return targets;
}

function normalizeReference(reference) {
  return reference
    .split("#")[0]
    .replace(/:\d+(?:-\d+)?$/, "")
    .replace(/^\.\//, "");
}

function isInside(root, target) {
  const relativePath = path.relative(root, target);
  return relativePath !== ".." && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath);
}

function checkReference(reference, source, context) {
  const target = normalizeReference(reference);
  if (!target || /[<>*]/.test(target)) return;
  const resolved = path.resolve(context.root, target);
  if (!isInside(context.root, resolved)) {
    context.findings.errors.push(`${source}: bundled reference ${reference} resolves outside the skill`);
    return;
  }
  if (!fs.existsSync(resolved)) {
    context.findings.errors.push(`${source}: missing bundled reference ${reference}`);
    return;
  }
  if (!fs.statSync(resolved).isFile()) {
    context.findings.errors.push(`${source}: bundled reference ${reference} is not a regular file`);
  }
}

function checkReferences(filePath, text, context) {
  const source = relative(context.root, filePath);
  for (const reference of referenceTargets(text)) checkReference(reference, source, context);
}

function checkPortability(filePath, text, context) {
  const source = relative(context.root, filePath);
  if (EXTERNAL_PATH_PATTERN.test(text)) {
    context.findings.warnings.push(`${source}: contains a possible machine- or harness-specific path`);
  }
  if (SKILL_FIRST_ARTIFACT_PATTERN.test(text)) {
    context.findings.errors.push(`${source}: use .artifacts/<scope>/<skill>/, not skill-first artifact paths`);
  }
  if (!context.skillName || !NAME_PATTERN.test(context.skillName)) return;
  const literalPath = new RegExp(`(?:~/)?\\.artifacts/${context.skillName}/([a-z0-9][a-z0-9._-]*)`, "gi");
  for (const match of text.matchAll(literalPath)) {
    if (match[1].toLowerCase() === context.skillName.toLowerCase()) {
      context.findings.warnings.push(`${source}: artifact path ${match[0]} is ambiguous; confirm scope-first order`);
    } else {
      context.findings.errors.push(`${source}: use .artifacts/<scope>/${context.skillName}/, not ${match[0]}`);
    }
  }
}

function templateLines(root) {
  const templatePath = path.join(root, "assets", "SKILL.template.md");
  if (!fs.existsSync(templatePath)) return new Set();
  return new Set(
    read(templatePath)
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /<[^>]+>/.test(line) || line.startsWith("<!--") || line.startsWith("# Optional:")),
  );
}

function checkTemplateRemnants(text, context) {
  for (const line of text.split("\n")) {
    const candidate = line.trim();
    if (context.templateLines.has(candidate)) {
      context.findings.warnings.push(`SKILL.md: unresolved template remnant: ${candidate}`);
    }
  }
}

function checkDensity(filePath, text, context) {
  const source = relative(context.root, filePath);
  const lines = text.split("\n").length;
  const limit = source === "SKILL.md" ? SKILL_LINE_WARNING : REFERENCE_LINE_WARNING;
  if (lines > limit) context.findings.warnings.push(`${source}: ${lines} lines; inspect the loading path for removable text`);
  const dashes = (text.match(/[—–]/g) || []).length;
  if (dashes > 0) context.findings.warnings.push(`${source}: contains ${dashes} em or en dashes`);
}

function checkScripts(root, files, findings) {
  const scripts = files.filter((file) => file.endsWith(".mjs") && !file.endsWith(".test.mjs"));
  for (const script of scripts) {
    const testPath = script.replace(/\.mjs$/, ".test.mjs");
    if (!fs.existsSync(testPath)) {
      findings.warnings.push(`${relative(root, script)}: no matching test file; assess whether deterministic tests are needed`);
    }
  }
}

function checkSkill(root) {
  const findings = { errors: [], warnings: [] };
  const entry = path.join(root, "SKILL.md");
  if (!fs.existsSync(entry)) {
    return { errors: ["SKILL.md: file is required"], warnings: [] };
  }
  const metadata = frontmatter(read(entry));
  checkFrontmatter(metadata, findings, root);
  const files = walk(root);
  const markdown = files.filter((file) => file.endsWith(".md"));
  const context = { root, findings, skillName: metadata.fields.name, templateLines: templateLines(root) };
  for (const file of markdown) {
    const text = read(file);
    checkReferences(file, text, context);
    checkPortability(file, text, context);
    checkDensity(file, text, context);
    if (file === entry) checkTemplateRemnants(text, context);
  }
  checkScripts(root, files, findings);
  return findings;
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw new Error("Usage: check.mjs <skill-path>");
  const root = path.resolve(args[0]);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error(`Skill directory does not exist: ${root}`);
  }
  const findings = checkSkill(root);
  console.log(JSON.stringify(findings, null, 2));
  if (findings.errors.length > 0) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  console.error(`skill-check: ${error.message}`);
  process.exitCode = 1;
}
