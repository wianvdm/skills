import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkHtml, nextRound } from "./prototype.mjs";

const scriptPath = fileURLToPath(new URL("./prototype.mjs", import.meta.url));
const shellPath = fileURLToPath(new URL("../assets/generic.shell.html", import.meta.url));
const placeholders = [
  "<!-- PROTOTYPE_HEAD -->",
  "<!-- PROTOTYPE_STYLES -->",
  "<!-- PROTOTYPE_BODY -->",
  "<!-- PROTOTYPE_SCRIPTS -->",
];

function validHtml(content = "") {
  return `<!doctype html>
<html>
<head>
<!-- PROTOTYPE CHROME ONLY -->
<style>.proto-bar { color: black; }</style>
</head>
<body>
<div class="proto-bar">Prototype</div>
${content}
</body>
</html>`;
}

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "prototype-script-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function runCli(args, cwd = process.cwd()) {
  return spawnSync(process.execPath, [scriptPath, ...args], { cwd, encoding: "utf8" });
}

test("checkHtml accepts a self-contained document with prototype chrome", () => {
  assert.deepEqual(checkHtml(validHtml("<script>document.body.dataset.ready = 'true';</script>")), []);
});

const ruleCases = {
  "external-link": ['<link rel="stylesheet" href="styles.css">'],
  "external-script": ['<SCRIPT SRC="app.js"></script>'],
  "css-import": ['<style>@import "theme.css";</style>'],
  "remote-url": [
    '<style>.a { background: url(https://example.com/a.png); }</style>',
    "<style>.a { background: url('http://example.com/a.png'); }</style>",
    '<style>.a { background: url("//example.com/a.png"); }</style>',
  ],
  network: [
    'fetch("/api")',
    "new XMLHttpRequest()",
    'new WebSocket("ws://localhost")',
    'new EventSource("/events")',
    'navigator.sendBeacon("/log")',
  ],
  storage: ["localStorage.clear()", "sessionStorage.clear()", "indexedDB.open('prototype')"],
};

for (const [rule, snippets] of Object.entries(ruleCases)) {
  test(`checkHtml reports ${rule} on the offending line`, () => {
    for (const snippet of snippets) {
      const errors = checkHtml(validHtml(snippet));
      assert.deepEqual(errors, [{ rule, line: 9, text: snippet }]);
    }
  });
}

const remoteUrlCases = [
  ["img src", '<img src="https://example.com/a.png">'],
  ["protocol-relative srcset", '<img srcset="//example.com/a.png 1x">'],
  ["unquoted iframe src", "<iframe src=https://example.com></iframe>"],
  ["unquoted object data", "<object data=https://example.com/file></object>"],
  ["SVG image href", "<svg><image href=https://example.com/a.png></svg>"],
  ["unquoted form action", "<form action=https://example.com></form>"],
];

for (const [name, snippet] of remoteUrlCases) {
  test(`checkHtml reports remote-url for ${name}`, () => {
    assert.deepEqual(checkHtml(validHtml(snippet)), [{ rule: "remote-url", line: 9, text: snippet }]);
  });
}

const networkCases = [
  ["dynamic import", 'import("https://example.com/module.js")'],
  ["static remote import", 'import thing from "https://example.com/module.js";'],
  ["Worker construction", 'new Worker("worker.js")'],
];

for (const [name, snippet] of networkCases) {
  test(`checkHtml reports network for ${name}`, () => {
    assert.deepEqual(checkHtml(validHtml(snippet)), [{ rule: "network", line: 9, text: snippet }]);
  });
}

test("checkHtml reports external-script when src is on the next line", () => {
  const snippet = "<script\n  src=\"app.js\"></script>";
  const errors = checkHtml(validHtml(snippet));

  assert.deepEqual(errors, [{ rule: "external-script", line: 9, text: "<script" }]);
});

test("checkHtml reports every remaining literal placeholder", () => {
  const errors = checkHtml(validHtml(placeholders.join("\n")));

  assert.deepEqual(errors, placeholders.map((text, index) => ({
    rule: "placeholder",
    line: 9 + index,
    text,
  })));
});

test("checkHtml reports a spaceless placeholder", () => {
  assert.deepEqual(checkHtml(validHtml("<!--PROTOTYPE_BODY-->")), [
    { rule: "placeholder", line: 9, text: "<!--PROTOTYPE_BODY-->" },
  ]);
});

test("checkHtml reports an unfilled title placeholder", () => {
  assert.deepEqual(checkHtml(validHtml("{{TITLE}}")), [
    { rule: "placeholder", line: 9, text: "{{TITLE}}" },
  ]);
});

test("checkHtml reports missing chrome and proto-bar at line 1", () => {
  const withoutChrome = checkHtml(validHtml().replace("PROTOTYPE CHROME ONLY", "CHROME"));
  const withoutBar = checkHtml(validHtml().replace('class="proto-bar"', 'class="prototype-bar"'));

  assert.deepEqual(withoutChrome, [{ rule: "chrome-block", line: 1, text: "<!doctype html>" }]);
  assert.deepEqual(withoutBar, [{ rule: "proto-bar", line: 1, text: "<!doctype html>" }]);
});

test("checkHtml emits one error per rule per line and trims text to 120 characters", () => {
  const longLine = `   fetch("/one"); fetch("/two"); ${"x".repeat(140)}   `;
  const errors = checkHtml(validHtml(longLine));

  assert.equal(errors.length, 1);
  assert.equal(errors[0].rule, "network");
  assert.equal(errors[0].text.length, 120);
  assert.equal(errors[0].text, longLine.trim().slice(0, 120));
});

