import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { API_VERSION, EXIT, UsageError, azInvocation, classifyFailure, fetchWorkItem, parseArgs, parseTicketRef } from "./ado-fetch.mjs";

const ATTACHMENT_ID = "8077efc2-af49-4309-8a4d-f37944c072e1";
const SECOND_ATTACHMENT_ID = "11112222-3333-4444-5555-666677778888";

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ado-fetch-"));
}

function workItem(overrides = {}) {
  return {
    id: 1234,
    rev: 7,
    fields: {
      "System.TeamProject": "Sample Project",
      "System.WorkItemType": "Task",
      "System.Title": "Export the summary",
      "System.State": "Active",
      "System.ChangedDate": "2026-11-01T10:00:00Z",
      "System.CommentCount": 2,
      "Custom.MirrorID": "abc123",
      ...overrides.fields,
    },
    relations: overrides.relations ?? [],
  };
}

function commentsResponse(count) {
  return {
    comments: Array.from({ length: count }, (_, index) => ({
      id: index + 1,
      createdBy: { displayName: "Author" },
      createdDate: "2026-11-01T10:00:00Z",
      text: `<div>comment ${index + 1}</div>`,
    })),
  };
}

function argValue(args, flag) {
  return args[args.indexOf(flag) + 1];
}

function fakeRunner({ item = workItem(), comments = commentsResponse(2), show, attachmentBody = "spec body ".repeat(40) } = {}) {
  const calls = [];
  const runner = async (args) => {
    assert.ok(Array.isArray(args), "az args must be an array");
    calls.push(args);
    if (args[0] === "boards") {
      if (show) return show(args);
      const id = argValue(args, "--id");
      if (id === "1234") return { code: 0, stdout: JSON.stringify(item), stderr: "" };
      return { code: 0, stdout: JSON.stringify({ id: Number(id), fields: { "System.Title": `Item ${id}`, "System.State": "New", "System.WorkItemType": "Task", "System.Description": `<div>Description ${id}</div>` } }), stderr: "" };
    }
    if (args.includes("comments")) return { code: 0, stdout: JSON.stringify(comments), stderr: "" };
    if (args.includes("attachments")) {
      fs.writeFileSync(argValue(args, "--out-file"), attachmentBody);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected call" };
  };
  return { runner, calls };
}

function attachmentRelation(id, name, bytes) {
  return { rel: "AttachedFile", url: `https://dev.azure.com/contoso/guid/_apis/wit/attachments/${id}`, attributes: { name, resourceSize: bytes } };
}

test("parseTicketRef reads org, URL-decoded project and id from dev.azure.com", () => {
  assert.deepEqual(parseTicketRef("https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234"), {
    org: "https://dev.azure.com/contoso",
    project: "Sample Project",
    id: "1234",
  });
});

test("parseTicketRef reads visualstudio.com and query-string ids", () => {
  assert.deepEqual(parseTicketRef("https://contoso.visualstudio.com/Sample%20Project/_workitems/edit/99/"), {
    org: "https://contoso.visualstudio.com",
    project: "Sample Project",
    id: "99",
  });
  assert.deepEqual(parseTicketRef("https://dev.azure.com/contoso/Proj/_boards/board/t/Team?workitem=55"), {
    org: "https://dev.azure.com/contoso",
    project: "Proj",
    id: "55",
  });
});

test("parseTicketRef accepts bare ids and rejects other input", () => {
  assert.deepEqual(parseTicketRef("1234"), { id: "1234" });
  assert.deepEqual(parseTicketRef("#1234"), { id: "1234" });
  assert.throws(() => parseTicketRef("tomorrow"), UsageError);
  assert.throws(() => parseTicketRef("https://example.com/browse/ABC-1"), UsageError);
  assert.throws(() => parseTicketRef("https://dev.azure.com/contoso/Proj/_workitems"), UsageError);
});

test("parseArgs collects repeated secondary fields and validates numbers", () => {
  const options = parseArgs(["1234", "--out", "raw", "--org", "https://dev.azure.com/contoso", "--secondary-field", "A.B", "--secondary-field", "C.D", "--download", "--depth", "0"]);
  assert.deepEqual(options.secondaryFields, ["A.B", "C.D"]);
  assert.equal(options.download, true);
  assert.equal(options.depth, 0);
  assert.throws(() => parseArgs(["1234"]), /--out is required/);
  assert.throws(() => parseArgs(["--out", "raw"]), /required/);
  assert.throws(() => parseArgs(["1234", "--out", "raw", "--depth", "-1"]), UsageError);
  assert.throws(() => parseArgs(["1234", "--out", "raw", "--bogus"]), UsageError);
});

test("bare id without --org is a usage error", async () => {
  const { runner } = fakeRunner();
  await assert.rejects(fetchWorkItem({ ref: "1234", out: tempDir(), depth: 1, maxBytes: 10, secondaryFields: [] }, runner), /needs --org/);
});

test("bare id takes its project from System.TeamProject for scoped calls", async () => {
  const out = tempDir();
  const { runner, calls } = fakeRunner();
  const summary = await fetchWorkItem({ ref: "1234", out, org: "https://dev.azure.com/contoso", depth: 0, maxBytes: 10, secondaryFields: ["Custom.MirrorID"] }, runner);
  assert.equal(summary.exit, EXIT.ok);
  assert.equal(summary.project, "Sample Project");
  const commentCall = calls.find((args) => args.includes("comments"));
  assert.ok(commentCall.includes("project=Sample Project"));
  assert.ok(commentCall.includes("workItemId=1234"));
  assert.equal(argValue(commentCall, "--api-version"), API_VERSION);
  assert.equal(API_VERSION, "7.1-preview");
  const keys = JSON.parse(fs.readFileSync(path.join(out, "delta-keys.json"), "utf8"));
  assert.deepEqual(keys.secondary, { "Custom.MirrorID": "abc123" });
  assert.deepEqual(keys.comment_ids, [1, 2]);
  for (const name of ["raw-workitem.json", "comments.json", "relations.json", "delta-keys.json"]) {
    assert.ok(fs.existsSync(path.join(out, name)), name);
  }
});

test("URL project that disagrees with System.TeamProject is inconclusive", async () => {
  const { runner } = fakeRunner();
  const summary = await fetchWorkItem({ ref: "https://dev.azure.com/contoso/Other/_workitems/edit/1234", out: tempDir(), depth: 0, maxBytes: 10, secondaryFields: [] }, runner);
  assert.equal(summary.exit, EXIT.inconclusive);
  assert.match(summary.problems.join("\n"), /project mismatch/);
});

test("comment count mismatch is inconclusive, never zero discussion", async () => {
  const { runner } = fakeRunner({ item: workItem({ fields: { "System.CommentCount": 3 } }), comments: { comments: [] } });
  const summary = await fetchWorkItem({ ref: "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234", out: tempDir(), depth: 0, maxBytes: 10, secondaryFields: [] }, runner);
  assert.equal(summary.status, "inconclusive");
  assert.equal(summary.exit, EXIT.inconclusive);
  assert.match(summary.problems.join("\n"), /comment count mismatch: System.CommentCount 3, fetched 0/);
});

test("not found exits 4; authentication failure and missing az exit 3", async () => {
  const ref = "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234";
  const notFound = fakeRunner({ show: () => ({ code: 1, stdout: "", stderr: "TF401232: Work item 1234 does not exist." }) });
  const missing = await fetchWorkItem({ ref, out: tempDir(), depth: 0, maxBytes: 10, secondaryFields: [] }, notFound.runner);
  assert.equal(missing.status, "not_found");
  assert.equal(missing.exit, 4);
  assert.equal(EXIT.notFound, 4);
  const auth = fakeRunner({ show: () => ({ code: 1, stdout: "", stderr: "Please run 'az login' to setup account." }) });
  const denied = await fetchWorkItem({ ref, out: tempDir(), depth: 0, maxBytes: 10, secondaryFields: [] }, auth.runner);
  assert.equal(denied.status, "auth_failed");
  assert.equal(denied.exit, 3);
  const absent = fakeRunner({ show: () => ({ code: 127, stdout: "", stderr: "ENOENT: az not found on PATH" }) });
  const unavailable = await fetchWorkItem({ ref, out: tempDir(), depth: 0, maxBytes: 10, secondaryFields: [] }, absent.runner);
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.exit, EXIT.unavailable);
  assert.equal(classifyFailure("something else broke"), "error");
});

