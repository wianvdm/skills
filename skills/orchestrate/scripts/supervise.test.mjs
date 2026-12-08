import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyEvent,
  checkStartBudget,
  createLedger,
  ledgerStatus,
  runLedgerCommand,
  supervise,
  validatePacket,
  validatePlan,
} from "./supervise.mjs";
import { tempStateDir } from "./test-support.mjs";

const SCRIPT = fileURLToPath(new URL("./supervise.mjs", import.meta.url));
const SCRIPTS_DIR = dirname(SCRIPT);

function makePacket(id = "U1") {
  return {
    id,
    role: "UNIT",
    goal: "Implement the fixed contract",
    context: {
      facts: ["The public contract is fixed."],
      files: ["src/example.ts"],
      prior_failures: [],
    },
    readable: ["src/", "test/"],
    writable: [`src/${id}.ts`],
    depends_on: [],
    contract: "Preserve the existing public interface.",
    constraints: ["Return BLOCKED when the contract is missing."],
    done_when: ["The focused test passes."],
    risk: { level: "low", reason: "Local reversible change." },
    difficulty: { level: "low", reason: "Mechanical implementation." },
    ambiguity: "low",
    time: {
      expected_active_minutes: 20,
      checkpoint_after_minutes: 5,
      max_active_minutes: 35,
      max_inactivity_minutes: 60,
      max_attempts: 2,
    },
  };
}

function makeEvent(type, at, extra = {}) {
  return { type, task_id: "U1", at, ...extra };
}

function makeCheckpoint(at = "2026-01-01T10:05:00Z") {
  return makeEvent("checkpoint", at, {
    checkpoint: {
      understanding: "Implement the fixed contract.",
      files_and_contract: "src/example.ts contains the implementation boundary.",
      approach: "Make the smallest contract-preserving change.",
      progress: "Added a focused failing test.",
      unknowns: [],
      remaining: "Implement the change and run the focused test.",
      revised_active_minutes: 10,
    },
  });
}

test("accepts a complete delegation packet", () => {
  assert.deepEqual(validatePacket(makePacket()), []);
});

test("rejects missing acceptance criteria, invalid budgets, globs, and read-only writes", () => {
  const packet = makePacket();
  packet.done_when = [];
  packet.time.checkpoint_after_minutes = 21;
  packet.risk.reason = "";
  packet.writable = ["src/*.ts"];
  const errors = validatePacket(packet);
  assert.ok(errors.some((error) => error.includes("done_when")));
  assert.ok(errors.some((error) => error.includes("checkpoint_after_minutes")));
  assert.ok(errors.some((error) => error.includes("risk.reason")));
  assert.ok(errors.some((error) => error.includes("not a glob")));

  const recon = makePacket("R1");
  recon.role = "RECON";
  assert.ok(validatePacket(recon).some((error) => error.includes("empty writable")));
});

test("validates dependencies, cycles, and write ordering", () => {
  const first = makePacket("U1");
  const second = makePacket("U2");
  second.writable = [...first.writable];
  assert.ok(validatePlan([first, second]).some((error) => error.includes("overlapping writable")));

  second.depends_on = ["U1"];
  assert.deepEqual(validatePlan([first, second]), []);
  first.depends_on = ["U2"];
  assert.ok(validatePlan([first, second]).some((error) => error.includes("cycle")));

  first.depends_on = ["missing"];
  second.depends_on = [];
  assert.ok(validatePlan([first, second]).some((error) => error.includes("unknown dependency")));
});

test("starts dependents only after successful completion and releases file ownership", () => {
  const first = makePacket("U1");
  const second = makePacket("U2");
  second.writable = [...first.writable];
  second.depends_on = ["U1"];
  const ledger = createLedger([first, second]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:01:00Z", { task_id: "U2", alias: "sonnet" })),
    /dependency U1 is running/,
  );
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:05:00Z"));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "U2", alias: "sonnet" }));
  assert.equal(ledger.tasks[1].state, "running");
});

test("emits checkpoint, expected-budget, and hard-limit actions once", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));

  const checkpointActions = supervise(ledger, "2026-01-01T10:05:00Z");
  assert.deepEqual(checkpointActions.map((item) => item.type), ["request_checkpoint"]);
  assert.deepEqual(supervise(ledger, "2026-01-01T10:05:00Z"), []);
  applyEvent(ledger, makeCheckpoint());
  assert.equal(ledger.tasks[0].history.filter((item) => item.type === "checkpoint").length, 1);

  const budgetActions = supervise(ledger, "2026-01-01T10:20:00Z");
  assert.deepEqual(budgetActions.map((item) => item.type), ["budget_exceeded"]);
  assert.deepEqual(supervise(ledger, "2026-01-01T10:20:00Z"), []);
  applyEvent(ledger, makeEvent("decision", "2026-01-01T10:20:00Z", {
    action: "budget_exceeded",
    decision: "continue",
    reason: "One focused acceptance check remains.",
  }));
  assert.deepEqual(ledger.tasks[0].attention, []);

  assert.deepEqual(supervise(ledger, "2026-01-01T10:34:00Z"), []);
  const timeoutActions = supervise(ledger, "2026-01-01T10:35:00Z");
  assert.deepEqual(timeoutActions.map((item) => item.type), ["stop_task"]);
  assert.equal(ledger.tasks[0].state, "timed_out");
  assert.deepEqual(supervise(ledger, "2026-01-01T10:36:00Z"), []);
  assert.deepEqual(ledgerStatus(ledger, "2026-01-01T10:36:00Z").tasks[0].writable, ["src/U1.ts"]);
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:36:00Z", { alias: "sonnet-high" })),
    /has not confirmed/,
  );
  applyEvent(ledger, makeEvent("confirm_stop", "2026-01-01T10:36:00Z"));
  assert.deepEqual(ledgerStatus(ledger, "2026-01-01T10:36:00Z").tasks[0].writable, []);
});

test("uses observed activity for stall detection without repeating an action", () => {
  const packet = makePacket();
  packet.time = {
    expected_active_minutes: 60,
    checkpoint_after_minutes: 60,
    max_active_minutes: 120,
    max_inactivity_minutes: 4,
    max_attempts: 2,
  };
  const ledger = createLedger([packet]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));

  assert.deepEqual(supervise(ledger, "2026-01-01T10:04:00Z").map((item) => item.type), ["request_activity"]);
  assert.deepEqual(supervise(ledger, "2026-01-01T10:04:00Z"), []);
  applyEvent(ledger, makeEvent("activity", "2026-01-01T10:04:30Z", { kind: "process_output" }));
  assert.deepEqual(ledger.tasks[0].attention, []);
  assert.deepEqual(supervise(ledger, "2026-01-01T10:08:29Z"), []);
  assert.deepEqual(supervise(ledger, "2026-01-01T10:08:30Z").map((item) => item.type), ["request_activity"]);
});

test("pauses active time while blocked", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("block", "2026-01-01T10:10:00Z", { reason: "Need a behaviour decision." }));
  assert.equal(ledgerStatus(ledger, "2026-01-01T11:00:00Z").tasks[0].active_minutes, 10);
  assert.deepEqual(supervise(ledger, "2026-01-01T11:00:00Z"), []);

  applyEvent(ledger, makeEvent("resume", "2026-01-01T11:00:00Z"));
  const status = ledgerStatus(ledger, "2026-01-01T11:05:00Z").tasks[0];
  assert.equal(status.active_minutes, 15);
  assert.equal(status.total_active_minutes, 15);
});

test("gives retries a fresh attempt budget while preserving total time and attempt cap", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("fail", "2026-01-01T10:05:00Z", { reason: "Focused test failed." }));
  applyEvent(ledger, makeEvent("start", "2026-01-01T11:00:00Z", { alias: "sonnet-high" }));

  const status = ledgerStatus(ledger, "2026-01-01T11:02:00Z").tasks[0];
  assert.equal(status.attempt, 2);
  assert.equal(status.active_minutes, 2);
  assert.equal(status.total_active_minutes, 7);
  applyEvent(ledger, makeEvent("fail", "2026-01-01T11:02:00Z", { reason: "Focused test failed again." }));
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T11:03:00Z", { alias: "opus" })),
    /maximum attempts exhausted/,
  );
});

