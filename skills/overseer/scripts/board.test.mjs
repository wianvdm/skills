import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("./board.mjs", import.meta.url));
const NOW = "2026-01-02T00:00:00Z";
const NORMALIZED_NOW = "2026-01-02T00:00:00.000Z";

function createRepository(t, { ignored = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "overseer-board-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  if (ignored) fs.writeFileSync(path.join(root, ".gitignore"), ".artifacts/\n", "utf8");
  const emptyGitConfig = path.join(root, "empty.gitconfig");
  fs.writeFileSync(emptyGitConfig, "", "utf8");
  const skillDir = path.join(root, "fixture-skill");
  fs.mkdirSync(path.join(skillDir, "assets"), { recursive: true });
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), [
    "---",
    "name: overseer-fixture",
    "metadata:",
    '  version: "v9.9.9"',
    "---",
    "",
  ].join("\n"), "utf8");
  fs.writeFileSync(path.join(skillDir, "assets", "rules.md"), "# Fixture rules\n\nPush FINAL last.\n", "utf8");
  return {
    root,
    skillDir,
    board: path.join(root, ".artifacts", "ticket-123", "overseer"),
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: emptyGitConfig,
      GIT_CONFIG_SYSTEM: emptyGitConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      XDG_CONFIG_HOME: path.join(root, "xdg"),
    },
  };
}

function runResult(repository, args, input) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repository.root,
    env: repository.env,
    encoding: "utf8",
    input,
  });
}

function runJson(repository, args, input) {
  const result = runResult(repository, args, input);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, "");
  return JSON.parse(result.stdout);
}

function initialize(repository, timeZone = "Africa/Johannesburg") {
  const args = [
    "init",
    "--board", repository.board,
    "--scope", "ticket-123",
    "--overseer-thread", "overseer-thread-1",
    "--host", "t3",
    "--skill-dir", repository.skillDir,
    "--now", NOW,
  ];
  if (timeZone !== null) args.push("--timezone", timeZone);
  return runJson(repository, args);
}

function addRow(repository, id, overrides = {}) {
  const row = {
    id,
    goal: `Goal for ${id}`,
    thread: null,
    expected_at: "2026-01-02T03:04:05+02:00",
    max_at: "2026-01-02T04:00:00Z",
    ...overrides,
  };
  return runJson(repository, ["add", "--board", repository.board, "--now", NOW, "-"], JSON.stringify(row));
}

function transition(repository, id, to, reason) {
  const args = ["transition", "--board", repository.board, "--id", id, "--to", to, "--now", NOW];
  if (reason !== undefined) args.push("--reason", reason);
  return runJson(repository, args);
}

function moveTo(repository, id, status) {
  const prefixes = {
    pending: [],
    launched: ["launched"],
    running: ["launched", "running"],
    blocked: ["launched", "running", "blocked"],
    question: ["launched", "running", "question"],
    done: ["launched", "running", "done"],
    failed: ["launched", "running", "failed"],
    cancelled: ["launched", "running", "cancelled"],
  };
  for (const next of prefixes[status]) transition(repository, id, next);
}

function readBoard(repository) {
  return JSON.parse(fs.readFileSync(path.join(repository.board, "board.json"), "utf8"));
}

function readTask(repository, id) {
  return fs.readFileSync(path.join(repository.board, "tasks", `${id}.md`), "utf8");
}

function ingest(repository, id, report, position) {
  const args = ["ingest", "--board", repository.board, "--id", id, "--now", NOW];
  if (position !== undefined) args.push("--position", String(position));
  args.push("-");
  return runJson(repository, args, report);
}

