import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkReport, templateTokens } from "./check-report.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-report.mjs");

const CLEAN = {
  "debrief-1234.md": [
    "# Debrief 1234: Export the summary",
    "",
    "## Understanding",
    "",
    "- **Asked:** Export the daily summary for a date range.",
    "- **End goal:** Analysts copy it by hand today; reads like the author's motive, worth confirming with them.",
    "- **In scope:** the export; the date range picker.",
    "- **Out of scope:** changing the on-screen summary.",
    "- **Done looks like:**",
    "  - **D1.** One spreadsheet row per day in the range.",
    "- **Goal status:** confirmed by user, 2026-11-16",
    "- **How sure:** solid except Q1.",
    "",
    "## Current state",
    "",
    "- **Readiness:** Amber. One reading of the date range is unconfirmed; Q1 settles it.",
    "- **Report:** complete. Run 2026-11-16, ticket rev 7, repo abc1234.",
    "",
    "## What you would be guessing",
    "",
    "- Whether the end date counts; the author can settle it.",
    "",
    "## Index",
    "",
    "| File | Holds |",
    "|---|---|",
    "| [board.md](board.md) | 1 requirement: R1 not-built, 70% |",
  ].join("\n"),
  "questions.md": [
    "# Questions: 1234",
    "",
    "One open; answering it moves the verdict to Green.",
    "",
    "## Open",
    "",
    "### Q1 · Does the range include its end date?",
    "",
    "**Moves:** Amber → Green",
    "**Who:** the author",
    "",
    "```",
    "Range 1 to 3 Nov:   1 Nov | 2 Nov | 3 Nov    (A)",
    "                    1 Nov | 2 Nov            (B)",
    "```",
    "",
    "**Checked:** the existing on-screen report includes the end date; the ticket does not say.",
    "",
    "- **A.** Include the end date ← recommended: matches the on-screen report users already trust",
    "- **B.** Exclude the end date",
    "- **Other:** ___",
    "",
    "## Answered, settled and retired",
    "",
    "None.",
  ].join("\n"),
  "board.md": [
    "# Requirements: 1234",
    "",
    "| Req | Type | Obligation | Source | Status | Confidence | Flags | Evidence | Gap |",
    "|---|---|---|---|---|---|---|---|---|",
    "| R1 | functional | \"export the summary\" | description ¶1 | not-built | medium (70%) | none | src/a.js:1 | export missing |",
    "",
    "## Contradictions",
    "",
    "None.",
  ].join("\n"),
  "assumptions.md": [
    "# Assumptions: 1234",
    "",
    "| Asm | Text | Basis | Spans | Status | If wrong | Test run | Result | Settled by |",
    "|---|---|---|---|---|---|---|---|---|",
    "| A1 | End date included | sibling screen | R1 | holds | one day lost | evidence/A1.txt | inclusive | author |",
    "| A2 | Blank means all | user, 2026-11-15 | R1 | holds | nothing returned | none | n/a | user |",
  ].join("\n"),
  "criteria.md": [
    "# Proposed criteria: 1234",
    "",
    "Proposed by Claude. Paste if you accept them; see .artifacts/ for the report.",
    "",
    "```",
    "PC1  The summary exports one row per day in the range, end date included.",
    "```",
    "",
    "- **PC1** covers R1. Origin: convention (house rule 3), see description ¶1.",
  ].join("\n"),
  "context.md": "# Context: 1234\n\n## Item facts\n\nNone.",
  "state.md": "---\nstate_schema: 3\nsecondary_seen: {}\ndocs_refs_seen: { corrections.md: abc123 }\n---\n",
  "history.md": "# History: 1234\n\n## Runs\n\n| Date | Rev |\n|---|---|\n| 2026-11-16 | 7 |",
};

const CONFIRMED_GOAL = "- **Goal status:** confirmed by user, 2026-11-16";
const DONE_CONDITION = "  - **D1.** One spreadsheet row per day in the range.";

function masterWithStatus(status) {
  return CLEAN["debrief-1234.md"].replace(CONFIRMED_GOAL, `- **Goal status:** ${status}`);
}

function masterWithDone(doneLines) {
  return CLEAN["debrief-1234.md"].replace(DONE_CONDITION, doneLines);
}

