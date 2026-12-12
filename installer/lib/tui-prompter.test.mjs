import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { joinContinuation, renderCommand, tokenize, wrapCommand } from "./shell-command.mjs";
import { BACK, createTuiPrompter, TuiInterruptError } from "./tui-prompter.mjs";
import { INPUT_SETTLE_MS } from "./tui/terminal.mjs";
import { visibleWidth } from "./tui/render.mjs";

const SETTLE_MS = INPUT_SETTLE_MS + 25;

class FakeInput extends PassThrough {
  constructor() {
    super();
    this.isTTY = true;
    this.rawModes = [];
  }

  setRawMode(value) {
    this.rawModes.push(value);
    return this;
  }
}

class FakeOutput extends PassThrough {
  constructor() {
    super();
    this.isTTY = true;
    this.columns = 100;
    this.rows = 40;
  }
}

function fixture(t, env = {}) {
  const stdin = new FakeInput();
  const stdout = new FakeOutput();
  const controller = new AbortController();
  let output = "";
  stdout.on("data", (chunk) => { output += chunk.toString("utf8"); });
  const prompter = createTuiPrompter({
    stdin,
    stdout,
    env: { NO_COLOR: "1", TERM: "xterm", ...env },
    signal: controller.signal,
    onInterrupt: () => controller.abort(),
  });
  t.after(() => prompter.close());
  prompter.setContext({ target: "C:/tmp/skills", source: "abc123", sandboxId: "deadbeef" });
  return { stdin, stdout, prompter, controller, text: () => output };
}

async function press(stdin, key) {
  await delay(SETTLE_MS);
  stdin.write(key);
}

function displayCommand(command) {
  const shell = process.platform === "win32" ? "powershell" : "posix";
  return { shell, text: renderCommand(tokenize(command), { shell, configDir: "C:/profile" }) };
}

function plan() {
  return {
    command: "install",
    skills: [{
      name: "alpha",
      action: "install",
      state: "absent",
      reason: "install released files",
      ops: [{ op: "create", path: "SKILL.md" }, { op: "replace", path: "a.txt" }],
      snapshots: [{ from: "skill", files: ["a.txt"], reason: "adopt" }],
      pending: { replace: [{ path: "pending.txt" }] },
      baseline: { "SKILL.md": "one", "a.txt": "two", "same.txt": "three" },
      userOwned: ["presets/mine.md"],
      extras: ["extra.txt"],
      notices: [],
    }],
    prune: null,
  };
}

test("command and skill screens expose context, consequences, and checkbox values", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const command = prompter.selectCommand();
  await press(stdin, "\x1b[B");
  await press(stdin, "\x1b[B");
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await command, "install");
  assert.match(text(), /sandbox deadbeef/);
  assert.match(text(), /Install {4}Add skills to this folder/);
  for (const label of ["Status", "Check", "Update", "Install", "Remove", "Restore", "Configure", "Sandbox"]) {
    assert.match(text(), new RegExp(label));
  }

  const selected = prompter.selectSkills([
    { name: "alpha", version: "v1.0.0", state: "absent", action: "install", hints: ["protected presets/**"] },
    { name: "beta", version: "v2.0.0", state: "clean", action: "update", hints: [] },
  ]);
  await press(stdin, "a");
  await press(stdin, "\r");
  assert.deepEqual(await selected, { all: true, names: [] });
  assert.match(text(), /alpha {2}v1\.0\.0 {3}not installed {4}install/);
  assert.match(text(), /protected presets\/\*\*/);
});

test("a subset of skills returns explicit names", async (t) => {
  const { stdin, prompter } = fixture(t);
  const selected = prompter.selectSkills([
    { name: "alpha", version: "v1", state: "absent", action: "install", hints: [] },
    { name: "beta", version: "v1", state: "absent", action: "install", hints: [] },
  ]);
  await press(stdin, " ");
  await press(stdin, "\r");
  assert.deepEqual(await selected, { all: false, names: ["alpha"] });
});

test("decision options show consequences and escape returns BACK", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const answer = prompter.choose("Local files conflict.", [{
    value: "override",
    label: "Override",
    consequence: "Replace local files with released files.",
  }]);
  await press(stdin, "\x1b");
  assert.equal(await answer, BACK);
  assert.match(text(), /Replace local files with released files/);
});

const ORCHESTRATE_DIFFERING_FILES = [
  "README.md",
  "SKILL.md",
  "adapters/t3.mjs",
  "adapters/t3.test.mjs",
  "evals/triggers.md",
  "references/budget.md",
  "references/failures.md",
  "references/maintain.md",
  "references/supervision.md",
  "rules.md",
  "scripts/budget.mjs",
  "scripts/budget.test.mjs",
  "scripts/core/cleanup.mjs",
  "scripts/core/commands.mjs",
  "scripts/core/estimates.mjs",
  "scripts/core/estimates.test.mjs",
  "scripts/core/history.mjs",
  "scripts/core/history.test.mjs",
  "scripts/core/leases.mjs",
  "scripts/core/leases.test.mjs",
  "scripts/core/levels.mjs",
  "scripts/core/sessions.mjs",
  "scripts/core/state.mjs",
  "scripts/core/usage.mjs",
  "scripts/docs.test.mjs",
  "scripts/install.mjs",
  "scripts/install.test.mjs",
  "scripts/mcp/tools.mjs",
  "scripts/mcp.mjs",
  "scripts/mcp.test.mjs",
  "scripts/resolve.mjs",
  "scripts/resolve.test.mjs",
  "scripts/sample.mjs",
  "scripts/sample.test.mjs",
  "scripts/supervise.mjs",
  "scripts/supervise.test.mjs",
  "scripts/test-support.mjs",
];

