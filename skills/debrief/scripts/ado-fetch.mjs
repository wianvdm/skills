#!/usr/bin/env node
// Fetches one Azure Boards work item into raw files for debrief phase 1 (and attachments with --download).

import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const API_VERSION = "7.1-preview";
export const EXIT = { ok: 0, usage: 1, inconclusive: 2, unavailable: 3, notFound: 4 };

const USAGE =
  "Usage: ado-fetch.mjs <ticket URL | id> --out <dir> [--org <url>] [--project <name>] [--depth <n>] " +
  "[--max-bytes <n>] [--secondary-field <ref>]... [--seen-attachments <id,id>] [--download]";
const DEFAULT_DEPTH = 1;
const DEFAULT_MAX_BYTES = 10000000;
const SUSPECT_MAX_BYTES = 200;
const SUSPECT_TEXT = "Response is not json";
const ATTACHMENT_REL = "AttachedFile";
const LINK_RELS = new Set([
  "System.LinkTypes.Hierarchy-Reverse",
  "System.LinkTypes.Hierarchy-Forward",
  "System.LinkTypes.Related",
]);
const NOT_FOUND_PATTERN = /does not exist|TF401232|VS800075|status code 404|\b404\b/i;
const AUTH_PATTERN = /az login|authenticat|unauthori[sz]ed|\b401\b|\b403\b|personal access token|credential/i;
const UNAVAILABLE_PATTERN = /ENOENT|az not found|not recognized/i;
const ATTACHMENT_ID_PREFIX_LENGTH = 8;
const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
const MANIFEST_NAME = ".ids.json";

export class UsageError extends Error {}

export function parseArgs(argv) {
  const options = { depth: DEFAULT_DEPTH, maxBytes: DEFAULT_MAX_BYTES, secondaryFields: [], seenAttachments: [], download: false };
  const valueFlags = { "--out": "out", "--org": "org", "--project": "project", "--depth": "depth", "--max-bytes": "maxBytes" };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--download") {
      options.download = true;
      continue;
    }
    if (arg === "--secondary-field") {
      options.secondaryFields.push(requireValue(argv, index, arg));
      index += 1;
      continue;
    }
    if (arg === "--seen-attachments") {
      options.seenAttachments = requireValue(argv, index, arg).split(",").map((id) => id.trim()).filter(Boolean);
      index += 1;
      continue;
    }
    if (valueFlags[arg]) {
      options[valueFlags[arg]] = requireValue(argv, index, arg);
      index += 1;
      continue;
    }
    if (arg.startsWith("--")) throw new UsageError(`unknown option ${arg}`);
    if (options.ref) throw new UsageError(`unexpected argument ${arg}`);
    options.ref = arg;
  }
  if (!options.ref) throw new UsageError("ticket URL or id is required");
  if (!options.out) throw new UsageError("--out is required");
  options.depth = nonNegativeInteger(options.depth, "--depth");
  options.maxBytes = nonNegativeInteger(options.maxBytes, "--max-bytes");
  return options;
}

function requireValue(argv, index, flag) {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) throw new UsageError(`${flag} needs a value`);
  return value;
}

function nonNegativeInteger(value, flag) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0) throw new UsageError(`${flag} must be a non-negative integer`);
  return number;
}