function goalQuestions() {
  return CLEAN["questions.md"]
    .replace("### Q1 · Does the range include its end date?", "### Q1 · Goal: Is the requested export the right outcome?")
    .replace(
      "- **A.** Include the end date ← recommended: matches the on-screen report users already trust",
      "- **A.** Confirm the goal and done conditions as written ← recommended: the request and conditions agree",
    )
    .replace("- **B.** Exclude the end date", "- **B.** Correct them: reply \"D1: <correction>\"")
    .replace(
      "**Who:** the author",
      "**Who:** the author\n\n**End goal:** Stop analysts copying the daily summary by hand.\n**Done looks like:**\n  - **D1.** One spreadsheet row per day in the range.",
    );
}

function goalReport(questions = goalQuestions()) {
  return reportDir({
    "debrief-1234.md": masterWithStatus("unconfirmed, see Q1"),
    "questions.md": questions,
  });
}

function reportDir(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-report-"));
  const files = { ...CLEAN, ...overrides };
  for (const [name, content] of Object.entries(files)) {
    if (content !== null) fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

function rules(dir) {
  return checkReport(dir).violations.map((violation) => violation.rule);
}

test("a clean report passes", () => {
  const result = checkReport(reportDir());
  assert.deepEqual(result.violations, []);
  assert.equal(result.ok, true);
});

test("missing files and a missing master page fail the file-set rule", () => {
  const result = checkReport(reportDir({ "context.md": null, "debrief-1234.md": null }));
  const fileSet = result.violations.filter((violation) => violation.rule === "file-set").map((violation) => violation.file);
  assert.deepEqual(fileSet.sort(), ["context.md", "debrief-<id>.md"]);
});

test("unreplaced tokens, WHEN markers and template comments are caught", () => {
  const tokens = templateTokens();
  assert.ok(tokens.has("{Id}"));
  const dir = reportDir({
    "context.md": "<!--\nTemplate: context.md\n-->\n# Context: {Id}\n{WHEN Bug:}| Origin | x |",
  });
  const found = checkReport(dir).violations.filter((violation) => violation.file === "context.md");
  assert.deepEqual(found.map((violation) => violation.rule).sort(), ["template-comment", "unreplaced-token", "unreplaced-token"]);
  assert.equal(found.find((violation) => violation.rule === "template-comment").line, 1);
});

test("master page above the index rejects paths, ids, percentages and ignored paths", () => {
  const master = CLEAN["debrief-1234.md"].replace(
    "- Whether the end date counts; the author can settle it.",
    "- See `src/report.sql`, R2 at 70%, notes in .tmp/notes/x.md",
  );
  const found = rules(reportDir({ "debrief-1234.md": master }));
  for (const rule of ["master-path", "master-id", "master-percentage", "master-ignored-path"]) assert.ok(found.includes(rule), rule);
});

test("master page index rows may carry ids and percentages", () => {
  assert.deepEqual(rules(reportDir()), []);
});

test("criteria fenced block rejects ignored paths and source citations", () => {
  const criteria = CLEAN["criteria.md"].replace("end date included.", "end date included, per description ¶2, see .artifacts/1234/x.md");
  const found = rules(reportDir({ "criteria.md": criteria }));
  assert.ok(found.includes("criteria-ignored-path"));
  assert.ok(found.includes("criteria-citation"));
  const fileLine = CLEAN["criteria.md"].replace("end date included.", "end date included (src/a.js:12).");
  assert.ok(rules(reportDir({ "criteria.md": fileLine })).includes("criteria-citation"));
});

test("criteria fence holds only pasteable text: no R or A ids, no Covers or Origin lines", () => {
  const annotated = CLEAN["criteria.md"].replace("end date included.", "end date included.\n     Covers: R1   Origin: convention (house rule 3)");
  const found = rules(reportDir({ "criteria.md": annotated }));
  assert.ok(found.includes("criteria-report-id"));
  assert.ok(found.includes("criteria-annotation"));
  assert.deepEqual(rules(reportDir()), []);
});

test("board rejects PC rows, D ids and empty cells", () => {
  const board = `${CLEAN["board.md"]}\n| PC1 | functional | x | none | proposed | n/a | none | n/a | none |\n| R2 | data | "y" | description ¶2 | built | high (90%) | none | D1 |  |`;
  const found = rules(reportDir({ "board.md": board }));
  assert.ok(found.includes("board-pc-row"));
  assert.ok(found.includes("board-done-id"));
  assert.ok(found.includes("board-empty-cell"));
});

test("board ignores D ids inside straight or curly double-quoted spans", () => {
  for (const obligation of ['"export D365"', '“export D2”']) {
    const board = CLEAN["board.md"].replace('"export the summary"', obligation);
    assert.deepEqual(rules(reportDir({ "board.md": board })), [], obligation);
  }
});

test("board still rejects an unquoted D id outside the Obligation cell", () => {
  const board = CLEAN["board.md"].replace("export missing |", "export missing for D1 |");
  const found = checkReport(reportDir({ "board.md": board })).violations;
  assert.deepEqual(found.map((violation) => [violation.rule, violation.detail]), [["board-done-id", "D1"]]);
});

test("holds rows need a test run unless the user settled them", () => {
  const ledger = `${CLEAN["assumptions.md"]}\n| A3 | Shift boundary is midnight | code trace | R1 | holds | rows shift | none | n/a | author |`;
  const violations = checkReport(reportDir({ "assumptions.md": ledger })).violations;
  assert.deepEqual(violations.map((violation) => [violation.rule, violation.detail]), [["holds-without-test", "A3"]]);
});

test("files over about 1,000 tokens fail, except state.md, history.md and questions.md", () => {
  const long = "x".repeat(4004);
  const found = checkReport(reportDir({ "context.md": `# Context\n${long}`, "history.md": long, "state.md": long })).violations;
  assert.deepEqual(found.map((violation) => [violation.file, violation.rule]), [["context.md", "size"]]);
});

test("master token cap remains about 1,000 tokens", () => {
  const master = `${CLEAN["debrief-1234.md"]}\n${"x".repeat(4004)}`;
  const found = checkReport(reportDir({ "debrief-1234.md": master })).violations.filter((violation) => violation.rule === "size");
  assert.deepEqual(found.map((violation) => violation.file), ["debrief-1234.md"]);
});

test("CLI exits 0 clean, 3 on violations, 1 on usage", () => {
  assert.equal(spawnSync(process.execPath, [SCRIPT, reportDir()]).status, 0);
  assert.equal(spawnSync(process.execPath, [SCRIPT, reportDir({ "board.md": null })]).status, 3);
  assert.equal(spawnSync(process.execPath, [SCRIPT]).status, 1);
  assert.equal(spawnSync(process.execPath, [SCRIPT, path.join(os.tmpdir(), "no-such-report-dir")]).status, 1);
});

function withQuestion(from, to) {
  const text = CLEAN["questions.md"];
  assert.ok(text.includes(from), from);
  return reportDir({ "questions.md": text.replace(from, to) });
}

test("questions.md is part of the fixed file set", () => {
  const fileSet = checkReport(reportDir({ "questions.md": null })).violations.filter((violation) => violation.rule === "file-set");
  assert.deepEqual(fileSet.map((violation) => violation.file), ["questions.md"]);
});

test("master body opens with Understanding, before Current state", () => {
  const master = CLEAN["debrief-1234.md"];
  const noBlock = master.replace("## Understanding", "## Summary");
  assert.ok(rules(reportDir({ "debrief-1234.md": noBlock })).includes("master-understanding"));
  const block = master.slice(master.indexOf("## Understanding"), master.indexOf("## Current state"));
  const swapped = master.replace(block, "").replace("## What you would be guessing", `${block}## What you would be guessing`);
  const found = checkReport(reportDir({ "debrief-1234.md": swapped })).violations.filter((violation) => violation.rule === "master-understanding");
  assert.equal(found.length, 1);
});

test("Understanding needs all seven fields, each non-empty", () => {
  const master = CLEAN["debrief-1234.md"];
  const missing = checkReport(reportDir({ "debrief-1234.md": master.replace("- **How sure:** solid except Q1.\n", "") })).violations;
  assert.deepEqual(missing.map((violation) => violation.detail), ["missing or empty field How sure"]);
  const empty = checkReport(reportDir({ "debrief-1234.md": master.replace("- **Out of scope:** changing the on-screen summary.", "- **Out of scope:**") })).violations;
  assert.deepEqual(empty.map((violation) => violation.detail), ["missing or empty field Out of scope"]);
});

test("Done looks like takes 1 to 5 consecutive D conditions", () => {
  const two = `${DONE_CONDITION}\n  - **D2.** The export includes the selected end date.`;
  assert.deepEqual(rules(reportDir({ "debrief-1234.md": masterWithDone(two) })), []);

  const six = Array.from({ length: 6 }, (_, index) => `  - **D${index + 1}.** Condition ${index + 1}.`).join("\n");
  const gap = `${DONE_CONDITION}\n  - **D3.** A condition with a numbering gap.`;
  for (const doneLines of ["", six, gap]) {
    const found = rules(reportDir({ "debrief-1234.md": masterWithDone(doneLines) }));
    assert.ok(found.includes("master-done-list"), doneLines || "zero conditions");
  }
});

test("Understanding fields keep their contract order", () => {
  const block = `${CONFIRMED_GOAL}\n- **How sure:** solid except Q1.`;
  const swapped = CLEAN["debrief-1234.md"].replace(block, "- **How sure:** solid except Q1.\n" + CONFIRMED_GOAL);
  assert.ok(rules(reportDir({ "debrief-1234.md": swapped })).includes("master-understanding"));
});

test("Goal status accepts confirmed, sourced and unconfirmed forms", () => {
  const valid = [
    "confirmed by user, 2026-11-16",
    "confirmed by author, 2026-11-16",
    "sourced: ticket purpose and acceptance criteria",
    "unconfirmed, see Q1",
  ];
  for (const status of valid) {
    const questions = status.startsWith("unconfirmed") ? goalQuestions() : CLEAN["questions.md"];
    const found = rules(reportDir({ "debrief-1234.md": masterWithStatus(status), "questions.md": questions }));
    assert.deepEqual(found, [], status);
  }
  const invalid = ["confirmed by reviewer, 2026-11-16", "confirmed by user, 16-11-2026", "sourced:", "goal unconfirmed"];
  for (const status of invalid) {
    const found = rules(reportDir({ "debrief-1234.md": masterWithStatus(status) }));
    assert.ok(found.includes("master-goal-status"), status);
  }
});

test("Q and D ids are allowed above the master index", () => {
  assert.deepEqual(rules(reportDir()), []);
  assert.deepEqual(rules(goalReport()), []);
});

test("a question needs its heading, Moves, Who and a non-empty Checked line", () => {
  assert.ok(rules(withQuestion("### Q1 · Does", "### Q1 Does")).includes("question-heading"));
  assert.ok(rules(withQuestion("**Moves:** Amber → Green\n", "")).includes("question-moves"));
  assert.ok(rules(withQuestion("**Who:** the author\n", "")).includes("question-who"));
  assert.ok(rules(withQuestion("**Checked:** the existing on-screen report includes the end date; the ticket does not say.", "**Checked:**")).includes("question-checked"));
});

test("a question needs 2 to 4 options lettered from A, plus Other", () => {
  assert.ok(rules(withQuestion("- **B.** Exclude the end date\n", "")).includes("question-options"));
  const five = "- **B.** Exclude the end date\n- **C.** c\n- **D.** d\n- **E.** e\n";
  assert.ok(rules(withQuestion("- **B.** Exclude the end date\n", five)).includes("question-options"));
  assert.ok(rules(withQuestion("- **B.** Exclude", "- **C.** Exclude")).includes("question-options"));
  assert.ok(rules(withQuestion("- **Other:** ___", "")).includes("question-other"));
});

test("an unconfirmed goal names the first open Goal question", () => {
  assert.deepEqual(rules(goalReport()), []);

  const missing = goalQuestions().replace("### Q1 · Goal:", "### Q2 · Goal:");
  assert.ok(rules(goalReport(missing)).includes("goal-question-first"));

  const original = goalQuestions();
  const goalBlock = original.slice(original.indexOf("### Q1"), original.indexOf("\n## Answered"));
  const otherBlock = goalBlock.replaceAll("Q1", "Q2").replace("Goal: Is the requested export the right outcome?", "Should the deadline change?");
  const otherFirst = original.replace(goalBlock, `${otherBlock}\n${goalBlock}`);
  assert.ok(rules(goalReport(otherFirst)).includes("goal-question-first"));

  const wrongHeading = goalQuestions().replace("### Q1 · Goal:", "### Q1 · Confirm:");
  assert.ok(rules(goalReport(wrongHeading)).includes("goal-question-first"));
});

test("the Goal question needs a non-empty End goal field", () => {
  const missing = goalQuestions().replace("**End goal:** Stop analysts copying the daily summary by hand.\n", "");
  const found = checkReport(goalReport(missing)).violations.filter((violation) => violation.rule === "goal-question-end-goal");
  assert.equal(found.length, 1);
});

test("the Goal question needs at least one D condition", () => {
  const missing = goalQuestions().replace("  - **D1.** One spreadsheet row per day in the range.\n", "");
  const found = checkReport(goalReport(missing)).violations.filter((violation) => violation.rule === "goal-question-done-list");
  assert.equal(found.length, 1);
});

test("the Goal question still needs valid options and one recommendation", () => {
  const noOther = goalQuestions().replace("- **Other:** ___", "");
  assert.ok(rules(goalReport(noOther)).includes("question-other"));
  const noRecommendation = goalQuestions().replace(" ← recommended: the request and conditions agree", "");
  assert.ok(rules(goalReport(noRecommendation)).includes("question-recommended"));
  const oneOption = goalQuestions().replace("- **B.** Correct them: reply \"D1: <correction>\"", "");
  assert.ok(rules(goalReport(oneOption)).includes("question-options"));
});

test("a question needs exactly one recommended marker, on a lettered option", () => {
  assert.ok(rules(withQuestion(" ← recommended: matches the on-screen report users already trust", "")).includes("question-recommended"));
  assert.ok(rules(withQuestion("- **B.** Exclude the end date", "- **B.** Exclude the end date ← recommended: shorter")).includes("question-recommended"));
  const moved = CLEAN["questions.md"]
    .replace(" ← recommended: matches the on-screen report users already trust", "")
    .replace("- **Other:** ___", "- **Other:** ___ ← recommended: ask");
  assert.ok(rules(reportDir({ "questions.md": moved })).includes("question-recommended"));
});

test("a question block holds no paths, report ids or ignored paths", () => {
  const checked = "**Checked:** the existing on-screen report includes the end date; the ticket does not say.";
  assert.ok(rules(withQuestion(checked, "**Checked:** src/web/orders/list.js filters by day.")).includes("question-path"));
  assert.ok(rules(withQuestion(checked, "**Checked:** see `orders/list` for the filter.")).includes("question-path"));
  assert.ok(rules(withQuestion(checked, "**Checked:** report.sql:42 filters by day.")).includes("question-path"));
  assert.ok(rules(withQuestion(checked, "**Checked:** A2 assumed the end date counts.")).includes("question-id"));
  assert.ok(rules(withQuestion(checked, "**Checked:** notes under .artifacts/1234 say so.")).includes("question-ignored-path"));
});

test("Pending grounding. anywhere in the master page is flagged", () => {
  const master = CLEAN["debrief-1234.md"].replace("- **How sure:** solid except Q1.", "- **How sure:** Pending grounding.");
  const found = checkReport(reportDir({ "debrief-1234.md": master })).violations;
  assert.deepEqual(found.map((violation) => violation.rule), ["master-pending"]);
});

test("question path rule passes prose slashes and product names, fails real paths", () => {
  const checked = "**Checked:** the existing on-screen report includes the end date; the ticket does not say.";
  for (const prose of ["**Checked:** answers came back yes/no/unknown.", "**Checked:** the export runs on Node.js today.", "**Checked:** and/or both readings fit."]) {
    assert.deepEqual(rules(withQuestion(checked, prose)), [], prose);
  }
  for (const real of ["**Checked:** see src/web/orders/ for the filter.", "**Checked:** ./orders/list reads it.", "**Checked:** the filter lives in web.config today."]) {
    assert.ok(rules(withQuestion(checked, real)).includes("question-path"), real);
  }
});

test("questions.md is exempt from the size limit", () => {
  const long = `${CLEAN["questions.md"]}\n${"x".repeat(5000)}`;
  assert.deepEqual(rules(reportDir({ "questions.md": long })), []);
});
