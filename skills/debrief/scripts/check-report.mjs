#!/usr/bin/env node
// Checks a debrief report directory against the mechanical rules in references/report.md before phase 8 marks it complete.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const EXIT = { ok: 0, usage: 1, violations: 3 };

const USAGE = "Usage: check-report.mjs <report dir>";
const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPORT_TEMPLATES = ["master", "questions", "board", "assumptions", "criteria", "context", "state", "history"];
const CHILD_FILES = ["questions.md", "board.md", "assumptions.md", "criteria.md", "context.md", "state.md", "history.md"];
const MASTER_PATTERN = /^debrief-.+\.md$/;
const SIZE_EXEMPT = new Set(["state.md", "history.md", "questions.md"]);
const TOKEN_LIMIT = 1000;
const CHARS_PER_TOKEN = 4;
const INDEX_HEADING = /^##\s+Index\s*$/;
const TEMPLATE_TOKEN = /\{[^{}\n]*\}/g;
const WHEN_MARKER = /\{WHEN\b/;
const TEMPLATE_COMMENT = /<!--\s*Template:/g;
const IGNORED_PATH = /\.tmp[/\\]|\.artifacts[/\\]/;
const BACKTICKED_PATH = /`[^`\n]*[/\\][^`\n]*`|`[^`\s]+\.[A-Za-z0-9]{1,5}`/;
const REPORT_ID = /\b(?:PC|R|A)\d+\b/;
const DONE_ID = /\bD\d+\b/;
const DOUBLE_QUOTED_SPAN = /"[^"\n]*"|“[^”\n]*”/g;
const PERCENTAGE = /\d+(?:\.\d+)?\s?%/;
const SOURCE_CITATION = /¶|§|\bcomment \d+|\bReproSteps\b|[\w.-]+\.[A-Za-z]{1,5}:\d+/i;
const FENCE = /^\s*```/;
const FENCED_REPORT_ID = /\b[RA]\d+\b/;
const FENCED_ANNOTATION = /\b(?:Covers|Origin|Source of truth)\s*:/i;
const SEPARATOR_ROW = /^\|[\s:|-]+\|?\s*$/;
const USER_BASIS = /^user, /;
const UNDERSTANDING_HEADING = "## Understanding";
const PENDING_GROUNDING = /Pending grounding\./;
const UNDERSTANDING_FIELDS = ["Asked", "End goal", "In scope", "Out of scope", "Done looks like", "Goal status", "How sure"];
const DONE_FIELD = /^\s*-\s*\*\*Done looks like:\*\*(?:\s|$)/;
const DONE_SUBBULLET = /^  -\s+/;
const DONE_ITEM = /^  - \*\*D(\d+)\.\*\*\s+\S/;
const GOAL_STATUS_LINE = /^\s*-\s*\*\*Goal status:\*\*\s*(.*?)\s*$/;
const GOAL_STATUS_VALUE = /^(?:confirmed by (?:user|author), \d{4}-\d{2}-\d{2}|sourced: \S.*|unconfirmed, see Q\d+)$/;
const GOAL_END_FIELD = /^\s*\*\*End goal:\*\*\s*\S/;
const GOAL_DONE_ITEM = /^\s*-\s*\*\*D\d+\.\*\*\s+\S/;
const QUESTIONS_PATTERN = /^questions(-\d+)?\.md$/;
const QUESTION_HEADING = /^###\s+Q\d+\s+·\s+\S/;
const QUESTION_START = /^###\s+Q/;
const SECTION_END = /^#{2,3}\s/;
const OPTION_LINE = /^\s*-\s*(?:\*\*)?([A-Z])[.)](?:\*\*)?\s+\S/;
const OTHER_LINE = /^\s*-\s*(?:\*\*)?Other:/;
const RECOMMENDED = /← recommended:\s*\S/g;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 4;
const PATH_EXTENSIONS = "cs|cshtml|vb|js|jsx|ts|tsx|mjs|sql|md|json|py|java|go|rb|php|xml|config|csproj|sln|ya?ml|css|scss|html?|txt|log";
// A bare word ending in .js or .md is usually a product name (Node.js); with a slash in front it is a path.
const BARE_FILE_EXTENSIONS = PATH_EXTENSIONS.replace("|js|", "|").replace("|md|", "|");
// Slash-separated words alone (yes/no/unknown) are prose; a path needs an extension, a leading ./ ~/ / or drive, or a trailing slash.
const QUESTION_PATH = new RegExp([
  String.raw`\x60[^\x60\n]*[/\\][^\x60\n]*\x60`,
  String.raw`(?<![\w.])(?:[\w.-]+[/\\])+[\w.-]+\.(?:${PATH_EXTENSIONS})(?!\w)`,
  String.raw`(?<![\w.])(?:\.{1,2}[/\\]|~[/\\]|[/\\](?=\w)|[A-Za-z]:[/\\])[\w./\\-]+`,
  String.raw`(?<![\w.])(?:[\w.-]+[/\\])+(?=[\s),;]|$)`,
  String.raw`(?<![\w.])[\w-]+\.(?:${BARE_FILE_EXTENSIONS})(?!\w)`,
  String.raw`[\w.-]+\.[A-Za-z]{1,5}:\d+`,
].join("|"), "i");