test("long adoption decisions page files without hiding explanations, options or consequences", async (t) => {
  assert.equal(ORCHESTRATE_DIFFERING_FILES.length, 37);
  for (const [columns, rows] of [[110, 32], [80, 24], [60, 24]]) {
    await t.test(`${columns}x${rows}`, async (t) => {
      const { stdin, stdout, prompter, text } = fixture(t);
      stdout.columns = columns;
      stdout.rows = rows;
      prompter.setContext({ command: "install" });
      const answer = prompter.choose("What should happen to your copy?", [
        { value: "snapshot", label: "Save my copy, then install v1.3.0", consequence: "Your current files are kept in a saved copy." },
        { value: "leave", label: "Leave it as it is (default)", consequence: "Nothing changes; orchestrate stays outside the install record." },
        { value: "repeat", label: "Same answer for the remaining 2 skills", repeat: true },
      ], {
        initial: "leave",
        title: "Decision 1 of 3 · orchestrate",
        lines: [
          "orchestrate is already in your skills folder, but this installer did not put it there.",
          "37 files differ from the new version (v1.3.0):",
          ...ORCHESTRATE_DIFFERING_FILES.map((file) => `  ~ ${file}`),
        ],
        repeatCount: 2,
      });
      await delay(SETTLE_MS);
      const initial = lastFrame(text).replace(/\s+/g, " ");
      for (const expected of [
        "orchestrate is already in your skills folder, but this installer did not put it there.",
        "37 files differ from the new version (v1.3.0):",
        "Save my copy, then install v1.3.0",
        "Your current files are kept in a saved copy.",
        "Leave it as it is (default)",
        "Nothing changes; orchestrate stays outside the install record.",
        "Same answer for the remaining 2 skills",
        "pgup/pgdn",
        "esc back",
        "? help",
        "q quit",
      ]) assert.ok(initial.includes(expected), `${columns}x${rows} missing: ${expected}\n${lastFrame(text)}`);
      const lastFile = ORCHESTRATE_DIFFERING_FILES.at(-1);
      for (let page = 0; page < 10 && !lastFrame(text).includes(lastFile); page += 1) await press(stdin, "\x1b[6~");
      assert.ok(lastFrame(text).includes(lastFile), `${columns}x${rows} did not reach ${lastFile}\n${lastFrame(text)}`);
      await press(stdin, "\x1b");
      assert.equal(await answer, BACK);
    });
  }
});

test("short decisions window options around the focused repeat row", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 60;
  stdout.rows = 12;
  prompter.setContext({ command: "restore" });
  const answer = prompter.choose("What should happen to your current files?", [
    {
      value: "override",
      label: "Restore the saved copy (my files are replaced)",
      consequence: "The saved copy replaces your files. Your current files are kept as an old saved copy until pruned.",
    },
    {
      value: "save-mine",
      label: "Save my copy, then restore",
      consequence: "Your current files are kept as a saved copy you can put back with Restore, then the saved copy is restored.",
    },
    {
      value: "keep-mine",
      label: "Keep my copy (skip this restore) (default)",
      consequence: "Nothing changes. Your files stay and this restore is skipped.",
    },
    { value: "repeat", label: "Same answer for the remaining 4 skills", repeat: true },
  ], {
    initial: "repeat",
    title: "Decision 1 of 5 · orchestrate",
    lines: [
      "Your files differ from the saved copy:",
      ...ORCHESTRATE_DIFFERING_FILES.map((file) => `  ~ ${file}`),
    ],
    repeatCount: 4,
  });
  await delay(SETTLE_MS);
  const initial = lastFrame(text);
  await press(stdin, "\x1b");
  assert.equal(await answer, BACK);
  assert.match(initial, /> \[ \] Same answer for the remaining 4 skills/);
});

test("decision footer shows payload scrolling only when files overflow", async (t) => {
  for (const fileCount of [2, 37]) {
    await t.test(`${fileCount} files`, async (t) => {
      const { stdin, stdout, prompter, text } = fixture(t);
      stdout.columns = 60;
      stdout.rows = 24;
      prompter.setContext({ command: "install" });
      const answer = prompter.choose("What should happen to your copy?", [
        {
          value: "snapshot",
          label: "Save my copy, then install v1.3.0",
          consequence: "Your copy is kept as a saved copy you can put back with Restore.",
        },
        {
          value: "leave",
          label: "Leave it as it is (default)",
          consequence: "Nothing changes. orchestrate stays on disk, not tracked, and gets no updates.",
        },
      ], {
        title: "Decision 1 of 3 · orchestrate",
        lines: [
          "orchestrate is already in your skills folder, but this installer did not put it there.",
          `${fileCount} files differ from the new version (v1.3.0):`,
          ...ORCHESTRATE_DIFFERING_FILES.slice(0, fileCount).map((file) => `  ~ ${file}`),
        ],
      });
      await delay(SETTLE_MS);
      const initial = lastFrame(text);
      await press(stdin, "\x1b");
      assert.equal(await answer, BACK);
      const assertion = fileCount === 2 ? assert.doesNotMatch : assert.match;
      assertion(initial, /pgup\/pgdn/);
    });
  }
});

function lastFrame(text) {
  return text().split("\x1b[H\x1b[2J").at(-1);
}

test("review opens with a totals sentence and an aligned table of non-zero counts", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 80;
  const second = { ...plan().skills[0], name: "council", action: "adopt", ops: [{ op: "create", path: "SKILL.md" }], snapshots: [], pending: null };
  const reviewed = prompter.reviewPlan({ ...plan(), skills: [plan().skills[0], second] });
  await press(stdin, "\r");
  assert.equal(await reviewed, "continue");
  const lines = lastFrame(text).split("\n");
  const totals = lines.findIndex((line) => line.includes("Install 1 skill, take over 1"));
  assert.ok(totals >= 0 && totals <= 4, lines.join("\n"));
  assert.match(lines[totals], /3 files written, 1 copy saved/);
  const header = lines.findIndex((line) => /^Skill\s+Action\s+Version\s+Files$/.test(line.trim()));
  assert.ok(header > totals, lines.join("\n"));
  assert.match(lines[header + 1], /alpha\s+install\s+none -> none\s+\+1 ~1 · copy saved/);
  assert.match(lines[header + 2], /council\s+take over\s+none -> none\s+\+1$/);
  assert.equal(lines[header + 1].indexOf("install"), lines[header + 2].indexOf("take over"));
  assert.equal(lines[header + 1].indexOf("none ->"), lines[header + 2].indexOf("none ->"));
  assert.match(lines.join("\n"), /Nothing is written until you confirm\./);
  assert.doesNotMatch(lines.join("\n"), /-0|delete 0|keep \d|pending \d|scroll/);
  for (const line of lines) assert.ok(line.length <= 80, line);
});

test("review keeps the longest real skill row whole at 80 columns", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 80;
  const heavy = {
    ...plan().skills[0],
    name: "wian-skills-setup",
    action: "adopt",
    version: { from: "v1.0.0", to: "v1.1.0" },
    ops: [
      { op: "create", path: "a" }, { op: "create", path: "b" },
      { op: "replace", path: "c" }, { op: "replace", path: "d" }, { op: "replace", path: "e" },
      { op: "delete", path: "f" }, { op: "rename", path: "g", to: "h" },
    ],
    pending: { delete: false, replace: [{ path: "i" }, { path: "j" }, { path: "k" }] },
  };
  const reviewed = prompter.reviewPlan({ ...plan(), skills: [heavy] });
  await press(stdin, "\r");
  await reviewed;
  const lines = lastFrame(text).split("\n");
  const row = lines.find((line) => line.includes("wian-skills-setup"));
  assert.match(row, /take over\s+v1\.0\.0 -> v1\.1\.0\s+\+2 ~3 -1 >1, saved, 3 waiting$/);
  for (const line of lines) assert.ok(line.length <= 80, line);
});

