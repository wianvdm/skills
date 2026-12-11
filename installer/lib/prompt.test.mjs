import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { createPrompter, InvalidAnswerError, MAX_ATTEMPTS } from "./prompt.mjs";
import { joinContinuation, renderCommand, tokenize } from "./shell-command.mjs";

const WINDOW_MS = 30;
const AFTER_WINDOW_MS = 60;
const TEST_TERMINAL = "xterm-256color";

process.env.TERM = TEST_TERMINAL;

function makePrompter(t, options = {}) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.isTTY = true;
  stdout.isTTY = true;
  const controller = new AbortController();
  const prompter = createPrompter({
    stdin,
    stdout,
    signal: controller.signal,
    staleInputWindowMs: WINDOW_MS,
    ...options,
  });
  t.after(() => prompter.close());
  return { stdin, stdout, prompter, controller };
}

function shownPrompt(stdout, question) {
  return new Promise((resolve) => {
    let captured = "";
    const onData = (chunk) => {
      captured += chunk.toString("utf8");
      if (!captured.includes(question)) return;
      stdout.removeListener("data", onData);
      resolve(captured);
    };
    stdout.on("data", onData);
  });
}

function queueAnswers(stdin, stdout, answers) {
  const pending = [...answers];
  stdout.on("data", (chunk) => {
    if (!chunk.toString("utf8").endsWith("> ") || pending.length === 0) return;
    const answer = pending.shift();
    setImmediate(() => stdin.write(`${answer}\n`));
  });
  return pending;
}

function capture(stdout) {
  let output = "";
  stdout.on("data", (chunk) => { output += chunk.toString("utf8"); });
  return () => output;
}

function displayCommand(command) {
  const shell = process.platform === "win32" ? "powershell" : "posix";
  return { shell, text: renderCommand(tokenize(command), { shell, configDir: "C:/profile" }) };
}

test("an empty line arriving just after the prompt is ignored", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t);
  const promptShown = shownPrompt(stdout, "Continue?");
  const answer = prompter.confirm("Continue?");
  assert.match(await promptShown, /Continue\?/);
  stdin.write("\n");
  await delay(AFTER_WINDOW_MS);
  stdin.write("yes\n");
  assert.equal(await answer, true);
});

test("lines buffered before the prompt are discarded", async (t) => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.isTTY = true;
  stdout.isTTY = true;
  stdin.write("no\n");
  const prompter = createPrompter({ stdin, stdout, staleInputWindowMs: WINDOW_MS });
  t.after(() => prompter.close());
  const promptShown = shownPrompt(stdout, "Continue?");
  const answer = prompter.confirm("Continue?", true);
  assert.match(await promptShown, /Continue\?/);
  await delay(AFTER_WINDOW_MS);
  stdin.write("yes\n");
  assert.equal(await answer, true);
});

test("a non-empty line inside the stale-input window is discarded", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t);
  const promptShown = shownPrompt(stdout, "Continue?");
  const answer = prompter.confirm("Continue?");
  await promptShown;
  await delay(5);
  stdin.write("zzz\r");
  await delay(AFTER_WINDOW_MS);
  stdin.write("yes\n");
  assert.equal(await answer, true);
});

test("a buffered partial line cannot prefix the user's answer", async (t) => {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  stdin.isTTY = true;
  stdout.isTTY = true;
  stdin.write("xyz");
  const prompter = createPrompter({ stdin, stdout, staleInputWindowMs: WINDOW_MS });
  t.after(() => prompter.close());
  const promptShown = shownPrompt(stdout, "Continue?");
  const answer = prompter.confirm("Continue?");
  await promptShown;
  await delay(AFTER_WINDOW_MS);
  stdin.write("y\n");
  assert.equal(await answer, true);
});

test("re-asking after stale input repeats the full prompt", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t);
  let output = "";
  stdout.on("data", (chunk) => { output += chunk.toString("utf8"); });
  const promptShown = shownPrompt(stdout, "Continue?");
  const answer = prompter.confirm("Continue?");
  await promptShown;
  stdin.write("\n");
  await delay(AFTER_WINDOW_MS);
  stdin.write("yes\n");
  assert.equal(await answer, true);
  assert.equal(output.match(/Continue\?/g)?.length, 2);
});