test("suspect attachment under 200 bytes with the CLI error is inconclusive", async () => {
  const out = path.join(tempDir(), "raw");
  const item = workItem({ relations: [attachmentRelation(ATTACHMENT_ID, "spec.md", 22000)] });
  const { runner, calls } = fakeRunner({ item, attachmentBody: "Response is not json, you need to provide --out-file where it can be written" });
  const summary = await fetchWorkItem({ ref: "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234", out, depth: 0, maxBytes: 10000000, secondaryFields: [], download: true }, runner);
  assert.equal(summary.exit, EXIT.inconclusive);
  assert.equal(summary.downloads[0].result, "suspect");
  const call = calls.find((args) => args.includes("attachments"));
  assert.equal(argValue(call, "--accept-media-type"), "application/octet-stream");
  assert.ok(call.includes(`id=${ATTACHMENT_ID}`));
  assert.equal(path.dirname(argValue(call, "--out-file")), path.resolve(out, "..", "attachments"));
});

test("attachments over max bytes are skipped and shared names get an id suffix", async () => {
  const out = path.join(tempDir(), "raw");
  const item = workItem({
    relations: [
      attachmentRelation(ATTACHMENT_ID, "spec.md", 500),
      attachmentRelation(SECOND_ATTACHMENT_ID, "spec.md", 500),
      attachmentRelation("99990000-0000-0000-0000-000000000000", "huge.zip", 50000),
    ],
  });
  const { runner } = fakeRunner({ item });
  const summary = await fetchWorkItem({ ref: "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234", out, depth: 0, maxBytes: 1000, secondaryFields: [], download: true }, runner);
  assert.equal(summary.exit, EXIT.ok);
  assert.deepEqual(summary.downloads.map((download) => path.basename(download.file ?? "")), ["spec-8077efc2.md", "spec-11112222.md", ""]);
  assert.equal(summary.downloads[2].result, "skipped: over max bytes");
  assert.deepEqual(summary.attachments.map((attachment) => attachment.bytes), [500, 500, 50000]);
});

