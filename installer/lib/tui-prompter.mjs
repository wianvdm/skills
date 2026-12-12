import {
  ACTION_LABELS, EXTRA_NOTE, NEW_VERSION_WAITING, renderResult, resultErrorText, renderStatus, resultVersion,
  resultWord, savedCopiesText, savedCopyLine, SKILL_LABEL, skillHeading, STATE_WORDS, STOPPED_MESSAGE, YOURS_NOTE,
} from "./output.mjs";
import { sandboxSetupLines } from "./sandbox.mjs";
import { currentShellCommands, wrapCommand } from "./shell-command.mjs";
import { createPalette, MIN_COLUMNS, MIN_ROWS } from "./tui/color.mjs";
import { decodeChunk, KEY } from "./tui/keys.mjs";
import { HELP_HINT, noticeLineCount, payloadScrollMetrics, renderTable } from "./tui/render.mjs";
import { createTerminal } from "./tui/terminal.mjs";

export const BACK = Symbol("back");
export const QUIT = "quit";
const PHASE_STOP_HINT = "esc stop · q quit";
const MENU_FOOTER = `enter back to menu${HELP_HINT} · q quit`;
export const COMMAND_OPTIONS = [
  { value: "status", label: "Status", description: "See what is installed (changes nothing)" },
  { value: "check", label: "Check", description: "Look for newer versions (changes nothing)" },
  { value: "update", label: "Update", description: "Install newer versions of installed skills" },
  { value: "install", label: "Install", description: "Add skills to this folder" },
  { value: "remove", label: "Remove", description: "Remove installed skills, keep your own files" },
  { value: "restore", label: "Restore", description: "Put back a saved copy" },
  { value: "configure", label: "Configure", description: "Create a preset from a skill's example" },
  { value: "sandbox", label: "Sandbox", description: "Try the installer in a throwaway folder" },
];
const SHORT_SHA_LENGTH = 7;
const FULL_SHA_PATTERN = /^[0-9a-f]{40,64}$/;
const NEEDS_INSTALLED = ["update", "remove", "configure"];
const NEEDS_RECORD = ["check", ...NEEDS_INSTALLED];
const NO_SAVED_COPIES = { short: "no saved copies", reason: "Restore needs a saved copy." };
const NOTHING_INSTALLED = { short: "nothing installed", reason: "Install a skill first." };
const STATE_SEPARATOR = " · ";
const SKILL_COLUMNS = [
  { key: "name", label: SKILL_LABEL },
  { key: "version", label: "Version", optional: true },
  { key: "state", label: "On this machine" },
  { key: "action", label: "If selected" },
];
const COMMAND_COLUMNS = [{ key: "label", label: "Command" }, { key: "description", label: "Description" }];

const FLOW_STEPS = {
  install: { Skills: 1, Decide: 2, Plan: 3, Confirm: 4, total: 4 },
  remove: { Skills: 1, Decide: 2, Plan: 3, Confirm: 4, total: 4 },
  update: { Versions: 1, Decide: null, Plan: 2, Confirm: 3, total: 3 },
  restore: { Skills: 1, "Saved copy": 2, Decide: null, Plan: 3, Confirm: 4, total: 4 },
  configure: { Skill: 1, Done: 2, total: 2 },
  check: { Versions: 1, total: 1 },
};
const INTERRUPTED_EXIT = 130;

export class TuiInterruptError extends Error {
  constructor() {
    super(STOPPED_MESSAGE);
    this.name = "TuiInterruptError";
    this.exit = INTERRUPTED_EXIT;
  }
}

function recordUnreadable(problem) {
  return { short: "record unreadable", reason: `The install record cannot be read: ${problem}.` };
}

function commandStateLine({ counts, recordProblem }) {
  if (recordProblem) return { text: `Install record unreadable: ${recordProblem}`, tone: "warn" };
  if (!counts) return null;
  const parts = [
    { text: `${counts.available} available` },
    { text: `${counts.installed} installed`, tone: "ok" },
  ];
  if (counts.untracked > 0) parts.push({ text: `${counts.untracked} on disk, not tracked`, tone: "dim" });
  let position = 0;
  const marks = [];
  for (const { text, tone } of parts) {
    if (tone) marks.push({ start: position, end: position + text.length, tone });
    position += text.length + STATE_SEPARATOR.length;
  }
  return { text: parts.map(({ text }) => text).join(STATE_SEPARATOR), marks };
}