export function templateTokens(assetsDir = path.join(SCRIPT_DIR, "..", "assets")) {
  const tokens = new Set();
  for (const name of REPORT_TEMPLATES) {
    const text = fs.readFileSync(path.join(assetsDir, `${name}.template.md`), "utf8");
    for (const match of text.matchAll(TEMPLATE_TOKEN)) tokens.add(match[0]);
  }
  return tokens;
}

function readLines(filePath) {
  return fs.readFileSync(filePath, "utf8").replace(/^﻿/, "").replaceAll("\r\n", "\n").split("\n");
}

function violation(file, line, rule, detail) {
  return { file, line, rule, detail };
}

function splitRow(line) {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());
}

function isTableRow(line) {
  return line.trim().startsWith("|") && !SEPARATOR_ROW.test(line.trim());
}

function checkFileSet(files) {
  const violations = [];
  const masters = files.filter((name) => MASTER_PATTERN.test(name));
  if (masters.length !== 1) violations.push(violation("debrief-<id>.md", 0, "file-set", `expected one master page, found ${masters.length}`));
  for (const name of CHILD_FILES) {
    if (!files.includes(name)) violations.push(violation(name, 0, "file-set", "missing"));
  }
  return violations;
}

function checkTemplateRemnants(name, lines, tokens) {
  const violations = [];
  const text = lines.join("\n");
  for (const match of text.matchAll(TEMPLATE_COMMENT)) {
    const line = text.slice(0, match.index).split("\n").length;
    violations.push(violation(name, line, "template-comment", "template comment not deleted"));
  }
  lines.forEach((line, index) => {
    if (WHEN_MARKER.test(line)) violations.push(violation(name, index + 1, "unreplaced-token", "{WHEN …} marker left in"));
    for (const match of line.matchAll(TEMPLATE_TOKEN)) {
      if (tokens.has(match[0]) && !WHEN_MARKER.test(match[0])) violations.push(violation(name, index + 1, "unreplaced-token", match[0]));
    }
  });
  return violations;
}

function checkMasterVocabulary(name, lines) {
  const violations = [];
  const rules = [
    ["master-path", BACKTICKED_PATH],
    ["master-id", REPORT_ID],
    ["master-percentage", PERCENTAGE],
    ["master-ignored-path", IGNORED_PATH],
  ];
  for (const [index, line] of lines.entries()) {
    if (INDEX_HEADING.test(line)) break;
    for (const [rule, pattern] of rules) {
      const match = line.match(pattern);
      if (match) violations.push(violation(name, index + 1, rule, match[0]));
    }
  }
  return violations;
}

