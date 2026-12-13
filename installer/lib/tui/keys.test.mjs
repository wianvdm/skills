import test from "node:test";
import assert from "node:assert/strict";

import { decodeChunk, KEY } from "./keys.mjs";

test("every supported key decodes from strings and buffers", () => {
  const mappings = new Map([
    ["\x1b[A", KEY.UP],
    ["\x1bOA", KEY.UP],
    ["\x1b[B", KEY.DOWN],
    ["\x1bOB", KEY.DOWN],
    ["\x1b[5~", KEY.PAGE_UP],
    ["\x1b[6~", KEY.PAGE_DOWN],
    [" ", KEY.SPACE],
    ["\r", KEY.ENTER],
    ["\n", KEY.ENTER],
    ["\r\n", KEY.ENTER],
    ["\x1b", KEY.BACK],
    ["a", KEY.ALL],
    ["A", KEY.ALL],
    ["y", KEY.YES],
    ["Y", KEY.YES],
    ["n", KEY.NO],
    ["N", KEY.NO],
    ["q", KEY.QUIT],
    ["Q", KEY.QUIT],
    ["d", KEY.DETAIL],
    ["D", KEY.DETAIL],
    ["?", KEY.HELP],
    ["\x03", KEY.INTERRUPT],
  ]);
  for (const [chunk, key] of mappings) assert.equal(decodeChunk(chunk), key);
  assert.equal(decodeChunk(Buffer.from("\x1b[A")), KEY.UP);
});

test("pasted text, bracketed paste, and coalesced keys are discarded", () => {
  assert.equal(decodeChunk("install"), null);
  assert.equal(decodeChunk("\x1b[200~install\r\x1b[201~"), null);
  assert.equal(decodeChunk("\x1b[A\x1b[B"), null);
  assert.equal(decodeChunk("q\r"), null);
  assert.equal(decodeChunk("yes"), null);
  assert.equal(decodeChunk(""), null);
});

test("Ctrl-C wins inside pasted or coalesced input", () => {
  assert.equal(decodeChunk("pasted\x03text"), KEY.INTERRUPT);
  assert.equal(decodeChunk("\x1b[200~yes\x03\x1b[201~"), KEY.INTERRUPT);
  assert.equal(decodeChunk(Buffer.from("\x1b[A\x03\x1b[B")), KEY.INTERRUPT);
});
