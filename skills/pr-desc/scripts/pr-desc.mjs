#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";

const EXIT_OK = 0;
const EXIT_ERROR = 1;
const EXIT_NEGATIVE = 2;
const MAX_GIT_OUTPUT = 64 * 1024 * 1024;
const GITHUB_DEFAULTS = [
  ".github/pull_request_template.md",
  "docs/pull_request_template.md",
  "pull_request_template.md",
];
const AZURE_LOCATIONS = [".azuredevops/", ".vsts/", "docs/", ""];
const AZURE_BRANCH_DIRECTORY = "pull_request_template/branches/";
const IMAGE_PATTERN = /(!\[[^\]]*\]\(\s*)(<[^>\n]+>|[^)\s]+)([^)]*\))/g;
const PLACEHOLDER_PATTERN = /\{[^{}\r\n]+\}|<[a-z][a-z -]*>/g;
const HTML_TAGS = new Set((
  "a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code "
  + "col colgroup data datalist dd del details dfn dialog div dl dt em embed fieldset figcaption figure footer "
  + "form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main "
  + "map mark menu meta meter nav noscript object ol optgroup option output p picture pre progress q rp rt ruby "
  + "s samp script section select slot small source span strong style sub summary sup table tbody td template "
  + "textarea tfoot th thead time title tr track u ul var video wbr"
).split(" "));

class UsageError extends Error {}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function success(result) {
  return { result, exitCode: EXIT_OK };
}

function negative(result) {
  return { result, exitCode: EXIT_NEGATIVE };
}

function parseArgs(argv, valueFlags, repeatedFlags = new Map()) {
  const options = {};
  const positionals = [];
  for (const flag of repeatedFlags.values()) options[flag] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (valueFlags.has(argument)) {
      options[valueFlags.get(argument)] = optionValue(argv, index, argument);
      index += 1;
    } else if (repeatedFlags.has(argument)) {
      options[repeatedFlags.get(argument)].push(optionValue(argv, index, argument));
      index += 1;
    } else if (argument.startsWith("--")) {
      throw new UsageError(`unknown option ${argument}`);
    } else {
      positionals.push(argument);
    }
  }
  return { options, positionals };
}

function optionValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
  return value;
}

function requirePositionals(parsed, count, usage) {
  if (parsed.positionals.length !== count) throw new UsageError(usage);
  return parsed.positionals;
}