test("init copies versioned rules and refuses existing or non-ignored boards", (t) => {
  const repository = createRepository(t);
  const initialized = initialize(repository);
  const boardPath = path.join(repository.board, "board.json");
  const rulesPath = path.join(repository.board, "rules-v9.9.9.md");
  assert.deepEqual(initialized, { board: boardPath, rules: rulesPath, version: "v9.9.9" });
  assert.equal(fs.readFileSync(rulesPath, "utf8"), "# Fixture rules\n\nPush FINAL last.\n");
  assert.equal(readBoard(repository).created_at, NORMALIZED_NOW);
  assert.equal(readBoard(repository).skill_version, "v9.9.9");

  const existing = runResult(repository, [
    "init", "--board", repository.board, "--scope", "ticket-123",
    "--overseer-thread", "other", "--skill-dir", repository.skillDir,
  ]);
  assert.equal(existing.status, 1);
  assert.match(existing.stderr, /^ERROR: .*already exists/);
  assert.equal(existing.stdout, "");

  const unignored = createRepository(t, { ignored: false });
  const refused = runResult(unignored, [
    "init", "--board", unignored.board, "--scope", "ticket-123",
    "--overseer-thread", "overseer-thread-1", "--skill-dir", unignored.skillDir,
  ]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /^ERROR: .*not Git-ignored/);
  assert.equal(fs.existsSync(path.join(unignored.board, "board.json")), false);
});

test("init from a linked worktree uses the main checkout artifacts directory", (t) => {
  const repository = createRepository(t);
  const linkedRoot = path.join(repository.root, "linked-worktree");
  execFileSync("git", ["worktree", "add", "--quiet", "--orphan", "-b", "linked", linkedRoot], {
    cwd: repository.root,
    env: repository.env,
  });
  const linkedRepository = { ...repository, root: linkedRoot };

  const initialized = initialize(linkedRepository);

  assert.equal(initialized.board, path.join(repository.board, "board.json"));
  assert.equal(fs.existsSync(initialized.board), true);
  assert.equal(fs.existsSync(path.join(linkedRoot, ".artifacts")), false);
});

test("add validates and normalizes rows and rejects duplicate ids and offset-less times", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  const row = addRow(repository, "unit-1", { wave: 2, client_request_id: "request-1", ledger: "ledger.json" });
  assert.equal(row.status, "pending");
  assert.equal(row.expected_at, "2026-01-02T01:04:05.000Z");
  assert.equal(row.max_at, "2026-01-02T04:00:00.000Z");
  assert.equal(row.created_at, NORMALIZED_NOW);
  assert.equal(readBoard(repository).rows[0].wave, 2);

  const duplicate = runResult(repository, ["add", "--board", repository.board, "-"], JSON.stringify({
    id: "unit-1", goal: "Duplicate", thread: null,
    expected_at: "2026-01-02T01:00:00Z", max_at: "2026-01-02T02:00:00Z",
  }));
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /^ERROR: .*unique|.*already exists/);

  const offsetless = runResult(repository, ["add", "--board", repository.board, "-"], JSON.stringify({
    id: "unit-2", goal: "Bad time", thread: null,
    expected_at: "2026-01-02T01:00:00", max_at: "2026-01-02T02:00:00Z",
  }));
  assert.equal(offsetless.status, 1);
  assert.match(offsetless.stderr, /^ERROR: .*offset/);

  const badNow = runResult(repository, ["next-wake", "--board", repository.board, "--now", "2026-01-02T00:00:00"]);
  assert.equal(badNow.status, 1);
  assert.match(badNow.stderr, /^ERROR: .*offset/);
});

test("transition accepts every legal edge, including reason-gated terminal recovery", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  const edges = [
    ["pending", "launched"],
    ["launched", "running"],
    ["launched", "done"],
    ["launched", "failed"],
    ["running", "blocked"],
    ["blocked", "running", "answered: Continue with option B"],
    ["running", "question"],
    ["question", "running", "answered: Use option B"],
    ["question", "blocked"],
    ["blocked", "question"],
    ...["running", "blocked", "question"].flatMap((from) => ["done", "failed", "cancelled"].map((to) => [from, to])),
    ["pending", "cancelled"],
    ["launched", "cancelled"],
    ...["done", "failed", "cancelled"].flatMap((from) => ["rework", "resume"].map((reason) => [from, "running", `${reason}: retry it`])),
  ];

  edges.forEach(([from, to, reason], index) => {
    const id = `row-${index}`;
    addRow(repository, id);
    moveTo(repository, id, from);
    const result = transition(repository, id, to, reason);
    assert.equal(result.status, to, `${from} -> ${to}`);
    if (reason) assert.equal(result.reason, reason);
  });
  assert.equal(edges.length, 27);
});