for (const [answer, expected, fallback] of [
  ["1", true, "yes"],
  ["2", false, "no"],
  ["y", true],
  ["n", false],
]) {
  test(`confirm accepts ${answer} as ${expected ? "yes" : "no"}`, async (t) => {
    const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
    const output = capture(stdout);
    queueAnswers(stdin, stdout, fallback === undefined ? [answer] : [answer, fallback]);
    assert.equal(await prompter.confirm("Continue?"), expected);
    assert.doesNotMatch(output(), /Invalid answer/);
  });
}

test("confirm error lists numeric and textual answers", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  const pending = queueAnswers(stdin, stdout, ["3", "yes"]);
  assert.equal(await prompter.confirm("Continue?"), true);
  assert.deepEqual(pending, []);
  assert.ok(output().includes('Invalid answer "3": enter 1, 2, y, yes, n, or no.\n'), output());
});

test("out-of-range, text, and empty answers print an error and re-ask", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  const pending = queueAnswers(stdin, stdout, ["4", "2", "text", "yes", "", "2"]);
  assert.equal(await prompter.choose("Pick.", ["one", "two", "three"]), "two");
  assert.equal(await prompter.confirm("Continue?"), true);
  assert.deepEqual(await prompter.selectSkills(["alpha", "beta"]), { all: false, names: ["beta"] });
  assert.deepEqual(pending, []);
  assert.match(output(), /Invalid answer "4": enter a number from 1 to 3\./);
  assert.match(output(), /Invalid answer "text": enter 1, 2, y, yes, n, or no\./);
  assert.match(output(), /Invalid answer "": enter comma-separated numbers from 1 to 2, or a for all\./);
  assert.equal(output().match(/  2\) two/g)?.length, 2);
});

test("the third invalid answer throws InvalidAnswerError with exit 2", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  const pending = queueAnswers(stdin, stdout, ["", "9", "word"]);
  await assert.rejects(prompter.selectCommand(), (error) => {
    assert.ok(error instanceof InvalidAnswerError);
    assert.equal(error.exit, 2);
    assert.equal(error.message, 'Invalid answer "word": enter a number from 1 to 8.');
    return true;
  });
  assert.deepEqual(pending, []);
  assert.equal(output().match(/Invalid answer/g)?.length, MAX_ATTEMPTS);
  assert.equal(output().match(/Choose a command \(enter a number from 1 to 8\):/g)?.length, MAX_ATTEMPTS);
});

test("no prompt method silently returns a default on empty input", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  const pending = queueAnswers(stdin, stdout, ["", "2", "", "no", "", "1", "", "2"]);
  assert.equal(await prompter.choose("Pick.", ["one", "two"], "one"), "two");
  assert.equal(await prompter.confirm("Continue?", true), false);
  assert.equal(await prompter.selectCommand(), "status");
  assert.deepEqual(await prompter.selectSkills(["alpha", "beta"]), { all: false, names: ["beta"] });
  assert.deepEqual(pending, []);
  assert.equal(output().match(/Invalid answer ""/g)?.length, 4);
});

test("selectCommand lists and returns sandbox", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  const pending = queueAnswers(stdin, stdout, ["8"]);
  assert.equal(await prompter.selectCommand(), "sandbox");
  assert.deepEqual(pending, []);
  assert.match(output(), /  1\) status\n  2\) check\n  3\) update\n  4\) install\n  5\) remove\n  6\) restore\n  7\) configure\n  8\) sandbox/);
});

test("selectSkills accepts a for all and numbered object labels", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  const pending = queueAnswers(stdin, stdout, ["a"]);
  assert.deepEqual(await prompter.selectSkills([{ name: "alpha" }, { name: "beta" }]), { all: true, names: [] });
  assert.deepEqual(pending, []);
  assert.match(output(), /  1\) alpha\n  2\) beta/);
});

test("choose returns object values while displaying labels", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  queueAnswers(stdin, stdout, ["1"]);
  const value = await prompter.choose("Pick.", [{ value: "apply", label: "Apply changes" }]);
  assert.equal(value, "apply");
  assert.match(output(), /  1\) Apply changes/);
});