function sourceLabel({ source, sourceDirty }) {
  const label = FULL_SHA_PATTERN.test(source) ? source.slice(0, SHORT_SHA_LENGTH) : source;
  return `${label}${sourceDirty ? "*" : ""}`;
}

function selectOption(option) {
  if (typeof option === "string") return { value: option, label: option };
  return {
    value: option.value,
    label: option.label ?? option.name,
    detail: option.consequence ?? option.detail,
    tone: option.tone,
    repeat: option.repeat,
    disabled: option.disabled,
    disabledReason: option.disabledReason,
  };
}

function commandWidth(stdout) {
  return stdout.columns === undefined ? Number.POSITIVE_INFINITY : stdout.columns - 1;
}

function commandPayloadLines(label, command, width) {
  const wrapped = wrapCommand(command.text, { width, shell: command.shell });
  return [`  ${label}:`, ...wrapped.map((text) => ({ text, command: true }))];
}

function plural(count) {
  return count === 1 ? "" : "s";
}

function payloadLines(payload, stdout, env) {
  const lines = payload.detail ? [payload.detail] : [];
  const hasCommands = Boolean(payload.commands?.length || payload.undo?.length);
  if (hasCommands) lines.push("Run this in another terminal.");
  for (const command of currentShellCommands(payload.commands ?? [])) {
    lines.push(...commandPayloadLines("Run", command, commandWidth(stdout)));
  }
  for (const command of currentShellCommands(payload.undo ?? [])) {
    lines.push(...commandPayloadLines("Undo", command, commandWidth(stdout)));
  }
  if (hasCommands) lines.push(...sandboxSetupLines(env, { width: commandWidth(stdout) }));
  for (const [name, value] of Object.entries(payload.env ?? {})) lines.push(`  env: ${name}=${value}`);
  return lines;
}

function skillCells(skill) {
  return {
    name: skill.name,
    version: skill.version ?? "none",
    state: STATE_WORDS[skill.state] ?? skill.state,
    action: skill.action,
  };
}

function disabledSkillCells(skill) {
  const cells = skillCells(skill);
  return { cells: { ...cells, state: skill.disabledReason, action: "" }, sizingCells: { ...cells, state: "", action: "" } };
}

function skillOption(skill) {
  const hints = Array.isArray(skill.hints) ? skill.hints.join(" · ") : skill.hints;
  return {
    value: skill.name,
    label: skill.name,
    ...(skill.disabled && skill.disabledReason ? disabledSkillCells(skill) : { cells: skillCells(skill) }),
    detail: hints || undefined,
    checked: Boolean(skill.checked),
    disabled: Boolean(skill.disabled),
    disabledReason: skill.disabledReason,
  };
}

const CONFIRM_NOTE = "Nothing is written until you confirm.";
const PLAIN_PALETTE = createPalette(false);
const FILE_COUNT_MEANINGS = [["create", "+ new"], ["replace", "~ replaced"], ["delete", "- deleted"], ["rename", "> renamed"]];
const FILE_COUNT_STYLE = { separator: " · ", saved: "copy saved" };
const COMPACT_FILE_COUNT_STYLE = { separator: ", ", saved: "saved" };
const WAITING_LEGEND = `waiting = ${NEW_VERSION_WAITING}`;
const SUMMARY_INDENT = 2;
const PLAN_TABLE_COLUMNS = [
  { key: "name", label: SKILL_LABEL },
  { key: "action", label: "Action" },
  { key: "version", label: "Version" },
  { key: "files", label: "Files" },
];

function actionLabel(plan, skill) {
  if (plan.command === "update" && skill.action === "install") return "update";
  return ACTION_LABELS[skill.action] ?? skill.action;
}

function operationCounts(skill) {
  const counts = { create: 0, replace: 0, delete: 0, rename: 0 };
  for (const { op } of skill.ops) counts[op] += 1;
  return counts;
}

function pendingCount(skill) {
  return Number(Boolean(skill.pending?.delete)) + (skill.pending?.replace?.length ?? 0);
}

