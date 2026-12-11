const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ELLIPSIS = "...";
const COLUMN_GAP = "  ";

function characterWidth(character) {
  const point = character.codePointAt(0);
  if (point < 32 || (point >= 0x7f && point < 0xa0)) return 0;
  if (/^\p{Mark}$/u.test(character)) return 0;
  if ((point >= 0x200b && point <= 0x200f) || (point >= 0xfe00 && point <= 0xfe0f) || point === 0xfeff) return 0;
  if (point >= 0x1100 && point <= 0x115f) return 2;
  if (point >= 0x2e80 && point <= 0xa4cf) return 2;
  if (point >= 0xac00 && point <= 0xd7a3) return 2;
  if (point >= 0xf900 && point <= 0xfaff) return 2;
  if (point >= 0xfe30 && point <= 0xfe6f) return 2;
  if (point >= 0xff00 && point <= 0xff60) return 2;
  if (point >= 0xffe0 && point <= 0xffe6) return 2;
  if (point >= 0x1f300 && point <= 0x1faff) return 2;
  if (point >= 0x20000 && point <= 0x3fffd) return 2;
  return 1;
}

function fitLine(text, columns) {
  const value = String(text);
  if (columns <= 0) return "";
  if (visibleWidth(value) <= columns) return value;
  if (columns <= ELLIPSIS.length) return ELLIPSIS.slice(0, columns);
  const limit = columns - ELLIPSIS.length;
  let result = "";
  let width = 0;
  for (const character of value) {
    const nextWidth = characterWidth(character);
    if (width + nextWidth > limit) break;
    result += character;
    width += nextWidth;
  }
  return `${result}${ELLIPSIS}`;
}

function splitWideToken(token, width) {
  const pieces = [];
  let current = "";
  let currentWidth = 0;
  for (const character of token) {
    const nextWidth = characterWidth(character);
    if (current && currentWidth + nextWidth > width) {
      pieces.push(current);
      current = "";
      currentWidth = 0;
    }
    current += character;
    currentWidth += nextWidth;
  }
  if (current) pieces.push(current);
  return pieces;
}

function wrapText(text, width) {
  const normalized = String(text).trim();
  if (!normalized || width <= 0) return [];
  const words = normalized.split(/\s+/).flatMap((word) => splitWideToken(word, width));
  const lines = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (visibleWidth(candidate) <= width) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = word;
  }
  if (current) lines.push(current);
  return lines;
}

function contentLine(line) {
  if (typeof line === "string") return { text: line, tone: null };
  return { text: line.text, tone: line.tone ?? null };
}

function headerLines(header) {
  if (!header) return [];
  return [
    { text: `skills installer · step ${header.step} of ${header.steps} · ${header.stepName}`, tone: "heading" },
    { text: `target ${header.target} · source ${header.source}`, tone: "dim" },
  ];
}

function footerText(state) {
  const { screen } = state;
  if (screen.kind === "checkbox") {
    return `up/down move · space toggle · a all/none · enter continue${screen.back === false ? "" : " · esc back"} · q quit`;
  }
  if (screen.kind === "select") {
    return `up/down move · enter continue${screen.back === false ? "" : " · esc back"} · q quit`;
  }
  if (screen.kind === "review") {
    return `up/down scroll · ${state.showDetail ? "d summary" : "d detail"} · enter continue${screen.back === false ? "" : " · esc back"} · q quit`;
  }
  const scroll = screen.lines.length > 1 ? "up/down scroll · " : "";
  if (screen.kind === "confirm") return `${scroll}y yes · n no${screen.back === false ? "" : " · esc back"} · q quit`;
  return `${scroll}enter continue · q quit`;
}

function optionLine(screen, state, index) {
  const option = screen.options[index];
  const focused = index === state.cursor;
  const marker = focused ? ">" : " ";
  const checkbox = screen.kind === "checkbox" ? ` [${state.checked.includes(option.value) ? "x" : " "}]` : "";
  return {
    text: `${marker}${checkbox} ${option.label}`,
    tone: focused ? "selected" : option.tone ?? null,
  };
}

function focusedDetail(screen, state, columns) {
  const option = screen.options[state.cursor];
  if (!option?.detail) return [];
  return wrapText(option.detail, Math.max(1, columns - 4)).map((line) => ({ text: `    ${line}`, tone: "dim" }));
}

function optionLines({ screen, state, columns, available }) {
  if (screen.options.length === 0) return [];
  const detail = focusedDetail(screen, state, columns);
  const visibleDetail = detail.slice(0, Math.max(0, available - 1));
  const count = Math.max(1, available - visibleDetail.length);
  const maxStart = Math.max(0, screen.options.length - count);
  const start = Math.min(Math.max(0, state.cursor - Math.floor(count / 2)), maxStart);
  const end = Math.min(screen.options.length, start + count);
  const lines = [];
  for (let index = start; index < end; index += 1) {
    lines.push(optionLine(screen, state, index));
    if (index === state.cursor) lines.push(...visibleDetail);
  }
  return lines;
}