test("rejects a reviewer alias that wrote a direct or transitive dependency", () => {
  const first = makePacket("U1");
  const second = makePacket("U2");
  second.writable = [...first.writable];
  second.depends_on = ["U1"];
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U2"];
  const ledger = createLedger([first, second, reviewer]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:05:00Z"));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "U2", alias: "opus" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z", { task_id: "U2" }));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "opus" })),
    /R1: alias opus wrote dependency U2; reviewers must use another alias/,
  );
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "sonnet" })),
    /R1: alias sonnet wrote dependency U1; reviewers must use another alias/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "kfc" }));
  assert.equal(ledger.tasks[2].state, "running");
});

test("rejects a reviewer alias that wrote a dependency on any earlier attempt", () => {
  const writer = makePacket("U1");
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U1"];
  const ledger = createLedger([writer, reviewer]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "opus" }));
  applyEvent(ledger, makeEvent("fail", "2026-01-01T10:05:00Z", { reason: "Focused test failed." }));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { alias: "kfc" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z"));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "opus" })),
    /R1: alias opus wrote dependency U1; reviewers must use another alias/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "gbc" }));
  assert.equal(ledger.tasks[1].state, "running");
});

test("allows a reviewer alias matching a dependency that wrote nothing", () => {
  const scout = makePacket("N1");
  scout.role = "RECON";
  scout.writable = [];
  const reviewer = makePacket("R1");
  reviewer.role = "JUDGE";
  reviewer.writable = [];
  reviewer.depends_on = ["N1"];
  const ledger = createLedger([scout, reviewer]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { task_id: "N1", alias: "sonnet" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:05:00Z", { task_id: "N1" }));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "R1", alias: "sonnet" }));
  assert.equal(ledger.tasks[1].state, "running");
});

test("rejects an extension after the old hard limit was reached", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  assert.throws(
    () => applyEvent(ledger, makeEvent("extend", "2026-01-01T10:35:00Z", {
      max_active_minutes: 50,
      reason: "Late extension attempt.",
    })),
    /maximum active time was already reached/,
  );
});

test("requires an explicit extension before increasing the hard limit", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeCheckpoint("2026-01-01T10:01:00Z"));
  assert.deepEqual(supervise(ledger, "2026-01-01T10:20:00Z").map((item) => item.type), ["budget_exceeded"]);
  applyEvent(ledger, makeEvent("decision", "2026-01-01T10:20:00Z", {
    action: "budget_exceeded",
    decision: "continue_with_extension",
    reason: "The remaining fixture is identified and bounded.",
  }));
  applyEvent(ledger, makeEvent("extend", "2026-01-01T10:20:00Z", {
    max_active_minutes: 50,
    reason: "One remaining fixture was absent from the original estimate.",
  }));
  assert.deepEqual(supervise(ledger, "2026-01-01T10:35:00Z"), []);
  assert.deepEqual(supervise(ledger, "2026-01-01T10:50:00Z").map((item) => item.type), ["stop_task"]);
});

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

function writePacket(dir, packet) {
  const path = join(dir, `packet-${packet.id}.json`);
  writeFileSync(path, JSON.stringify(packet), "utf8");
  return path;
}

function readLedger(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

test("add appends validated tasks to an existing ledger", () => {
  const dir = mkdtempSync(join(tmpdir(), "supervise-add-"));
  const ledgerPath = join(dir, "ledger.json");
  const first = writePacket(dir, makePacket("U1"));
  const second = writePacket(dir, makePacket("U2"));

  const init = runCli(["init", ledgerPath, first]);
  assert.equal(init.status, 0, init.stderr);

  const added = runCli(["add", ledgerPath, second]);
  assert.equal(added.status, 0, added.stderr);
  assert.equal(added.stdout.trim(), "Added 1 task(s)");
  const ledger = readLedger(ledgerPath);
  assert.deepEqual(ledger.tasks.map((task) => task.packet.id), ["U1", "U2"]);
  assert.equal(ledger.tasks[1].state, "pending");
});

test("add rejects a duplicate id, an unknown dependency, and unordered write overlap", () => {
  const dir = mkdtempSync(join(tmpdir(), "supervise-add-"));
  const ledgerPath = join(dir, "ledger.json");
  const first = writePacket(dir, makePacket("U1"));
  assert.equal(runCli(["init", ledgerPath, first]).status, 0);

  const duplicate = runCli(["add", ledgerPath, writePacket(dir, makePacket("U1"))]);
  assert.equal(duplicate.status, 1);
  assert.match(duplicate.stderr, /duplicate id/);

  const orphan = makePacket("U2");
  orphan.depends_on = ["missing"];
  const unknown = runCli(["add", ledgerPath, writePacket(dir, orphan)]);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown dependency missing/);

  const overlap = makePacket("U3");
  overlap.writable = [...makePacket("U1").writable];
  const unordered = runCli(["add", ledgerPath, writePacket(dir, overlap)]);
  assert.equal(unordered.status, 1);
  assert.match(unordered.stderr, /overlapping writable/);

  assert.deepEqual(readLedger(ledgerPath).tasks.map((task) => task.packet.id), ["U1"]);
});

test("add errors when the ledger does not exist", () => {
  const dir = mkdtempSync(join(tmpdir(), "supervise-add-"));
  const result = runCli(["add", join(dir, "ledger.json"), writePacket(dir, makePacket())]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Ledger does not exist/);
});

test("starts a JUDGE after a failed writer and still rejects the writer's alias", () => {
  const writer = makePacket("U1");
  const judge = makePacket("J1");
  judge.role = "JUDGE";
  judge.writable = [];
  judge.depends_on = ["U1"];
  const ledger = createLedger([writer, judge]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("fail", "2026-01-01T10:05:00Z", { reason: "Focused test failed." }));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "J1", alias: "sonnet" })),
    /J1: alias sonnet wrote dependency U1; reviewers must use another alias/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "J1", alias: "kfc" }));
  assert.equal(ledger.tasks[1].state, "running");
});

test("starts an ADVISE for a blocked asker and rejects the asker's alias", () => {
  const writer = makePacket("U1");
  const adviser = makePacket("A1");
  adviser.role = "ADVISE";
  adviser.writable = [];
  adviser.depends_on = ["U1"];
  const ledger = createLedger([writer, adviser]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "kfc" }));
  applyEvent(ledger, makeEvent("block", "2026-01-01T10:05:00Z", { reason: "ADVICE_NEEDED: two designs fit." }));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "A1", alias: "kfc" })),
    /A1: alias kfc ran dependency U1; advisers must use another alias/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "A1", alias: "fable" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z", { task_id: "A1", result: "Adjust: use design B." }));
  applyEvent(ledger, makeEvent("resume", "2026-01-01T10:11:00Z"));
  assert.equal(ledger.tasks[0].state, "running");
  assert.equal(ledger.tasks[0].attempt, 1);
});

test("checks an ADVISE against a reviewing asker and the writer it reviews", () => {
  const writer = makePacket("U1");
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U1"];
  const adviser = makePacket("A1");
  adviser.role = "ADVISE";
  adviser.writable = [];
  adviser.depends_on = ["R1"];
  const ledger = createLedger([writer, reviewer, adviser]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "kfc" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:05:00Z", { result: "Done." }));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "R1", alias: "opus" }));
  applyEvent(ledger, makeEvent("block", "2026-01-01T10:08:00Z", { task_id: "R1", reason: "ADVICE_NEEDED" }));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:09:00Z", { task_id: "A1", alias: "opus" })),
    /A1: alias opus ran dependency R1; advisers must use another alias/,
  );
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:09:00Z", { task_id: "A1", alias: "kfc" })),
    /A1: alias kfc wrote dependency U1; advisers must use another alias/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:09:00Z", { task_id: "A1", alias: "fable" }));
  assert.equal(ledger.tasks[2].state, "running");
});

test("checks an ADVISE against the asker's latest attempt only", () => {
  const writer = makePacket("U1");
  const adviser = makePacket("A1");
  adviser.role = "ADVISE";
  adviser.writable = [];
  adviser.depends_on = ["U1"];
  const ledger = createLedger([writer, adviser]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "opus" }));
  applyEvent(ledger, makeEvent("fail", "2026-01-01T10:05:00Z", { reason: "Provider error." }));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { alias: "kfc" }));
  applyEvent(ledger, makeEvent("block", "2026-01-01T10:08:00Z", { reason: "ADVICE_NEEDED" }));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:09:00Z", { task_id: "A1", alias: "kfc" })),
    /A1: alias kfc ran dependency U1; advisers must use another alias/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:09:00Z", { task_id: "A1", alias: "opus" }));
  assert.equal(ledger.tasks[1].state, "running");
});

