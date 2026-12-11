import { createInterface } from "node:readline/promises";
import { setImmediate as yieldImmediate } from "node:timers/promises";

import { renderPlan, renderResult, renderStatus } from "./output.mjs";
import { sandboxSetupLines } from "./sandbox.mjs";
import { currentShellCommands, wrapCommand } from "./shell-command.mjs";
import { COMMAND_OPTIONS } from "./tui-prompter.mjs";

const DEFAULT_STALE_INPUT_WINDOW_MS = 40;
const CONFIRM_ALLOWED = "enter 1, 2, y, yes, n, or no";
const SKILLS_HINT = "numbers separated by commas, or a for all";
const INVALID_MARKER = "! ";
const INVALID = Symbol("invalid");
export const MAX_ATTEMPTS = 3;

export class InvalidAnswerError extends Error {
  constructor(message) {
    super(message);
    this.name = "InvalidAnswerError";
    this.exit = 2;
  }
}

function optionLabel(option) {
  if (typeof option === "string") return option;
  if (option.label) return option.label;
  if (!option.state) return option.name;
  return `${option.name} · ${option.version ?? "none"} · ${option.state} · ${option.action}`;
}

function optionConsequence(option) {
  return typeof option === "string" ? null : option.consequence ?? option.hints?.join("; ");
}

function optionValue(option) {
  return typeof option === "string" ? option : option.value;
}

function skillName(skill) {
  return typeof skill === "string" ? skill : skill.name;
}

function commandWidth(stdout) {
  return stdout.columns === undefined ? Number.POSITIVE_INFINITY : stdout.columns - 1;
}

function printCommand(stdout, label, command) {
  const lines = wrapCommand(command.text, { width: commandWidth(stdout), shell: command.shell });
  stdout.write(`  ${label}:\n${lines.join("\n")}\n`);
}

function printPayload(stdout, payload, env) {
  if (payload.detail) stdout.write(`${payload.detail}\n`);
  if (payload.commands?.length || payload.undo?.length) {
    const lines = sandboxSetupLines(env, { width: commandWidth(stdout) });
    for (const line of lines) stdout.write(`${line}\n`);
  }
  for (const command of currentShellCommands(payload.commands ?? [])) printCommand(stdout, "run", command);
  for (const command of currentShellCommands(payload.undo ?? [])) printCommand(stdout, "undo", command);
  for (const [name, value] of Object.entries(payload.env ?? {})) stdout.write(`  env: ${name}=${value}\n`);
}

function numberedPrompt(question, options, hint) {
  const lines = options.map((option, index) => {
    const consequence = optionConsequence(option);
    return `  ${index + 1}) ${optionLabel(option)}${consequence ? ` - ${consequence}` : ""}`;
  });
  return `${question.replace(/[.:]$/, "")} (${hint}):\n${lines.join("\n")}\n> `;
}

function choiceAllowed(count) {
  return `enter a number from 1 to ${count}`;
}

function parseChoice(raw, count) {
  const answer = raw.trim();
  if (!/^\d+$/.test(answer)) return INVALID;
  const number = Number(answer);
  return Number.isSafeInteger(number) && number >= 1 && number <= count ? number - 1 : INVALID;
}

function parseConfirmation(raw) {
  const answer = raw.trim().toLowerCase();
  if (answer === "1" || answer === "y" || answer === "yes") return true;
  if (answer === "2" || answer === "n" || answer === "no") return false;
  return INVALID;
}

function parseSkills(raw, available) {
  const answer = raw.trim().toLowerCase();
  if (answer === "a") return { all: true, names: [] };
  const indexes = answer.split(",").map((part) => parseChoice(part, available.length));
  if (indexes.includes(INVALID)) return INVALID;
  const names = indexes.map((index) => skillName(available[index]));
  return { all: false, names: [...new Set(names)] };
}

