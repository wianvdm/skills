export const MIN_COLUMNS = 60;
export const MIN_ROWS = 12;

function identity(text) {
  return String(text);
}

function ansi(code, close) {
  return (text) => `\x1b[${code}m${text}\x1b[${close}m`;
}

export function colorEnabled({ env, stream }) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined) {
    return env.FORCE_COLOR !== "0" && env.FORCE_COLOR !== "false";
  }
  return Boolean(stream.isTTY) && env.TERM !== "dumb";
}

export function createPalette(enabled) {
  if (!enabled) {
    return {
      ok: identity,
      warn: identity,
      error: identity,
      heading: identity,
      selected: identity,
      dim: identity,
      bold: identity,
    };
  }
  const cyan = ansi(36, 39);
  const emphasis = ansi(2, 22);
  return {
    ok: ansi(32, 39),
    warn: ansi(33, 39),
    error: ansi(31, 39),
    heading: cyan,
    selected: cyan,
    dim: emphasis,
    bold: ansi(1, 22),
  };
}

export function tuiSupported({ env, stdin, stdout }) {
  return Boolean(
    stdin.isTTY
      && stdout.isTTY
      && typeof stdin.setRawMode === "function"
      && env.TERM !== "dumb"
      && stdout.columns >= MIN_COLUMNS
      && stdout.rows >= MIN_ROWS,
  );
}
