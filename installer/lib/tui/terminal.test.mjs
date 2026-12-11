import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

import { createTerminal, INPUT_SETTLE_MS } from "./terminal.mjs";

const SETTLE_WAIT_MS = INPUT_SETTLE_MS + 30;
const ENTER_ALTERNATE_SCREEN = "\x1b[?1049h";
const LEAVE_ALTERNATE_SCREEN = "\x1b[?1049l";
const CLEAR_SCREEN = "\x1b[H\x1b[2J";
const RESTORE_TERMINAL = "\x1b[?1049l\x1b[?25h";
const INTERRUPT_SIGNALS = ["SIGTERM", "SIGHUP"];
const HEADER = { step: 1, steps: 2, stepName: "Command", target: "C:/tmp/skills", source: "abc123" };
const SCREEN = {
  kind: "select",
  title: "Command",
  prompt: "Choose.",
  options: [{ value: "status", label: "Status" }, { value: "install", label: "Install" }],
};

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

class FakeOutput {
  constructor() {
    this.columns = 60;
    this.rows = 12;
    this.isTTY = true;
    this.writes = [];
    this.pendingCallbacks = [];
    this.hold = false;
    this.throwNext = false;
  }

  write(chunk, callback) {
    const text = String(chunk);
    this.writes.push(text);
    if (this.throwNext) {
      this.throwNext = false;
      throw new Error("write failed");
    }
    if (this.hold) {
      if (callback) this.pendingCallbacks.push(callback);
      return true;
    }
    callback?.();
    return true;
  }

  release() {
    this.hold = false;
    const callbacks = this.pendingCallbacks.splice(0);
    for (const callback of callbacks) callback();
  }

  get text() {
    return this.writes.join("");
  }
}

function makeTerminal(t, options = {}) {
  const stdin = new FakeInput();
  const stdout = new FakeOutput();
  const controller = new AbortController();
  const exitListeners = process.listenerCount("exit");
  const signalListeners = Object.fromEntries(INTERRUPT_SIGNALS.map((name) => [name, process.listeners(name)]));
  const terminal = createTerminal({
    stdin,
    stdout,
    env: { NO_COLOR: "1", TERM: "xterm" },
    signal: controller.signal,
    ...options,
  });
  t.after(() => terminal.close());
  return { stdin, stdout, controller, terminal, exitListeners, signalListeners };
}

function emitProcessSignal(name, listeners) {
  for (const listener of listeners) process.removeListener(name, listener);
  try {
    process.emit(name);
  } finally {
    for (const listener of listeners) process.on(name, listener);
  }
}

function assertRestored({ stdin, stdout, terminal, exitListeners, signalListeners }) {
  terminal.close();
  terminal.close();
  assert.deepEqual(stdin.rawModes, [true, false]);
  assert.equal(stdout.writes.at(-1), RESTORE_TERMINAL);
  assert.equal(stdin.isPaused(), true);
  assert.equal(process.listenerCount("exit"), exitListeners);
  for (const name of INTERRUPT_SIGNALS) assert.equal(process.listenerCount(name), signalListeners[name].length);
  assert.equal(stdout.writes.filter((text) => text === RESTORE_TERMINAL).length, 1);
  assert.equal(stdout.text.split(ENTER_ALTERNATE_SCREEN).length - 1, 1);
  assert.equal(stdout.text.split(LEAVE_ALTERNATE_SCREEN).length - 1, 1);
}

test("start enters and clears the alternate screen before hiding the cursor", (t) => {
  const { stdout } = makeTerminal(t);
  assert.deepEqual(stdout.writes.slice(0, 3), [ENTER_ALTERNATE_SCREEN, CLEAR_SCREEN, "\x1b[?25l"]);
});

test("input before the write callback and settle window is discarded", async (t) => {
  const fixture = makeTerminal(t);
  const { stdin, stdout, terminal } = fixture;
  stdout.hold = true;
  let settled = false;
  const result = terminal.prompt(SCREEN, HEADER);
  result.finally(() => { settled = true; });
  stdin.write("q");
  stdout.release();
  await delay(5);
  stdin.write("\x1b[B");
  await delay(SETTLE_WAIT_MS);
  assert.equal(settled, false);
  stdin.write("\r");
  assert.deepEqual(await result, { type: "submit", value: "status" });
  assertRestored(fixture);
});

test("close restores the terminal after submit and is idempotent", async (t) => {
  const fixture = makeTerminal(t);
  const { stdin, terminal } = fixture;
  const result = terminal.prompt(SCREEN, HEADER);
  await delay(SETTLE_WAIT_MS);
  stdin.write("\r");
  assert.deepEqual(await result, { type: "submit", value: "status" });
  assertRestored(fixture);
});

test("close restores the terminal after Ctrl-C", async (t) => {
  const fixture = makeTerminal(t);
  const { stdin, terminal } = fixture;
  const result = terminal.prompt(SCREEN, HEADER);
  await delay(SETTLE_WAIT_MS);
  stdin.write("ignored\x03input");
  assert.deepEqual(await result, { type: "interrupt" });
  assertRestored(fixture);
});

test("abort resolves an interrupt and close restores the terminal", async (t) => {
  const fixture = makeTerminal(t);
  const { controller, terminal } = fixture;
  const result = terminal.prompt(SCREEN, HEADER);
  controller.abort();
  assert.deepEqual(await result, { type: "interrupt" });
  assertRestored(fixture);
});

for (const name of INTERRUPT_SIGNALS) {
  test(`${name} resolves an interrupt and restores the terminal and listeners`, async (t) => {
    const fixture = makeTerminal(t);
    const { terminal } = fixture;
    const result = terminal.prompt(SCREEN, HEADER);
    await delay(SETTLE_WAIT_MS);
    emitProcessSignal(name, fixture.signalListeners[name]);
    assert.deepEqual(await result, { type: "interrupt" });
    assertRestored(fixture);
  });
}

