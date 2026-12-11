import { renderResult, renderStatus } from "./output.mjs";
import { sandboxSetupLines } from "./sandbox.mjs";
import { currentShellCommands, wrapCommand } from "./shell-command.mjs";
import { decodeChunk, KEY } from "./tui/keys.mjs";
import { createTerminal } from "./tui/terminal.mjs";

export const BACK = Symbol("back");
export const COMMAND_OPTIONS = [
  { value: "status", label: "Status", detail: "Show managed state and snapshots without writing." },
  { value: "check", label: "Check", detail: "Check managed skill and installer versions without planning changes." },
  { value: "update", label: "Update", detail: "Plan managed skills whose source version changed." },
  { value: "install", label: "Install", detail: "Add skills from the installer or a local source." },
  { value: "remove", label: "Remove", detail: "Remove managed files while preserving user-owned files." },
  { value: "restore", label: "Restore", detail: "Restore or prune snapshots." },
  { value: "configure", label: "Configure", detail: "Copy a preset example without overwriting existing presets." },
  { value: "sandbox", label: "Sandbox", detail: "Create an isolated skills and state environment." },
];

const COMMAND_STEP = 1;
const SKILLS_STEP = 2;
const DECISIONS_STEP = 3;
const PLAN_STEP = 4;
const CONFIRM_STEP = 5;
const APPLY_STEP = 6;
const SETUP_STEP = 7;
const WIZARD_STEPS = 7;
const INTERRUPTED_EXIT = 130;

export class TuiInterruptError extends Error {
  constructor() {
    super("Interrupted.");
    this.name = "TuiInterruptError";
    this.exit = INTERRUPTED_EXIT;
  }
}

function selectOption(option) {
  if (typeof option === "string") return { value: option, label: option };
  return {
    value: option.value,
    label: option.label ?? option.name,
    detail: option.consequence ?? option.detail,
    tone: option.tone,
  };
}

function commandWidth(stdout) {
  return stdout.columns === undefined ? Number.POSITIVE_INFINITY : stdout.columns - 1;
}

function payloadLines(payload, stdout, env) {
  const lines = payload.detail ? [payload.detail] : [];
  if (payload.commands?.length || payload.undo?.length) {
    lines.push(...sandboxSetupLines(env, { width: commandWidth(stdout) }));
  }
  for (const command of currentShellCommands(payload.commands ?? [])) {
    const wrapped = wrapCommand(command.text, { width: commandWidth(stdout), shell: command.shell });
    lines.push("  run:", ...wrapped);
  }
  for (const command of currentShellCommands(payload.undo ?? [])) {
    const wrapped = wrapCommand(command.text, { width: commandWidth(stdout), shell: command.shell });
    lines.push("  undo:", ...wrapped);
  }
  for (const [name, value] of Object.entries(payload.env ?? {})) lines.push(`  env: ${name}=${value}`);
  return lines;
}

function stateTone(state) {
  if (["clean", "current", "applied"].includes(state)) return "ok";
  if (["held", "pending", "conflict", "edited", "busy"].includes(state)) return "warn";
  if (["invalid", "incomplete", "error"].includes(state)) return "error";
  return "dim";
}

function skillOption(skill) {
  const hints = Array.isArray(skill.hints) ? skill.hints.join("; ") : skill.hints;
  return {
    value: skill.name,
    label: `${skill.name} · ${skill.version ?? "none"} · ${skill.state} · ${skill.action}`,
    detail: hints || undefined,
    tone: stateTone(skill.state),
    checked: Boolean(skill.checked),
  };
}

function pendingCount(skill) {
  return Number(Boolean(skill.pending?.delete)) + (skill.pending?.replace?.length ?? 0);
}

function keepCount(skill) {
  const changed = new Set(skill.ops.flatMap((operation) => [operation.path, operation.to].filter(Boolean)));
  const unchanged = Object.keys(skill.baseline ?? {}).filter((path) => !changed.has(path)).length;
  return unchanged + skill.userOwned.length + skill.extras.length;
}

function planSummary(plan) {
  if (plan.prune) return [{ text: `Prune ${plan.prune.candidates.length} snapshots`, tone: "warn" }];
  return plan.skills.map((skill) => ({
    text: `${skill.name}: ${skill.action} · replace ${skill.ops.filter((op) => op.op === "replace").length} · create ${skill.ops.filter((op) => op.op === "create").length} · delete ${skill.ops.filter((op) => op.op === "delete").length} · keep ${keepCount(skill)} · snapshot ${skill.snapshots.length} · pending ${pendingCount(skill)}`,
    tone: ["hold", "skip"].includes(skill.action) ? "warn" : null,
  }));
}