function fieldLine(label) {
  return new RegExp(`^\\s*-\\s*\\*\\*${label}:\\*\\*\\s*\\S`);
}

function checkPendingGrounding(name, lines) {
  return lines.flatMap((line, index) => (PENDING_GROUNDING.test(line) ? [violation(name, index + 1, "master-pending", "Pending grounding. left in")] : []));
}

function checkUnderstanding(name, lines) {
  const headings = lines.map((line, index) => ({ line: line.trim(), index })).filter((entry) => entry.line.startsWith("## "));
  const understanding = headings.findIndex((entry) => entry.line === UNDERSTANDING_HEADING);
  if (understanding !== 0) return [violation(name, 0, "master-understanding", "body must open with ## Understanding")];
  const start = headings[understanding].index;
  const end = headings[understanding + 1]?.index ?? lines.length;
  const section = lines.slice(start + 1, end);
  const violations = [];
  let previousIndex = -1;
  for (const label of UNDERSTANDING_FIELDS) {
    const index = section.findIndex((line) => (label === "Done looks like" ? DONE_FIELD.test(line) : fieldLine(label).test(line)));
    if (index === -1) {
      violations.push(violation(name, start + 1, "master-understanding", `missing or empty field ${label}`));
      continue;
    }
    if (index < previousIndex) violations.push(violation(name, start + index + 2, "master-understanding", `field ${label} out of order`));
    previousIndex = index;
  }

  const doneIndex = section.findIndex((line) => DONE_FIELD.test(line));
  if (doneIndex !== -1) {
    const doneIds = [];
    for (let index = doneIndex + 1; index < section.length && DONE_SUBBULLET.test(section[index]); index += 1) {
      doneIds.push(Number(section[index].match(DONE_ITEM)?.[1]));
    }
    const consecutive = doneIds.every((id, index) => id === index + 1);
    if (doneIds.length < 1 || doneIds.length > 5 || !consecutive) {
      violations.push(violation(name, start + doneIndex + 2, "master-done-list", "need 1 to 5 D ids numbered consecutively from D1"));
    }
  }

  const goalIndex = section.findIndex((line) => GOAL_STATUS_LINE.test(line));
  if (goalIndex !== -1) {
    const value = section[goalIndex].match(GOAL_STATUS_LINE)[1];
    if (value && !GOAL_STATUS_VALUE.test(value)) {
      violations.push(violation(name, start + goalIndex + 2, "master-goal-status", "need confirmed by user/author and date, sourced citation, or unconfirmed Q id"));
    }
  }
  return violations;
}

function questionBlocks(lines) {
  const blocks = [];
  let current = null;
  lines.forEach((line, index) => {
    if (QUESTION_START.test(line)) {
      current = { start: index, lines: [line] };
      blocks.push(current);
      return;
    }
    if (current && SECTION_END.test(line)) current = null;
    if (current) current.lines.push(line);
  });
  return blocks;
}

function hasLabel(lines, label) {
  return lines.some((line) => new RegExp(`(?:^|·)\\s*(?:\\*\\*)?${label}:(?:\\*\\*)?\\s*[^\\s·*]`).test(line));
}

function checkOptions(block, flag) {
  const letters = block.lines.map((line) => line.match(OPTION_LINE)?.[1]).filter(Boolean);
  const expected = "ABCD".slice(0, letters.length);
  if (letters.length < MIN_OPTIONS || letters.length > MAX_OPTIONS || letters.join("") !== expected) {
    flag("question-options", `options ${letters.join("") || "none"}; need ${MIN_OPTIONS} to ${MAX_OPTIONS} lettered from A`);
  }
  if (!block.lines.some((line) => OTHER_LINE.test(line))) flag("question-other", "no Other: ___ option");
  const markers = block.lines.flatMap((line) => [...line.matchAll(RECOMMENDED)].map(() => line));
  if (markers.length !== 1) flag("question-recommended", `${markers.length} recommended markers; need exactly 1`);
  if (markers.length === 1 && !OPTION_LINE.test(markers[0])) flag("question-recommended", "recommended marker is not on a lettered option");
}