test("refuses ADVISE on a running asker and JUDGE on a blocked one", () => {
  const writer = makePacket("U1");
  const adviser = makePacket("A1");
  adviser.role = "ADVISE";
  adviser.writable = [];
  adviser.depends_on = ["U1"];
  const judge = makePacket("J1");
  judge.role = "JUDGE";
  judge.writable = [];
  judge.depends_on = ["U1"];
  const ledger = createLedger([writer, adviser, judge]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "kfc" }));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:01:00Z", { task_id: "A1", alias: "fable" })),
    /A1: dependency U1 is running, not succeeded, failed, cancelled, stopped, or blocked/,
  );
  applyEvent(ledger, makeEvent("block", "2026-01-01T10:02:00Z", { reason: "ADVICE_NEEDED" }));
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:03:00Z", { task_id: "J1", alias: "fable" })),
    /J1: dependency U1 is blocked, not succeeded, failed, cancelled, or stopped/,
  );
});

test("rejects writable files on an ADVISE packet", () => {
  const adviser = makePacket("A1");
  adviser.role = "ADVISE";
  assert.ok(validatePacket(adviser).some((error) => error.includes("empty writable")));
});

test("still refuses a UNIT whose dependency failed", () => {
  const first = makePacket("U1");
  const second = makePacket("U2");
  second.writable = [...first.writable];
  second.depends_on = ["U1"];
  const ledger = createLedger([first, second]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("fail", "2026-01-01T10:05:00Z", { reason: "Focused test failed." }));
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "U2", alias: "kfc" })),
    /U2: dependency U1 is failed, not succeeded/,
  );
});

test("reject returns a refused dispatch to its pre-start state without consuming an attempt", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("reject", "2026-01-01T10:00:30Z", { reason: "Provider quota exhausted." }));
  const task = ledger.tasks[0];
  assert.equal(task.state, "pending");
  assert.equal(task.attempt, 0);
  assert.equal(task.alias, null);
  assert.ok(task.history.some((item) => item.type === "reject" && item.reason === "Provider quota exhausted."));

  applyEvent(ledger, makeEvent("start", "2026-01-01T10:01:00Z", { alias: "kfc" }));
  assert.equal(task.state, "running");
  assert.equal(task.attempt, 1);
  assert.equal(task.alias, "kfc");
});

test("reject restores the failed state, attempt count, and alias of a restarted task", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("fail", "2026-01-01T10:05:00Z", { reason: "Focused test failed." }));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { alias: "opus" }));
  applyEvent(ledger, makeEvent("reject", "2026-01-01T10:06:30Z", { reason: "Provider unavailable." }));
  const task = ledger.tasks[0];
  assert.equal(task.state, "failed");
  assert.equal(task.attempt, 1);
  assert.equal(task.alias, "sonnet");
  assert.equal(task.finished_at, "2026-01-01T10:05:00.000Z");

  applyEvent(ledger, makeEvent("start", "2026-01-01T10:07:00Z", { alias: "kfc" }));
  assert.equal(task.attempt, 2);
});

test("reject restores the confirmed stop of a restarted timed-out task", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  supervise(ledger, "2026-01-01T10:35:00Z");
  applyEvent(ledger, makeEvent("confirm_stop", "2026-01-01T10:36:00Z"));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:37:00Z", { alias: "opus" }));
  applyEvent(ledger, makeEvent("reject", "2026-01-01T10:37:30Z", { reason: "Provider unavailable." }));
  const task = ledger.tasks[0];
  assert.equal(task.state, "timed_out");
  assert.equal(task.stop_confirmed_at, "2026-01-01T10:36:00.000Z");
  assert.equal(task.attempt, 1);
  assert.deepEqual(ledgerStatus(ledger, "2026-01-01T10:38:00Z").tasks[0].attention, []);
});

test("refuses reject once the attempt produced a checkpoint, activity, or ran past the window", () => {
  const checkpointRun = createLedger([makePacket()]);
  applyEvent(checkpointRun, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(checkpointRun, makeCheckpoint("2026-01-01T10:01:00Z"));
  assert.throws(
    () => applyEvent(checkpointRun, makeEvent("reject", "2026-01-01T10:01:30Z", { reason: "Provider quota exhausted." })),
    /reject only applies before the agent ran; record fail/,
  );
  assert.equal(checkpointRun.tasks[0].state, "running");
  assert.equal(checkpointRun.tasks[0].attempt, 1);

  const activeRun = createLedger([makePacket()]);
  applyEvent(activeRun, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(activeRun, makeEvent("activity", "2026-01-01T10:00:45Z", { kind: "process_output" }));
  assert.throws(
    () => applyEvent(activeRun, makeEvent("reject", "2026-01-01T10:01:00Z", { reason: "Provider quota exhausted." })),
    /reject only applies before the agent ran; record fail/,
  );

  const windowRun = createLedger([makePacket()]);
  applyEvent(windowRun, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  assert.throws(
    () => applyEvent(windowRun, makeEvent("reject", "2026-01-01T10:03:00Z", { reason: "Provider quota exhausted." })),
    /reject only applies before the agent ran; record fail/,
  );
});

test("accepts reject at the end of the reject window", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("reject", "2026-01-01T10:02:00Z", { reason: "Provider quota exhausted." }));
  assert.equal(ledger.tasks[0].state, "pending");
  assert.equal(ledger.tasks[0].attempt, 0);
});

test("ignores a rejected start in the reviewer-alias check", () => {
  const writer = makePacket("U1");
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U1"];
  const secondReviewer = makePacket("R2");
  secondReviewer.role = "REVIEW";
  secondReviewer.writable = [];
  secondReviewer.depends_on = ["U1"];
  const ledger = createLedger([writer, reviewer, secondReviewer]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "opus" }));
  applyEvent(ledger, makeEvent("reject", "2026-01-01T10:00:30Z", { reason: "Provider unavailable." }));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:01:00Z", { alias: "kfc" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z"));

  applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "opus" }));
  assert.equal(ledger.tasks[1].state, "running");
  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:12:00Z", { task_id: "R2", alias: "kfc" })),
    /R2: alias kfc wrote dependency U1; reviewers must use another alias/,
  );
});

test("rejects absolute, escaping, current-directory, and whitespace-padded writable paths", () => {
  const absolute = makePacket();
  absolute.writable = ["/abs/a.js"];
  assert.ok(validatePacket(absolute).some((error) => error.includes("must be a relative path")));

  const escaping = makePacket();
  escaping.writable = ["../a.js"];
  assert.ok(validatePacket(escaping).some((error) => error.includes("must not escape")));

  const currentDirectory = makePacket();
  currentDirectory.writable = ["."];
  assert.ok(validatePacket(currentDirectory).some((error) => error.includes("writable entries must name a file")));

  const padded = makePacket();
  padded.readable = [" src/a.js "];
  assert.ok(validatePacket(padded).some((error) => error.includes("whitespace")));
});

test("accepts readable entries that are normalized only", () => {
  const packet = makePacket();
  packet.readable = [".", "../shared/", "/abs/ref.md", "docs\\guide.md"];
  assert.deepEqual(validatePacket(packet), []);

  const ledger = createLedger([packet]);
  assert.deepEqual(ledger.tasks[0].packet.readable, [".", "../shared/", "/abs/ref.md", "docs/guide.md"]);
  assert.deepEqual(packet.readable, [".", "../shared/", "/abs/ref.md", "docs\\guide.md"]);
});

test("detects writable overlap across case and normalization differences", () => {
  const first = makePacket("U1");
  const second = makePacket("U2");
  first.writable = ["./a.js"];
  second.writable = ["A.js"];
  assert.ok(validatePlan([first, second]).some((error) => error.includes("overlapping writable")));
});

test("stores normalized paths in the ledger without mutating the caller's packet", () => {
  const packet = makePacket();
  packet.writable = ["./src//U1.ts"];
  const ledger = createLedger([packet]);
  assert.deepEqual(packet.writable, ["./src//U1.ts"]);
  assert.deepEqual(ledger.tasks[0].packet.writable, ["src/U1.ts"]);
});