test("a new attachment id under a known name keeps both copies across fetches", async () => {
  const out = path.join(tempDir(), "raw");
  const ref = "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234";
  const options = { ref, out, depth: 0, maxBytes: 10000, secondaryFields: [], download: true };
  const first = fakeRunner({ item: workItem({ relations: [attachmentRelation(ATTACHMENT_ID, "spec.md", 500)] }), attachmentBody: "old spec ".repeat(30) });
  await fetchWorkItem({ ...options, download: false }, first.runner);
  const original = await fetchWorkItem(options, first.runner);
  assert.equal(path.basename(original.downloads[0].file), "spec.md");
  const second = fakeRunner({ item: workItem({ relations: [attachmentRelation(SECOND_ATTACHMENT_ID, "spec.md", 600)] }), attachmentBody: "new spec ".repeat(30) });
  await fetchWorkItem({ ...options, download: false }, second.runner);
  const revised = await fetchWorkItem(options, second.runner);
  const attachmentsDir = path.resolve(out, "..", "attachments");
  assert.equal(path.basename(revised.downloads[0].file), "spec-11112222.md");
  assert.match(fs.readFileSync(path.join(attachmentsDir, "spec.md"), "utf8"), /^old spec/);
  assert.match(fs.readFileSync(path.join(attachmentsDir, "spec-11112222.md"), "utf8"), /^new spec/);
  const again = await fetchWorkItem(options, second.runner);
  assert.equal(path.basename(again.downloads[0].file), "spec-11112222.md");
});