test("review and confirm label action none as leave", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "install" });
  const idle = { ...plan().skills[0], action: "none", ops: [], snapshots: [], pending: null };
  const idlePlan = { ...plan(), skills: [idle] };
  const reviewed = prompter.reviewPlan(idlePlan);
  await press(stdin, "\r");
  await reviewed;
  assert.match(lastFrame(text), /alpha\s+leave\s/);
  const confirmed = prompter.confirm("Apply this plan?", { plan: idlePlan });
  await press(stdin, "n");
  await confirmed;
  const frame = lastFrame(text);
  assert.match(frame, /leave\s+alpha/);
  assert.doesNotMatch(frame, /none\s+alpha/);
});

test("rename operations count in the review totals, row and confirm line", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "install" });
  const moved = {
    ...plan().skills[0], ops: [{ op: "rename", path: "old.txt", to: "new.txt" }], snapshots: [], pending: null,
  };
  const renamePlan = { ...plan(), skills: [moved] };
  const reviewed = prompter.reviewPlan(renamePlan);
  await press(stdin, "\r");
  await reviewed;
  const review = lastFrame(text);
  assert.match(review, /1 file renamed/);
  assert.match(review, /alpha\s+install\s+none -> none\s+>1$/m);
  assert.doesNotMatch(review, /no changes|no file changes/);
  const confirmed = prompter.confirm("Apply this plan?", { plan: renamePlan });
  await press(stdin, "n");
  await confirmed;
  assert.match(lastFrame(text), /alpha\s+1 file renamed/);
});

test("review shows deleted counts and hides every zero count", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const removal = { ...plan().skills[0], action: "remove", ops: [{ op: "delete", path: "a.txt" }, { op: "delete", path: "b.txt" }], snapshots: [], pending: null };
  const reviewed = prompter.reviewPlan({ ...plan(), command: "remove", skills: [removal] });
  await press(stdin, "\r");
  await reviewed;
  const frame = lastFrame(text);
  assert.match(frame, /Remove 1 skill/);
  assert.match(frame, /2 files deleted/);
  assert.match(frame, /alpha\s+remove\s+none -> none\s+-2$/m);
  assert.doesNotMatch(frame, /\+0|~0|files written|copy saved/);
});

test("review detail lists conflicts, version, and splits keep into unchanged, yours, and extra", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const conflicted = { ...plan().skills[0], conflicts: ["a.txt"], version: { from: "v1.0.0", to: "v1.1.0" } };
  const reviewed = prompter.reviewPlan({ ...plan(), skills: [conflicted] });
  await press(stdin, "d");
  await press(stdin, "\r");
  await reviewed;
  const frame = lastFrame(text);
  assert.match(frame, /version: v1\.0\.0 -> v1\.1\.0/);
  assert.match(frame, /conflicts: a\.txt/);
  assert.match(frame, /create SKILL\.md/);
  assert.match(frame, /unchanged 1 file\b/);
  assert.match(frame, /yours, never overwritten: presets\/mine\.md/);
  assert.match(frame, /not part of the skill, left alone: extra\.txt/);
  assert.doesNotMatch(frame, /keep /);
});

test("review detail lists a path once when it is both extra and yours", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const removal = { ...plan().skills[0], userOwned: ["extra.txt", "presets/mine.md"] };
  const reviewed = prompter.reviewPlan({ ...plan(), skills: [removal] });
  await press(stdin, "d");
  await press(stdin, "\r");
  await reviewed;
  const frame = lastFrame(text);
  assert.equal(frame.split("extra.txt").length - 1, 1);
  assert.match(frame, /yours, never overwritten: presets\/mine\.md/);
});

test("enter alone does not confirm and n declines", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const confirmed = prompter.confirm("Apply this plan?");
  let settled = false;
  confirmed.finally(() => { settled = true; });
  await press(stdin, "\r");
  assert.equal(settled, false);
  assert.match(text(), /Press y to confirm or n to cancel/);
  await press(stdin, "n");
  assert.equal(await confirmed, false);
});

test("MUST 7 apply confirm names command, target, plan rows, and explicit keys", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "install" });
  const confirmed = prompter.confirm("Apply this plan?", { plan: plan() });
  await press(stdin, "\r");
  const frame = text().split("\x1b[H\x1b[2J").at(-1);
  assert.match(frame, /Install · step 4 of 4 · Confirm/);
  assert.match(frame, /Apply this plan to C:\/tmp\/skills\?/);
  assert.match(frame, /install\s+alpha\s+1 new file · 1 file replaced/);
  assert.match(frame, /y\s+Apply now/);
  assert.match(frame, /n\s+Cancel, change nothing/);
  assert.match(frame, /esc\s+Back to the plan/);
  assert.match(frame, /! Press y to apply or n to cancel\./);
  assert.match(frame, /y apply · n cancel · esc back · \? help · q quit/);
  assert.doesNotMatch(frame, /Enter alone does not confirm/);
  await press(stdin, "n");
  assert.equal(await confirmed, false);
});

test("remove confirm restates the remove verb, count, and target", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "remove" });
  const removePlan = { ...plan(), command: "remove" };
  const confirmed = prompter.confirm("Apply this plan?", { plan: removePlan });
  await press(stdin, "n");
  assert.equal(await confirmed, false);
  const frame = text().split("\x1b[H\x1b[2J").at(-1);
  assert.match(frame, /Remove 1 skill from C:\/tmp\/skills\?/);
  assert.doesNotMatch(frame, /Apply this plan to/);
});