test("transition rejects an illegal edge and terminal recovery without a valid reason", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1");
  const illegal = runResult(repository, [
    "transition", "--board", repository.board, "--id", "unit-1", "--to", "running",
  ]);
  assert.equal(illegal.status, 1);
  assert.match(illegal.stderr, /^ERROR: .*pending.*running/);

  transition(repository, "unit-1", "launched");
  transition(repository, "unit-1", "running");
  transition(repository, "unit-1", "done");
  for (const reason of [undefined, "retry", "rework:"]) {
    const args = ["transition", "--board", repository.board, "--id", "unit-1", "--to", "running"];
    if (reason !== undefined) args.push("--reason", reason);
    const refused = runResult(repository, args);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^ERROR: .*rework|.*resume/);
  }
});

test("ingest handles ACK and CHECKPOINT with position and last-report metadata", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "ack-row");
  transition(repository, "ack-row", "launched");
  const ack = ingest(repository, "ack-row", "ACK ack-row: Started the unit\n", 7);
  assert.deepEqual(ack, { id: "ack-row", kind: "ACK", status: "running" });
  assert.equal(readTask(repository, "ack-row"), `${NORMALIZED_NOW} ACK pos 7: Started the unit\n`);

  addRow(repository, "checkpoint-row");
  moveTo(repository, "checkpoint-row", "running");
  const checkpoint = ingest(repository, "checkpoint-row", "CHECKPOINT checkpoint-row: Half complete\n");
  assert.deepEqual(checkpoint, { id: "checkpoint-row", kind: "CHECKPOINT", status: "running" });
  assert.equal(readBoard(repository).rows.find((row) => row.id === "checkpoint-row").last_report_at, NORMALIZED_NOW);
  assert.equal(readTask(repository, "checkpoint-row"), `${NORMALIZED_NOW} CHECKPOINT pos ?: Half complete\n`);
});

test("ingest treats a revised ACK after COUNTER as a no-op on a running row", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "ack-row");
  transition(repository, "ack-row", "launched");
  ingest(repository, "ack-row", "ACK ack-row: Started the unit\n", 1);

  const revised = ingest(repository, "ack-row", "ACK ack-row: Revised after COUNTER\n", 2);

  assert.deepEqual(revised, { id: "ack-row", kind: "ACK", status: "running" });
  assert.equal(readTask(repository, "ack-row"), [
    `${NORMALIZED_NOW} ACK pos 1: Started the unit`,
    `${NORMALIZED_NOW} ACK pos 2: Revised after COUNTER`,
    "",
  ].join("\n"));
});

test("ingest accepts repeated QUESTION reports and keeps a blocked row blocked", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "question-row");
  moveTo(repository, "question-row", "running");

  assert.equal(ingest(repository, "question-row", "QUESTION question-row: First question?\n").status, "question");
  assert.equal(ingest(repository, "question-row", "QUESTION question-row: Second question?\n").status, "question");
  assert.equal(ingest(repository, "question-row", "BLOCKED question-row: Waiting for an answer\n").status, "blocked");
  assert.equal(ingest(repository, "question-row", "QUESTION question-row: Still waiting?\n").status, "blocked");
});