test("reject requires a running task and a reason", () => {
  const ledger = createLedger([makePacket()]);
  assert.throws(
    () => applyEvent(ledger, makeEvent("reject", "2026-01-01T10:00:00Z", { reason: "No run yet." })),
    /reject requires state running/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  assert.throws(
    () => applyEvent(ledger, makeEvent("reject", "2026-01-01T10:01:00Z")),
    /reject.reason is required/,
  );
  assert.equal(ledger.tasks[0].state, "running");
  assert.equal(ledger.tasks[0].attempt, 1);
});

test("normalizes readable and writable paths before overlap checks", () => {
  const first = makePacket("U1");
  const second = makePacket("U2");
  first.writable = ["src/shared.ts"];
  second.writable = ["./src//shared.ts"];
  assert.ok(validatePlan([first, second]).some((error) => error.includes("overlapping writable")));

  const third = makePacket("U3");
  third.writable = ["src\\shared.ts"];
  assert.ok(validatePlan([first, third]).some((error) => error.includes("overlapping writable")));
});

test("rejects a writable entry ending in a separator", () => {
  const packet = makePacket();
  packet.writable = ["src/"];
  assert.ok(validatePacket(packet).some((error) => error.includes("writable entries must name a file")));

  const windowsPacket = makePacket();
  windowsPacket.writable = [".\\src\\"];
  assert.ok(validatePacket(windowsPacket).some((error) => error.includes("writable entries must name a file")));
});

test("status flags an unconfirmed timed-out task with confirm_stop", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  supervise(ledger, "2026-01-01T10:35:00Z");
  const timedOut = ledgerStatus(ledger, "2026-01-01T10:36:00Z").tasks[0];
  assert.equal(timedOut.state, "timed_out");
  assert.deepEqual(timedOut.attention, ["confirm_stop"]);

  applyEvent(ledger, makeEvent("confirm_stop", "2026-01-01T10:36:00Z"));
  assert.deepEqual(ledgerStatus(ledger, "2026-01-01T10:37:00Z").tasks[0].attention, []);
});

test("cancels a confirmed-stopped timed-out task but not an unconfirmed one", () => {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  supervise(ledger, "2026-01-01T10:35:00Z");
  assert.throws(
    () => applyEvent(ledger, makeEvent("cancel", "2026-01-01T10:36:00Z", { reason: "No longer needed." })),
    /cancel requires state pending or running or blocked/,
  );
  applyEvent(ledger, makeEvent("confirm_stop", "2026-01-01T10:36:00Z"));
  applyEvent(ledger, makeEvent("cancel", "2026-01-01T10:37:00Z", { reason: "No longer needed." }));
  assert.equal(ledger.tasks[0].state, "cancelled");
});

test("compares reviewer and writer aliases case-insensitively", () => {
  const writer = makePacket("U1");
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U1"];
  const ledger = createLedger([writer, reviewer]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "opus" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:05:00Z"));

  assert.throws(
    () => applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "R1", alias: "Opus" })),
    /R1: alias Opus wrote dependency U1; reviewers must use another alias/,
  );
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:06:00Z", { task_id: "R1", alias: "kfc" }));
  assert.equal(ledger.tasks[1].state, "running");
});

test("cancels a pending task that will not run", () => {
  const first = makePacket("U1");
  const second = makePacket("U2");
  second.depends_on = ["U1"];
  const ledger = createLedger([first, second]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  applyEvent(ledger, makeEvent("fail", "2026-01-01T10:05:00Z", { reason: "Focused test failed." }));
  applyEvent(ledger, makeEvent("cancel", "2026-01-01T10:06:00Z", {
    task_id: "U2",
    reason: "Writer failed; the dependent will not run.",
  }));
  const task = ledger.tasks[1];
  assert.equal(task.state, "cancelled");
  assert.equal(task.attempt, 0);
});

test("record accepts an inline JSON event and defaults a missing at to now", () => {
  const dir = mkdtempSync(join(tmpdir(), "supervise-record-"));
  const ledgerPath = join(dir, "ledger.json");
  assert.equal(runCli(["init", ledgerPath, writePacket(dir, makePacket())]).status, 0);

  const inline = runCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"sonnet"}']);
  assert.equal(inline.status, 0, inline.stderr);
  assert.equal(inline.stdout.trim(), "Recorded start");
  const task = readLedger(ledgerPath).tasks[0];
  assert.equal(task.state, "running");
  assert.ok(Number.isFinite(Date.parse(task.started_at)));
});

const BUDGET_ROLES = ["RECON", "RUNNER", "UNIT", "FEATURE", "ARCH", "REVIEW", "JUDGE"];
const BUDGET_REGISTRY = `# pools
Hermetic registry for budget CLI tests.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| pool-a | 3 | - | |
| claude-personal | 3 | - | |
`;
const BUDGET_PRESET = `# fixture
Hermetic preset for budget CLI tests.

POOLS
| Pool | Level | Notes |
| :--- | :--- | :--- |
| pool-a | ok | |
| claude-personal | save | |

MODELS
| Alias | Pool | Provider | Model | Options | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- |
| kfc | pool-a | prov | vendor/model-a | | |
| p-sonnet | claude-personal | claude | sonnet | | |

ROUTES
| Role | Order |
| :--- | :--- |
${BUDGET_ROLES.map((role) => `| [${role}] | kfc, p-sonnet |`).join("\n")}
`;
const BUDGET_SCRIPT = join(SCRIPTS_DIR, "budget.mjs");

// Fixture presets keep budget CLI runs off the real presets; every state path is a temp dir.
function makeBudgetEnv() {
  const { root, stateDir } = tempStateDir("supervise-budget-");
  const presets = join(root, "presets");
  mkdirSync(presets);
  writeFileSync(join(presets, "pools.md"), BUDGET_REGISTRY, "utf8");
  writeFileSync(join(presets, "fixture.md"), BUDGET_PRESET, "utf8");
  writeFileSync(join(presets, "detect.json"), "[]", "utf8");
  return { dir: root, stateDir, presets };
}

function runScript(script, args, env, cwd) {
  const inherited = Object.entries(process.env).filter(([name]) => !name.startsWith("ORCHESTRATE_"));
  const settings = {
    ...Object.fromEntries(inherited),
    ORCHESTRATE_STATE_DIR: env.stateDir,
    ORCHESTRATE_PRESETS_DIR: env.presets,
    ORCHESTRATE_REGISTRY: join(env.presets, "pools.md"),
    ORCHESTRATE_T3_CACHE_DIR: join(env.dir, "cache"),
    HOME: env.dir,
    USERPROFILE: env.dir,
  };
  return spawnSync(process.execPath, [script, ...args], { encoding: "utf8", env: settings, cwd });
}

const runBudgetCli = (args, env) => runScript(SCRIPT, args, env);
const runBudget = (args, env) => runScript(BUDGET_SCRIPT, args, env);

function startSession(env, preset = "fixture") {
  const started = runBudget(["session", "start", preset], env);
  assert.equal(started.status, 0, started.stderr);
  return JSON.parse(started.stdout).session;
}

function tripPoolA(env) {
  const tripped = runBudget(["trip", "pool-a", "--kind", "quota", "--until", "2999-01-01T00:00:00Z"], env);
  assert.equal(tripped.status, 0, tripped.stderr);
}

test("start trusts a live acquire lease instead of double-counting its projected usage", () => {
  const env = makeBudgetEnv();
  const now = new Date();
  const registryPath = join(env.presets, "pools.md");
  const registry = readFileSync(registryPath, "utf8")
    .replace("| pool-a | 3 | - | |", "| pool-a | 3 | t3:inst/w2 | |");
  writeFileSync(registryPath, `${registry}\nCOSTS\n| Key | Window | Points |\n| :--- | :--- | :--- |\n| pool-a | w2 | 27 |\n`, "utf8");
  mkdirSync(join(env.dir, "cache"));
  writeFileSync(join(env.dir, "cache", "inst.json"), JSON.stringify({
    usageLimits: {
      checkedAt: now.toISOString(),
      windows: [{ id: "w2", usedPercent: 20, resetsAt: new Date(now.getTime() + 150 * 60_000).toISOString(), windowDurationMins: 300 }],
    },
  }), "utf8");
  const session = startSession(env);
  const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--task", "U1", "--now", now.toISOString()], env);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease_id;
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env).status, 0);
  const startEvent = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease, at: now.toISOString() });
  const recorded = runBudgetCli(["record", ledgerPath, startEvent], env);
  assert.equal(recorded.status, 0, recorded.stderr);
});