test("a thrown frame write rejects and close still restores the terminal", async (t) => {
  const fixture = makeTerminal(t);
  const { stdout, terminal } = fixture;
  stdout.throwNext = true;
  await assert.rejects(terminal.prompt(SCREEN, HEADER), /write failed/);
  assertRestored(fixture);
});

test("an already-aborted signal resolves without rendering a frame", async (t) => {
  const stdin = new FakeInput();
  const stdout = new FakeOutput();
  const controller = new AbortController();
  controller.abort();
  const terminal = createTerminal({ stdin, stdout, env: { NO_COLOR: "1" }, signal: controller.signal });
  t.after(() => terminal.close());
  assert.deepEqual(await terminal.prompt(SCREEN, HEADER), { type: "interrupt" });
  assert.equal(stdout.text, `${ENTER_ALTERNATE_SCREEN}${CLEAR_SCREEN}\x1b[?25l`);
  terminal.close();
  assert.equal(stdout.text, `${ENTER_ALTERNATE_SCREEN}${CLEAR_SCREEN}\x1b[?25l${RESTORE_TERMINAL}`);
});

test("accepted keys repaint a clean screen and print replaces the frame", async (t) => {
  const fixture = makeTerminal(t);
  const { stdin, stdout, terminal } = fixture;
  const result = terminal.prompt(SCREEN, HEADER);
  await delay(SETTLE_WAIT_MS);
  stdin.write("\x1b[B");
  await delay(SETTLE_WAIT_MS);
  assert.match(stdout.writes.at(-1), /^\x1b\[H\x1b\[2J/);
  assert.match(stdout.writes.at(-1), /> Install/);
  stdin.write("\r");
  assert.deepEqual(await result, { type: "submit", value: "install" });
  await terminal.print(["Applied."]);
  assert.match(stdout.writes.at(-1), /^\x1b\[H\x1b\[2J/);
  assert.match(stdout.writes.at(-1), /step 1 of 2 · Command/);
  assert.ok(stdout.text.endsWith("Applied."));
  assert.doesNotMatch(stdout.writes.at(-1), /Choose\./);
  assert.deepEqual(terminal.summary(), ["Applied."]);
  assertRestored(fixture);
});

test("a second step paints no content from the first step and clears the summary", async (t) => {
  const fixture = makeTerminal(t);
  const { stdin, stdout, terminal } = fixture;
  const first = terminal.prompt(SCREEN, HEADER);
  await delay(SETTLE_WAIT_MS);
  stdin.write("\r");
  await first;
  await terminal.print(["First result."]);
  const secondScreen = {
    kind: "select", title: "Skills", prompt: "Select.",
    options: [{ value: "alpha", label: "Alpha" }],
  };
  const second = terminal.prompt(secondScreen, { ...HEADER, step: 2, stepName: "Skills" });
  await delay(SETTLE_WAIT_MS);
  const frame = stdout.writes.at(-1);
  assert.match(frame, /^\x1b\[H\x1b\[2J/);
  assert.match(frame, /Skills/);
  assert.doesNotMatch(frame, /Choose\.|Status|Install|First result\./);
  assert.deepEqual(terminal.summary(), []);
  stdin.write("\r");
  assert.deepEqual(await second, { type: "submit", value: "alpha" });
  assertRestored(fixture);
});

test("deferred diagnostics survive redraws but not the next prompt", async (t) => {
  const fixture = makeTerminal(t);
  const { stdin, stdout, terminal } = fixture;
  const diagnostic = "Lock held by process 42.";
  terminal.deferOutput([diagnostic]);
  const first = terminal.prompt(SCREEN, HEADER);
  await delay(SETTLE_WAIT_MS);
  assert.match(stdout.writes.at(-1), /Lock held by process 42\./);
  stdin.write("\x1b[B");
  await delay(SETTLE_WAIT_MS);
  assert.match(stdout.writes.at(-1), /Lock held by process 42\./);
  stdin.write("\r");
  assert.deepEqual(await first, { type: "submit", value: "install" });
  assert.deepEqual(terminal.summary(), [diagnostic]);
  const second = terminal.prompt(SCREEN, HEADER);
  await delay(SETTLE_WAIT_MS);
  assert.doesNotMatch(stdout.writes.at(-1), /Lock held by process 42\./);
  stdin.write("\r");
  assert.deepEqual(await second, { type: "submit", value: "status" });
  assert.deepEqual(terminal.summary(), [diagnostic]);
  assertRestored(fixture);
});

test("closing an active prompt resolves an interrupt", async (t) => {
  const fixture = makeTerminal(t);
  const { terminal } = fixture;
  const result = terminal.prompt(SCREEN, HEADER);
  terminal.close();
  assert.deepEqual(await result, { type: "interrupt" });
  assertRestored(fixture);
});

test("item 16 ? shows the help frame and any key, even an unmapped one, redraws the screen", async (t) => {
  const fixture = makeTerminal(t);
  const { stdin, stdout, terminal } = fixture;
  const result = terminal.prompt(SCREEN, HEADER);
  await delay(SETTLE_WAIT_MS);
  stdin.write("?");
  await delay(SETTLE_WAIT_MS);
  assert.match(stdout.text.split(CLEAR_SCREEN).at(-1), /Help[\s\S]*Keys[\s\S]*up\/down/);
  stdin.write("x");
  await delay(SETTLE_WAIT_MS);
  assert.doesNotMatch(stdout.text.split(CLEAR_SCREEN).at(-1), /Help/);
  stdin.write("\r");
  assert.deepEqual(await result, { type: "submit", value: "status" });
  assertRestored(fixture);
});