test("ingest handles QUESTION and stores multi-line RELAY verbatim", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  for (const [id, kind, summary, expectedStatus] of [
    ["question-row", "QUESTION", "Which option should I use?", "question"],
    ["relay-row", "RELAY", '"Use the second option"', "running"],
  ]) {
    addRow(repository, id);
    moveTo(repository, id, "running");
    const report = `${kind} ${id}: ${summary}\n${kind === "RELAY" ? "\nKeep this second line.\nAnd this third line.\n" : ""}`;
    const result = ingest(repository, id, report, 3);
    assert.deepEqual(result, { id, kind, status: expectedStatus });
    const expectedTask = kind === "RELAY" ? report : `${NORMALIZED_NOW} ${kind} pos 3: ${summary}\n`;
    assert.equal(readTask(repository, id), expectedTask);
  }
});

test("ingest stores BLOCKED verbatim and applies the blocked transition", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "blocked-row");
  moveTo(repository, "blocked-row", "running");
  const report = "BLOCKED blocked-row: Waiting for a decision\n\nQuestion: Which API?\nEvidence: Both are available.\n";
  const result = ingest(repository, "blocked-row", report);

  assert.deepEqual(result, { id: "blocked-row", kind: "BLOCKED", status: "blocked" });
  assert.equal(readTask(repository, "blocked-row"), report);
});

test("ingest stores repeated BLOCKED reports verbatim and keeps the row blocked", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "blocked-row");
  moveTo(repository, "blocked-row", "running");
  const first = "BLOCKED blocked-row: Waiting for a decision\n\nQuestion: Which API?\n";
  const second = "BLOCKED blocked-row: Still waiting\n\nEvidence: Both APIs remain unavailable.\n";

  assert.deepEqual(ingest(repository, "blocked-row", first), {
    id: "blocked-row", kind: "BLOCKED", status: "blocked",
  });
  assert.deepEqual(ingest(repository, "blocked-row", second), {
    id: "blocked-row", kind: "BLOCKED", status: "blocked",
  });
  assert.equal(readTask(repository, "blocked-row"), first + second);
  assert.equal(readBoard(repository).rows[0].status, "blocked");
});

test("ingest accepts FINAL done and failed on a launched row before ACK", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  for (const [id, outcome] of [["final-done", "done"], ["final-failed", "failed"]]) {
    addRow(repository, id);
    transition(repository, id, "launched");
    const report = `FINAL ${id}: Finished before ACK\nOutcome: ${outcome}\n`;

    assert.deepEqual(ingest(repository, id, report), { id, kind: "FINAL", status: outcome });
    assert.equal(readTask(repository, id), report);
  }
});

test("ingest stores FINAL verbatim and parses Outcome, Review, and Usage", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  for (const [id, outcome] of [["final-done", "done"], ["final-failed", "failed"]]) {
    addRow(repository, id);
    moveTo(repository, id, "running");
    const report = [
      `FINAL ${id}: Finished the assigned unit`,
      `Outcome: ${outcome}`,
      "Review: reviewer-family pass No blocking findings",
      "Usage: 12000 input tokens; 800 output tokens",
      "Files:",
      "- scripts/board.mjs",
      "Checks:",
      "- node --test",
      "",
    ].join("\n");
    const result = ingest(repository, id, report);

    assert.deepEqual(result, { id, kind: "FINAL", status: outcome });
    const row = readBoard(repository).rows.find((candidate) => candidate.id === id);
    assert.equal(row.review, "reviewer-family pass No blocking findings");
    assert.equal(row.usage, "12000 input tokens; 800 output tokens");
    assert.equal(readTask(repository, id), report);
  }
});

test("ingest rejects malformed FINAL reports and reports for another id", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1");
  moveTo(repository, "unit-1", "running");
  for (const report of [
    "FINAL unit-1: Missing outcome\nReview: family pass OK\n",
    "FINAL unit-1: Bad outcome\nOutcome: complete\n",
    "FINAL unit-2: Wrong id\nOutcome: done\n",
    "FINAL unit-1: Bad review\nOutcome: done\nReview: invalid\n",
  ]) {
    const result = runResult(repository, ["ingest", "--board", repository.board, "--id", "unit-1", "-"], report);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /^ERROR: /);
  }
  assert.equal(readBoard(repository).rows[0].status, "running");
  assert.equal(fs.existsSync(path.join(repository.board, "tasks", "unit-1.md")), false);
});