test("start refuses a lease already held by another running task", () => {
  const env = makeBudgetEnv();
  const session = startSession(env);
  const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc"], env);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease_id;
  const ledgerPath = join(env.dir, "ledger.json");
  const packets = [makePacket("U1"), makePacket("U2")].map((packet) => writePacket(env.dir, packet));
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, ...packets], env).status, 0);
  const first = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease });
  assert.equal(runBudgetCli(["record", ledgerPath, first], env).status, 0);
  const second = JSON.stringify({ type: "start", task_id: "U2", alias: "kfc", lease });
  const refused = runBudgetCli(["record", ledgerPath, second], env);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, new RegExp(`lease ${lease} is already held by U1`));
  assert.deepEqual(readLedger(ledgerPath).tasks.map((task) => task.state), ["running", "pending"]);
});

test("preset-only ledger accepts a live lease acquired through a session", () => {
  const env = makeBudgetEnv();
  const session = startSession(env);
  const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--task", "U1"], env);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease_id;
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--preset", "fixture", writePacket(env.dir, makePacket())], env).status, 0);
  const event = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease });
  const recorded = runBudgetCli(["record", ledgerPath, event], env);
  assert.equal(recorded.status, 0, recorded.stderr);
  assert.equal(readLedger(ledgerPath).tasks[0].state, "running");
});

test("start refuses mismatched and expired acquire leases", () => {
  const env = makeBudgetEnv();
  const session = startSession(env);
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env).status, 0);
  const wrongTask = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--task", "WRONG"], env);
  const wrongTaskId = JSON.parse(wrongTask.stdout).lease_id;
  const mismatch = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease: wrongTaskId });
  const refused = runBudgetCli(["record", ledgerPath, mismatch], env);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /task WRONG, expected U1/);
  assert.equal(readLedger(ledgerPath).tasks[0].state, "pending");
  assert.equal(runBudget(["release", wrongTaskId, "--outcome", "cancelled"], env).status, 0);

  const past = new Date(Date.now() - 120_000).toISOString();
  const expired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--task", "U1", "--ttl", "1", "--now", past], env);
  const expiredId = JSON.parse(expired.stdout).lease_id;
  const expiredEvent = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease: expiredId });
  const expiredResult = runBudgetCli(["record", ledgerPath, expiredEvent], env);
  assert.equal(expiredResult.status, 1);
  assert.match(expiredResult.stderr, new RegExp(`lease ${expiredId} is missing or expired`));
});

test("session end releases terminal-task leases and reports pending and running work", () => {
  const env = makeBudgetEnv();
  const now = Date.now();
  const at = (offsetSeconds) => new Date(now + offsetSeconds * 1000).toISOString();
  const started = runBudget(["session", "start", "fixture", "--now", at(0)], env);
  const session = JSON.parse(started.stdout).session;
  const packets = [makePacket("U1"), makePacket("U2"), makePacket("U3")].map((packet) => writePacket(env.dir, packet));
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, ...packets], env).status, 0);
  const storedSession = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.deepEqual(storedSession.ledgers, [ledgerPath]);
  assert.equal(runBudgetCli(["add", ledgerPath, "--session", session, writePacket(env.dir, makePacket("U4"))], env).status, 0);
  const dedupedSession = JSON.parse(readFileSync(join(env.stateDir, "sessions", `${session}.json`), "utf8"));
  assert.deepEqual(dedupedSession.ledgers, [ledgerPath]);
  assert.equal(runBudget(["session", "end", "--session", session, "--now", at(1)], env).status, 0);

  const closeoutEnv = makeBudgetEnv();
  const closeoutSession = startSession(closeoutEnv);
  const closeoutLedger = join(closeoutEnv.dir, "ledger.json");
  const closeoutPackets = [makePacket("U1"), makePacket("U2"), makePacket("U3")].map((packet) => writePacket(closeoutEnv.dir, packet));
  assert.equal(runBudgetCli(["init", closeoutLedger, "--session", closeoutSession, ...closeoutPackets], closeoutEnv).status, 0);
  const leases = ["U1", "U2"].map((task) => {
    const acquired = runBudget(["acquire", "UNIT", "--session", closeoutSession, "--alias", "kfc", "--task", task, "--now", at(0)], closeoutEnv);
    assert.equal(acquired.status, 0, acquired.stderr);
    return JSON.parse(acquired.stdout).lease_id;
  });
  leases.forEach((lease, index) => {
    const event = JSON.stringify({ type: "start", task_id: `U${index + 1}`, alias: "kfc", lease, at: at(index + 1) });
    assert.equal(runBudgetCli(["record", closeoutLedger, event], closeoutEnv).status, 0);
  });
  assert.equal(runBudgetCli(["record", closeoutLedger, JSON.stringify({ type: "succeed", task_id: "U1", at: at(3) })], closeoutEnv).status, 0);
  const ended = runBudget(["session", "end", "--session", closeoutSession, "--now", at(4)], closeoutEnv);
  assert.equal(ended.status, 0, ended.stderr);
  const result = JSON.parse(ended.stdout);
  assert.deepEqual(result.invariant, { pending: ["U3"], running: ["U2"], released: [leases[0]], held: [leases[1]] });
  assert.ok(result.warnings.some((warning) => warning.includes("pending task U3")));
  assert.ok(result.warnings.some((warning) => warning.includes("running or blocked task U2")));
  assert.ok(result.warnings.some((warning) => warning.includes(`still holds lease ${leases[1]}`)));
  assert.equal(existsSync(join(closeoutEnv.stateDir, "leases", "pool-a", "0.json")), false);
  assert.equal(existsSync(join(closeoutEnv.stateDir, "leases", "pool-a", "1.json")), true);
  assert.equal(existsSync(join(closeoutEnv.stateDir, "sessions", `${closeoutSession}.json`)), false);
});

test("session end holds a lease when its task id is running in another ledger", () => {
  const env = makeBudgetEnv();
  const session = startSession(env);
  const ledgers = ["first.json", "second.json"].map((name) => join(env.dir, name));
  for (const ledgerPath of ledgers) {
    assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env).status, 0);
  }
  const leases = ledgers.map(() => {
    const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--task", "U1"], env);
    assert.equal(acquired.status, 0, acquired.stderr);
    return JSON.parse(acquired.stdout).lease_id;
  });
  for (const [index, ledgerPath] of ledgers.entries()) {
    const event = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease: leases[index] });
    assert.equal(runBudgetCli(["record", ledgerPath, event], env).status, 0);
  }
  assert.equal(runBudgetCli(["record", ledgers[0], JSON.stringify({ type: "succeed", task_id: "U1" })], env).status, 0);
  const ended = runBudget(["session", "end", "--session", session], env);
  assert.equal(ended.status, 0, ended.stderr);
  const result = JSON.parse(ended.stdout);
  assert.deepEqual(result.invariant.running, ["U1"]);
  assert.ok(result.invariant.held.includes(leases[1]));
  assert.ok(!result.invariant.released?.includes(leases[1]));
  assert.ok(result.warnings.some((warning) => warning.includes(`still holds lease ${leases[1]}`)));
  assert.equal(existsSync(join(env.stateDir, "leases", "pool-a", "1.json")), true);
});

test("start on a ledger with a session is rejected for an alias whose pool is off", () => {
  const env = makeBudgetEnv();
  const ledgerPath = join(env.dir, "ledger.json");
  const session = startSession(env);
  tripPoolA(env);
  const init = runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env);
  assert.equal(init.status, 0, init.stderr);
  const ledger = readLedger(ledgerPath);
  assert.equal(ledger.preset, "fixture");
  assert.equal(ledger.session, session);
  assert.equal(ledger.snapshot.preset, "fixture");
  assert.equal(ledger.preset_hash, ledger.snapshot.hash);

  const rejected = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"kfc"}'], env);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /U1: alias kfc not allowed for UNIT: pool pool-a is off \(trip, until 2999-01-01/);
  assert.equal(readLedger(ledgerPath).tasks[0].state, "pending");

  const allowed = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"p-sonnet"}'], env);
  assert.equal(allowed.status, 0, allowed.stderr);
});