function unchangedCount(skill) {
  const changed = new Set(skill.ops.flatMap((operation) => [operation.path, operation.to].filter(Boolean)));
  return Object.keys(skill.baseline ?? {}).filter((path) => !changed.has(path)).length;
}

function yoursPaths(skill) {
  return skill.userOwned.filter((path) => !skill.extras.includes(path));
}

function actionTotals(plan) {
  const groups = new Map();
  for (const skill of plan.skills) {
    const label = actionLabel(plan, skill);
    groups.set(label, (groups.get(label) ?? 0) + 1);
  }
  const verbs = [...groups].map(([label, count], index) => (
    index === 0 ? `${label} ${count} skill${plural(count)}` : `${label} ${count}`
  )).join(", ");
  return `${verbs.charAt(0).toUpperCase()}${verbs.slice(1)}`;
}

function fileTotals(plan) {
  const all = plan.skills.map(operationCounts);
  const total = (count) => all.reduce((sum, counts) => sum + count(counts), 0);
  const written = total((counts) => counts.create + counts.replace);
  const deleted = total((counts) => counts.delete);
  const renamed = total((counts) => counts.rename);
  const saved = plan.skills.reduce((sum, skill) => sum + skill.snapshots.length, 0);
  const parts = [
    written && `${written} file${plural(written)} written`,
    deleted && `${deleted} file${plural(deleted)} deleted`,
    renamed && `${renamed} file${plural(renamed)} renamed`,
    saved && `${saved} cop${saved === 1 ? "y" : "ies"} saved`,
  ].filter(Boolean);
  return parts.join(", ") || "no file changes";
}

function planTotals(plan) {
  if (plan.prune) return `Delete ${savedCopiesText(plan.prune.candidates.length)}`;
  if (plan.skills.length === 0) return "No skills in this plan";
  return `${actionTotals(plan)} · ${fileTotals(plan)}`;
}

function fileCountsText(skill, style) {
  const counts = operationCounts(skill);
  const pending = pendingCount(skill);
  const changes = [
    counts.create && `+${counts.create}`,
    counts.replace && `~${counts.replace}`,
    counts.delete && `-${counts.delete}`,
    counts.rename && `>${counts.rename}`,
  ].filter(Boolean).join(" ");
  const parts = [
    changes,
    skill.snapshots.length && style.saved,
    pending && `${pending} waiting`,
  ].filter(Boolean);
  return parts.join(style.separator) || "no changes";
}

function fileCountLegend(plan) {
  const counts = plan.skills.map(operationCounts);
  const meanings = FILE_COUNT_MEANINGS.filter(([operation]) => counts.some((count) => count[operation] > 0)).map(([, meaning]) => meaning);
  const files = meanings.length ? [`Files: ${meanings.join(" · ")}`] : [];
  const waiting = plan.skills.some((skill) => pendingCount(skill) > 0) ? [WAITING_LEGEND] : [];
  return [...files, ...waiting].join(" · ") || null;
}

function summaryTable(plan, style) {
  return renderTable({
    columns: PLAN_TABLE_COLUMNS,
    rows: plan.skills.map((skill) => ({
      name: skill.name,
      action: actionLabel(plan, skill),
      version: `${skill.version?.from ?? "none"} -> ${skill.version?.to ?? "none"}`,
      files: fileCountsText(skill, style),
    })),
    palette: PLAIN_PALETTE,
  });
}

function planSummary(plan, columns) {
  if (plan.prune) return [CONFIRM_NOTE];
  if (plan.skills.length === 0) return [];
  let table = summaryTable(plan, FILE_COUNT_STYLE);
  if (table.some((line) => SUMMARY_INDENT + line.length > columns)) {
    table = summaryTable(plan, COMPACT_FILE_COUNT_STYLE);
  }
  const rows = plan.skills.map((skill, index) => ({
    text: `  ${table[index + 1]}`,
    tone: ["hold", "skip"].includes(skill.action) ? "warn" : null,
  }));
  const legend = fileCountLegend(plan);
  return [{ text: `  ${table[0]}`, tone: "dim" }, ...rows, ...(legend ? [{ text: `  ${legend}`, tone: "dim" }] : []), "", CONFIRM_NOTE];
}