test("next-wake selects the nearest maximum among non-terminal rows", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "later", { max_at: "2026-01-03T00:00:00Z" });
  addRow(repository, "nearest", { max_at: "2026-01-01T23:00:00-01:00" });
  addRow(repository, "terminal", { max_at: "2026-01-01T00:00:00Z" });
  moveTo(repository, "terminal", "done");

  assert.deepEqual(runJson(repository, ["next-wake", "--board", repository.board, "--now", NOW]), {
    wake_at: "2026-01-02T00:00:00.000Z",
    id: "nearest",
    reason: "max",
  });
  moveTo(repository, "nearest", "cancelled");
  moveTo(repository, "later", "failed");
  assert.deepEqual(runJson(repository, ["next-wake", "--board", repository.board]), { wake_at: null });
});

test("send-check refuses terminal and unknown rows with exit 3 but permits recovery sends", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1");
  moveTo(repository, "unit-1", "done");

  for (const kind of ["order", "answer", "cancel"]) {
    const refused = runResult(repository, ["send-check", "--board", repository.board, "--id", "unit-1", "--kind", kind]);
    assert.equal(refused.status, 3);
    assert.equal(refused.stderr, "");
    assert.equal(JSON.parse(refused.stdout).allowed, false);
    assert.match(JSON.parse(refused.stdout).reason, /terminal/);
  }
  for (const kind of ["rework", "resume"]) {
    assert.deepEqual(runJson(repository, ["send-check", "--board", repository.board, "--id", "unit-1", "--kind", kind]), { allowed: true });
  }
  const unknown = runResult(repository, ["send-check", "--board", repository.board, "--id", "missing", "--kind", "order"]);
  assert.equal(unknown.status, 3);
  assert.equal(JSON.parse(unknown.stdout).allowed, false);
  assert.match(JSON.parse(unknown.stdout).reason, /unknown|Unknown/);
});

test("render uses the stored timezone by default and accepts a --tz override", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1");

  const local = runJson(repository, ["render", "--board", repository.board, "--now", NOW]);
  const boardPath = path.join(repository.board, "board.md");
  assert.deepEqual(local, { path: boardPath });
  const localSource = fs.readFileSync(boardPath, "utf8");
  assert.match(localSource, /2026-01-02 03:04 UTC\+02:00/);
  assert.match(localSource, /2026-01-02 02:00 UTC\+02:00/);

  const override = runJson(repository, [
    "render", "--board", repository.board, "--tz", "America/New_York", "--now", NOW,
  ]);
  assert.deepEqual(override, { path: boardPath });
  const overrideSource = fs.readFileSync(boardPath, "utf8");
  assert.match(overrideSource, /2026-01-01 20:04 UTC-05:00/);
  assert.match(overrideSource, /2026-01-01 19:00 UTC-05:00/);

  const utcRepository = createRepository(t);
  initialize(utcRepository, null);
  addRow(utcRepository, "unit-1");
  runJson(utcRepository, ["render", "--board", utcRepository.board, "--now", NOW]);
  const utcSource = fs.readFileSync(path.join(utcRepository.board, "board.md"), "utf8");
  assert.match(utcSource, /2026-01-02 01:04 Z/);
  assert.match(utcSource, /2026-01-02 00:00 Z/);
  assert.doesNotMatch(utcSource, /UTC\+02:00/);
});