test("base ledger init, add and record work without a pool or budget alias check", () => {
  const env = makeBudgetEnv();
  rmSync(join(env.presets, "fixture.md"));
  rmSync(join(env.presets, "detect.json"));
  writeFileSync(join(env.presets, "pools.md"), "# pools\n\nNo managed pools.\n", "utf8");
  const started = runBudget(["session", "start"], env);
  assert.equal(started.status, 0, started.stderr);
  const session = JSON.parse(started.stdout).session;
  const ledgerPath = join(env.dir, "base-ledger.json");

  const init = runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket("U1"))], env);
  assert.equal(init.status, 0, init.stderr);
  const initialized = readLedger(ledgerPath);
  assert.equal(initialized.preset, "base");
  assert.equal(initialized.session, session);
  assert.equal(initialized.snapshot, undefined);
  assert.equal(initialized.preset_hash, undefined);

  const firstStart = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"host-native"}'], env);
  assert.equal(firstStart.status, 0, firstStart.stderr);
  const addedPacket = makePacket("U2");
  addedPacket.depends_on = ["U1"];
  addedPacket.writable = [];
  const add = runBudgetCli(["add", ledgerPath, "--session", session, writePacket(env.dir, addedPacket)], env);
  assert.equal(add.status, 0, add.stderr);
  assert.equal(readLedger(ledgerPath).tasks.length, 2);
});

test("ledger init with a changed bound session preset ASKs instead of rebinding silently", () => {
  const env = makeBudgetEnv();
  const session = startSession(env);
  const path = join(env.presets, "fixture.md");
  writeFileSync(path, readFileSync(path, "utf8").replaceAll("kfc", "kfc-new"), "utf8");
  const init = runBudgetCli(["init", join(env.dir, "changed.json"), "--session", session, writePacket(env.dir, makePacket())], env);
  assert.equal(init.status, 2, init.stderr);
  assert.deepEqual(JSON.parse(init.stdout).candidates, ["keep-original", "start-new"]);
});

test("a session-level override applies to start through the ledger session only", () => {
  const env = makeBudgetEnv();
  const session = startSession(env);
  const otherSession = startSession(env);
  assert.equal(runBudget(["set", "pool-a", "off", "--here", "--session", session, "--until", "cleared"], env).status, 0);
  const ledgerPath = join(env.dir, "ledger.json");
  runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env);
  const rejected = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"kfc"}'], env);
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /pool pool-a is off \(session/);

  const otherLedger = join(env.dir, "other-ledger.json");
  runBudgetCli(["init", otherLedger, "--session", otherSession, writePacket(env.dir, makePacket())], env);
  assert.equal(runBudgetCli(["record", otherLedger, '{"type":"start","task_id":"U1","alias":"kfc"}'], env).status, 0);
});

test("start rejects an alias unknown to the ledger preset", () => {
  const env = makeBudgetEnv();
  const ledgerPath = join(env.dir, "ledger.json");
  runBudgetCli(["init", ledgerPath, writePacket(env.dir, makePacket()), "--preset", "fixture"], env);
  const unknown = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"sonnet"}'], env);
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /unknown alias sonnet/);
});

test("a ledger without a preset starts any alias even when a pool is tripped", () => {
  const env = makeBudgetEnv();
  const ledgerPath = join(env.dir, "ledger.json");
  tripPoolA(env);
  runBudgetCli(["init", ledgerPath, writePacket(env.dir, makePacket())], env);
  assert.equal(readLedger(ledgerPath).preset, undefined);
  const started = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"kfc"}'], env);
  assert.equal(started.status, 0, started.stderr);
});

test("add sets the preset and session only when the ledger has none", () => {
  const env = makeBudgetEnv();
  const ledgerPath = join(env.dir, "ledger.json");
  const session = startSession(env);
  runBudgetCli(["init", ledgerPath, writePacket(env.dir, makePacket("U1"))], env);
  runBudgetCli(["add", ledgerPath, "--session", session, writePacket(env.dir, makePacket("U2"))], env);
  const ledger = readLedger(ledgerPath);
  assert.equal(ledger.preset, "fixture");
  assert.equal(ledger.session, session);
  runBudgetCli(["add", ledgerPath, "--preset", "fixture", writePacket(env.dir, makePacket("U3"))], env);
  assert.equal(readLedger(ledgerPath).session, session);
});

test("a preset that differs from the session preset is an error", () => {
  const env = makeBudgetEnv();
  const session = startSession(env);
  const mismatch = runBudgetCli(["init", join(env.dir, "ledger.json"), "--session", session, "--preset", "other", writePacket(env.dir, makePacket())], env);
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /--preset other does not match session/);
});

test("start with fallback true bypasses the role check but not an off pool", () => {
  const env = makeBudgetEnv();
  const ledgerPath = join(env.dir, "ledger.json");
  const session = startSession(env);
  assert.equal(runBudget(["set", "pool-a", "reserve", "--until", "cleared"], env).status, 0);
  runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env);
  const refused = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"kfc"}'], env);
  assert.equal(refused.status, 1);
  const unapproved = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"kfc","fallback":true}'], env);
  assert.equal(unapproved.status, 1);
  assert.match(unapproved.stderr, /pool pool-a is reserve.*; needs approval/);
  assert.equal(runBudget(["approve", "pool-a", "--session", session, "--until", "2999-01-01T00:00:00Z"], env).status, 0);
  const allowed = runBudgetCli(["record", ledgerPath, '{"type":"start","task_id":"U1","alias":"kfc","fallback":true}'], env);
  assert.equal(allowed.status, 0, allowed.stderr);

  const offEnv = makeBudgetEnv();
  const offLedger = join(offEnv.dir, "ledger.json");
  const offSession = startSession(offEnv);
  tripPoolA(offEnv);
  runBudgetCli(["init", offLedger, "--session", offSession, writePacket(offEnv.dir, makePacket())], offEnv);
  const stillOff = runBudgetCli(["record", offLedger, '{"type":"start","task_id":"U1","alias":"kfc","fallback":true}'], offEnv);
  assert.equal(stillOff.status, 1);
  assert.match(stillOff.stderr, /pool pool-a is off/);
});

test("--routing is rejected in favour of --session; init needs a packet", () => {
  const env = makeBudgetEnv();
  const ledgerPath = join(env.dir, "ledger.json");
  const routing = runBudgetCli(["init", ledgerPath, "--routing", "routing.json", writePacket(env.dir, makePacket())], env);
  assert.equal(routing.status, 1);
  assert.match(routing.stderr, /--routing was replaced by --session/);
  assert.equal(runBudgetCli(["init", ledgerPath, "--preset", "fixture"], env).status, 1);

  runBudgetCli(["init", ledgerPath, writePacket(env.dir, makePacket("U1"))], env);
  const addRouting = runBudgetCli(["add", ledgerPath, "--routing", "routing.json", writePacket(env.dir, makePacket("U2"))], env);
  assert.equal(addRouting.status, 1);
  assert.equal(readLedger(ledgerPath).tasks.length, 1);
});

const OFF_CHECK = { allowed: false, fallback_eligible: false, alias: "kfc", pool: "pool-a", level: "off", source: "trip", resets_at: "2999-01-01T00:00:00.000Z" };
const SAVE_CHECK = { allowed: false, fallback_eligible: true, alias: "KFC", pool: "p", level: "save", source: "preset", resets_at: null };

