const POWERSHELL = "powershell";
const CMD = "cmd";
const POSIX = "posix";
const SINGLE_QUOTE = "'";
const DOUBLE_QUOTE = '"';
const SEMICOLON = ";";
const CONTINUATION_INDENT = "  ";
const RESERVED_WIDTH = 4;
const POSIX_DOUBLE_QUOTE_ESCAPES = new Set(["$", "`", DOUBLE_QUOTE, "\\", "\n"]);
const UNQUOTED_TOKEN = /^[A-Za-z0-9_./:=@%,+-]+$/;
const PROFILE_VARIABLE = "CLAUDE_CONFIG_DIR";
const SHELLS = new Set([POWERSHELL, CMD, POSIX]);

function requireShell(shell) {
  if (!SHELLS.has(shell)) throw new TypeError("An explicit shell is required.");
}

function quoteToken(value, shell) {
  const text = String(value);
  if (UNQUOTED_TOKEN.test(text)) return text;
  if (shell === POWERSHELL) return `'${text.replaceAll("'", "''")}'`;
  if (shell === CMD) return `"${text.replaceAll(DOUBLE_QUOTE, '\\"')}"`;
  return `'${text.replaceAll("'", `'"'"'`)}'`;
}

export function renderCommand(tokens, { shell = POSIX, configDir = null } = {}) {
  const command = tokens.map((token) => quoteToken(token, shell)).join(" ");
  if (configDir === null) return command;
  if (shell === POWERSHELL) {
    return `$env:${PROFILE_VARIABLE} = ${quoteToken(configDir, shell)}; ${command}; Remove-Item Env:${PROFILE_VARIABLE}`;
  }
  if (shell === CMD) return `set "${PROFILE_VARIABLE}=${configDir}" && ${command}`;
  return `${PROFILE_VARIABLE}=${quoteToken(configDir, shell)} ${command}`;
}

export function commandShell(command) {
  if (command.startsWith("Remove-Item ") || command.startsWith("$env:")) return POWERSHELL;
  if (command.includes("; Remove-Item Env:")) return POWERSHELL;
  if (command.startsWith("set CLAUDE_CONFIG_DIR=") || command.startsWith("set \"CLAUDE_CONFIG_DIR=")) return CMD;
  return POSIX;
}

export function currentShellCommands(commands, platform = process.platform) {
  const shell = platform === "win32" ? POWERSHELL : POSIX;
  const selected = commands.filter((command) => command.shell === shell);
  const candidates = selected.length > 0 ? selected : commands.slice(0, 1);
  return candidates.filter((command, index) => candidates.findIndex((candidate) => (
    candidate.shell === command.shell && candidate.text === command.text
  )) === index);
}

function startToken(state) {
  if (state.started) return;
  state.started = true;
  state.start = state.index;
}

function pushToken(state) {
  if (!state.started) return;
  state.tokens.push({
    value: state.value,
    raw: state.command.slice(state.start, state.index),
  });
  state.value = "";
  state.started = false;
}

function consumeWhitespace(state) {
  if (state.quote) return false;
  pushToken(state);
  state.index += 1;
  return true;
}

function consumeSemicolon(state) {
  if (state.quote || state.shell === CMD) return false;
  pushToken(state);
  state.tokens.push({ value: SEMICOLON, raw: SEMICOLON });
  state.index += 1;
  return true;
}

function consumeSingleQuote(state) {
  if (state.shell === CMD || state.quote === DOUBLE_QUOTE) return false;
  startToken(state);
  if (state.quote === SINGLE_QUOTE && state.shell === POWERSHELL && state.command[state.index + 1] === SINGLE_QUOTE) {
    state.value += SINGLE_QUOTE;
    state.index += 2;
    return true;
  }
  state.quote = state.quote === SINGLE_QUOTE ? null : SINGLE_QUOTE;
  state.index += 1;
  return true;
}

function consumeDoubleQuote(state) {
  if (state.quote === SINGLE_QUOTE) return false;
  startToken(state);
  state.quote = state.quote === DOUBLE_QUOTE ? null : DOUBLE_QUOTE;
  state.index += 1;
  return true;
}

function consumePosixBackslash(state) {
  const next = state.command[state.index + 1];
  if (next === undefined) return false;
  if (state.quote === DOUBLE_QUOTE && !POSIX_DOUBLE_QUOTE_ESCAPES.has(next)) return false;
  startToken(state);
  if (next !== "\n") state.value += next;
  state.index += 2;
  return true;
}

function consumePowerShellBacktick(state) {
  const next = state.command[state.index + 1];
  if (next === undefined) return false;
  startToken(state);
  if (next !== "\n") state.value += next;
  state.index += 2;
  return true;
}

function consumeEscape(state, character) {
  if (state.quote === SINGLE_QUOTE) return false;
  if (state.shell === POSIX && character === "\\") return consumePosixBackslash(state);
  if (state.shell === POWERSHELL && character === "`") return consumePowerShellBacktick(state);
  return false;
}

function appendCharacter(state, character) {
  startToken(state);
  state.value += character;
  state.index += 1;
}

function scanCommand(command, shell) {
  const state = { command, shell, index: 0, start: 0, started: false, quote: null, value: "", tokens: [] };
  while (state.index < command.length) {
    const character = command[state.index];
    if (!state.quote && /\s/.test(character) && consumeWhitespace(state)) continue;
    if (character === SEMICOLON && consumeSemicolon(state)) continue;
    if (character === SINGLE_QUOTE && consumeSingleQuote(state)) continue;
    if (character === DOUBLE_QUOTE && consumeDoubleQuote(state)) continue;
    if (consumeEscape(state, character)) continue;
    appendCharacter(state, character);
  }
  if (state.quote) throw new Error(`Unterminated ${state.quote} quote in ${shell} command.`);
  pushToken(state);
  return state.tokens;
}

export function tokenize(command, shell = commandShell(command)) {
  return scanCommand(command, shell).map((token) => token.value);
}

function wrappedTokenLines(command, shell, width) {
  const tokens = scanCommand(command, shell).map((token) => token.raw);
  const contentWidth = Math.max(1, width - RESERVED_WIDTH);
  const lines = [];
  let current = "";
  for (const token of tokens) {
    const candidate = current ? `${current} ${token}` : token;
    if (current && candidate.length > contentWidth) {
      lines.push(current);
      current = token;
      continue;
    }
    current = candidate;
  }
  if (current || lines.length === 0) lines.push(current);
  return lines;
}

export function wrapCommand(command, { width = Number.POSITIVE_INFINITY, shell } = {}) {
  requireShell(shell);
  if (!Number.isFinite(width) || command.length <= width) return [command];
  const tokens = wrappedTokenLines(command, shell, width);
  const continuation = shell === POWERSHELL ? " `" : shell === CMD ? " ^" : " \\";
  return tokens.map((line, index) => {
    const indent = index === 0 ? "" : CONTINUATION_INDENT;
    const suffix = index === tokens.length - 1 ? "" : continuation;
    return `${indent}${line}${suffix}`;
  });
}

export function joinContinuation(lines, shell) {
  requireShell(shell);
  const continuation = shell === POWERSHELL ? " `" : shell === CMD ? " ^" : " \\";
  return lines.map((line, index) => {
    const content = index < lines.length - 1 && line.endsWith(continuation)
      ? line.slice(0, -continuation.length)
      : line;
    return content.trim();
  }).join(" ");
}