function checkQuestionText(block, flag) {
  const rules = [["question-path", QUESTION_PATH], ["question-id", REPORT_ID], ["question-ignored-path", IGNORED_PATH]];
  block.lines.forEach((line, offset) => {
    for (const [rule, pattern] of rules) {
      const match = line.match(pattern);
      if (match) flag(rule, match[0], offset);
    }
  });
}

function checkQuestion(name, block) {
  const violations = [];
  const flag = (rule, detail, offset = 0) => violations.push(violation(name, block.start + offset + 1, rule, detail));
  if (!QUESTION_HEADING.test(block.lines[0])) flag("question-heading", "need ### Q<n> · <question>");
  if (!hasLabel(block.lines, "Moves")) flag("question-moves", "no Moves line");
  if (!hasLabel(block.lines, "Who")) flag("question-who", "no Who line");
  if (!hasLabel(block.lines, "Checked")) flag("question-checked", "no non-empty Checked line");
  checkOptions(block, flag);
  checkQuestionText(block, flag);
  return violations;
}

function checkQuestions(name, lines) {
  return questionBlocks(lines).flatMap((block) => checkQuestion(name, block));
}

function checkCriteria(name, lines) {
  const violations = [];
  let inFence = false;
  lines.forEach((line, index) => {
    if (FENCE.test(line)) {
      inFence = !inFence;
      return;
    }
    if (!inFence) return;
    const ignored = line.match(IGNORED_PATH);
    if (ignored) violations.push(violation(name, index + 1, "criteria-ignored-path", ignored[0]));
    const citation = line.match(SOURCE_CITATION);
    if (citation) violations.push(violation(name, index + 1, "criteria-citation", citation[0]));
    const reportId = line.match(FENCED_REPORT_ID);
    if (reportId) violations.push(violation(name, index + 1, "criteria-report-id", reportId[0]));
    const annotation = line.match(FENCED_ANNOTATION);
    if (annotation) violations.push(violation(name, index + 1, "criteria-annotation", annotation[0]));
  });
  return violations;
}

function checkBoard(name, lines) {
  const violations = [];
  lines.forEach((line, index) => {
    if (!isTableRow(line)) return;
    const cells = splitRow(line);
    const doneId = line.replace(DOUBLE_QUOTED_SPAN, "").match(DONE_ID);
    if (doneId) violations.push(violation(name, index + 1, "board-done-id", doneId[0]));
    if (/^PC\d+/.test(cells[0])) violations.push(violation(name, index + 1, "board-pc-row", cells[0]));
    const empty = cells.findIndex((cell) => cell === "");
    if (empty >= 0) violations.push(violation(name, index + 1, "board-empty-cell", `column ${empty + 1}`));
  });
  return violations;
}

function ledgerColumns(cells) {
  const lower = cells.map((cell) => cell.toLowerCase());
  return { status: lower.indexOf("status"), testRun: lower.indexOf("test run"), basis: lower.indexOf("basis") };
}

function checkAssumptions(name, lines) {
  const violations = [];
  let columns = null;
  lines.forEach((line, index) => {
    if (!line.trim().startsWith("|")) {
      columns = null;
      return;
    }
    if (SEPARATOR_ROW.test(line.trim())) return;
    const cells = splitRow(line);
    if (!columns) {
      const found = ledgerColumns(cells);
      columns = found.status >= 0 && found.testRun >= 0 && found.basis >= 0 ? found : { skip: true };
      return;
    }
    if (columns.skip || cells[columns.status]?.toLowerCase() !== "holds") return;
    const testRun = (cells[columns.testRun] ?? "").toLowerCase();
    const userSettled = USER_BASIS.test(cells[columns.basis] ?? "");
    if (testRun === "none" && !userSettled) {
      violations.push(violation(name, index + 1, "holds-without-test", cells[0]));
    }
  });
  return violations;
}

