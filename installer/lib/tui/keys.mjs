export const KEY = Object.freeze({
  UP: "up",
  DOWN: "down",
  PAGE_UP: "page-up",
  PAGE_DOWN: "page-down",
  SPACE: "space",
  ENTER: "enter",
  BACK: "back",
  ALL: "all",
  YES: "yes",
  NO: "no",
  QUIT: "quit",
  INTERRUPT: "interrupt",
  DETAIL: "detail",
  HELP: "help",
});

const KEY_BY_CHUNK = new Map([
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

export function decodeChunk(chunk) {
  const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
  if (text.includes("\x03")) return KEY.INTERRUPT;
  return KEY_BY_CHUNK.get(text) ?? null;
}