test("render includes Thread, Review, and the extensions count", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1", { thread: "order-thread-1" });
  runJson(repository, [
    "update", "--board", repository.board, "--id", "unit-1",
    "--max-at", "2026-01-02T05:00:00Z", "--reason", "More verification time", "--now", NOW,
  ]);
  moveTo(repository, "unit-1", "running");
  ingest(repository, "unit-1", [
    "FINAL unit-1: Finished the assigned unit",
    "Outcome: done",
    "Review: unit pass No blocking findings",
    "",
  ].join("\n"));

  runJson(repository, ["render", "--board", repository.board, "--now", NOW]);

  const source = fs.readFileSync(path.join(repository.board, "board.md"), "utf8");
  assert.match(source, /\| ID \| Status \| Thread \| Expected \| Maximum \| Last report \| Extensions \| Review \| Goal \|/);
  assert.match(source, /\| unit-1 \| done \| order-thread-1 \|.*\| 1 \| unit pass No blocking findings \| Goal for unit-1 \|/);
});

test("update records launch facts", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1");

  const updated = runJson(repository, [
    "update", "--board", repository.board, "--id", "unit-1",
    "--thread", "order-thread-1", "--client-request-id", "request-1", "--ledger", "ledger-1.json", "--now", NOW,
  ]);
  assert.equal(updated.thread, "order-thread-1");
  assert.equal(updated.client_request_id, "request-1");
  assert.equal(updated.ledger, "ledger-1.json");
  assert.equal(updated.max_at, "2026-01-02T04:00:00.000Z");
  assert.equal(updated.extensions, undefined);
});

test("update max-at extends the deadline, records the old and new values, and moves next-wake", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1");

  const updated = runJson(repository, [
    "update", "--board", repository.board, "--id", "unit-1",
    "--max-at", "2026-01-02T07:00:00+02:00", "--reason", "More verification time", "--now", NOW,
  ]);
  assert.equal(updated.max_at, "2026-01-02T05:00:00.000Z");
  assert.deepEqual(updated.extensions, [{
    from: "2026-01-02T04:00:00.000Z",
    to: "2026-01-02T05:00:00.000Z",
    reason: "More verification time",
    at: NORMALIZED_NOW,
  }]);
  assert.deepEqual(runJson(repository, ["next-wake", "--board", repository.board]), {
    wake_at: "2026-01-02T05:00:00.000Z",
    id: "unit-1",
    reason: "max",
  });
});

test("update rejects missing extension reasons and deadlines that do not move forward", (t) => {
  const repository = createRepository(t);
  initialize(repository);
  addRow(repository, "unit-1");

  for (const args of [
    ["--max-at", "2026-01-02T05:00:00Z"],
    ["--max-at", "2026-01-02T04:00:00Z", "--reason", "Equal is not later"],
    ["--max-at", "2026-01-02T03:00:00Z", "--reason", "Earlier is not later"],
    ["--reason", "Reason without an extension"],
  ]) {
    const refused = runResult(repository, ["update", "--board", repository.board, "--id", "unit-1", ...args]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /^ERROR: /);
  }
  assert.equal(readBoard(repository).rows[0].max_at, "2026-01-02T04:00:00.000Z");
  assert.equal(readBoard(repository).rows[0].extensions, undefined);
});

test("rebind replaces the overseer thread and retains every old id", (t) => {
  const repository = createRepository(t);
  initialize(repository);

  const first = runJson(repository, [
    "rebind", "--board", repository.board, "--overseer-thread", "overseer-thread-2", "--reason", "Session reset",
  ]);
  assert.equal(first.overseer_thread, "overseer-thread-2");
  assert.deepEqual(first.overseer_threads_history, ["overseer-thread-1"]);
  const second = runJson(repository, [
    "rebind", "--board", repository.board, "--overseer-thread", "overseer-thread-3",
  ]);
  assert.equal(second.overseer_thread, "overseer-thread-3");
  assert.deepEqual(second.overseer_threads_history, ["overseer-thread-1", "overseer-thread-2"]);
  assert.equal(readBoard(repository).overseer_thread, "overseer-thread-3");
});