function checkSize(name, text) {
  if (SIZE_EXEMPT.has(name)) return [];
  const tokens = Math.ceil(text.length / CHARS_PER_TOKEN);
  if (tokens <= TOKEN_LIMIT) return [];
  return [violation(name, 0, "size", `about ${tokens} tokens; limit ${TOKEN_LIMIT}`)];
}

function checkFile(directory, name, tokens) {
  const lines = readLines(path.join(directory, name));
  const violations = [...checkTemplateRemnants(name, lines, tokens), ...checkSize(name, lines.join("\n"))];
  if (MASTER_PATTERN.test(name)) violations.push(...checkUnderstanding(name, lines), ...checkPendingGrounding(name, lines), ...checkMasterVocabulary(name, lines));
  if (QUESTIONS_PATTERN.test(name)) violations.push(...checkQuestions(name, lines));
  if (name === "criteria.md") violations.push(...checkCriteria(name, lines));
  if (/^board(-\d+)?\.md$/.test(name)) violations.push(...checkBoard(name, lines));
  if (name === "assumptions.md") violations.push(...checkAssumptions(name, lines));
  return violations;
}

function checkGoalQuestion(masterName, masterLines, questionsLines) {
  const statusIndex = masterLines.findIndex((line) => /^\s*-\s*\*\*Goal status:\*\*\s*unconfirmed, see Q\d+\s*$/.test(line));
  if (statusIndex === -1) return [];
  const id = masterLines[statusIndex].match(/unconfirmed, see Q(\d+)/)[1];
  const expected = `### Q${id} · Goal: <question>`;
  if (questionsLines) {
    let inOpen = false;
    for (const [index, line] of questionsLines.entries()) {
      const trimmed = line.trim();
      if (/^##\s+Open\s*$/.test(trimmed)) {
        inOpen = true;
        continue;
      }
      if (inOpen && /^##\s/.test(trimmed)) break;
      if (!inOpen || !QUESTION_START.test(line)) continue;
      const heading = new RegExp(`^###\\s+Q${id}\\s+·\\s+Goal:\\s+\\S`);
      if (!heading.test(line)) {
        return [violation("questions.md", index + 1, "goal-question-first", `first open question must be ${expected}`)];
      }
      const block = questionBlocks(questionsLines).find((candidate) => candidate.start === index);
      const violations = [];
      if (!block.lines.some((blockLine) => GOAL_END_FIELD.test(blockLine))) {
        violations.push(violation("questions.md", index + 1, "goal-question-end-goal", "goal block needs a non-empty End goal field"));
      }
      if (!block.lines.some((blockLine) => GOAL_DONE_ITEM.test(blockLine))) {
        violations.push(violation("questions.md", index + 1, "goal-question-done-list", "goal block needs at least one D condition"));
      }
      return violations;
    }
  }
  return [violation(masterName, statusIndex + 1, "goal-question-first", `${expected} missing from questions.md`)];
}

export function checkReport(directory, tokens = templateTokens()) {
  const files = fs.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();
  const violations = [...checkFileSet(files)];
  for (const name of files) violations.push(...checkFile(directory, name, tokens));
  const master = files.find((name) => MASTER_PATTERN.test(name));
  if (master) {
    const questions = files.includes("questions.md") ? readLines(path.join(directory, "questions.md")) : null;
    violations.push(...checkGoalQuestion(master, readLines(path.join(directory, master)), questions));
  }
  return { ok: violations.length === 0, violations };
}

function main() {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !fs.existsSync(args[0]) || !fs.statSync(args[0]).isDirectory()) {
    console.error(`check-report: a report directory is required\n${USAGE}`);
    process.exitCode = EXIT.usage;
    return;
  }
  const result = checkReport(args[0]);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.ok ? EXIT.ok : EXIT.violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