function gitText(args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: MAX_GIT_OUTPUT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function gitBytes(args) {
  return execFileSync("git", args, {
    encoding: "buffer",
    maxBuffer: MAX_GIT_OUTPUT,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

function scope(argv) {
  const parsed = parseArgs(argv, new Map());
  const [branch] = requirePositionals(parsed, 1, "scope needs <branch>");
  const slug = branch === "HEAD" || branch === ""
    ? `detached-${gitText(["rev-parse", "--short", "HEAD"]).trim()}`
    : branch.replace(/[\\/]/g, "-");
  const dir = `.artifacts/${slug}/pr-desc`;
  const ignored = pathIsIgnored(`${dir}/probe`);
  const result = { slug, dir, ignored };
  return ignored ? success(result) : negative(result);
}

function pathIsIgnored(probe) {
  try {
    gitText(["check-ignore", "-q", probe]);
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw error;
  }
}

function decodeText(bytes) {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return bytes.subarray(2).toString("utf16le");
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return bytes.subarray(3).toString("utf8");
  }
  return bytes.toString("utf8");
}

function readTextFile(filePath) {
  return decodeText(fs.readFileSync(filePath));
}

function decodedBytes(bytes) {
  return Buffer.from(decodeText(bytes), "utf8");
}

function hashFiles(argv) {
  const parsed = parseArgs(argv, new Map());
  if (parsed.positionals.length === 0) throw new UsageError("hash needs at least one <file>");
  return success({
    files: parsed.positionals.map((filePath) => ({
      path: filePath,
      sha256: sha256(fs.readFileSync(filePath)),
    })),
  });
}

function classify(argv) {
  const parsed = parseArgs(argv, new Map([
    ["--field", "field"],
    ["--template", "template"],
    ["--published", "published"],
  ]));
  const [bodyFile] = requirePositionals(parsed, 1, "classify needs <body-file>");
  const sourceBytes = fs.readFileSync(bodyFile);
  const bodyBytes = parsed.options.field ? jsonField(sourceBytes, parsed.options.field) : sourceBytes;
  const body = decodeText(bodyBytes);
  const bodyHash = sha256(bodyBytes);
  if (body.trim() === "") return success({ class: "empty", sha256: bodyHash });
  if (parsed.options.template) {
    const template = readTextFile(parsed.options.template);
    if (normalizeTemplate(body) === normalizeTemplate(template)) {
      return success({ class: "native", sha256: bodyHash });
    }
  }
  const classification = bodyHash === parsed.options.published?.toLowerCase() ? "published" : "external";
  return success({ class: classification, sha256: bodyHash });
}

function normalizeTemplate(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trimEnd();
}

function discover(argv) {
  const parsed = parseArgs(argv, new Map([
    ["--ref", "ref"],
    ["--target", "target"],
  ]));
  const [provider] = requirePositionals(parsed, 1, "discover needs <github|azure-devops>");
  if (!parsed.options.ref) throw new UsageError("discover needs --ref <ref>");
  if (provider !== "github" && provider !== "azure-devops") throw new UsageError(`unknown provider ${provider}`);
  const listing = gitText(["ls-tree", "-r", "--name-only", "-z", parsed.options.ref, "--"]);
  const paths = listing.split("\0").filter(Boolean);
  const selection = provider === "github"
    ? selectGithub(paths)
    : selectAzure(paths, parsed.options.target);
  return discoveryOutcome(parsed.options.ref, selection);
}

function selectGithub(paths) {
  const candidates = GITHUB_DEFAULTS.flatMap((candidate) => (
    paths.filter((filePath) => filePath.toLowerCase() === candidate)
  ));
  return {
    candidates,
    selected: candidates.length === 1 ? candidates[0] : null,
    ambiguous: candidates.length > 1,
  };
}

function selectAzure(paths, target) {
  const eligible = paths.map(azureCandidate).filter(Boolean);
  const targetBranch = target?.replace(/^refs\/heads\//i, "");
  const matchingBranches = targetBranch
    ? eligible.filter((candidate) => candidate.branch && branchMatches(candidate.branch, targetBranch))
    : [];
  if (matchingBranches.length > 0) return selectAzureBranch(eligible, matchingBranches);
  return selectAzureDefault(eligible);
}

function azureCandidate(filePath) {
  const lowerPath = filePath.toLowerCase();
  const location = AZURE_LOCATIONS.find((prefix) => prefix && lowerPath.startsWith(prefix)) ?? "";
  const relative = lowerPath.slice(location.length);
  if (relative === "pull_request_template.md" || relative === "pull_request_template.txt") {
    return { path: filePath, location, branch: null };
  }
  if (!relative.startsWith(AZURE_BRANCH_DIRECTORY)) return null;
  const branchFile = relative.slice(AZURE_BRANCH_DIRECTORY.length);
  if (!branchFile) return null;
  return { path: filePath, location, branch: branchFile.replace(/\.(md|txt)$/, "") };
}

function branchMatches(branch, target) {
  const normalizedTarget = target.toLowerCase();
  return normalizedTarget === branch || normalizedTarget.startsWith(`${branch}/`);
}

function selectAzureBranch(eligible, matches) {
  const specificity = Math.max(...matches.map((candidate) => candidate.branch.length));
  const mostSpecific = matches.filter((candidate) => candidate.branch.length === specificity);
  const location = Math.min(...mostSpecific.map((candidate) => AZURE_LOCATIONS.indexOf(candidate.location)));
  const selected = mostSpecific.filter((candidate) => candidate.location === AZURE_LOCATIONS[location]);
  return {
    candidates: eligible.map((candidate) => candidate.path),
    selected: selected.length === 1 ? selected[0].path : null,
    ambiguous: selected.length > 1,
  };
}

function selectAzureDefault(eligible) {
  for (const location of AZURE_LOCATIONS) {
    const defaults = eligible.filter((candidate) => candidate.branch === null && candidate.location === location);
    if (defaults.length === 1) return azureSelection(eligible, defaults[0].path);
    if (defaults.length > 1) return ambiguousAzureSelection(eligible);
  }
  return azureSelection(eligible, null);
}

function azureSelection(eligible, selected) {
  return { candidates: eligible.map((candidate) => candidate.path), selected, ambiguous: false };
}

function ambiguousAzureSelection(eligible) {
  return { candidates: eligible.map((candidate) => candidate.path), selected: null, ambiguous: true };
}

function discoveryOutcome(ref, selection) {
  if (!selection.selected || selection.ambiguous) {
    const result = { template: null, sha256: null, candidates: selection.candidates };
    return selection.ambiguous ? negative(result) : success(result);
  }
  const contents = gitBytes(["show", `${ref}:${selection.selected}`, "--"]);
  return success({
    template: selection.selected,
    sha256: sha256(contents),
    candidates: selection.candidates,
  });
}

function lint(argv) {
  const parsed = parseArgs(argv, new Map([
    ["--template", "template"],
    ["--max", "max"],
  ]));
  const [draftFile] = requirePositionals(parsed, 1, "lint needs <draft>");
  const body = readTextFile(draftFile);
  const findings = contentFindings(body);
  if (parsed.options.template) {
    findings.push(...templateFindings(body, readTextFile(parsed.options.template)));
  }
  if (parsed.options.max !== undefined) {
    const maximum = nonNegativeInteger(parsed.options.max, "--max");
    if (body.length > maximum) {
      findings.push({
        rule: "PROVIDER",
        line: null,
        text: `description has ${body.length} characters; maximum is ${maximum}`,
      });
    }
  }
  const result = { chars: body.length, findings };
  return findings.length > 0 ? negative(result) : success(result);
}

function nonNegativeInteger(value, flag) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new UsageError(`${flag} must be a non-negative integer`);
  return number;
}

function contentFindings(body) {
  const findings = [];
  const codeFreeBody = maskMarkdownCode(body);
  for (const match of codeFreeBody.matchAll(/<!--/g)) {
    findings.push({ rule: "TEMPLATE", line: lineAt(body, match.index), text: "HTML comment remains" });
  }
  const visibleBody = maskHtmlComments(codeFreeBody);
  for (const match of visibleBody.matchAll(PLACEHOLDER_PATTERN)) {
    if (isKnownHtmlTag(match[0])) continue;
    findings.push({
      rule: "TEMPLATE",
      line: lineAt(body, match.index),
      text: `unfilled placeholder: ${match[0]}`,
    });
  }
  return findings;
}

function maskMarkdownCode(text) {
  let fence = null;
  let listContinuation = false;
  return text.split(/(?<=\n)/).map((line) => {
    const content = line.replace(/\r?\n$/, "");
    const ending = line.slice(content.length);
    if (fence) {
      if (closesFence(content, fence)) fence = null;
      return " ".repeat(content.length) + ending;
    }
    const opening = content.match(/^ {0,3}(`{3,}|~{3,})/);
    if (opening) {
      fence = { character: opening[1][0], length: opening[1].length };
      return " ".repeat(content.length) + ending;
    }
    const listItem = /^ {0,3}(?:[-+*]|\d+[.)])[ \t]+/.test(content);
    if (listItem) listContinuation = true;
    if (content.trim() !== "" && !/^ {2,}/.test(content) && !listItem) listContinuation = false;
    if (!listContinuation && /^(?: {4,}|\t)/.test(content)) {
      return " ".repeat(content.length) + ending;
    }
    return maskInlineCode(content) + ending;
  }).join("");
}

function closesFence(line, fence) {
  const match = line.match(/^ {0,3}(`+|~+)[ \t]*$/);
  return match !== null
    && match[1][0] === fence.character
    && match[1].length >= fence.length;
}

function maskInlineCode(line) {
  let masked = "";
  let cursor = 0;
  while (cursor < line.length) {
    const start = line.indexOf("`", cursor);
    if (start < 0) break;
    const length = backtickRunLength(line, start);
    const closing = closingBackticks(line, start + length, length);
    if (closing < 0) {
      masked += line.slice(cursor, start + length);
      cursor = start + length;
      continue;
    }
    masked += line.slice(cursor, start) + " ".repeat(closing + length - start);
    cursor = closing + length;
  }
  return masked + line.slice(cursor);
}

function backtickRunLength(line, start) {
  let end = start;
  while (line[end] === "`") end += 1;
  return end - start;
}

function closingBackticks(line, start, length) {
  let cursor = start;
  while (cursor < line.length) {
    const index = line.indexOf("`", cursor);
    if (index < 0) return -1;
    const runLength = backtickRunLength(line, index);
    if (runLength === length) return index;
    cursor = index + runLength;
  }
  return -1;
}

function isKnownHtmlTag(placeholder) {
  return placeholder.startsWith("<") && HTML_TAGS.has(placeholder.slice(1, -1));
}

function maskHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, (comment) => comment.replace(/[^\n]/g, " "));
}

function lineAt(text, index) {
  return text.slice(0, index).split("\n").length;
}

function markdownHeadings(text) {
  const lines = maskHtmlComments(maskMarkdownCode(text)).split(/\r?\n/);
  const headings = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^(#{1,6})[ \t]+(.+?)[ \t]*$/);
    if (!match) continue;
    headings.push({
      text: match[2].replace(/[ \t]+#+[ \t]*$/, "").trim(),
      level: match[1].length,
      line: index + 1,
      lineIndex: index,
    });
  }
  return headings;
}

function templateFindings(body, template) {
  const templateHeadings = markdownHeadings(template);
  const templateLines = maskMarkdownCode(template).split(/\r?\n/);
  const required = templateHeadings.filter((heading) => (
    isRequiredTemplateHeading(heading, templateHeadings, templateLines)
  ));
  const actual = markdownHeadings(body);
  const matched = [];
  const findings = [];
  let cursor = 0;
  for (const heading of required) {
    const index = actual.findIndex((candidate, position) => position >= cursor && candidate.text === heading.text);
    if (index >= 0) {
      matched.push(actual[index]);
      cursor = index + 1;
      continue;
    }
    const earlier = actual.find((candidate) => candidate.text === heading.text);
    if (earlier) matched.push(earlier);
    findings.push(missingHeadingFinding(heading.text, earlier));
  }
  findings.push(...emptySectionFindings(body, actual, matched));
  return findings;
}

function isRequiredTemplateHeading(heading, headings, templateLines) {
  const codeFreeHeading = maskMarkdownCode(heading.text);
  for (const match of codeFreeHeading.matchAll(PLACEHOLDER_PATTERN)) {
    if (!isKnownHtmlTag(match[0])) return false;
  }
  const next = headings.find((candidate) => candidate.lineIndex > heading.lineIndex);
  const end = next?.lineIndex ?? templateLines.length;
  const section = templateLines.slice(heading.lineIndex + 1, end).join("\n");
  const comment = section.match(/<!--[\s\S]*?(?:-->|$)/)?.[0];
  return comment === undefined || !comment.slice(4).trimStart().startsWith("Optional");
}

function missingHeadingFinding(heading, earlier) {
  return {
    rule: "TEMPLATE",
    line: earlier?.line ?? null,
    text: earlier ? `required heading out of order: ${heading}` : `required heading missing: ${heading}`,
  };
}

function emptySectionFindings(body, headings, required) {
  const lines = body.split(/\r?\n/);
  const findings = [];
  for (const heading of required) {
    const next = headings.find((candidate) => candidate.lineIndex > heading.lineIndex && candidate.level <= heading.level);
    const end = next?.lineIndex ?? lines.length;
    const contents = lines.slice(heading.lineIndex + 1, end).join("\n");
    if (maskHtmlComments(contents).trim() !== "") continue;
    findings.push({
      rule: "TEMPLATE",
      line: heading.line,
      text: `required section is empty: ${heading.text}`,
    });
  }
  return findings;
}

function expect(argv) {
  const parsed = parseArgs(
    argv,
    new Map([["--out", "out"]]),
    new Map([["--map", "maps"]]),
  );
  const [draftFile] = requirePositionals(parsed, 1, "expect needs <draft>");
  if (!parsed.options.out) throw new UsageError("expect needs --out <file>");
  if (parsed.options.maps.length === 0) throw new UsageError("expect needs at least one --map <local=url>");
  const mappings = new Map(parsed.options.maps.map(parseMapping));
  const body = readTextFile(draftFile);
  const expected = body.replace(IMAGE_PATTERN, (image, prefix, target, suffix) => {
    const localPath = target.startsWith("<") ? target.slice(1, -1) : target;
    if (!mappings.has(localPath)) return image;
    return `${prefix}${mappings.get(localPath)}${suffix}`;
  });
  fs.writeFileSync(parsed.options.out, expected, "utf8");
  return success({ out: parsed.options.out, sha256: sha256(expected) });
}

function parseMapping(mapping) {
  const separator = mapping.indexOf("=");
  if (separator <= 0 || separator === mapping.length - 1) {
    throw new UsageError("--map needs <local=url>");
  }
  return [mapping.slice(0, separator), mapping.slice(separator + 1)];
}

function compare(argv) {
  const parsed = parseArgs(argv, new Map([["--field", "field"]]));
  const [expectedFile, readbackFile] = requirePositionals(parsed, 2, "compare needs <expected> <readback>");
  const expected = decodedBytes(fs.readFileSync(expectedFile));
  const readback = fs.readFileSync(readbackFile);
  const actual = parsed.options.field ? jsonField(readback, parsed.options.field) : decodedBytes(readback);
  const result = {
    match: expected.equals(actual),
    expected_sha256: sha256(expected),
    actual_sha256: sha256(actual),
  };
  return result.match ? success(result) : negative(result);
}

function jsonField(readback, field) {
  const value = JSON.parse(decodeText(readback))[field];
  if (typeof value !== "string") throw new Error(`readback field ${field} is not a string`);
  return Buffer.from(value, "utf8");
}

function azureBody(argv) {
  const parsed = parseArgs(argv, new Map([["--title-file", "titleFile"]]));
  const [draftFile, out] = requirePositionals(parsed, 2, "azure-body needs <draft> --title-file <file> <out.json>");
  if (!parsed.options.titleFile) throw new UsageError("azure-body needs --title-file <file>");
  const payload = JSON.stringify({
    title: readTextFile(parsed.options.titleFile).replace(/\r?\n$/, ""),
    description: readTextFile(draftFile),
  });
  fs.writeFileSync(out, payload, "utf8");
  return success({ out, sha256: sha256(payload) });
}

function run(argv) {
  const [command, ...args] = argv;
  switch (command) {
    case "scope": return scope(args);
    case "hash": return hashFiles(args);
    case "classify": return classify(args);
    case "discover": return discover(args);
    case "lint": return lint(args);
    case "expect": return expect(args);
    case "compare": return compare(args);
    case "azure-body": return azureBody(args);
    default: throw new UsageError(`unknown subcommand ${command ?? ""}`.trim());
  }
}

function errorMessage(error) {
  const detail = error.stderr?.toString().trim() || error.message || String(error);
  return detail.replace(/\s*\r?\n\s*/g, " ");
}

try {
  const outcome = run(process.argv.slice(2));
  process.stdout.write(`${JSON.stringify(outcome.result)}\n`);
  process.exitCode = outcome.exitCode;
} catch (error) {
  process.stderr.write(`ERROR: ${errorMessage(error)}\n`);
  process.exitCode = EXIT_ERROR;
}