test("a file predating the manifest is overwritten only for an id in --seen-attachments", async () => {
  const ref = "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234";
  const item = workItem({ relations: [attachmentRelation(ATTACHMENT_ID, "spec.md", 500)] });
  for (const [seen, expected] of [[[ATTACHMENT_ID], "spec.md"], [[], "spec-8077efc2.md"]]) {
    const out = path.join(tempDir(), "raw");
    const attachmentsDir = path.resolve(out, "..", "attachments");
    fs.mkdirSync(attachmentsDir, { recursive: true });
    fs.writeFileSync(path.join(attachmentsDir, "spec.md"), "legacy copy");
    const { runner } = fakeRunner({ item });
    const summary = await fetchWorkItem({ ref, out, depth: 0, maxBytes: 10000, secondaryFields: [], seenAttachments: seen, download: true }, runner);
    assert.equal(path.basename(summary.downloads[0].file), expected);
  }
  assert.deepEqual(parseArgs(["1234", "--out", "raw", "--seen-attachments", "a, b"]).seenAttachments, ["a", "b"]);
});

test("Windows az runs its Python with -X utf8 before -I, so output is UTF-8", () => {
  assert.deepEqual(azInvocation(["boards", "work-item", "show"], "C:/az/python.exe"), {
    file: "C:/az/python.exe",
    args: ["-X", "utf8", "-IBm", "azure.cli", "boards", "work-item", "show"],
  });
  assert.deepEqual(azInvocation(["boards"], null), { file: "az", args: ["boards"] });
});

test("linked items are followed to the configured depth only", async () => {
  const item = workItem({
    relations: [{ rel: "System.LinkTypes.Hierarchy-Reverse", url: "https://dev.azure.com/contoso/_apis/wit/workItems/77", attributes: { name: "Parent" } }],
  });
  const shallow = fakeRunner({ item });
  const none = await fetchWorkItem({ ref: "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234", out: tempDir(), depth: 0, maxBytes: 10, secondaryFields: [] }, shallow.runner);
  assert.equal(shallow.calls.filter((args) => args[0] === "boards").length, 1);
  assert.equal(none.exit, EXIT.ok);
  const deep = fakeRunner({ item });
  const out = tempDir();
  await fetchWorkItem({ ref: "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234", out, depth: 1, maxBytes: 10, secondaryFields: [] }, deep.runner);
  const relations = JSON.parse(fs.readFileSync(path.join(out, "relations.json"), "utf8"));
  assert.equal(relations[0].title, "Item 77");
  assert.equal(relations[0].state, "New");
});

test("parent entries include the description; other links keep their existing shape", async () => {
  const item = workItem({
    relations: [
      { rel: "System.LinkTypes.Hierarchy-Reverse", url: "https://dev.azure.com/contoso/_apis/wit/workItems/77", attributes: { name: "Parent" } },
      { rel: "System.LinkTypes.Related", url: "https://dev.azure.com/contoso/_apis/wit/workItems/88", attributes: { name: "Related" } },
    ],
  });
  const { runner } = fakeRunner({ item });
  const out = tempDir();
  const summary = await fetchWorkItem({ ref: "https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234", out, depth: 1, maxBytes: 10, secondaryFields: [] }, runner);
  assert.equal(summary.exit, EXIT.ok);
  const relations = JSON.parse(fs.readFileSync(path.join(out, "relations.json"), "utf8"));
  assert.equal(relations[0].description, "<div>Description 77</div>");
  assert.equal(relations[1].description, undefined);
});