function planDetail(plan) {
  const lines = [];
  for (const skill of plan.skills) {
    const stateWord = STATE_WORDS[skill.state] ?? skill.state;
    lines.push({ text: skillHeading(skill.name, actionLabel(plan, skill), stateWord, skill.reason), tone: "heading" });
    lines.push(`  version: ${skill.version?.from ?? "none"} -> ${skill.version?.to ?? "none"}`);
    if (skill.conflicts?.length) lines.push(`  conflicts: ${skill.conflicts.join(", ")}`);
    for (const operation of skill.ops) lines.push(`  ${operation.op} ${operation.path}${operation.to ? ` -> ${operation.to}` : ""}`);
    for (const snapshot of skill.snapshots) lines.push(`  ${savedCopyLine(snapshot)}`);
    const unchanged = unchangedCount(skill);
    if (unchanged) lines.push({ text: `  unchanged ${unchanged} file${plural(unchanged)}`, tone: "dim" });
    for (const path of yoursPaths(skill)) lines.push({ text: `  ${YOURS_NOTE}: ${path}`, tone: "dim" });
    for (const path of skill.extras) lines.push({ text: `  ${EXTRA_NOTE}: ${path}`, tone: "dim" });
    if (skill.pending?.delete) lines.push(`  clear the ${NEW_VERSION_WAITING}`);
    for (const pending of skill.pending?.replace ?? []) lines.push(`  ${NEW_VERSION_WAITING}: ${pending.path}`);
    for (const notice of skill.notices) lines.push(`  notice ${notice}`);
  }
  for (const candidate of plan.prune?.candidates ?? []) lines.push(`${candidate.skill}/${candidate.id} · ${candidate.created_at}`);
  return lines;
}

function resultLine(item, plan) {
  const suffix = `${resultVersion(item, plan)}${item.error ? ` · ${resultErrorText(item.error)}` : ""}`;
  if (item.status === "applied" && !item.error) return { text: `ok  ${item.name}  applied${suffix}`, tone: "ok" };
  if (item.status === "skipped") return { text: `skipped  ${item.name}${suffix}`, tone: "warn" };
  return { text: `error  ${item.name}  ${resultWord(item.status)}${suffix}`, tone: "error" };
}

function resultLines(result, plan, { externalChanged, columns }) {
  if (!result) return [{ text: renderResult(null).trimEnd(), tone: null }];
  const rows = (result.results ?? []).map((item) => resultLine(item, plan));
  const remainder = renderResult(
    { ...result, results: [] },
    { includeExit: false, plan, externalChanged, columns },
  ).trimEnd();
  if (remainder === "No changes applied." && rows.length) return rows;
  return [...rows, ...remainder.split("\n")];
}