async function readValidAnswer({ readLine, stdout, prompt, allowed, parse }) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const raw = await readLine(prompt);
    const value = parse(raw);
    if (value !== INVALID) return value;
    const message = `Invalid answer "${raw}": ${allowed}.`;
    stdout.write(`${INVALID_MARKER}${message}\n`);
    if (attempt === MAX_ATTEMPTS) throw new InvalidAnswerError(message);
  }
  throw new InvalidAnswerError(`Invalid answer: ${allowed}.`);
}

export function createPrompter({
  stdin, stdout, signal, onInterrupt, env = process.env, staleInputWindowMs = DEFAULT_STALE_INPUT_WINDOW_MS,
}) {
  const readline = createInterface({ input: stdin, output: stdout });
  const fallback = signal ? null : new AbortController();
  const promptSignal = signal ?? fallback.signal;
  const interrupt = () => {
    fallback?.abort();
    onInterrupt?.();
  };
  readline.on("SIGINT", interrupt);

  function discardBufferedInput() {
    while (stdin.readableLength > 0) stdin.read();
  }

  async function drainBufferedInput() {
    readline.pause();
    discardBufferedInput();
    readline.resume();
    await yieldImmediate();
    readline.pause();
    discardBufferedInput();
    readline.line = "";
    readline.cursor = 0;
    readline.resume();
  }

  async function readLine(prompt) {
    await drainBufferedInput();
    const shownAt = Date.now();
    let answer = await readline.question(prompt, { signal: promptSignal });
    while (Date.now() - shownAt < staleInputWindowMs) {
      answer = await readline.question(prompt, { signal: promptSignal });
    }
    return answer;
  }

  async function choose(question, options) {
    const value = await readValidAnswer({
      readLine,
      stdout,
      prompt: numberedPrompt(question, options, choiceAllowed(options.length)),
      allowed: choiceAllowed(options.length),
      parse: (raw) => parseChoice(raw, options.length),
    });
    return optionValue(options[value]);
  }

  async function confirm(question) {
    return readValidAnswer({
      readLine,
      stdout,
      prompt: numberedPrompt(question, ["yes", "no"], CONFIRM_ALLOWED),
      allowed: CONFIRM_ALLOWED,
      parse: parseConfirmation,
    });
  }

  async function ask(payload) {
    printPayload(stdout, payload, env);
    if (payload.kind === "undo") {
      return choose(`${payload.skill}/${payload.step.id}: external setup still needs undo.`, ["recheck", "leave", "cancel"]);
    }
    return choose(`${payload.skill}/${payload.step.id}: external setup is ${payload.state}.`, ["recheck", "skip", "decline"]);
  }

  async function selectCommand() {
    const commands = COMMAND_OPTIONS
      .filter((option) => !env.SKILLS_SANDBOX_ROOT || option.value !== "sandbox")
      .map((option) => option.value);
    return choose("Choose a command.", commands);
  }

  function setContext() {}

  function reviewPlan(plan) {
    stdout.write(renderPlan(plan, { includeExit: false }));
  }

  function progress(event) {
    const destination = event.op.to ? ` -> ${event.op.to}` : "";
    stdout.write(`${event.skill}: ${event.op.op} ${event.op.path}${destination}\n`);
  }

  function showResult(result) {
    stdout.write(renderResult(result));
  }

  function showStatus(status) {
    stdout.write(renderStatus(status, { env, stream: stdout }));
  }

  async function selectSkills(available) {
    return readValidAnswer({
      readLine,
      stdout,
      prompt: numberedPrompt("Skills", available, SKILLS_HINT),
      allowed: `enter comma-separated numbers from 1 to ${available.length}, or a for all`,
      parse: (raw) => parseSkills(raw, available),
    });
  }

  function close() {
    readline.removeListener("SIGINT", interrupt);
    readline.close();
  }

  return {
    ask,
    confirm,
    choose,
    selectCommand,
    selectSkills,
    setContext,
    reviewPlan,
    progress,
    showResult,
    showStatus,
    close,
  };
}