test("applyEvent takes the alias check as input: off pools reject, fallback accepts a non-off level", () => {
  const start = { type: "start", task_id: "U1", alias: "kfc", at: "2026-11-14T12:00:00Z" };
  const fresh = () => createLedger([makePacket()], { preset: "fixture" });
  assert.throws(() => applyEvent(fresh(), start), /needs an aliasCheck/);
  assert.throws(() => applyEvent(fresh(), start, { aliasCheck: OFF_CHECK }), /pool pool-a is off \(trip, until 2999/);
  assert.throws(() => applyEvent(fresh(), start, { aliasCheck: SAVE_CHECK }), /pool p is save/);
  assert.throws(() => applyEvent(fresh(), { ...start, fallback: true }, { aliasCheck: OFF_CHECK }), /pool pool-a is off/);
  assert.equal(applyEvent(fresh(), { ...start, fallback: true }, { aliasCheck: SAVE_CHECK }).tasks[0].state, "running");
});

test("checkStartBudget skips ledgers without a preset and non-start events", async () => {
  const start = { type: "start", task_id: "U1", alias: "kfc" };
  assert.equal(await checkStartBudget(createLedger([makePacket()]), start), undefined);
  assert.equal(await checkStartBudget(createLedger([makePacket()], { preset: "fixture" }), { ...start, type: "activity" }), undefined);
});

test("start rejects an alias check made for a different alias, comparing case-insensitively", () => {
  const start = { type: "start", task_id: "U1", alias: "kfc", at: "2026-11-14T12:00:00Z" };
  const fresh = () => createLedger([makePacket()], { preset: "fixture" });
  assert.throws(
    () => applyEvent(fresh(), start, { aliasCheck: { ...SAVE_CHECK, alias: "p-sonnet", allowed: true } }),
    /U1: alias check is for p-sonnet, start is for kfc/,
  );
  assert.equal(applyEvent(fresh(), start, { aliasCheck: { ...SAVE_CHECK, allowed: true } }).tasks[0].state, "running");
});

test("fallback start on a reserve pool needs an approval in the alias check", () => {
  const start = { type: "start", task_id: "U1", alias: "kfc", at: "2026-11-14T12:00:00Z", fallback: true };
  const fresh = () => createLedger([makePacket()], { preset: "fixture" });
  const reserveCheck = { ...SAVE_CHECK, level: "reserve", approved: false, fallback_eligible: false };
  assert.throws(() => applyEvent(fresh(), start, { aliasCheck: reserveCheck }), /pool p is reserve.*; needs approval/);
  assert.equal(applyEvent(fresh(), start, { aliasCheck: { ...reserveCheck, approved: true, fallback_eligible: true } }).tasks[0].state, "running");
});

test("with a preset the reviewer alias is rejected when its model matches a writer's model", () => {
  const MODELS = { kfc: "Model-A", "kfc-low": "model-a", other: "other-model" };
  const writer = makePacket("U1");
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U1"];
  const check = (alias) => ({ allowed: true, approved: false, alias, pool: "p", level: "ok", source: "preset", resets_at: null, aliasModels: MODELS });
  const ledger = createLedger([writer, reviewer], { preset: "fixture" });
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "kfc" }), { aliasCheck: check("kfc") });
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z"));
  const review = makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "kfc-low" });
  assert.throws(
    () => applyEvent(ledger, review, { aliasCheck: check("kfc-low") }),
    /R1: reviewer alias kfc-low uses model model-a, same as writer kfc of U1/,
  );
  const differing = applyEvent(ledger, { ...review, alias: "other" }, { aliasCheck: check("other") });
  assert.equal(differing.tasks[1].state, "running");
});

test("with a preset the adviser alias is rejected when its model matches a non-writing asker's model", () => {
  const MODELS = { kfc: "Model-A", opus: "opus", "opus-alt": "claude-opus-5-5", fable: "fable" };
  const writer = makePacket("U1");
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U1"];
  const adviser = makePacket("A1");
  adviser.role = "ADVISE";
  adviser.writable = [];
  adviser.depends_on = ["R1"];
  const check = (alias) => ({ allowed: true, approved: false, alias, pool: "p", level: "ok", source: "preset", resets_at: null, aliasModels: MODELS });
  const ledger = createLedger([writer, reviewer, adviser], { preset: "fixture" });
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "kfc" }), { aliasCheck: check("kfc") });
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z"));
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "opus" }), { aliasCheck: check("opus") });
  applyEvent(ledger, makeEvent("block", "2026-01-01T10:12:00Z", { task_id: "R1", reason: "ADVICE_NEEDED" }));
  const advice = makeEvent("start", "2026-01-01T10:13:00Z", { task_id: "A1", alias: "opus-alt" });
  assert.throws(
    () => applyEvent(ledger, advice, { aliasCheck: check("opus-alt") }),
    /A1: adviser alias opus-alt uses model claude-opus-5-5, same as asker opus of R1/,
  );
  const differing = applyEvent(ledger, { ...advice, alias: "fable" }, { aliasCheck: check("fable") });
  assert.equal(differing.tasks[2].state, "running");
});

function reviewOutcome(writerModel, reviewerModel) {
  const models = { writer: writerModel, reviewer: reviewerModel };
  const writerPacket = makePacket("U1");
  const reviewPacket = makePacket("R1");
  reviewPacket.role = "REVIEW";
  reviewPacket.writable = [];
  reviewPacket.depends_on = ["U1"];
  const check = (alias) => ({ allowed: true, approved: false, alias, pool: "p", level: "ok", source: "preset", resets_at: null, aliasModels: models });
  const ledger = createLedger([writerPacket, reviewPacket], { preset: "fixture" });
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "writer" }), { aliasCheck: check("writer") });
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z"));
  const review = makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "reviewer" });
  return () => applyEvent(ledger, review, { aliasCheck: check("reviewer") });
}

test("a family alias and a pinned ID of the same family are the same reviewer model", () => {
  assert.throws(reviewOutcome("claude-sonnet-5-5", "sonnet"), /same as writer writer of U1/);
  assert.throws(reviewOutcome("sonnet", "claude-sonnet-5-5"), /same as writer writer of U1/);
});

test("a family alias differs from a pinned ID of another family", () => {
  assert.equal(reviewOutcome("claude-sonnet-5-5", "opus")().tasks[1].state, "running");
});

test("two different pinned IDs stay different reviewer models", () => {
  assert.equal(reviewOutcome("vendor/model-a-pro", "vendor/model-a")().tasks[1].state, "running");
});

test("a ledger without a preset keeps the alias-only reviewer check", () => {
  const writer = makePacket("U1");
  const reviewer = makePacket("R1");
  reviewer.role = "REVIEW";
  reviewer.writable = [];
  reviewer.depends_on = ["U1"];
  const ledger = createLedger([writer, reviewer]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "kfc" }));
  applyEvent(ledger, makeEvent("succeed", "2026-01-01T10:10:00Z"));
  const started = applyEvent(ledger, makeEvent("start", "2026-01-01T10:11:00Z", { task_id: "R1", alias: "kfc-low" }));
  assert.equal(started.tasks[1].state, "running");
});

test("R8 lease renewal: record start stores the lease and extend renews from remaining active time", () => {
  const env = makeBudgetEnv();
  const start = new Date().toISOString();
  const started = runBudget(["session", "start", "fixture", "--now", start], env);
  assert.equal(started.status, 0, started.stderr);
  const session = JSON.parse(started.stdout).session;
  const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--ttl", "10", "--now", start], env);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease_id;
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env).status, 0);
  const startEvent = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease, at: start });
  assert.equal(runBudgetCli(["record", ledgerPath, startEvent], env).status, 0);
  assert.equal(readLedger(ledgerPath).tasks[0].lease, lease);

  const extend = JSON.stringify({ type: "extend", task_id: "U1", at: new Date(Date.parse(start) + 300_000).toISOString(), max_active_minutes: 50, reason: "More work." });
  const extended = runBudgetCli(["record", ledgerPath, extend], env);
  assert.equal(extended.status, 0, extended.stderr);
  const stored = JSON.parse(readFileSync(join(env.stateDir, "leases", "pool-a", "0.json"), "utf8"));
  assert.equal(stored.expires_at, new Date(Date.parse(start) + 3_000_000).toISOString());
});

test("R9 FD6: extend records a warning instead of throwing when its lease is gone", () => {
  const env = makeBudgetEnv();
  const start = new Date().toISOString();
  const session = startSession(env);
  const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--now", start], env);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease_id;
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env).status, 0);
  const startEvent = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease, at: start });
  assert.equal(runBudgetCli(["record", ledgerPath, startEvent], env).status, 0);
  assert.equal(runBudget(["release", lease, "--outcome", "done", "--now", start], env).status, 0);

  const extend = JSON.stringify({ type: "extend", task_id: "U1", at: new Date(Date.parse(start) + 300_000).toISOString(), max_active_minutes: 50, reason: "More work." });
  const extended = runBudgetCli(["record", ledgerPath, extend], env);
  assert.equal(extended.status, 0, extended.stderr);
  const task = readLedger(ledgerPath).tasks[0];
  assert.equal(task.packet.time.max_active_minutes, 50);
  assert.match(task.history.at(-1).warning, new RegExp(`unknown lease ${lease}`));
});

