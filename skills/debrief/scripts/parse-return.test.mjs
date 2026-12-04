import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseReturn, validate } from "./parse-return.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "parse-return.mjs");

function evaluatorText(overrides = {}) {
  const fields = {
    RETURN: "complete",
    REQ: "R3",
    ASSERTION: "The export includes the end date",
    STATUS: "contradicted",
    CONFIDENCE: "high (90%)",
    EVIDENCE: "src/report.sql:42 filters < @endDate",
    GAP: "Source claims the end date is included; the code excludes it",
    LIMITS: "none",
    RISK: "data-changing",
    ...overrides,
  };
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([label, value]) => `${label}: ${value}`)
    .join("\n");
}

function formerText(status = "holds", testRun = "evidence/A1/grep.txt") {
  return [
    "Preamble the parser ignores.",
    "```",
    "RETURN: complete",
    "ASSUMPTION: NEW",
    "TEXT: A blank filter means all departments",
    "BASIS: sibling screen behaviour",
    "EVIDENCE: src/filters.js:12",
    "SPANS: R1, R2",
    `PROPOSED STATUS: ${status}`,
    "DIVERGENCE: blank would return nothing",
    `TEST RUN: ${testRun}`,
    "SETTLED BY: the author",
    "COVERAGE: R3 is fully specified",
    "```",
  ].join("\n");
}

test("valid evaluator return parses into schema fields", () => {
  const result = parseReturn("evaluator", evaluatorText({ EVIDENCE: "first line\n  second line of output" }));
  assert.equal(result.valid, true, result.errors.join("; "));
  assert.equal(result.value.req, "R3");
  assert.equal(result.value.evidence, "first line\n  second line of output");
});

test("confidence outside its verb's band is invalid", () => {
  for (const confidence of ["high (80%)", "medium (85%)", "low (60%)", "high (100%)", "high 90%"]) {
    const result = parseReturn("evaluator", evaluatorText({ CONFIDENCE: confidence }));
    assert.equal(result.valid, false, confidence);
    assert.match(result.errors.join("\n"), /confidence/);
  }
  for (const confidence of ["high (85%)", "medium (60%)", "medium (84%)", "low (1%)", "low (59%)"]) {
    assert.equal(parseReturn("evaluator", evaluatorText({ CONFIDENCE: confidence })).valid, true, confidence);
  }
});

test("contradicted needs a gap and blocked needs unverifiable", () => {
  assert.equal(parseReturn("evaluator", evaluatorText({ GAP: "none" })).valid, false);
  const blocked = parseReturn("evaluator", evaluatorText({ RETURN: "blocked", STATUS: "built", GAP: "none" }));
  assert.equal(blocked.valid, false);
  assert.match(blocked.errors.join("\n"), /status: must be "unverifiable"/);
  assert.equal(parseReturn("evaluator", evaluatorText({ RETURN: "blocked", STATUS: "unverifiable" })).valid, true);
});

test("missing, duplicate and malformed evaluator fields are invalid", () => {
  assert.match(parseReturn("evaluator", evaluatorText({ RISK: undefined })).errors.join("\n"), /missing risk/);
  assert.match(parseReturn("evaluator", `${evaluatorText()}\nSTATUS: built`).errors.join("\n"), /duplicate label STATUS/);
  assert.equal(parseReturn("evaluator", evaluatorText({ REQ: "PC1" })).valid, false);
  assert.equal(parseReturn("evaluator", evaluatorText({ REQ: "D1" })).valid, false);
  assert.equal(parseReturn("evaluator", evaluatorText({ RISK: "Data Changing" })).valid, false);
  assert.equal(parseReturn("evaluator", evaluatorText({ STATUS: "done" })).valid, false);
  assert.match(parseReturn("evaluator", "no block here").errors.join("\n"), /no RETURN: line/);
});

test("valid former return parses blocks, spans and coverage", () => {
  const result = parseReturn("former", formerText());
  assert.equal(result.valid, true, result.errors.join("; "));
  assert.deepEqual(result.value.assumptions[0].spans, ["R1", "R2"]);
  assert.equal(result.value.assumptions[0].proposed_status, "holds");
  assert.equal(result.value.coverage, "R3 is fully specified");
});

test("holds without a test run is invalid; other statuses may have none", () => {
  const holds = parseReturn("former", formerText("holds", "none"));
  assert.equal(holds.valid, false);
  assert.match(holds.errors.join("\n"), /test_run: must not match/);
  assert.equal(parseReturn("former", formerText("unresolved", "none")).valid, true);
});

test("former spans must be R ids and coverage is required", () => {
  assert.equal(parseReturn("former", formerText().replace("SPANS: R1, R2", "SPANS: PC1")).valid, false);
  assert.equal(parseReturn("former", formerText().replace("SPANS: R1, R2", "SPANS: D1")).valid, false);
  assert.match(parseReturn("former", formerText().replace("COVERAGE: R3 is fully specified", "")).errors.join("\n"), /missing coverage/);
});

test("validator covers the keywords the schemas use", () => {
  assert.deepEqual(validate({ type: "array", minItems: 1, items: { type: "string" } }, ["a"]), []);
  assert.equal(validate({ type: "array", minItems: 1 }, []).length, 1);
  assert.equal(validate({ type: "object", additionalProperties: false, properties: {} }, { x: 1 }).length, 1);
  assert.equal(validate({ allOf: [{ const: 1 }, { enum: [1, 2] }] }, 2).length, 1);
});

test("CLI exits 0 valid, 3 invalid, 1 usage", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "parse-return-"));
  const good = path.join(dir, "good.txt");
  const bad = path.join(dir, "bad.txt");
  fs.writeFileSync(good, evaluatorText());
  fs.writeFileSync(bad, evaluatorText({ CONFIDENCE: "high (70%)" }));
  const output = JSON.parse(execFileSync(process.execPath, [SCRIPT, "evaluator", good], { encoding: "utf8" }));
  assert.equal(output.valid, true);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "evaluator", bad]).status, 3);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "nope", good]).status, 1);
  assert.equal(spawnSync(process.execPath, [SCRIPT, "former", "-"], { input: formerText() }).status, 0);
});