test("checkHtml recognizes proto-bar as one class token in quoted and unquoted attributes", () => {
  assert.deepEqual(checkHtml(validHtml().replace('class="proto-bar"', 'class="other proto-bar active"')), []);
  assert.deepEqual(checkHtml(validHtml().replace('class="proto-bar"', "class=proto-bar")), []);
  assert.equal(checkHtml(validHtml().replace('class="proto-bar"', 'class="other-proto-bar"')).length, 1);
});

test("nextRound starts at one and increments the maximum without filling gaps", () => {
  assert.deepEqual(nextRound([], "orders", "summary"), { round: 1, name: "orders-summary-r1.html" });
  assert.deepEqual(nextRound([
    "orders-summary-r1.html",
    "orders-summary-r3-wide.html",
    "orders-summary-r2.html",
  ], "orders", "summary"), { round: 4, name: "orders-summary-r4.html" });
});

test("nextRound matches names case-insensitively and ignores other files", () => {
  const names = [
    "ORDERS-SUMMARY-R7-WIDE.HTML",
    "orders-summary-r8-a-1.html",
    "other-summary-r20.html",
    "orders-other-r20.html",
    "orders-summary-extra-r20.html",
    "orders-summary-r20-not_label.html",
    "orders-summary-r20-.html",
    "orders-summary-r20.txt",
  ];

  assert.deepEqual(nextRound(names, "orders", "summary"), { round: 9, name: "orders-summary-r9.html" });
});

test("nextRound rejects invalid feature and artifact names", () => {
  for (const name of ["Orders", "orders-", "orders--summary", "orders_summary", ""]) {
    assert.throws(() => nextRound([], name, "summary"));
    assert.throws(() => nextRound([], "orders", name));
  }
});

test("check CLI prints the given path and returns zero for a valid file", (t) => {
  const directory = temporaryDirectory(t);
  fs.writeFileSync(path.join(directory, "card.html"), validHtml(), "utf8");

  const result = runCli(["check", "card.html"], directory);

  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), { file: "card.html", ok: true, errors: [] });
});

test("check CLI prints violations and returns one", (t) => {
  const directory = temporaryDirectory(t);
  fs.writeFileSync(path.join(directory, "card.html"), validHtml('<link href="theme.css">'), "utf8");

  const result = runCli(["check", "card.html"], directory);
  const output = JSON.parse(result.stdout);

  assert.equal(result.status, 1);
  assert.equal(output.ok, false);
  assert.equal(output.errors[0].rule, "external-link");
});

test("check CLI returns two with ERROR on stderr for read and usage errors", (t) => {
  const directory = temporaryDirectory(t);
  const results = [
    runCli(["check", "missing.html"], directory),
    runCli(["check"], directory),
    runCli(["check", "one.html", "two.html"], directory),
    runCli([], directory),
    runCli(["unknown"], directory),
  ];

  for (const result of results) {
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^ERROR: /);
  }
});

test("next CLI treats a missing directory as empty and returns the next name", (t) => {
  const directory = temporaryDirectory(t);
  const missing = path.join(directory, "missing");
  const first = runCli(["next", missing, "orders", "summary"], directory);

  assert.equal(first.status, 0);
  assert.deepEqual(JSON.parse(first.stdout), { round: 1, name: "orders-summary-r1.html" });

  fs.writeFileSync(path.join(directory, "orders-summary-r1.html"), "", "utf8");
  fs.writeFileSync(path.join(directory, "orders-summary-r3-compact.html"), "", "utf8");
  fs.writeFileSync(path.join(directory, "other-summary-r9.html"), "", "utf8");
  const next = runCli(["next", directory, "orders", "summary"], directory);

  assert.equal(next.status, 0);
  assert.deepEqual(JSON.parse(next.stdout), { round: 4, name: "orders-summary-r4.html" });
});

test("next CLI returns two for invalid names and argument counts", (t) => {
  const directory = temporaryDirectory(t);
  const results = [
    runCli(["next", directory, "Orders", "summary"], directory),
    runCli(["next", directory, "orders", "bad_artifact"], directory),
    runCli(["next", directory, "orders"], directory),
    runCli(["next", directory, "orders", "summary", "extra"], directory),
  ];

  for (const result of results) {
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^ERROR: /);
  }
});

test("the filled shipped shell passes check", (t) => {
  const directory = temporaryDirectory(t);
  const replacements = [
    '<meta name="description" content="Prototype">',
    "<style>.example { color: black; }</style>",
    "<div>Example content</div>",
    '<script>document.body.dataset.ready = "true";</script>',
  ];
  let source = fs.readFileSync(shellPath, "utf8");
  source = source.replace("{{TITLE}}", "Example prototype");
  placeholders.forEach((placeholder, index) => {
    source = source.replace(placeholder, replacements[index]);
  });
  const filePath = path.join(directory, "filled-shell.html");
  fs.writeFileSync(filePath, source, "utf8");

  const result = runCli(["check", filePath], directory);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).ok, true);
});

test("the unfilled shipped shell fails with placeholder errors", (t) => {
  const directory = temporaryDirectory(t);
  const filePath = path.join(directory, "unfilled-shell.html");
  fs.copyFileSync(shellPath, filePath);

  const result = runCli(["check", filePath], directory);
  const output = JSON.parse(result.stdout);

  assert.equal(result.status, 1);
  assert.equal(output.ok, false);
  assert.equal(output.errors.filter((error) => error.rule === "placeholder").length, 5);
});
