import test from "node:test";
import assert from "node:assert/strict";

import { colorEnabled, createPalette, MIN_COLUMNS, MIN_ROWS, tuiSupported } from "./color.mjs";

test("NO_COLOR wins when it is set and non-empty", () => {
  assert.equal(colorEnabled({ env: { NO_COLOR: "1", FORCE_COLOR: "1" }, stream: { isTTY: true } }), false);
  assert.equal(colorEnabled({ env: { NO_COLOR: "" }, stream: { isTTY: true } }), true);
});

test("FORCE_COLOR overrides TTY detection", () => {
  assert.equal(colorEnabled({ env: { FORCE_COLOR: "0" }, stream: { isTTY: true } }), false);
  assert.equal(colorEnabled({ env: { FORCE_COLOR: "false" }, stream: { isTTY: true } }), false);
  assert.equal(colorEnabled({ env: { FORCE_COLOR: "" }, stream: { isTTY: false } }), true);
  assert.equal(colorEnabled({ env: { FORCE_COLOR: "yes" }, stream: { isTTY: false } }), true);
});

test("TTY colour requires a usable terminal", () => {
  assert.equal(colorEnabled({ env: { TERM: "xterm" }, stream: { isTTY: true } }), true);
  assert.equal(colorEnabled({ env: { TERM: "dumb" }, stream: { isTTY: true } }), false);
  assert.equal(colorEnabled({ env: { TERM: "xterm" }, stream: { isTTY: false } }), false);
});

test("disabled palettes preserve text and enabled palettes use semantic colours", () => {
  const plain = createPalette(false);
  for (const name of ["ok", "warn", "error", "heading", "selected", "dim", "bold"]) {
    assert.equal(plain[name]("value"), "value");
  }
  const colour = createPalette(true);
  assert.equal(colour.ok("ok"), "\x1b[32mok\x1b[39m");
  assert.equal(colour.warn("warn"), "\x1b[33mwarn\x1b[39m");
  assert.equal(colour.error("error"), "\x1b[31merror\x1b[39m");
  assert.equal(colour.heading("heading"), "\x1b[36mheading\x1b[39m");
  assert.equal(colour.selected("selected"), "\x1b[36mselected\x1b[39m");
  assert.equal(colour.dim("dim"), "\x1b[2mdim\x1b[22m");
  assert.equal(colour.bold("bold"), "\x1b[1mbold\x1b[22m");
});

test("TUI support checks raw mode, TTY streams, TERM, and dimensions", () => {
  const base = {
    env: { TERM: "xterm" },
    stdin: { isTTY: true, setRawMode() {} },
    stdout: { isTTY: true, columns: MIN_COLUMNS, rows: MIN_ROWS },
  };
  assert.equal(tuiSupported(base), true);
  assert.equal(tuiSupported({ ...base, env: { TERM: "dumb" } }), false);
  assert.equal(tuiSupported({ ...base, stdin: { ...base.stdin, isTTY: false } }), false);
  assert.equal(tuiSupported({ ...base, stdin: { isTTY: true } }), false);
  assert.equal(tuiSupported({ ...base, stdout: { ...base.stdout, isTTY: false } }), false);
  assert.equal(tuiSupported({ ...base, stdout: { ...base.stdout, columns: MIN_COLUMNS - 1 } }), false);
  assert.equal(tuiSupported({ ...base, stdout: { ...base.stdout, rows: MIN_ROWS - 1 } }), false);
});

test("item 15 FORCE_COLOR never makes a terminal TUI-capable", () => {
  const base = {
    env: { FORCE_COLOR: "1" },
    stdin: { isTTY: true, setRawMode() {} },
    stdout: { isTTY: false, columns: MIN_COLUMNS, rows: MIN_ROWS },
  };
  assert.equal(tuiSupported(base), false);
  assert.equal(tuiSupported({ ...base, env: { FORCE_COLOR: "1", TERM: "dumb" }, stdout: { ...base.stdout, isTTY: true } }), false);
});