export function parseTicketRef(ref) {
  const bare = ref.match(/^#?(\d+)$/);
  if (bare) return { id: bare[1] };
  let url;
  try {
    url = new URL(ref);
  } catch {
    throw new UsageError(`not a work item URL or id: ${ref}`);
  }
  const segments = url.pathname.split("/").filter(Boolean).map((segment) => decodeURIComponent(segment));
  const host = url.hostname.toLowerCase();
  const location = organizationFromUrl(url, host, segments);
  const id = workItemIdFromUrl(url, segments);
  if (!id) throw new UsageError(`no work item id in URL: ${ref}`);
  return { ...location, id };
}

function organizationFromUrl(url, host, segments) {
  if (host === "dev.azure.com") {
    if (segments.length < 1) throw new UsageError(`no organization in URL: ${url.href}`);
    return { org: `https://dev.azure.com/${segments[0]}`, project: projectSegment(segments[1]) };
  }
  if (host.endsWith(".visualstudio.com")) {
    return { org: `https://${host}`, project: projectSegment(segments[0]) };
  }
  throw new UsageError(`not an Azure DevOps host: ${host}`);
}

function projectSegment(segment) {
  if (!segment || segment.startsWith("_")) return undefined;
  return segment;
}

function workItemIdFromUrl(url, segments) {
  const editIndex = segments.findIndex((segment, index) => segment === "edit" && segments[index - 1] === "_workitems");
  if (editIndex >= 0 && /^\d+$/.test(segments[editIndex + 1] ?? "")) return segments[editIndex + 1];
  const query = url.searchParams.get("workitem") ?? url.searchParams.get("id");
  if (query && /^\d+$/.test(query)) return query;
  return undefined;
}

export function classifyFailure(stderr) {
  if (UNAVAILABLE_PATTERN.test(stderr)) return "unavailable";
  if (AUTH_PATTERN.test(stderr)) return "auth_failed";
  if (NOT_FOUND_PATTERN.test(stderr)) return "not_found";
  return "error";
}

// not_found is a hard stop for the conductor; auth_failed and unavailable route to the manual branch.
function exitForFailure(kind) {
  if (kind === "not_found") return EXIT.notFound;
  if (kind === "error") return EXIT.inconclusive;
  return EXIT.unavailable;
}

function locateWindowsAzPython() {
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!directory || !fs.existsSync(path.join(directory, "az.cmd"))) continue;
    const python = path.resolve(directory, "..", "python.exe");
    if (fs.existsSync(python)) return python;
  }
  return null;
}

// az on Windows is a .cmd launcher, which execFile cannot run without a shell; call its Python directly.
// -I ignores PYTHON* environment variables, so UTF-8 output needs -X utf8 on the command line.
export function azInvocation(args, python) {
  if (!python) return { file: "az", args };
  return { file: python, args: ["-X", "utf8", "-IBm", "azure.cli", ...args] };
}

export function defaultAzRunner(args) {
  const python = process.platform === "win32" ? locateWindowsAzPython() : null;
  const invocation = azInvocation(args, python);
  const env = { ...process.env, AZ_INSTALLER: "MSI" };
  return new Promise((resolve) => {
    execFile(invocation.file, invocation.args, { env, encoding: "utf8", maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true }, (error, stdout, stderr) => {
      if (error && error.code === "ENOENT") {
        resolve({ code: 127, stdout: "", stderr: "ENOENT: az not found on PATH" });
        return;
      }
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout, stderr });
    });
  });
}

function writeJson(directory, name, value) {
  const filePath = path.join(directory, name);
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  return filePath;
}

function parseJson(text) {
  try {
    return { value: JSON.parse(text) };
  } catch (error) {
    return { error: error.message };
  }
}

function lastSegment(url) {
  return (url ?? "").split("?")[0].split("/").filter(Boolean).pop() ?? "";
}

async function showWorkItem(context, id, expand) {
  const args = ["boards", "work-item", "show", "--id", String(id), "--org", context.org, "--expand", expand, "-o", "json"];
  const result = await context.runAz(args);
  if (result.code !== 0) return { failure: classifyFailure(result.stderr), detail: result.stderr.trim() };
  const parsed = parseJson(result.stdout);
  if (parsed.error) return { failure: "error", detail: `unparseable work item JSON: ${parsed.error}` };
  return { item: parsed.value };
}

async function fetchComments(context) {
  const args = [
    "devops", "invoke", "--area", "wit", "--resource", "comments",
    "--route-parameters", `project=${context.project}`, `workItemId=${context.id}`,
    "--org", context.org, "--api-version", API_VERSION, "-o", "json",
  ];
  const result = await context.runAz(args);
  if (result.code !== 0) {
    context.problems.push(`comments fetch failed: ${result.stderr.trim()}`);
    return [];
  }
  const parsed = parseJson(result.stdout);
  if (parsed.error || !Array.isArray(parsed.value?.comments)) {
    context.problems.push("comments response has no comments array");
    return [];
  }
  if (parsed.value.continuationToken) context.problems.push("comments truncated: continuationToken present");
  return parsed.value.comments.map((comment) => ({
    id: comment.id,
    author: comment.createdBy?.displayName ?? null,
    date: comment.createdDate ?? null,
    modified: comment.modifiedDate ?? null,
    text: comment.text ?? "",
  }));
}

function checkCommentCount(context, fields, comments) {
  const expected = fields["System.CommentCount"];
  if (typeof expected !== "number") return;
  if (expected !== comments.length) {
    context.problems.push(`comment count mismatch: System.CommentCount ${expected}, fetched ${comments.length}`);
  }
}