const SHELL_CONTINUATION = / (?:`|\\|\^)$/;
const COMMAND_LABEL = /^ {2}(?:run|undo):$/;

function wrappedResultLines(lines) {
  let commandBlock = false;
  return lines.map((line) => {
    const wrapped = typeof line === "string" ? { text: line, tone: null } : line;
    const label = COMMAND_LABEL.test(wrapped.text);
    const command = commandBlock && !label;
    commandBlock = label || (commandBlock && SHELL_CONTINUATION.test(wrapped.text));
    return { ...wrapped, wrap: true, command };
  });
}

function fileCounts(skill) {
  const counts = [];
  const { create: created, replace: replaced, delete: deleted, rename: renamed } = operationCounts(skill);
  if (created) counts.push(`${created} new file${plural(created)}`);
  if (replaced) counts.push(`${replaced} file${plural(replaced)} replaced`);
  if (deleted) counts.push(`${deleted} file${plural(deleted)} deleted`);
  if (renamed) counts.push(`${renamed} file${plural(renamed)} renamed`);
  if (skill.snapshots.length) counts.push("your copy saved");
  return counts.join(" · ") || "no file changes";
}

function confirmSkillLine(plan, skill) {
  const action = actionLabel(plan, skill);
  const ownFiles = plan.command === "remove" ? " · your own files stay" : "";
  return `  ${action}    ${skill.name}    ${fileCounts(skill)}${ownFiles}`;
}

export function setupQuestion(payload) {
  const label = `${payload.skill}/${payload.step.id}`;
  if (payload.kind === "undo") return `${label}: external setup still needs undo.`;
  return `${label}: external setup is ${STATE_WORDS[payload.state] ?? payload.state}.`;
}

export function setupOptions(kind) {
  if (kind === "undo") return [
    { value: "recheck", label: "I ran it, check again" },
    { value: "leave", label: "Leave it registered" },
    { value: "cancel", label: "Cancel" },
  ];
  return [
    { value: "recheck", label: "I ran it, check again" },
    { value: "skip", label: "Skip for now", consequence: "asked again next run" },
    { value: "decline", label: "Never ask again", consequence: "recorded, this step stays off" },
  ];
}

export function createSetupScreen(payload, stdout, env) {
  return {
    kind: "select",
    title: "Setup",
    prompt: setupQuestion(payload),
    lines: payloadLines(payload, stdout, env),
    options: setupOptions(payload.kind).map(selectOption),
    showAllDetails: true,
    scrollPayload: true,
    footer: `up/down move · enter choose · pgup/pgdn scroll${HELP_HINT} · q quit`,
    back: false,
  };
}

export function createTuiPrompter({ stdin, stdout, env, signal, onInterrupt }) {
  const terminal = createTerminal({ stdin, stdout, env, signal, onInterrupt });
  let context = { target: "unknown", source: "unknown", sourceDirty: false, sandboxId: null, command: null };
  let progressLines = [];
  let closed = false;

  function onIdleData(chunk) {
    const key = decodeChunk(chunk);
    if (key === KEY.QUIT || key === KEY.INTERRUPT) onInterrupt?.();
  }

  function watchIdleInput() {
    stdin.removeListener("data", onIdleData);
    stdin.on("data", onIdleData);
  }

  function commandLabel(command = context.command) {
    return command ? `${command[0].toUpperCase()}${command.slice(1)}` : null;
  }

  function activityHeader(stepName, command = context.command) {
    const sandbox = context.sandboxId ? `sandbox ${context.sandboxId} · ` : "";
    return {
      command: commandLabel(command),
      step: null,
      stepName,
      target: `${sandbox}${context.target}`,
      source: sourceLabel(context),
    };
  }

  function flowHeader(stepName) {
    const flow = FLOW_STEPS[context.command];
    if (!flow || !stepName) return activityHeader(stepName);
    return { ...activityHeader(stepName), step: flow[stepName], steps: flow.total };
  }

  async function request(screen, stepName = null, customHeader = null) {
    stdin.removeListener("data", onIdleData);
    progressLines = [];
    const outcome = await terminal.prompt(screen, customHeader ?? flowHeader(stepName));
    if (outcome.type === "quit" && screen.quitValue !== undefined) {
      watchIdleInput();
      return screen.quitValue;
    }
    if (outcome.type === "back") {
      watchIdleInput();
      return BACK;
    }
    if (outcome.type === "submit") {
      watchIdleInput();
      if (screen.repeatOffer) return { value: outcome.value, repeat: outcome.repeat };
      return outcome.value;
    }
    onInterrupt?.();
    throw new TuiInterruptError();
  }

  function setContext(next) {
    context = { ...context, ...next };
    terminal.setHeader(flowHeader(null));
  }

  async function selectCommand({ quitValue } = {}) {
    setContext({ command: null });
    summaryOnlyLines.splice(0, summaryOnlyLines.length);
    terminal.resetSummary();
    const options = COMMAND_OPTIONS
      .filter((option) => !env.SKILLS_SANDBOX_ROOT || option.value !== "sandbox")
      .map(commandOption);
    const stateLine = commandStateLine(context);
    return request({
      kind: "select",
      title: "Command",
      prompt: "Choose a command.",
      lines: stateLine ? [stateLine] : undefined,
      columns: COMMAND_COLUMNS,
      header: false,
      options,
      back: false,
      quitValue,
    });
  }

  function commandUnavailable(command) {
    if (command === "restore" && context.hasSnapshots === false) return NO_SAVED_COPIES;
    if (!NEEDS_RECORD.includes(command)) return null;
    if (context.recordProblem) return recordUnreadable(context.recordProblem);
    if (!NEEDS_INSTALLED.includes(command)) return null;
    if (context.counts?.installed === 0) return NOTHING_INSTALLED;
    return null;
  }

  function commandOption({ value, label, description }) {
    const unavailable = commandUnavailable(value);
    return {
      value,
      label,
      cells: { label, description: unavailable?.short ?? description },
      disabled: Boolean(unavailable),
      disabledReason: unavailable?.reason,
    };
  }

  function selectSkills(skills) {
    return request({
      kind: "checkbox",
      title: "Skills",
      prompt: `Which skills do you want to ${context.command ?? "choose"}?`,
      columns: SKILL_COLUMNS,
      options: skills.map(skillOption),
    }, "Skills").then((selected) => {
      if (selected === BACK) return BACK;
      if (selected.length === skills.length) return { all: true, names: [] };
      return { all: false, names: selected };
    });
  }

  function choose(question, options, settings = {}) {
    const stepName = settings.stepName ?? "Decide";
    const header = flowHeader(stepName);
    const scrollPayload = Boolean(settings.lines?.length);
    const screen = {
      kind: "select",
      title: settings.title ?? settings.stepName ?? "Decisions",
      prompt: question,
      lines: settings.lines,
      options: options.map(selectOption),
      initial: settings.initial,
      repeatOffer: Boolean(settings.repeatCount),
      initialRepeat: settings.initialRepeat,
      showAllDetails: Boolean(settings.title),
      scrollPayload,
      footer: settings.title
        ? ({ payloadOverflows }) => `up/down move · enter choose${settings.repeatCount ? " · space toggle" : ""}${payloadOverflows ? " · pgup/pgdn scroll" : ""} · esc back${HELP_HINT} · q quit`
        : undefined,
    };
    const payloadMaxStart = (deferredLines) => payloadScrollMetrics({
      screen,
      header,
      deferredLines,
      columns: stdout.columns ?? MIN_COLUMNS,
      rows: stdout.rows ?? MIN_ROWS,
    }).maxStart;
    return request({ ...screen, payloadMaxStart }, stepName, header);
  }

  function reviewPlan(plan) {
    return request({
      kind: "review",
      title: "Plan review",
      prompt: planTotals(plan),
      summary: planSummary(plan, stdout.columns ?? MIN_COLUMNS),
      detail: planDetail(plan),
    }, "Plan");
  }

  function confirmTitle(plan, target) {
    if (plan.command === "remove") return `Remove ${plan.skills.length} skill${plural(plan.skills.length)} from ${target}?`;
    return `Apply this plan to ${target}?`;
  }

  function confirm(question, { back = true, plan = null, tone = null } = {}) {
    const apply = Boolean(plan);
    const target = plan?.target ?? context.target;
    const lines = apply ? [
      ...plan.skills.map((skill) => confirmSkillLine(plan, skill)),
      "",
      "  y    Apply now",
      "  n    Cancel, change nothing",
      "  esc  Back to the plan",
    ] : [];
    return request({
      kind: "confirm",
      title: apply ? confirmTitle(plan, target) : "Confirm",
      prompt: apply ? undefined : question,
      promptTone: tone,
      lines,
      apply,
      back,
      footer: apply ? `y apply · n cancel · esc back${HELP_HINT} · q quit` : undefined,
    }, null, apply ? flowHeader("Confirm") : activityHeader("Confirm"));
  }

  async function ask(payload) {
    const stepName = `Setup · ${payload.setupIndex ?? 1} of ${payload.setupCount ?? 1} · ${payload.skill}/${payload.step.id}`;
    const header = activityHeader(stepName);
    const screen = createSetupScreen(payload, stdout, env);
    const payloadMaxStart = (deferredLines) => payloadScrollMetrics({
      screen,
      header,
      deferredLines,
      columns: stdout.columns ?? MIN_COLUMNS,
      rows: stdout.rows ?? MIN_ROWS,
    }).maxStart;
    return request({ ...screen, payloadMaxStart }, null, header);
  }

  function progress(event) {
    const destination = event.op.to ? ` -> ${event.op.to}` : "";
    progressLines.push(`${event.skill}: ${event.op.op} ${event.op.path}${destination}`);
    return terminal.print(progressLines, activityHeader("Applying"));
  }

  function showResult(result, plan = null, { externalChanged = false } = {}) {
    const lines = wrappedResultLines(resultLines(result, plan, { externalChanged, columns: stdout.columns ?? MIN_COLUMNS }));
    const hasApplyResult = result && (result.results?.length > 0 || result.removed !== undefined);
    const outputHeader = hasApplyResult ? activityHeader("Done") : flowHeader(null);
    return terminal.print(lines, outputHeader);
  }

  function versionsFooter({ review, backToMenu }) {
    if (review) return `enter review the update plan · esc back${HELP_HINT} · q quit`;
    return backToMenu ? MENU_FOOTER : `enter close${HELP_HINT} · q quit`;
  }

  function showVersions(lines, { review = false, backToMenu = false } = {}) {
    return request({
      kind: "notice",
      title: "Versions",
      lines,
      back: review,
      footer: versionsFooter({ review, backToMenu }),
      quitValue: backToMenu ? QUIT : undefined,
    }, "Versions");
  }

  const summaryOnlyLines = [];

  function cannotContinue(lines, footer) {
    const screen = { kind: "notice", title: "Cannot continue", lines, wrapLines: true };
    return request({
      ...screen,
      scrollLineCount: noticeLineCount(screen, stdout.columns ?? MIN_COLUMNS),
      back: false,
      footer,
      quitValue: QUIT,
    }, null, activityHeader("Cannot continue"));
  }

  function showBlocked(lines, { returnToPicker }) {
    const errorLines = lines.filter((line) => typeof line === "object" && line.tone === "error");
    summaryOnlyLines.splice(0, summaryOnlyLines.length, ...errorLines);
    return cannotContinue(lines, returnToPicker ? "enter back to skills · q quit" : "enter close · q quit");
  }

  function showError(message) {
    const lines = String(message).split("\n").map((text, index) => ({
      text: index === 0 ? `! ${text}` : text, tone: "error",
    }));
    return cannotContinue(lines, MENU_FOOTER);
  }

  function showPhase(text, stepName = "Versions") {
    const header = stepName === "Applying" ? activityHeader(stepName) : flowHeader(stepName);
    return terminal.print([{ text, tone: "selected" }], header);
  }

  async function runPhase(text, stepName, work) {
    const header = flowHeader(stepName);
    stdin.removeListener("data", onIdleData);
    try {
      return await terminal.activity({
        lines: [{ text, tone: "selected" }],
        hint: PHASE_STOP_HINT,
        header,
        work,
      });
    } finally {
      if (!closed && !terminal.isClosed()) watchIdleInput();
    }
  }

  function showStatus(status) {
    const lines = renderStatus(status, { env, stream: stdout }).trimEnd().split("\n");
    return terminal.print(lines, activityHeader(null, "status"));
  }

  function reviewStatus(status) {
    const lines = renderStatus(status, { env, stream: stdout }).trimEnd().split("\n");
    summaryOnlyLines.splice(0, summaryOnlyLines.length, ...lines);
    return request({
      kind: "notice",
      title: "Skills",
      lines,
      back: false,
      footer: `up/down scroll · ${MENU_FOOTER}`,
      quitValue: QUIT,
    }, null, activityHeader(null, "status"));
  }

  function showNotice(text) {
    const noticeHeader = context.command === "configure" ? flowHeader("Done") : flowHeader("Versions");
    return terminal.print(String(text).trimEnd().split("\n"), noticeHeader);
  }

  function deferOutput(lines) {
    terminal.deferOutput(lines);
  }

  function summary() {
    return [...terminal.summary(), ...summaryOnlyLines];
  }

  function deferredSummary() {
    return [...terminal.deferredSummary(), ...summaryOnlyLines];
  }

  function close() {
    if (closed) return;
    closed = true;
    stdin.removeListener("data", onIdleData);
    terminal.close();
  }

  return {
    isTui: true,
    setContext,
    selectCommand,
    selectSkills,
    choose,
    reviewPlan,
    confirm,
    ask,
    progress,
    showResult,
    showStatus,
    reviewStatus,
    showError,
    showNotice,
    showVersions,
    showBlocked,
    showPhase,
    runPhase,
    deferOutput,
    summary,
    deferredSummary,
    close,
  };
}