test("MUST 4 setup scrolls complete commands without ellipsis", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 80;
  stdout.rows = 24;
  prompter.setContext({ command: "install" });
  const longPath = `C:/tmp/${"overflow-".repeat(18)}mcp.mjs`;
  const answer = prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    setupIndex: 1,
    setupCount: 1,
    state: "absent",
    detail: "Registration is missing.",
    commands: [displayCommand(`claude mcp add orchestrate -- node '${longPath}' --harness claude-code`)],
    undo: [displayCommand("claude mcp remove orchestrate -s user")],
  });
  await press(stdin, "\x1b[6~");
  await press(stdin, "\x1b[6~");
  const frame = text().split("\x1b[H\x1b[2J").at(-1);
  assert.match(frame, /Install · Setup · 1 of 1 · alpha\/register/);
  assert.match(frame, /Run this in another terminal\./);
  assert.match(frame, /Undo:/);
  assert.match(frame, /claude mcp remove orchestrate -s user/);
  assert.match(frame, /pgup\/pgdn scroll/);
  assert.match(frame, /I ran it, check again/);
  assert.match(frame, /Skip for now\n\s+asked again next run/);
  assert.match(frame, /Never ask again\n\s+recorded, this step stays off/);
  assert.doesNotMatch(frame, /(?:Run|Undo):[^\n]*\.\.\./);
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await answer, "skip");
});

test("setup paging shows all 40 payload lines and pages back from the clamped end", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 80;
  stdout.rows = 24;
  prompter.setContext({ command: "install" });
  const env = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [
    `SKILL_${String(index).padStart(2, "0")}`, `value_${index}`,
  ]));
  const answer = prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    state: "absent",
    commands: [],
    undo: [],
    env,
  });
  const latestFrame = () => text().split("\x1b[H\x1b[2J").at(-1);
  await delay(SETTLE_MS);
  const frames = [latestFrame()];
  for (let index = 0; index < 8; index += 1) {
    await press(stdin, "\x1b[6~");
    frames.push(latestFrame());
  }
  const paged = frames.join("\n");
  for (let index = 0; index < 40; index += 1) {
    assert.match(paged, new RegExp(`SKILL_${String(index).padStart(2, "0")}=value_${index}`));
  }
  const last = latestFrame();
  await press(stdin, "\x1b[5~");
  assert.notEqual(latestFrame(), last);
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await answer, "skip");
});

test("setup command labels and wrapped lines fit the terminal and round-trip", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 60;
  const command = displayCommand("claude mcp add --scope user orchestrate -- node 'a path/mcp.mjs' --harness claude-code");
  const answer = prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    state: "absent",
    detail: "Registration is missing.",
    commands: [command],
    undo: [],
    env: { ORCHESTRATE_STATE_DIR: "C:/tmp/state" },
  });
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await answer, "skip");
  assert.match(text(), /  Run:\n/);
  const printed = text().split("  Run:\n")[1].split("\n  env:")[0].split("\n");
  for (const line of printed) assert.ok(line.length <= stdout.columns, line);
  assert.deepEqual(tokenize(joinContinuation(printed, command.shell), command.shell), tokenize(command.text, command.shell));
  assert.match(text(), /env: ORCHESTRATE_STATE_DIR=C:\/tmp\/state/);
});

test("sandbox setup prints environment lines after the commands", async (t) => {
  const env = {
    SKILLS_SANDBOX_ROOT: "C:/tmp/skills-sandbox-deadbeef",
    CLAUDE_CONFIG_DIR: "C:/tmp/skills-sandbox-deadbeef/claude",
    DEMO_STATE_DIR: "C:/tmp/skills-sandbox-deadbeef/demo-state",
    SKILLS_SANDBOX_STATE_ENVS: "DEMO_STATE_DIR",
  };
  const { stdin, prompter, text } = fixture(t, env);
  const answer = prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    state: "absent",
    commands: [displayCommand("claude mcp list")],
    undo: [],
  });
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await answer, "skip");
  assert.match(text(), /Sandbox C:\/tmp\/skills-sandbox-deadbeef: set the matching environment lines/);
  assert.match(text(), /\$env:CLAUDE_CONFIG_DIR = 'C:\/tmp\/skills-sandbox-deadbeef\/claude'/);
  assert.match(text(), /export DEMO_STATE_DIR='C:\/tmp\/skills-sandbox-deadbeef\/demo-state'/);
  assert.ok(text().indexOf("PowerShell:") > text().indexOf("  Run:"));
});

test("escape on a non-navigable confirm shows a hint and only n declines", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "install" });
  const confirmed = prompter.confirm("Break the held lock?", { back: false });
  let settled = false;
  confirmed.finally(() => { settled = true; });
  await press(stdin, "\x1b");
  assert.equal(settled, false);
  assert.match(text(), /Back is not available on this screen/);
  assert.match(text(), /Install · Confirm/);
  assert.doesNotMatch(text(), /Install · step 4 of 4 · Confirm/);
  await press(stdin, "n");
  assert.equal(await confirmed, false);
});

test("MUST 5 Versions waits for review and exposes its flow footer", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "update" });
  const reviewed = prompter.showVersions(["Skill  Installed  New", "alpha  v1.0.0 -> v1.1.0"], { review: true });
  await press(stdin, "\r");
  assert.equal(await reviewed, "continue");
  assert.match(text(), /Update · step 1 of 3 · Versions/);
  assert.match(text(), /enter review the update plan · esc back · \? help · q quit/);
});

test("update and restore decision headers omit duplicate step numbers", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "update" });
  let answer = prompter.choose("Choose.", ["alpha"], { initial: "alpha", stepName: "Decide" });
  await press(stdin, "\r");
  assert.equal(await answer, "alpha");
  assert.match(text(), /Update · Decide/);
  assert.doesNotMatch(text(), /Update · step 2 of 3 · Decide/);

  prompter.setContext({ command: "restore" });
  answer = prompter.choose("Choose.", ["alpha"], { initial: "alpha", stepName: "Decide" });
  await press(stdin, "\r");
  assert.equal(await answer, "alpha");
  assert.match(text(), /Restore · Decide/);
  assert.doesNotMatch(text(), /Restore · step 2 of 4 · Decide/);
});

test("sandbox is hidden inside a sandbox and status uses the aligned table", async (t) => {
  const { stdin, prompter, text } = fixture(t, { SKILLS_SANDBOX_ROOT: "C:/tmp/sandbox" });
  const command = prompter.selectCommand();
  await press(stdin, "q");
  await assert.rejects(command, TuiInterruptError);
  assert.doesNotMatch(text(), /> Sandbox/);
  await prompter.showStatus({
    target: "C:/tmp/skills",
    source: { commit: "abc123" },
    record: { status: "ok" },
    skills: [{
      name: "alpha",
      state: "clean",
      version: { installed: "v1", source: "v1" },
      held: false,
      retired: false,
      edited: false,
      incomplete: null,
      pendingSetup: [],
      snapshots: [],
    }],
    snapshotBytes: 0,
  });
  assert.match(text(), /Name\s+State\s+Installed\s+Source\s+Flags/);
  assert.match(text(), /alpha\s+installed\s+v1\s+v1/);
});

