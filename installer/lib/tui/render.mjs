import { createPalette } from "./color.mjs";

const ANSI_PATTERN = /\x1b\[[0-?]*[ -/]*[@-~]/g;
const ANSI_SPLIT = /(\x1b\[[0-?]*[ -/]*[@-~])/;
const ANSI_RESET = "\x1b[0m";
const ELLIPSIS = "...";
const COLUMN_GAP = "  ";
const SCROLL_HINT = "up/down scroll · ";
const LINE_MARKER = /^\s*(?:\d+\.\s+)?/;
const PLAIN_PALETTE = createPalette(false);
const CHECKBOX_PREFIX_WIDTH = 6;
const SELECT_PREFIX_WIDTH = 2;
const FOOTER_SEPARATOR = " · ";
const FOOTER_KEEP_VERBS = new Set(["esc", "?", "q"]);
const MAX_NON_LAST_PAGE_BLANK_ROWS = 2;
export const HELP_HINT = " · ? help";
const CHECKBOX_MARKS = [{ start: 2, end: 5, tone: "ok" }];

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
  return `${clipVisible(value, columns - ELLIPSIS.length)}${ELLIPSIS}`;
}

function clipVisible(value, limit) {
  let result = "";
  let width = 0;
  let styled = false;
  for (const [index, part] of value.split(ANSI_SPLIT).entries()) {
    if (index % 2 === 1) {
      result += part;
      styled = true;
      continue;
    }
    for (const character of part) {
      const nextWidth = characterWidth(character);
      if (width + nextWidth > limit) return styled ? `${result}${ANSI_RESET}` : result;
      result += character;
      width += nextWidth;
    }
  }
  return result;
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

function spacedWords(text, width, splitToken) {
  const parts = text.split(/( +)/);
  const words = [];
  for (let index = 0; index < parts.length; index += 2) {
    const gap = index === 0 ? "" : parts[index - 1];
    splitToken(parts[index], width).forEach((piece, pieceIndex) => {
      words.push({ gap: pieceIndex === 0 ? gap : " ", piece });
    });
  }
  return words;
}

function wholeToken(token) {
  return [token];
}

function wrapText(text, width, splitToken = splitWideToken) {
  const normalized = String(text).replace(/[^\S ]+/g, " ").trim();
  if (!normalized || width <= 0) return [];
  const lines = [];
  let current = "";
  for (const { gap, piece } of spacedWords(normalized, width, splitToken)) {
    const candidate = current ? `${current}${gap}${piece}` : piece;
    if (visibleWidth(candidate) <= width) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    current = piece;
  }
  if (current) lines.push(current);
  return lines;
}

function contentLine(line) {
  if (typeof line === "string") return { text: line, tone: null };
  return { text: line.text, tone: line.tone ?? null, marks: line.marks, command: line.command === true, wrap: line.wrap === true };
}

function elideMiddle(text, width) {
  if (visibleWidth(text) <= width) return text;
  if (width <= ELLIPSIS.length) return ELLIPSIS.slice(0, Math.max(0, width));
  const kept = width - ELLIPSIS.length;
  const tailLength = Math.ceil((kept * 2) / 3);
  const characters = [...text];
  return `${characters.slice(0, kept - tailLength).join("")}${ELLIPSIS}${characters.slice(characters.length - tailLength).join("")}`;
}

function targetLine(header, columns) {
  const source = ` · source ${header.source}`;
  const room = columns - "target ".length - visibleWidth(source);
  return `target ${elideMiddle(header.target, Math.max(ELLIPSIS.length + 1, room))}${source}`;
}

function headerLines(header, columns) {
  if (!header) return [];
  const command = header.command ?? "skills installer";
  const activity = [command, header.stepName].filter(Boolean).join(" · ");
  const first = header.step === null || header.step === undefined
    ? activity
    : `${command} · step ${header.step} of ${header.steps} · ${header.stepName}`;
  return [
    { text: first, tone: "heading" },
    { text: targetLine(header, columns), tone: "dim" },
  ];
}

function footerKey(item) {
  return item.split(" ")[0];
}

function fitFooter(text, columns) {
  if (visibleWidth(text) <= columns) return text;
  const items = text.split(FOOTER_SEPARATOR);
  for (let index = 0; index < items.length && visibleWidth(items.join(FOOTER_SEPARATOR)) > columns; index += 1) {
    if (!FOOTER_KEEP_VERBS.has(footerKey(items[index]))) items[index] = footerKey(items[index]);
  }
  while (visibleWidth(items.join(FOOTER_SEPARATOR)) > columns && items.length > 2) items.shift();
  return items.join(FOOTER_SEPARATOR);
}

function footerLine(state, scrollHint, columns) {
  return { text: fitFooter(footerText(state, scrollHint), columns), tone: "dim" };
}

function terminalLineRows(line, columns) {
  if (!line.noTruncate) return 1;
  return Math.max(1, Math.ceil(visibleWidth(line.text) / Math.max(1, columns)));
}

function terminalRows(lines, columns, start = 0, end = lines.length) {
  let count = 0;
  for (let index = start; index < end; index += 1) count += terminalLineRows(lines[index], columns);
  return count;
}

function firstLinesWithinRows(lines, available, columns) {
  const visible = [];
  let used = 0;
  for (const line of lines) {
    const height = terminalLineRows(line, columns);
    if (used + height > available) break;
    visible.push(line);
    used += height;
  }
  return visible;
}

function lastLinesWithinRows(lines, available, columns) {
  const visible = [];
  let used = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const height = terminalLineRows(lines[index], columns);
    if (used + height > available) break;
    visible.unshift(lines[index]);
    used += height;
  }
  return visible;
}

function pinFooter(upper, after, rows, columns) {
  const room = Math.max(0, rows - after.length);
  const visible = firstLinesWithinRows(upper, room, columns);
  const used = terminalRows(visible, columns);
  const padding = Array.from({ length: Math.max(0, room - used) }, () => ({ text: "", tone: null }));
  return [...visible, ...padding, ...after].slice(0, rows);
}

function footerText(state, scrollHint) {
  const { screen } = state;
  if (typeof screen.footer === "function") return screen.footer({ payloadOverflows: Boolean(state.payloadOverflows) });
  if (screen.footer) return screen.footer;
  if (screen.kind === "checkbox") {
    return `up/down move · space toggle · a all/none · enter continue${screen.back === false ? "" : " · esc back"}${HELP_HINT} · q quit`;
  }
  if (screen.kind === "select") {
    return `up/down move · enter continue${screen.back === false ? "" : " · esc back"}${HELP_HINT} · q quit`;
  }
  if (screen.kind === "review") {
    return `${scrollHint}${state.showDetail ? "d summary" : "d detail"} · enter continue${screen.back === false ? "" : " · esc back"}${HELP_HINT} · q quit`;
  }
  const scroll = (screen.scrollLineCount ?? screen.lines.length) > 1 ? SCROLL_HINT : "";
  if (screen.kind === "confirm") return `${scroll}y yes · n no${screen.back === false ? "" : " · esc back"}${HELP_HINT} · q quit`;
  return `${scroll}enter continue${HELP_HINT} · q quit`;
}

function optionTone(option, focused) {
  if (option.disabled) return "dim";
  return focused ? "selected" : option.tone ?? null;
}

function tableOptionLine({ screen, state, index, row }) {
  const option = screen.options[index];
  const focused = index === state.cursor;
  const marker = focused ? ">" : " ";
  const checkbox = screen.kind === "checkbox";
  const checked = checkbox && state.checked.includes(option.value);
  const box = checkbox ? ` [${checked ? "x" : " "}]` : "";
  const marks = checked && !focused && !option.disabled ? CHECKBOX_MARKS : undefined;
  return { text: `${marker}${box} ${row}`.trimEnd(), tone: optionTone(option, focused), marks };
}

function optionLine({ screen, state, index, table }) {
  if (table) return tableOptionLine({ screen, state, index, row: table.rows[index] });
  const option = screen.options[index];
  const focused = index === state.cursor;
  const marker = focused ? ">" : " ";
  const checked = screen.kind === "checkbox" ? state.checked.includes(option.value) : state.applyToRemaining;
  const checkbox = screen.kind === "checkbox" || option.repeat ? ` [${checked ? "x" : " "}]` : "";
  return { text: `${marker}${checkbox} ${option.label}`, tone: optionTone(option, focused) };
}

function buildTable(screen, columns) {
  const lines = renderTable({
    columns,
    rows: screen.options.map((option) => option.cells),
    sizingRows: screen.options.map((option) => option.sizingCells ?? option.cells),
    palette: PLAIN_PALETTE,
  }).map((line) => line.trimEnd());
  return { header: lines[0], rows: lines.slice(1) };
}

function optionTable(screen, availableColumns) {
  if (!screen.columns) return null;
  const prefix = screen.kind === "checkbox" ? CHECKBOX_PREFIX_WIDTH : SELECT_PREFIX_WIDTH;
  const full = buildTable(screen, screen.columns);
  if (full.rows.every((row) => prefix + visibleWidth(row) <= availableColumns)) return full;
  return buildTable(screen, screen.columns.filter((column) => !column.optional));
}

function tableHeaderLines(screen, table) {
  if (!table || screen.header === false) return [];
  const indent = " ".repeat(screen.kind === "checkbox" ? CHECKBOX_PREFIX_WIDTH : SELECT_PREFIX_WIDTH);
  return [{ text: `${indent}${table.header}`.trimEnd(), tone: "bold" }];
}

function selectedCountLine(state, width) {
  const { screen } = state;
  const total = screen.options.filter((option) => !option.disabled).length;
  const count = `${state.checked.length} of ${total} selected`;
  const gap = Math.max(2, width - visibleWidth(screen.prompt) - visibleWidth(count));
  const start = screen.prompt.length + gap;
  return { text: `${screen.prompt}${" ".repeat(gap)}${count}`, tone: null, marks: [{ start, end: start + count.length, tone: "bold" }] };
}

function promptLine(state, columns) {
  if (state.screen.kind !== "checkbox") return { text: state.screen.prompt, tone: state.screen.promptTone ?? null };
  return selectedCountLine(state, columns - 1);
}

function titleLines(state, columns) {
  const title = [{ text: state.screen.title, tone: "bold" }];
  if (state.screen.prompt !== undefined) title.push(promptLine(state, columns));
  return title;
}

function optionDetail(option, columns) {
  if (!option?.detail) return [];
  return [option.detail].flat()
    .flatMap((detail) => wrapText(detail, Math.max(1, columns - 4)))
    .map((line) => ({ text: `    ${line}`, tone: "dim" }));
}

function allOptionLines({ screen, state, columns, table }) {
  return screen.options.flatMap((option, index) => [
    optionLine({ screen, state, index, table }),
    ...optionDetail(option, columns),
  ]);
}

function optionLines({ screen, state, columns, available }) {
  if (screen.options.length === 0) return [];
  const table = optionTable(screen, columns);
  const header = tableHeaderLines(screen, table);
  return [...header, ...windowedOptionLines({ screen, state, columns, available: available - header.length, table })];
}

function windowedOptionLines({ screen, state, columns, available, table }) {
  if (screen.showAllDetails) {
    const all = allOptionLines({ screen, state, columns, table });
    if (all.length <= available) return all;
  }
  const detail = optionDetail(screen.options[state.cursor], columns);
  const visibleDetail = detail.slice(0, Math.max(0, available - 1));
  const count = Math.max(1, available - visibleDetail.length);
  const maxStart = Math.max(0, screen.options.length - count);
  const start = Math.min(Math.max(0, state.cursor - Math.floor(count / 2)), maxStart);
  const end = Math.min(screen.options.length, start + count);
  const lines = [];
  for (let index = start; index < end; index += 1) {
    lines.push(optionLine({ screen, state, index, table }));
    if (index === state.cursor) lines.push(...visibleDetail);
  }
  return lines;
}

function wrappedNoticeLine(line, columns, splitToken = wholeToken) {
  if (line.command) return [{ ...line, noTruncate: true }];
  if (!line.text || visibleWidth(line.text) <= columns) return [line];
  return wrapPayloadLine(line, columns, splitToken).map((text) => ({ ...line, text, noTruncate: true }));
}

function noticeLines(screen, columns) {
  const lines = screen.lines.map(contentLine);
  if (!screen.wrapLines) return lines;
  return lines.flatMap((line) => wrappedNoticeLine(line, columns, splitWideToken));
}

export function noticeLineCount(screen, columns) {
  return noticeLines(screen, columns).length;
}

function staticLines(state, columns) {
  const { screen } = state;
  if (screen.kind === "review") {
    const lines = state.showDetail ? screen.detail : screen.summary;
    return lines.map(contentLine);
  }
  if (screen.kind === "notice") return noticeLines(screen, columns);
  if (screen.kind === "confirm") return screen.lines.map(contentLine);
  return [];
}

function moreLine(count) {
  return { text: `... ${count} more`, tone: "dim" };
}

function staticBody(state, available, columns) {
  const lines = staticLines(state, columns);
  if (lines.length <= available) return lines;
  if (available < 3) return lines.slice(state.cursor, state.cursor + available);
  const maxStart = lines.length - available + 1;
  const start = Math.min(state.cursor, lines.length - 1);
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

function tonedText(text, tone, palette) {
  if (!text || !tone || typeof palette[tone] !== "function") return text;
  return palette[tone](text);
}

function styledLine(line, columns, palette) {
  const text = line.noTruncate ? line.text : fitLine(line.text, columns);
  if (!line.marks) return tonedText(text, line.tone, palette);
  const parts = [];
  let position = 0;
  for (const { start, end, tone } of line.marks) {
    parts.push(tonedText(text.slice(position, start), line.tone, palette), tonedText(text.slice(start, end), tone, palette));
    position = end;
  }
  parts.push(tonedText(text.slice(position), line.tone, palette));
  return parts.join("");
}

export function stripAnsi(text) {
  return String(text).replace(ANSI_PATTERN, "");
}

export function visibleWidth(text) {
  let width = 0;
  for (const character of stripAnsi(text)) width += characterWidth(character);
  return width;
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
  const marker = moreLine(total - visibleCount);
  if (deferredCount < deferred.length) {
    return { deferred: [marker, ...visibleDeferred], payload: visiblePayload };
  }
  return { deferred: visibleDeferred, payload: [marker, ...visiblePayload] };
}

function commandBlocks(lines) {
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    if (lines[index].command || !lines[index + 1]?.command) {
      index += 1;
      continue;
    }
    let end = index + 1;
    while (lines[end]?.command) end += 1;
    blocks.push({ start: index, end });
    index = end;
  }
  return blocks;
}

function endWithinRows(lines, start, room, columns) {
  let end = start;
  let used = 0;
  while (end < lines.length && used + terminalLineRows(lines[end], columns) <= room) {
    used += terminalLineRows(lines[end], columns);
    end += 1;
  }
  return end;
}

function pageBreak(blocks, start, roomAt, lines, columns) {
  const limit = endWithinRows(lines, start, roomAt(start) - 1, columns);
  if (limit === start) return { end: start + 1, nextStart: start + 1 };
  const split = blocks.find((block) => block.start > start && block.start < limit && block.end > limit);
  if (!split) return { end: limit, nextStart: limit };
  const bottomMarkerRows = split.end === lines.length ? 0 : 1;
  const blockRows = terminalRows(lines, columns, split.start, split.end);
  const fits = blockRows <= roomAt(split.start) - bottomMarkerRows;
  const blankRows = roomAt(start) - 1 - terminalRows(lines, columns, start, split.start);
  return {
    end: fits && blankRows <= MAX_NON_LAST_PAGE_BLANK_ROWS ? split.start : limit,
    nextStart: fits ? split.start : limit,
  };
}

function payloadPages(lines, available, columns) {
  if (terminalRows(lines, columns) <= available || available <= 0) return [{ start: 0, end: lines.length }];
  if (available < 3) return Array.from({ length: lines.length - available + 1 }, (_, start) => ({ start, end: start + available }));
  const blocks = commandBlocks(lines);
  const roomAt = (start) => available - (start > 0 ? 1 : 0);
  const pages = [];
  let start = 0;
  while (terminalRows(lines, columns, start) > roomAt(start)) {
    const { end, nextStart } = pageBreak(blocks, start, roomAt, lines, columns);
    pages.push({ start, end });
    start = nextStart;
  }
  pages.push({ start, end: lines.length });
  return pages;
}

function payloadWindow(lines, available, pageIndex, columns) {
  if (terminalRows(lines, columns) <= available) return lines;
  if (available <= 0) return [];
  const pages = payloadPages(lines, available, columns);
  const { start, end } = pages[Math.min(Math.max(0, pageIndex), pages.length - 1)];
  if (available < 3) return lines.slice(start, end);
  return [
    ...(start > 0 ? [moreLine(start)] : []),
    ...lines.slice(start, end),
    ...(end < lines.length ? [moreLine(lines.length - end)] : []),
  ];
}

function wrapPayloadLine(line, columns, splitToken = wholeToken) {
  if (line.command) return [line.text];
  const marker = line.text.match(LINE_MARKER)[0];
  const hanging = " ".repeat(visibleWidth(marker));
  const width = Math.max(1, columns - visibleWidth(marker));
  return wrapText(line.text.slice(marker.length), width, splitToken)
    .map((text, index) => `${index === 0 ? marker : hanging}${text}`);
}

function wrappedPayload(screen, columns) {
  return (screen.lines ?? []).map(contentLine).flatMap((line) => {
    if (!screen.scrollPayload) return [line];
    if (!line.text) return [{ ...line, noTruncate: true }];
    return wrapPayloadLine(line, columns).map((text) => ({ ...line, text, noTruncate: true }));
  });
}

function scrollPayloadLayout({ header, state, deferredLines, columns, rows }) {
  const heading = headerLines(header, columns);
  const title = titleLines(state, columns);
  const deferred = deferredLines.map(contentLine);
  const after = [];
  if (state.error) after.push({ text: state.error, tone: "error" });
  const fullBody = optionLines({ screen: state.screen, state, columns, available: rows });
  const availablePayload = Math.max(0, rows - heading.length - title.length - deferred.length - fullBody.length - after.length - 1);
  const payload = wrappedPayload(state.screen, columns);
  const maxStart = payloadPages(payload, availablePayload, columns).length - 1;
  after.push(footerLine({ ...state, payloadOverflows: maxStart > 0 }, "", columns));
  return { heading, title, deferred, after, fullBody, availablePayload, payload, maxStart };
}

export function payloadScrollMetrics({ screen, header, deferredLines = [], columns, rows }) {
  const state = { screen, cursor: 0, checked: [], applyToRemaining: false, error: null };
  const { maxStart } = scrollPayloadLayout({ header, state, deferredLines, columns, rows });
  return { maxStart };
}

export function renderFrame({ header, state, deferredLines = [], columns, rows, palette }) {
  if (state.screen.scrollPayload) {
    const layout = scrollPayloadLayout({ header, state, deferredLines, columns, rows });
    if (layout.availablePayload > 0) {
      const visiblePayload = payloadWindow(layout.payload, layout.availablePayload, state.payloadCursor, columns);
      const upper = [...layout.heading, ...layout.deferred, ...layout.title, ...visiblePayload, ...layout.fullBody];
      return pinFooter(upper, layout.after, rows, columns).map((line) => styledLine(line, columns, palette));
    }
  }
  const heading = headerLines(header, columns);
  const title = titleLines(state, columns);
  const deferred = deferredLines.map(contentLine);
  const payload = state.screen.kind === "select" ? wrappedPayload(state.screen, columns) : [];
  const errorLines = state.error ? [{ text: state.error, tone: "error" }] : [];
  const afterCount = errorLines.length + 1;
  const hasOptions = state.screen.kind === "select" || state.screen.kind === "checkbox";
  const bodyLineCount = hasOptions ? state.screen.options.length + (state.screen.columns && state.screen.header !== false ? 1 : 0) : staticLines(state, columns).length;
  const requiredBodyLines = Math.min(1, bodyLineCount);
  const fixedCount = heading.length + title.length + requiredBodyLines + afterCount;
  const extras = clipExtraLines(deferred, payload, Math.max(0, rows - fixedCount));
  const extraCount = extras.deferred.length + extras.payload.length;
  const available = Math.max(0, rows - heading.length - title.length - extraCount - afterCount);
  const after = [...errorLines, footerLine(state, bodyLineCount > available ? SCROLL_HINT : "", columns)];
  const body = hasOptions
    ? optionLines({ screen: state.screen, state, columns, available })
    : staticBody(state, available, columns);
  const upper = [...heading, ...extras.deferred, ...title, ...extras.payload, ...body];
  return pinFooter(upper, after, rows, columns).map((line) => styledLine(line, columns, palette));
}

export function renderOutput({ header, lines, columns, rows, palette }) {
  const heading = headerLines(header, columns);
  const available = Math.max(0, rows - heading.length);
  const body = lines.map(contentLine)
    .flatMap((line) => line.wrap ? wrappedNoticeLine(line, columns) : [line]);
  const visible = lastLinesWithinRows(body, available, columns);
  return [...heading, ...visible].slice(0, rows).map((line) => styledLine(line, columns, palette));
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
    return `${styled}${" ".repeat(Math.max(0, widths[index] - visibleWidth(cell)))}`;
  }).join(COLUMN_GAP);
}

export function renderTable({ columns, rows, palette, toneOf = () => null, sizingRows = rows }) {
  const toCells = (list) => list.map((row) => columns.map(({ key }) => String(row[key] ?? "")));
  const cells = toCells(rows);
  const widths = tableWidths(columns, toCells(sizingRows));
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