test("Ctrl-C at a prompt still aborts", async (t) => {
  const { stdin, stdout, prompter, controller } = makePrompter(t, {
    onInterrupt: () => controller.abort(),
  });
  const promptShown = shownPrompt(stdout, "Continue?");
  const answer = prompter.confirm("Continue?");
  await promptShown;
  stdin.write("\x03");
  await assert.rejects(answer, (error) => error.name === "AbortError");
  assert.equal(controller.signal.aborted, true);
});

test("copy-ready command labels and wrapped lines fit the output width and round-trip", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  stdout.columns = 40;
  const output = capture(stdout);
  queueAnswers(stdin, stdout, ["2"]);
  const command = displayCommand("claude mcp add --scope user orchestrate -- node 'a path/mcp.mjs' --harness claude-code");
  const answer = await prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    state: "absent",
    commands: [command],
    undo: [],
  });
  assert.equal(answer, "skip");
  assert.match(output(), /  run:\n/);
  const lines = output().split("  run:\n")[1].split("\n\x1b")[0].split("\n");
  for (const line of lines) assert.ok(line.length <= stdout.columns, line);
  assert.deepEqual(tokenize(joinContinuation(lines, command.shell), command.shell), tokenize(command.text, command.shell));
});

test("sandbox setup commands print the environment lines to set first", async (t) => {
  const env = {
    SKILLS_SANDBOX_ROOT: "C:/tmp/skills-sandbox-deadbeef",
    CLAUDE_CONFIG_DIR: "C:/tmp/skills-sandbox-deadbeef/claude",
    DEMO_STATE_DIR: "C:/tmp/skills-sandbox-deadbeef/demo-state",
    SKILLS_SANDBOX_STATE_ENVS: "DEMO_STATE_DIR",
  };
  const { stdin, stdout, prompter } = makePrompter(t, { env, staleInputWindowMs: 0 });
  const output = capture(stdout);
  queueAnswers(stdin, stdout, ["2"]);
  await prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    state: "absent",
    commands: [displayCommand("claude mcp list")],
    undo: [],
  });
  assert.match(output(), /Sandbox C:\/tmp\/skills-sandbox-deadbeef: set the matching environment lines/);
  assert.match(output(), /\$env:CLAUDE_CONFIG_DIR = 'C:\/tmp\/skills-sandbox-deadbeef\/claude'/);
  assert.match(output(), /export DEMO_STATE_DIR='C:\/tmp\/skills-sandbox-deadbeef\/demo-state'/);
  assert.ok(output().indexOf("PowerShell:") < output().indexOf("  run:"));
});

for (const [kind, ask, expected] of [
  ["choose", (prompter) => prompter.choose("Pick one.", ["one", "two", "three"]), "Pick one (enter a number from 1 to 3):\n"],
  ["confirm", (prompter) => prompter.confirm("Continue?"), "Continue? (enter 1, 2, y, yes, n, or no):\n"],
  ["selectCommand", (prompter) => prompter.selectCommand(), "Choose a command (enter a number from 1 to 8):\n"],
  [
    "selectSkills",
    (prompter) => prompter.selectSkills(["alpha", "beta"]),
    "Skills (numbers separated by commas, or a for all):\n",
  ],
]) {
  test(`item 18 ${kind} states the allowed answers before the first answer`, async (t) => {
    const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
    const output = capture(stdout);
    const pending = queueAnswers(stdin, stdout, ["1"]);
    await ask(prompter);
    assert.deepEqual(pending, []);
    assert.ok(output().includes(expected), output());
    assert.doesNotMatch(output(), /Invalid answer/);
  });
}

test("item 15 invalid answers start with a non-colour error marker", async (t) => {
  const { stdin, stdout, prompter } = makePrompter(t, { staleInputWindowMs: 0 });
  const output = capture(stdout);
  queueAnswers(stdin, stdout, ["9", "1"]);
  await prompter.choose("Pick.", ["one", "two"]);
  assert.match(output(), /^! Invalid answer "9": enter a number from 1 to 2\.$/m);
});