test("status keeps every colored table line inside a 60 column terminal", async (t) => {
  const { stdout, prompter, text } = fixture(t, { NO_COLOR: "" });
  stdout.columns = 60;
  stdout.rows = 24;
  const skill = (name) => ({
    name, state: "unmanaged", version: { installed: null, source: "v1.0.0" }, held: false, retired: false, edited: false, incomplete: null, pendingSetup: [], snapshots: [],
  });
  await prompter.showStatus({
    target: "C:/tmp/skills", source: { commit: "abc123" }, record: { status: "absent" }, skills: [skill("commit"), skill("wian-skills-setup")], snapshotBytes: 0,
  });
  const ansi = /\x1b\[[0-?]*[ -/]*[@-~]/g;
  const lines = text().split("\x1b[H\x1b[2J").at(-1).split("\n").map((line) => line.replace(ansi, ""));
  for (const line of lines) {
    assert.ok(line.length <= 60, line);
    assert.doesNotMatch(line, /\x1b/);
  }
  assert.ok(lines.some((line) => line.startsWith("commit ")));
  assert.ok(lines.includes("Record: not installed"));
});

test("apply progress accumulates and resets at the next prompt", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  await prompter.progress({ skill: "alpha", op: { op: "create", path: "one.txt" } });
  await prompter.progress({ skill: "alpha", op: { op: "replace", path: "two.txt", to: "three.txt" } });
  let frame = text().split("\x1b[H\x1b[2J").at(-1);
  assert.match(frame, /alpha: create one\.txt/);
  assert.match(frame, /alpha: replace two\.txt -> three\.txt/);
  const command = prompter.selectCommand();
  await press(stdin, "q");
  await assert.rejects(command, TuiInterruptError);
  frame = text().split("\x1b[H\x1b[2J").at(-1);
  assert.doesNotMatch(frame, /one\.txt|two\.txt/);
});

test("q interrupts and close restores raw mode and the cursor", async (t) => {
  const { stdin, prompter, controller, text } = fixture(t);
  const answer = prompter.selectCommand();
  await press(stdin, "q");
  await assert.rejects(answer, TuiInterruptError);
  assert.equal(controller.signal.aborted, true);
  prompter.close();
  prompter.close();
  assert.deepEqual(stdin.rawModes, [true, false]);
  assert.ok(text().endsWith("\x1b[?1049l\x1b[?25h"));
  assert.equal(stdin.isPaused(), true);
});

function latestFrame(text) {
  return text().split("\x1b[H\x1b[2J").at(-1);
}

test("P2 a disabled skill reason is never clipped at 60 columns and focus starts on the first enabled skill", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 60;
  stdout.rows = 24;
  const selected = prompter.selectSkills([
    {
      name: "commit", version: "v1.0.0", state: "unmanaged", action: "skip",
      hints: [], disabled: true, disabledReason: "not installed by this tool",
    },
    { name: "council", version: "v1.0.0", state: "clean", action: "update", hints: [] },
  ]);
  await delay(SETTLE_MS);
  const frame = latestFrame(text);
  assert.match(frame, /\n {2}\[ \] commit {3}v1\.0\.0 {3}not installed by this tool\n/);
  assert.match(frame, /\n> \[ \] council/);
  assert.doesNotMatch(frame.split("up/down move")[0], /\.\.\./);
  await press(stdin, " ");
  await press(stdin, "\r");
  assert.deepEqual(await selected, { all: false, names: ["council"] });
});

test("R3 an unfocused disabled skill still shows its reason at 60 columns", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 60;
  stdout.rows = 24;
  const selected = prompter.selectSkills([
    { name: "council", version: "v1.0.0", state: "clean", action: "update", hints: [] },
    {
      name: "commit", version: "v1.0.0", state: "unmanaged", action: "skip",
      hints: [], disabled: true, disabledReason: "not installed by this tool",
    },
  ]);
  await delay(SETTLE_MS);
  const row = latestFrame(text).split("\n").find((line) => line.includes("commit"));
  assert.ok(row?.includes("not installed by this tool"), row);
  assert.ok(!row.includes("..."), row);
  await press(stdin, " ");
  await press(stdin, "\r");
  assert.deepEqual(await selected, { all: false, names: ["council"] });
});

const BLOCKED_LINES = [
  { text: "! commit was not installed by this tool, so it cannot be removed here.", tone: "error" },
  "",
  "  To manage it, run Install and choose \"Save my copy, then install\".",
];

test("P3 a blocked notice wraps its lines instead of clipping them", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 60;
  stdout.rows = 24;
  prompter.setContext({ command: "remove" });
  const answer = prompter.showBlocked(BLOCKED_LINES, { returnToPicker: true });
  await delay(SETTLE_MS);
  const frame = latestFrame(text).split("enter back to skills")[0];
  assert.doesNotMatch(frame, /\.\.\./);
  assert.doesNotMatch(frame, /cannot be removed here\./);
  assert.match(frame, /\n\S[^\n]*\n[^\n]*removed here\./);
  assert.match(frame, /choose "Save my copy, then\n {2}install"\./);
  await press(stdin, "\r");
  assert.equal(await answer, "continue");
});

test("P4 a blocked reason prints once in the frame and once in the summary", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 100;
  stdout.rows = 24;
  prompter.setContext({ command: "remove" });
  const answer = prompter.showBlocked(BLOCKED_LINES, { returnToPicker: true });
  await delay(SETTLE_MS);
  assert.equal((latestFrame(text).match(/not installed by this tool/g) ?? []).length, 1);
  await press(stdin, "\r");
  await answer;
  const reasonCount = (lines) => lines.map((line) => line.text ?? line)
    .filter((line) => line.includes("not installed by this tool")).length;
  assert.equal(reasonCount(prompter.deferredSummary()), 1);
  assert.equal(reasonCount(prompter.summary()), 1);
  const secondAnswer = prompter.showBlocked(BLOCKED_LINES, { returnToPicker: true });
  await delay(SETTLE_MS);
  await press(stdin, "\r");
  await secondAnswer;
  assert.equal(reasonCount(prompter.deferredSummary()), 1);
});