function relationEntry(relation, from, depth) {
  return {
    from,
    depth,
    rel: relation.rel,
    name: relation.attributes?.name ?? null,
    comment: relation.attributes?.comment ?? null,
    url: relation.url,
  };
}

async function collectRelations(context, item, depth, visited) {
  const entries = [];
  for (const relation of item.relations ?? []) {
    const entry = relationEntry(relation, item.id, depth);
    entries.push(entry);
    if (relation.rel === ATTACHMENT_REL && depth === 1) {
      entry.attachment_id = lastSegment(relation.url);
      entry.bytes = relation.attributes?.resourceSize ?? null;
      continue;
    }
    if (!LINK_RELS.has(relation.rel) || depth > context.depth) continue;
    entries.push(...(await followLink(context, entry, depth, visited)));
  }
  return entries;
}

async function followLink(context, entry, depth, visited) {
  const targetId = lastSegment(entry.url);
  entry.target_id = targetId;
  if (visited.has(targetId)) return [];
  visited.add(targetId);
  const expand = depth < context.depth ? "relations" : "none";
  const shown = await showWorkItem(context, targetId, expand);
  if (shown.failure) {
    entry.error = shown.detail;
    context.problems.push(`linked item ${targetId} fetch failed: ${shown.detail}`);
    return [];
  }
  entry.type = shown.item.fields?.["System.WorkItemType"] ?? null;
  entry.title = shown.item.fields?.["System.Title"] ?? null;
  entry.state = shown.item.fields?.["System.State"] ?? null;
  if (entry.rel === "System.LinkTypes.Hierarchy-Reverse") {
    entry.description = shown.item.fields?.["System.Description"] ?? null;
  }
  if (depth >= context.depth) return [];
  return collectRelations(context, shown.item, depth + 1, visited);
}

function attachmentsFrom(relations) {
  return relations
    .filter((entry) => entry.attachment_id)
    .map((entry) => ({ id: entry.attachment_id, name: entry.name, bytes: entry.bytes }));
}

function safeFileName(name, id) {
  const cleaned = path.basename(name ?? "").replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/^\.+$/, "");
  return cleaned || `attachment-${id.slice(0, ATTACHMENT_ID_PREFIX_LENGTH)}`;
}

function withIdSuffix(fileName, id) {
  const extension = path.extname(fileName);
  return `${fileName.slice(0, fileName.length - extension.length)}-${id.slice(0, ATTACHMENT_ID_PREFIX_LENGTH)}${extension}`;
}