function planDetail(plan) {
  const lines = [];
  for (const skill of plan.skills) {
    lines.push({ text: `${skill.name}: ${skill.action} (${skill.state}); ${skill.reason}`, tone: "heading" });
    for (const operation of skill.ops) lines.push(`  ${operation.op} ${operation.path}${operation.to ? ` -> ${operation.to}` : ""}`);
    for (const snapshot of skill.snapshots) lines.push(`  snapshot ${snapshot.from}: ${snapshot.files.length} files; ${snapshot.reason}`);
    for (const path of skill.userOwned) lines.push({ text: `  keep ${path}`, tone: "dim" });
    for (const path of skill.extras) lines.push({ text: `  extra ${path}`, tone: "dim" });
    if (skill.pending?.delete) lines.push("  pending delete upstream copies");
    for (const pending of skill.pending?.replace ?? []) lines.push(`  pending replace ${pending.path}`);
    for (const notice of skill.notices) lines.push(`  notice ${notice}`);
  }
  for (const candidate of plan.prune?.candidates ?? []) lines.push(`${candidate.skill}/${candidate.id}; ${candidate.created_at}`);
  return lines;
}

function resultLines(result) {
  return renderResult(result).trimEnd().split("\n");
}

export function createTuiPrompter({ stdin, stdout, env, signal, onInterrupt }) {
  const terminal = createTerminal({ stdin, stdout, env, signal, onInterrupt });
  let context = { target: "unknown", source: "unknown", sandboxId: null };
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

  function header(step, stepName) {
    const sandbox = context.sandboxId ? `sandbox ${context.sandboxId} · ` : "";
    return {
      step,
      steps: WIZARD_STEPS,
      stepName,
      target: `${sandbox}${context.target}`,
      source: context.source,
    };
  }

  async function request(screen, step, stepName) {
    stdin.removeListener("data", onIdleData);
    progressLines = [];
    const outcome = await terminal.prompt(screen, header(step, stepName));
    if (outcome.type === "back") {
      watchIdleInput();
      return BACK;
    }
    if (outcome.type === "submit") {
      watchIdleInput();
      return outcome.value;
    }
    onInterrupt?.();
    throw new TuiInterruptError();
  }

  function setContext(next) {
    context = { ...context, ...next };
    terminal.setHeader(header(COMMAND_STEP, "Command"));
  }

  async function selectCommand() {
    const options = COMMAND_OPTIONS.filter((option) => !env.SKILLS_SANDBOX_ROOT || option.value !== "sandbox");
    return request({
      kind: "select", title: "Command", prompt: "Choose a command.", options, back: false,
    }, COMMAND_STEP, "Command");
  }

  function selectSkills(skills) {
    return request({
      kind: "checkbox",
      title: "Skills",
      prompt: "Select at least one skill.",
      options: skills.map(skillOption),
    }, SKILLS_STEP, "Skills").then((selected) => {
      if (selected === BACK) return BACK;
      if (selected.length === skills.length) return { all: true, names: [] };
      return { all: false, names: selected };
    });
  }

  function choose(question, options, initial) {
    return request({
      kind: "select",
      title: "Decisions",
      prompt: question,
      options: options.map(selectOption),
      initial,
    }, DECISIONS_STEP, "Decisions");
  }

  function reviewPlan(plan) {
    return request({
      kind: "review",
      title: "Plan review",
      prompt: `Review the ${plan.command} plan. Press d for file detail.`,
      summary: planSummary(plan),
      detail: planDetail(plan),
    }, PLAN_STEP, "Plan review");
  }

  function confirm(question, { back = true } = {}) {
    return request({
      kind: "confirm",
      title: "Confirm",
      prompt: question,
      lines: ["Enter alone does not confirm."],
      back,
    }, CONFIRM_STEP, "Confirm");
  }

  async function ask(payload) {
    const lines = payloadLines(payload, stdout, env);
    const undo = payload.kind === "undo";
    const question = undo
      ? `${payload.skill}/${payload.step.id}: external setup still needs undo.`
      : `${payload.skill}/${payload.step.id}: external setup is ${payload.state}.`;
    const options = undo ? ["recheck", "leave", "cancel"] : ["recheck", "skip", "decline"];
    return request({
      kind: "select", title: "Setup", prompt: question, lines, options: options.map(selectOption), back: false,
    }, SETUP_STEP, "Setup");
  }

  function progress(event) {
    const destination = event.op.to ? ` -> ${event.op.to}` : "";
    progressLines.push(`${event.skill}: ${event.op.op} ${event.op.path}${destination}`);
    return terminal.print(progressLines, header(APPLY_STEP, "Apply"));
  }

  function showResult(result) {
    const lines = resultLines(result);
    const hasApplyResult = result && (result.results?.length > 0 || result.removed !== undefined);
    const outputHeader = hasApplyResult ? header(APPLY_STEP, "Apply") : undefined;
    return terminal.print(lines, outputHeader);
  }

  function showStatus(status) {
    const lines = renderStatus(status, { env, stream: stdout }).trimEnd().split("\n");
    return terminal.print(lines, header(COMMAND_STEP, "Status"));
  }

  function showNotice(text) {
    return terminal.print(String(text).trimEnd().split("\n"));
  }

  function deferOutput(lines) {
    terminal.deferOutput(lines);
  }

  function summary() {
    return terminal.summary();
  }

  function deferredSummary() {
    return terminal.deferredSummary();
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
    showNotice,
    deferOutput,
    summary,
    deferredSummary,
    close,
  };
}