test("P5 setup lists Run and Undo before the sandbox environment lines", async (t) => {
  const env = {
    SKILLS_SANDBOX_ROOT: `C:/tmp/${"sandbox-".repeat(10)}root`,
    CLAUDE_CONFIG_DIR: `C:/tmp/${"sandbox-".repeat(10)}root/claude`,
  };
  const { stdin, stdout, prompter, text } = fixture(t, env);
  stdout.columns = 110;
  stdout.rows = 32;
  prompter.setContext({ command: "install" });
  const answer = prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    state: "absent",
    detail: "Registration is missing.",
    commands: [displayCommand("claude mcp add orchestrate -- node server.mjs")],
    undo: [displayCommand("claude mcp remove orchestrate -s user")],
  });
  await delay(SETTLE_MS);
  const frame = latestFrame(text);
  assert.match(frame, /Run this in another terminal\.\n {2}Run:[\s\S]*\n {2}Undo:/);
  assert.ok(frame.includes("PowerShell:"), frame);
  assert.ok(frame.indexOf("  Undo:") < frame.indexOf("PowerShell:"));
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await answer, "skip");
});

test("TUI results wrap commands at token boundaries and soft-wrap long paths", async (t) => {
  const longPath = String.raw`C:\Users\Wian\AppData\Local\Temp\installer-e2e-long\orchestrate-state`;
  const command = `claude mcp add --scope user orchestrate -- node '${longPath}' --harness claude-code`;
  for (const shell of ["powershell", "posix"]) {
    for (const columns of [40, 60]) {
      await t.test(`${shell} at ${columns} columns`, async (t) => {
        const { stdout, prompter, text } = fixture(t);
        stdout.columns = columns;
        stdout.rows = 24;
        await prompter.showResult({
          results: [],
          setup: { alpha: { external: [{
            id: "register", status: "skipped", detail: "register fixture",
            commands: [{ shell, text: command }], undo: [], env: {},
          }] } },
          exit: 1,
        });
        const output = latestFrame(text);
        const lines = output.split("\n");
        const labelIndex = lines.indexOf("  run:");
        assert.notEqual(labelIndex, -1, output);
        const actual = lines.slice(labelIndex + 1);
        assert.deepEqual(actual, wrapCommand(command, { width: columns - 1, shell }), output);
        assert.equal(joinContinuation(actual, shell), command);
        assert.ok(actual.some((line) => line.includes(longPath) && visibleWidth(line) > columns), output);
      });
    }
  }
});

test("TUI results soft-wrap overlong quoted paths on final run and undo rows", async (t) => {
  const longPath = String.raw`C:\Program Files\Some Long Folder Name\With Spaces In It\mcp server.mjs`;
  const command = `claude mcp add --scope user orchestrate -- node '${longPath}'`;
  for (const shell of ["powershell", "posix"]) {
    await t.test(`${shell} at 40 columns`, async (t) => {
      const { stdout, prompter, text } = fixture(t);
      stdout.columns = 40;
      stdout.rows = 24;
      await prompter.showResult({
        results: [],
        setup: { alpha: { external: [{
          id: "register", status: "skipped", detail: "register fixture",
          commands: [{ shell, text: command }], undo: [{ shell, text: command }], env: {},
        }] } },
        exit: 1,
      });
      const output = latestFrame(text);
      assert.equal(output.split(`'${longPath}'`).length - 1, 2, output);
    });
  }
});

test("P6 Done screen wraps Next items at 60 columns and the exit summary stays unwrapped", async (t) => {
  const { stdout, prompter, text } = fixture(t);
  stdout.columns = 60;
  stdout.rows = 24;
  prompter.setContext({ command: "install" });
  await prompter.showResult({
    results: [{ name: "council", status: "applied" }],
    notices: [
      "Restart Claude Code to load skill changes.",
      "council: copy assets/preset.example.md to presets/<name>.md",
    ],
    exit: 0,
  });
  const frame = text().split("\x1b[H\x1b[2J").at(-1);
  assert.match(frame, /Optional: council has a preset example\. Choose\n {5}Configure to copy it\./);
  assert.doesNotMatch(frame, /\.\.\./);
  for (const line of frame.split("\n")) assert.ok(line.length <= 60, line);
  assert.ok(prompter.summary().some((line) => (line.text ?? line).includes("Choose Configure to copy it.")));
});

test("P7 setup Undo block shows whole in one viewport at 60x24", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t, {
    SKILLS_SANDBOX_ROOT: "C:/tmp/skills-sandbox-deadbeef",
    CLAUDE_CONFIG_DIR: "C:/tmp/skills-sandbox-deadbeef/claude",
  });
  stdout.columns = 60;
  stdout.rows = 24;
  prompter.setContext({ command: "install" });
  const longPath = `C:/tmp/${"overflow-".repeat(26)}mcp.mjs`;
  const answer = prompter.ask({
    skill: "alpha",
    step: { id: "register" },
    setupIndex: 1,
    setupCount: 1,
    state: "absent",
    detail: "Registration is missing.",
    commands: [displayCommand(`claude mcp add orchestrate -- node '${longPath}' --harness claude-code`)],
    undo: [displayCommand("claude mcp remove orchestrate -s user ; claude mcp remove orchestrate -s project ; claude mcp remove orchestrate -s local")],
  });
  answer.catch(() => {});
  const frames = [];
  for (let index = 0; index < 6; index += 1) {
    await press(stdin, "\x1b[6~");
    frames.push(text().split("\x1b[H\x1b[2J").at(-1));
  }
  const undoFrames = frames.filter((frame) => frame.includes("  Undo:") || frame.includes("-s local"));
  assert.ok(undoFrames.length > 0);
  for (const frame of undoFrames) {
    assert.ok(frame.includes("  Undo:") && frame.includes("-s local") && frame.includes("POSIX:"), frame);
  }
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await answer, "skip");
});

const STATUS = {
  target: "C:/tmp/skills",
  source: { commit: "abc123" },
  record: { status: "ok" },
  skills: [],
  snapshotBytes: 0,
};

test("item 10 reviewStatus offers the menu, scrolls, and keeps the table for the main screen", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const back = prompter.reviewStatus(STATUS);
  await delay(SETTLE_MS);
  assert.match(text(), /up\/down scroll · enter back to menu · \? help · q quit/);
  await press(stdin, "\r");
  assert.equal(await back, "continue");
  assert.ok(prompter.summary().some((line) => line.includes("Saved copies use 0 bytes")));

  const quit = prompter.reviewStatus(STATUS);
  await press(stdin, "q");
  assert.equal(await quit, "quit");
});

test("item 10 showError names the reason and returns the choice", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "configure" });
  const back = prompter.showError("configure requires an installed skill.");
  await delay(SETTLE_MS);
  assert.match(text(), /Configure · Cannot continue/);
  assert.match(text(), /! configure requires an installed skill\./);
  assert.match(text(), /enter back to menu · \? help · q quit/);
  await press(stdin, "\r");
  assert.equal(await back, "continue");

  const quit = prompter.showError("again");
  await press(stdin, "q");
  assert.equal(await quit, "quit");
});