function readManifest(directory) {
  const manifestPath = path.join(directory, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return {};
  return parseJson(fs.readFileSync(manifestPath, "utf8")).value ?? {};
}

// An existing file is overwritten only when it holds this same attachment id: recorded in the manifest, or,
// for a file predating the manifest, an id the caller passed in --seen-attachments. Any other file is kept.
function ownsFile(directory, fileName, attachment, plan) {
  if (!fs.existsSync(path.join(directory, fileName))) return true;
  const recorded = plan.manifest[fileName];
  if (recorded) return recorded === attachment.id;
  return plan.seenAttachments.includes(attachment.id);
}

// Shared names and new revisions under a known name get an id suffix, so the old copy stays beside the new one.
function planFileName(directory, attachment, plan) {
  const base = safeFileName(attachment.name, attachment.id);
  const shared = plan.nameCounts.get(attachment.name) > 1;
  if (!shared && ownsFile(directory, base, attachment, plan)) return base;
  return withIdSuffix(base, attachment.id);
}

function isSuspect(filePath) {
  const size = fs.statSync(filePath).size;
  if (size >= SUSPECT_MAX_BYTES) return false;
  return fs.readFileSync(filePath, "utf8").includes(SUSPECT_TEXT);
}

async function downloadAttachment(context, attachment, filePath) {
  const args = [
    "devops", "invoke", "--area", "wit", "--resource", "attachments",
    "--route-parameters", `project=${context.project}`, `id=${attachment.id}`,
    "--org", context.org, "--api-version", API_VERSION,
    "--http-method", "GET", "--accept-media-type", "application/octet-stream",
    "--out-file", filePath,
  ];
  const result = await context.runAz(args);
  if (result.code !== 0 || !fs.existsSync(filePath)) {
    context.problems.push(`attachment ${attachment.name} download failed: ${result.stderr.trim()}`);
    return "failed";
  }
  if (isSuspect(filePath)) {
    context.problems.push(`attachment ${attachment.name} is suspect: under ${SUSPECT_MAX_BYTES} bytes containing "${SUSPECT_TEXT}"`);
    return "suspect";
  }
  return "downloaded";
}

async function downloadAttachments(context, attachments) {
  const directory = path.resolve(context.out, "..", "attachments");
  fs.mkdirSync(directory, { recursive: true });
  const nameCounts = new Map();
  for (const attachment of attachments) nameCounts.set(attachment.name, (nameCounts.get(attachment.name) ?? 0) + 1);
  const plan = { manifest: readManifest(directory), seenAttachments: context.seenAttachments ?? [], nameCounts };
  const results = [];
  for (const attachment of attachments) {
    if (typeof attachment.bytes === "number" && attachment.bytes > context.maxBytes) {
      results.push({ ...attachment, file: null, result: "skipped: over max bytes" });
      continue;
    }
    const fileName = planFileName(directory, attachment, plan);
    const filePath = path.join(directory, fileName);
    const result = await downloadAttachment(context, attachment, filePath);
    if (fs.existsSync(filePath)) plan.manifest[fileName] = attachment.id;
    results.push({ ...attachment, file: filePath, result });
  }
  writeJson(directory, MANIFEST_NAME, plan.manifest);
  return results;
}

function secondaryValues(fields, refs) {
  return Object.fromEntries(refs.map((ref) => [ref, fields[ref] ?? null]));
}

function resolveProject(context, fields) {
  const teamProject = fields["System.TeamProject"] ?? null;
  const named = context.project;
  if (named && teamProject && named.toLowerCase() !== teamProject.toLowerCase()) {
    context.problems.push(`project mismatch: given ${named}, System.TeamProject ${teamProject}`);
  }
  context.project = teamProject ?? named;
  if (!context.project) context.problems.push("no project: none in the URL, --project or System.TeamProject");
}

function failureSummary(context, kind, detail) {
  return { status: kind, exit: exitForFailure(kind), id: context.id, org: context.org, problems: [detail], files: [] };
}

export async function fetchWorkItem(options, runAz = defaultAzRunner) {
  const target = parseTicketRef(options.ref);
  const org = target.org ?? options.org;
  if (!org) throw new UsageError("a bare id needs --org");
  const context = {
    ...options,
    org: org.replace(/\/+$/, ""),
    project: target.project ?? options.project,
    id: target.id,
    runAz,
    problems: [],
  };
  fs.mkdirSync(context.out, { recursive: true });

  const shown = await showWorkItem(context, context.id, "all");
  if (shown.failure) return failureSummary(context, shown.failure, shown.detail);
  const fields = shown.item.fields ?? {};
  resolveProject(context, fields);

  const files = [writeJson(context.out, "raw-workitem.json", shown.item)];
  const comments = context.project ? await fetchComments(context) : [];
  checkCommentCount(context, fields, comments);
  files.push(writeJson(context.out, "comments.json", comments));

  const relations = await collectRelations(context, shown.item, 1, new Set([String(context.id)]));
  files.push(writeJson(context.out, "relations.json", relations));

  const attachments = attachmentsFrom(relations);
  const downloads = context.download && context.project ? await downloadAttachments(context, attachments) : [];

  const deltaKeys = {
    id: String(context.id),
    project: context.project,
    type: fields["System.WorkItemType"] ?? null,
    title: fields["System.Title"] ?? null,
    state: fields["System.State"] ?? null,
    rev: shown.item.rev ?? fields["System.Rev"] ?? null,
    changed_date: fields["System.ChangedDate"] ?? null,
    comment_ids: comments.map((comment) => comment.id),
    comment_count: typeof fields["System.CommentCount"] === "number" ? fields["System.CommentCount"] : null,
    attachments,
    secondary: secondaryValues(fields, context.secondaryFields),
  };
  files.push(writeJson(context.out, "delta-keys.json", deltaKeys));

  const status = context.problems.length > 0 ? "inconclusive" : "ok";
  return {
    status,
    exit: status === "ok" ? EXIT.ok : EXIT.inconclusive,
    ...deltaKeys,
    comments_fetched: comments.length,
    downloads,
    problems: context.problems,
    files,
  };
}

async function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const summary = await fetchWorkItem(options);
    console.log(JSON.stringify(summary, null, 2));
    process.exitCode = summary.exit;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`ado-fetch: ${error.message}\n${USAGE}`);
    process.exitCode = EXIT.usage;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