test("R31: extend records a distinct busy warning when the lease marker stays held", () => {
  const env = makeBudgetEnv();
  const start = new Date().toISOString();
  const session = startSession(env);
  const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--now", start], env);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease_id;
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env).status, 0);
  const startEvent = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease, at: start });
  assert.equal(runBudgetCli(["record", ledgerPath, startEvent], env).status, 0);
  writeFileSync(join(env.stateDir, "leases", "pool-a", "0.json.reclaiming"), "", "utf8");

  const extend = JSON.stringify({ type: "extend", task_id: "U1", at: new Date(Date.parse(start) + 300_000).toISOString(), max_active_minutes: 50, reason: "More work." });
  const extended = runBudgetCli(["record", ledgerPath, extend], env);
  assert.equal(extended.status, 0, extended.stderr);
  const task = readLedger(ledgerPath).tasks[0];
  assert.equal(task.packet.time.max_active_minutes, 50);
  assert.equal(task.history.at(-1).warning, `lease ${lease} slot busy; extend recorded without renewing`);
  assert.match(extended.stderr, new RegExp(`lease ${lease} slot busy; extend recorded without renewing`));
});

test("R10 F3: record prints an event warning to stderr after Recorded", () => {
  const env = makeBudgetEnv();
  const start = new Date().toISOString();
  const session = startSession(env);
  const acquired = runBudget(["acquire", "UNIT", "--session", session, "--alias", "kfc", "--now", start], env);
  assert.equal(acquired.status, 0, acquired.stderr);
  const lease = JSON.parse(acquired.stdout).lease_id;
  const ledgerPath = join(env.dir, "ledger.json");
  assert.equal(runBudgetCli(["init", ledgerPath, "--session", session, writePacket(env.dir, makePacket())], env).status, 0);
  const startEvent = JSON.stringify({ type: "start", task_id: "U1", alias: "kfc", lease, at: start });
  assert.equal(runBudgetCli(["record", ledgerPath, startEvent], env).status, 0);
  assert.equal(runBudget(["release", lease, "--outcome", "done", "--now", start], env).status, 0);

  const extend = JSON.stringify({ type: "extend", task_id: "U1", at: new Date(Date.parse(start) + 300_000).toISOString(), max_active_minutes: 50, reason: "More work." });
  const extended = runBudgetCli(["record", ledgerPath, extend], env);
  assert.equal(extended.status, 0, extended.stderr);
  assert.match(extended.stdout, /Recorded extend/);
  assert.match(extended.stderr, new RegExp(`unknown lease ${lease}`));
});

// ---- Revision 17 ----

function writeLedger(dir, ledger) {
  writeFileSync(join(dir, "ledger.json"), `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
}

function writeRunningLedger(dir, lease) {
  const ledger = createLedger([makePacket()]);
  applyEvent(ledger, makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet", ...(lease ? { lease } : {}) }));
  writeLedger(dir, ledger);
}

function spawnedLedgerResult(spawned) {
  const withoutFinalNewline = (text) => text.endsWith("\n") ? text.slice(0, -1) : text;
  return { exit: spawned.status, stdout: withoutFinalNewline(spawned.stdout), stderr: withoutFinalNewline(spawned.stderr) };
}

test("ledger check and status emit compact one-line JSON", () => {
  const env = makeBudgetEnv();
  writeRunningLedger(env.dir);
  const check = runBudgetCli(["check", join(env.dir, "ledger.json"), "--now", "2026-01-01T10:05:00Z"], env);
  assert.equal(check.status, 0, check.stderr);
  assert.equal(check.stdout.trim().includes("\n"), false);
  assert.equal(JSON.parse(check.stdout)[0].type, "request_checkpoint");
  const status = runBudgetCli(["status", join(env.dir, "ledger.json"), "--now", "2026-01-01T10:05:00Z"], env);
  assert.equal(status.status, 0, status.stderr);
  assert.equal(status.stdout.trim().includes("\n"), false);
  assert.equal(JSON.parse(status.stdout).tasks[0].id, "U1");
});

async function assertLedgerCliParity(args, setup = () => {}) {
  const cliEnv = makeBudgetEnv();
  const directEnv = makeBudgetEnv();
  setup(cliEnv.dir);
  setup(directEnv.dir);
  const spawned = runScript(SCRIPT, args, cliEnv, cliEnv.dir);
  const names = ["ORCHESTRATE_STATE_DIR", "ORCHESTRATE_PRESETS_DIR", "ORCHESTRATE_REGISTRY", "ORCHESTRATE_T3_CACHE_DIR"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.ORCHESTRATE_STATE_DIR = directEnv.stateDir;
  process.env.ORCHESTRATE_PRESETS_DIR = directEnv.presets;
  process.env.ORCHESTRATE_REGISTRY = join(directEnv.presets, "pools.md");
  process.env.ORCHESTRATE_T3_CACHE_DIR = join(directEnv.dir, "cache");
  let direct;
  try {
    direct = await runLedgerCommand(args, { cwd: directEnv.dir });
  } finally {
    for (const name of names) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
  assert.deepEqual(direct, spawnedLedgerResult(spawned));
}

test("R17 P6: runLedgerCommand validate matches the CLI with a cwd-relative packet", async () => {
  await assertLedgerCliParity(["validate", "packet-U1.json"], (dir) => writePacket(dir, makePacket()));
});

test("R17 P6: runLedgerCommand init matches the CLI with cwd-relative paths", async () => {
  await assertLedgerCliParity(["init", "ledger.json", "packet-U1.json"], (dir) => writePacket(dir, makePacket()));
});

test("R17 P6: runLedgerCommand add matches the CLI with cwd-relative paths", async () => {
  await assertLedgerCliParity(["add", "ledger.json", "packet-U2.json"], (dir) => {
    writeLedger(dir, createLedger([makePacket()]));
    writePacket(dir, makePacket("U2"));
  });
});

test("R17 P6: runLedgerCommand records an inline event with CLI-identical output", async () => {
  const event = JSON.stringify(makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" }));
  await assertLedgerCliParity(["record", "ledger.json", event], (dir) => writeLedger(dir, createLedger([makePacket()])));
});

test("R17 P6: runLedgerCommand records a cwd-relative event file with CLI-identical output", async () => {
  const event = makeEvent("start", "2026-01-01T10:00:00Z", { alias: "sonnet" });
  await assertLedgerCliParity(["record", "ledger.json", "event.json"], (dir) => {
    writeLedger(dir, createLedger([makePacket()]));
    writeFileSync(join(dir, "event.json"), JSON.stringify(event), "utf8");
  });
});

test("R17 P6: runLedgerCommand returns a record warning on stderr with exit 0", async () => {
  const event = JSON.stringify({
    type: "extend", task_id: "U1", at: "2026-01-01T10:05:00Z", max_active_minutes: 50, reason: "More work.",
  });
  await assertLedgerCliParity(["record", "ledger.json", event], (dir) => writeRunningLedger(dir, "main.0.deadbeef"));
});

test("R17 P6: runLedgerCommand check matches the CLI with a cwd-relative ledger", async () => {
  await assertLedgerCliParity(["check", "ledger.json", "--now", "2026-01-01T10:05:00Z"], writeRunningLedger);
});

test("R17 P6: runLedgerCommand status matches the CLI with a cwd-relative ledger", async () => {
  await assertLedgerCliParity(["status", "ledger.json", "--now", "2026-01-01T10:05:00Z"], writeRunningLedger);
});

test("R17 P6: runLedgerCommand turns errors into CLI-identical stderr and exit 1", async () => {
  await assertLedgerCliParity(["status", "missing.json", "--now", "2026-01-01T10:05:00Z"]);
});

test("R17 entry points: supervise.mjs runs through a linked scripts directory", (t) => {
  const env = makeBudgetEnv();
  writeLedger(env.dir, createLedger([makePacket()]));
  const linked = join(env.dir, "linked-scripts");
  try {
    symlinkSync(SCRIPTS_DIR, linked, process.platform === "win32" ? "junction" : "dir");
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    t.skip(`directory link creation is not permitted: ${error.message}`);
    return;
  }
  const args = ["status", join(env.dir, "ledger.json"), "--now", "2026-01-01T10:05:00Z"];
  const direct = runScript(SCRIPT, args, env);
  const throughLink = runScript(join(linked, "supervise.mjs"), args, env);
  assert.equal(direct.status, 0, direct.stderr);
  assert.equal(throughLink.status, direct.status);
  assert.equal(throughLink.stdout, direct.stdout);
  assert.equal(throughLink.stderr, direct.stderr);
  assert.notEqual(throughLink.stdout, "");
});