test("item 10 the menu quits with the given value and still interrupts without one", async (t) => {
  const { stdin, prompter } = fixture(t);
  const quit = prompter.selectCommand({ quitValue: "quit" });
  await press(stdin, "q");
  assert.equal(await quit, "quit");
  const interrupted = prompter.selectCommand();
  await press(stdin, "q");
  await assert.rejects(interrupted, TuiInterruptError);
});

test("item 10 a Check ending offers the menu only when asked", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const close = prompter.showVersions(["alpha  v1  v2"]);
  await delay(SETTLE_MS);
  assert.match(text(), /enter close · \? help · q quit/);
  await press(stdin, "\r");
  assert.equal(await close, "continue");
  const menu = prompter.showVersions(["alpha  v1  v2"], { backToMenu: true });
  await delay(SETTLE_MS);
  assert.match(text().split("\x1b[H\x1b[2J").at(-1), /enter back to menu · \? help · q quit/);
  await press(stdin, "q");
  assert.equal(await menu, "quit");
});

test("R1 showing the menu again drops the previous command's summary lines", async (t) => {
  const { stdin, prompter } = fixture(t);
  prompter.deferOutput(["Lock held by another run."]);
  assert.deepEqual(prompter.deferredSummary(), ["Lock held by another run."]);
  const menu = prompter.selectCommand({ quitValue: "quit" });
  await press(stdin, "q");
  assert.equal(await menu, "quit");
  assert.deepEqual(prompter.summary(), []);
  assert.deepEqual(prompter.deferredSummary(), []);
});

test("R8 setup paging reaches the last payload line when deferred lines sit above it", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 80;
  stdout.rows = 24;
  prompter.setContext({ command: "install" });
  prompter.deferOutput(["Notice one.", "Notice two.", "Notice three.", "Notice four."]);
  const env = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [
    `SKILL_${String(index).padStart(2, "0")}`, `value_${index}`,
  ]));
  const answer = prompter.ask({
    skill: "alpha", step: { id: "register" }, state: "absent", commands: [], undo: [], env,
  });
  const latestFrame = () => text().split("\x1b[H\x1b[2J").at(-1);
  await delay(SETTLE_MS);
  const frames = [latestFrame()];
  for (let index = 0; index < 12; index += 1) {
    await press(stdin, "\x1b[6~");
    frames.push(latestFrame());
  }
  const paged = frames.join("\n");
  for (let index = 0; index < 40; index += 1) {
    assert.match(paged, new RegExp(`SKILL_${String(index).padStart(2, "0")}=value_${index}`));
  }
  await press(stdin, "\x1b[B");
  await press(stdin, "\r");
  assert.equal(await answer, "skip");
});

const MENU_SKILLS = [
  { name: "commit", version: "v1.0.0", state: "unmanaged", action: "you decide", hints: [] },
  { name: "council", version: "v1.0.0", state: "absent", action: "install", hints: [] },
  { name: "loop", version: "v1.1.0", state: "clean", action: "update", hints: [] },
];

test("item 12 the picker names the command, uses plain state words and counts the selection", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "install" });
  const selected = prompter.selectSkills(MENU_SKILLS);
  await delay(SETTLE_MS);
  const frame = latestFrame(text);
  assert.match(frame, /Which skills do you want to install\? +0 of 3 selected/);
  assert.match(frame, /Skill +Version +On this machine +If selected/);
  assert.match(frame, /commit +v1\.0\.0 +on disk, not tracked +you decide/);
  assert.match(frame, /council +v1\.0\.0 +not installed +install/);
  assert.match(frame, /loop +v1\.1\.0 +installed +update/);
  assert.doesNotMatch(frame, /unmanaged|absent/);
  await press(stdin, "\r");
  assert.match(latestFrame(text), /! Select at least one skill\./);
  await press(stdin, " ");
  assert.match(latestFrame(text), /1 of 3 selected/);
  await press(stdin, "\r");
  assert.deepEqual(await selected, { all: false, names: ["commit"] });
});

test("item 14 the menu lists a description per command and one state line", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ counts: { available: 12, installed: 1, untracked: 2 }, hasSnapshots: true });
  const command = prompter.selectCommand();
  await delay(SETTLE_MS);
  const frame = latestFrame(text);
  assert.match(frame, /12 available · 1 installed · 2 on disk, not tracked/);
  for (const description of [
    "See what is installed \\(changes nothing\\)", "Look for newer versions", "Install newer versions of installed skills",
    "Add skills to this folder", "Remove installed skills, keep your own files", "Put back a saved copy",
    "Create a preset from a skill's example", "Try the installer in a throwaway folder",
  ]) assert.match(frame, new RegExp(description));
  assert.match(frame, /> Status {5}See what is installed/);
  await press(stdin, "\r");
  assert.equal(await command, "status");
});

test("item 14 inapplicable commands are disabled with a reason and enter explains it", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ counts: { available: 3, installed: 0, untracked: 0 }, hasSnapshots: false });
  const command = prompter.selectCommand();
  await delay(SETTLE_MS);
  const frame = latestFrame(text);
  assert.match(frame, /Check {6}Look for newer versions/);
  assert.match(frame, /Update {5}nothing installed/);
  assert.match(frame, /Restore {4}no saved copies/);
  assert.match(frame, /Install {4}Add skills to this folder/);
  await press(stdin, "\x1b[B");
  assert.match(latestFrame(text), /> Check/);
  await press(stdin, "\x1b[B");
  assert.match(latestFrame(text), /> Install/);
  await press(stdin, "\r");
  assert.equal(await command, "install");
});

test("RV6 R10 the menu state line colours installed green and untracked dim", async (t) => {
  const { stdin, prompter, text } = fixture(t, { NO_COLOR: "", FORCE_COLOR: "1" });
  prompter.setContext({ counts: { available: 12, installed: 1, untracked: 2 }, hasSnapshots: true });
  const command = prompter.selectCommand();
  await delay(SETTLE_MS);
  assert.ok(latestFrame(text).includes("12 available · \x1b[32m1 installed\x1b[39m · \x1b[2m2 on disk, not tracked\x1b[22m"));
  await press(stdin, "\r");
  await command;
});