function staticLines(state) {
  const { screen } = state;
  if (screen.kind === "review") {
    const lines = state.showDetail ? screen.detail : screen.summary;
    return lines.map(contentLine);
  }
  if (screen.kind === "confirm" || screen.kind === "notice") return screen.lines.map(contentLine);
  return [];
}

function moreLine(count) {
  return { text: `... ${count} more`, tone: "dim" };
}

function staticBody(state, available) {
  const lines = staticLines(state);
  if (lines.length <= available) return lines;
  if (available < 3) return lines.slice(state.cursor, state.cursor + available);
  const maxStart = lines.length - available + 1;
  const start = state.cursor;
  const above = start > 0;
  const below = start < maxStart;
  const count = available - Number(above) - Number(below);
  const end = start + count;
  return [
    ...(above ? [moreLine(start)] : []),
    ...lines.slice(start, end),
    ...(below ? [moreLine(lines.length - end)] : []),
  ];
}

function styledLine(line, columns, palette) {
  const text = fitLine(line.text, columns);
  if (line.tone && typeof palette[line.tone] === "function") return palette[line.tone](text);
  return text;
}

export function stripAnsi(text) {
  return String(text).replace(ANSI_PATTERN, "");
}

export function visibleWidth(text) {
  let width = 0;
  for (const character of stripAnsi(text)) width += characterWidth(character);
  return width;
}

function hiddenLines(count) {
  return { text: `… ${count} more lines`, tone: "dim" };
}

function clipExtraLines(deferred, payload, available) {
  const total = deferred.length + payload.length;
  if (total <= available) return { deferred, payload };
  if (available <= 0) return { deferred: [], payload: [] };
  const visibleCount = available - 1;
  const payloadCount = Math.min(payload.length, visibleCount);
  const deferredCount = visibleCount - payloadCount;
  const visibleDeferred = deferred.slice(deferred.length - deferredCount);
  const visiblePayload = payload.slice(payload.length - payloadCount);
  const marker = hiddenLines(total - visibleCount);
  if (deferredCount < deferred.length) {
    return { deferred: [marker, ...visibleDeferred], payload: visiblePayload };
  }
  return { deferred: visibleDeferred, payload: [marker, ...visiblePayload] };
}

export function renderFrame({ header, state, deferredLines = [], columns, rows, palette }) {
  const heading = headerLines(header);
  const title = [{ text: state.screen.title, tone: "bold" }];
  if (state.screen.prompt !== undefined) title.push({ text: state.screen.prompt, tone: null });
  const deferred = deferredLines.map(contentLine);
  const payload = state.screen.kind === "select" ? (state.screen.lines ?? []).map(contentLine) : [];
  const after = [];
  if (state.error) after.push({ text: state.error, tone: "error" });
  after.push({ text: footerText(state), tone: "dim" });
  const hasOptions = state.screen.kind === "select" || state.screen.kind === "checkbox";
  const bodyLineCount = hasOptions ? state.screen.options.length : staticLines(state).length;
  const requiredBodyLines = Math.min(1, bodyLineCount);
  const fixedCount = heading.length + title.length + requiredBodyLines + after.length;
  const extras = clipExtraLines(deferred, payload, Math.max(0, rows - fixedCount));
  const extraCount = extras.deferred.length + extras.payload.length;
  const available = Math.max(0, rows - heading.length - title.length - extraCount - after.length);
  const body = hasOptions
    ? optionLines({ screen: state.screen, state, columns, available })
    : staticBody(state, available);
  return [
    ...heading, ...extras.deferred, ...title, ...extras.payload, ...body, ...after,
  ].slice(0, rows).map((line) => styledLine(line, columns, palette));
}

export function renderOutput({ header, lines, columns, rows, palette }) {
  const heading = headerLines(header);
  const available = Math.max(0, rows - heading.length);
  const body = lines.slice(-available).map(contentLine);
  return [...heading, ...body].slice(0, rows).map((line) => styledLine(line, columns, palette));
}

function tableWidths(columns, cells) {
  return columns.map((column, index) => Math.max(
    visibleWidth(column.label),
    ...cells.map((row) => visibleWidth(row[index])),
  ));
}

function formatTableRow({ cells, widths, palette, toneAt }) {
  return cells.map((cell, index) => {
    const tone = toneAt(index);
    const styled = tone && typeof palette[tone] === "function" ? palette[tone](cell) : cell;
    if (index === cells.length - 1) return styled;
    return `${styled}${" ".repeat(widths[index] - visibleWidth(cell))}`;
  }).join(COLUMN_GAP);
}

export function renderTable({ columns, rows, palette, toneOf = () => null }) {
  const cells = rows.map((row) => columns.map(({ key }) => String(row[key] ?? "")));
  const widths = tableWidths(columns, cells);
  const header = columns.map((column) => String(column.label));
  const lines = [formatTableRow({ cells: header, widths, palette, toneAt: () => "bold" })];
  rows.forEach((row, rowIndex) => {
    lines.push(formatTableRow({
      cells: cells[rowIndex],
      widths,
      palette,
      toneAt: (columnIndex) => toneOf(row, columns[columnIndex].key),
    }));
  });
  return lines;
}