test("item 14 a damaged install record is named instead of reading as nothing installed", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ recordProblem: "record shape is invalid", hasSnapshots: true });
  const command = prompter.selectCommand();
  await delay(SETTLE_MS);
  const frame = latestFrame(text);
  assert.match(frame, /Install record unreadable: record shape is invalid/);
  assert.match(frame, /Update {5}record unreadable/);
  assert.match(frame, /Remove {5}record unreadable/);
  assert.match(frame, /Configure {2}record unreadable/);
  assert.match(frame, /Check {6}record unreadable/);
  assert.doesNotMatch(frame, /nothing installed|0 installed/);
  await press(stdin, "\r");
  assert.equal(await command, "status");
});

test("item 14 the menu opens on Status and omits the state line before counts are known", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const command = prompter.selectCommand();
  await delay(SETTLE_MS);
  assert.match(latestFrame(text), /> Status/);
  assert.doesNotMatch(latestFrame(text), /available/);
  await press(stdin, "\r");
  assert.equal(await command, "status");
});

test("item 13 the header shows a short SHA and a star when the source is dirty", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ source: "f97179e3a1b2c3d4e5f60718293a4b5c6d7e8f90", sourceDirty: true });
  const command = prompter.selectCommand();
  await delay(SETTLE_MS);
  assert.match(latestFrame(text), /source f97179e\*\n/);
  assert.doesNotMatch(text(), /f97179e3a1b/);
  await press(stdin, "\r");
  await command;
  prompter.setContext({ sourceDirty: false });
  const clean = prompter.selectCommand();
  await delay(SETTLE_MS);
  assert.match(latestFrame(text), /source f97179e\n/);
  await press(stdin, "\r");
  await clean;
});

test("R2 the header keeps a non-SHA source label whole", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ source: "no commit id", sourceDirty: false });
  const command = prompter.selectCommand();
  await delay(SETTLE_MS);
  assert.match(latestFrame(text), /source no commit id\n/);
  await press(stdin, "\r");
  await command;
});

test("item 13 the Configure and Restore pickers carry their own step name, not Decisions", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "configure" });
  const skill = prompter.choose("Choose a skill to configure.", ["alpha"], { initial: "alpha", stepName: "Skill" });
  await delay(SETTLE_MS);
  assert.match(latestFrame(text), /Configure · step 1 of 2 · Skill\n[^\n]*\nSkill\nChoose a skill to configure\./);
  assert.doesNotMatch(latestFrame(text), /Decisions/);
  await press(stdin, "\r");
  assert.equal(await skill, "alpha");
  prompter.setContext({ command: "restore" });
  const snapshot = prompter.choose("Choose a saved copy to restore.", ["alpha/1"], { initial: "alpha/1", stepName: "Saved copy" });
  await delay(SETTLE_MS);
  assert.match(latestFrame(text), /Restore · step 2 of 4 · Saved copy\n[^\n]*\nSaved copy\n/);
  assert.doesNotMatch(latestFrame(text), /Decisions/);
  await press(stdin, "\r");
  assert.equal(await snapshot, "alpha/1");
});

test("item 16 ? opens help over the skill picker and esc returns with the selection kept", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const selected = prompter.selectSkills([
    { name: "alpha", version: "v1", state: "absent", action: "install", hints: [] },
    { name: "beta", version: "v1", state: "absent", action: "install", hints: [] },
  ]);
  await press(stdin, " ");
  await press(stdin, "?");
  await press(stdin, "\x1b");
  assert.match(text(), /Help[\s\S]*Keys[\s\S]*saved copy/);
  assert.match(lastFrame(text), /\[x\] alpha/);
  await press(stdin, "\r");
  assert.deepEqual(await selected, { all: false, names: ["alpha"] });
});

test("decision footer offers help at 60 columns without dropping esc or q", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  prompter.setContext({ command: "update" });
  const answer = prompter.choose("Choose.", ["alpha", "beta"], { initial: "alpha", title: "Decisions", repeatCount: 2 });
  assert.match(text(), /esc back · \? help · q quit/);
  await press(stdin, "\r");
  await answer;
});

test("item 17 the plan legend lists only the symbols the plan uses and explains waiting", async (t) => {
  const { stdin, stdout, prompter, text } = fixture(t);
  stdout.columns = 100;
  const reviewed = prompter.reviewPlan(plan());
  await press(stdin, "\r");
  await reviewed;
  assert.match(lastFrame(text), /Files: \+ new · ~ replaced · waiting = new version waiting\n/);
  assert.doesNotMatch(lastFrame(text), /- deleted|> renamed/);

  const quiet = { ...plan().skills[0], ops: [], snapshots: [], pending: null };
  const second = fixture(t);
  const none = second.prompter.reviewPlan({ ...plan(), skills: [quiet] });
  await press(second.stdin, "\r");
  await none;
  assert.doesNotMatch(lastFrame(second.text), /Files:|waiting =/);
});

test("item 17 plan detail headings use action labels and glossary words", async (t) => {
  const { stdin, prompter, text } = fixture(t);
  const adopting = { ...plan().skills[0], action: "adopt", state: "unmanaged", reason: "adopt existing folder", pending: { delete: true, replace: [{ path: "p.txt" }] } };
  const reviewed = prompter.reviewPlan({ ...plan(), skills: [adopting] });
  await press(stdin, "d");
  await press(stdin, "\r");
  await reviewed;
  const frame = lastFrame(text);
  assert.match(frame, /alpha: take over \(on disk, not tracked\) · take over the existing folder/);
  assert.match(frame, /clear the new version waiting/);
  assert.match(frame, /new version waiting: p\.txt/);
  assert.match(frame, /saved copy of your files: 1 file · /);
  assert.doesNotMatch(frame, /adopt|unmanaged|pending|upstream|snapshot/);
});

test("item 17 a prune review counts old saved copies and its confirm uses the warn tone", async (t) => {
  const { stdin, prompter, text } = fixture(t, { NO_COLOR: "", FORCE_COLOR: "1" });
  const prune = { command: "restore", skills: [], prune: { olderThanDays: 30, includePinned: false, candidates: [{ skill: "alpha", id: "1", created_at: "2026-01-01" }] } };
  const reviewed = prompter.reviewPlan(prune);
  await delay(SETTLE_MS);
  assert.match(lastFrame(text), /Delete 1 old saved copy\n/);
  await press(stdin, "\r");
  await reviewed;
  const confirmed = prompter.confirm("Delete 2 old saved copies?", { back: false, tone: "warn" });
  await delay(SETTLE_MS);
  assert.ok(lastFrame(text).includes("\x1b[33mDelete 2 old saved copies?\x1b[39m"), lastFrame(text));
  await press(stdin, "y");
  assert.equal(await confirmed, true);
});
