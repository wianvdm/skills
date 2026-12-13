import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applyPlan } from "./apply.mjs";
import { configureSkill } from "./configure.mjs";
import { makeDirectory, removeEmptyDirs } from "./fsops.mjs";
import { recover } from "./recovery.mjs";
import { acquireLock, LockError } from "./lock.mjs";
import { defaultCaseInsensitive, foldKey } from "./paths.mjs";
import { buildInstallPlan, buildRemovePlan, buildRestorePlan, fingerprint } from "./plan.mjs";
import { resolveExternalState, runBusyProbes } from "./probes.mjs";
import { createPrompter, InvalidAnswerError } from "./prompt.mjs";
import { runSandbox } from "./sandbox.mjs";
import { BACK, createTuiPrompter, QUIT } from "./tui-prompter.mjs";
import { colorEnabled, createPalette, tuiSupported } from "./tui/color.mjs";
import {
  emptyRecord, findRecordKey, readRecord, setAsideRecord, writeRecord,
} from "./record.mjs";
import { runSetup } from "./setup-runner.mjs";
import { listSnapshots, pruneSnapshots, snapshotDiskUse } from "./snapshot.mjs";
import { loadSource } from "./source.mjs";
import { scanTarget } from "./scan.mjs";
import {
  changedNames, compareVersions, comparisonDocument, DEFAULT_REMOTE_URL, managedNames, sourceForUpdate,
} from "./update.mjs";
import {
  cliConfigureHint, helpText, KEPT_COPY_NOTE, plural, questionText, QUIT_MESSAGE, reasonText, renderComparison, renderPlan, renderResult,
  renderStatus, renderVersions, savedCopiesText, skippedSkillCount, STOPPED_MESSAGE, writeJson, YOURS_NOTE,
} from "./output.mjs";
import {
  RECONNECT_NOTICE, RESTART_NOTICE, resolveTarget,
} from "../targets/claude-code.mjs";

const MINIMUM_NODE_MAJOR = 22;
const SKILL_OPTION = "skills".slice(0, -1);
const DEFAULT_INSTALLER_VERSION = "1.0.0";
const NO_TUI_VALUES = ["1", "true"];
const ON_CONFLICT_COMMANDS = ["install", "update", "restore"];
const DECISION_ATTEMPTS_PER_SKILL = 5;
const MILLISECONDS_PER_DAY = 24 * 60 * 60 * 1000;
const INSTALLER_VERSION = readInstallerVersion();
const REPOSITORY_ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const INSTALLER_PATH = fileURLToPath(new URL("../install.mjs", import.meta.url));
const COMMANDS = new Set(["status", "check", "update", "install", "remove", "restore", "configure"]);
const VALUE_OPTIONS = new Map([
  ["--target", "target"], ["--skill", SKILL_OPTION], ["--on-conflict", "onConflict"],
  ["--adopt", "adopt"], ["--snapshot", "snapshot"], ["--older-than", "olderThan"],
  ["--plan-id", "planId"], ["--source", "source"], ["--remote", "remote"], ["--preset", "preset"],
]);
const BOOLEAN_OPTIONS = new Map([
  ["-y", "apply"], ["--apply", "apply"], ["--json", "json"], ["--all", "all"],
  ["--clean-extras", "cleanExtras"], ["--allow-downgrade", "allowDowngrade"],
  ["--allow-major", "allowMajor"], ["--even-if-busy", "evenIfBusy"],
  ["--convert-links", "convertLinks"], ["--leave-setup", "leaveSetup"],
  ["--break-lock", "breakLock"], ["--set-aside-record", "setAsideRecord"],
  ["--allow-dirty-source", "allowDirtySource"], ["--repair", "repair"],
  ["--allow-cross-version", "allowCrossVersion"], ["--prune", "prune"],
  ["--include-pinned", "includePinned"], ["--version", "version"], ["--no-tui", "noTui"],
]);

class CliError extends Error {
  constructor(exit, message) {
    super(message);
    this.exit = exit;
  }
}

class MenuReturn {
  constructor(exit, errorMessage = null) {
    this.exit = exit;
    this.errorMessage = errorMessage;
  }
}

function readInstallerVersion() {
  const packagePath = fileURLToPath(new URL("../../package.json", import.meta.url));
  let contents;
  try {
    contents = fs.readFileSync(packagePath, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) return DEFAULT_INSTALLER_VERSION;
    throw new Error(`Cannot read installer package metadata at ${packagePath}: ${error.message}`);
  }
  let metadata;
  try {
    metadata = JSON.parse(contents);
  } catch (error) {
    throw new Error(`Invalid installer package metadata at ${packagePath}: ${error.message}`);
  }
  if (typeof metadata?.version !== "string" || !metadata.version) {
    throw new Error(`Installer package metadata at ${packagePath} must contain a version string.`);
  }
  return metadata.version;
}

function parseArguments(argv) {
  const flags = {};
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith("-")) {
      positional.push(argument);
      continue;
    }
    const equal = argument.indexOf("=");
    const option = equal === -1 ? argument : argument.slice(0, equal);
    const booleanOption = BOOLEAN_OPTIONS.get(option);
    if (booleanOption && equal !== -1) throw new CliError(2, `${option} does not take a value.`);
    if (booleanOption) {
      flags[booleanOption] = true;
      continue;
    }
    if (!VALUE_OPTIONS.has(option)) throw new CliError(2, `Unknown option: ${option}`);
    const value = equal === -1 ? argv[++index] : argument.slice(equal + 1);
    if (!value) throw new CliError(2, `${option} requires a value.`);
    const key = VALUE_OPTIONS.get(option);
    flags[key] = key === SKILL_OPTION && flags[key] ? `${flags[key]},${value}` : value;
  }
  const command = positional[0] ?? null;
  if (command && !COMMANDS.has(command)) throw new CliError(2, `Unknown command: ${command}`);
  if (command === "configure") {
    if (positional.length > 2) throw new CliError(2, `Unexpected arguments: ${positional.slice(2).join(" ")}`);
    if (positional.length === 2) flags.configureSkill = positional[1];
  } else if (positional.length > 1) {
    throw new CliError(2, `Unexpected arguments: ${positional.slice(1).join(" ")}`);
  }
  if (flags.skill && flags.all) throw new CliError(2, "Use either --skill or --all, not both.");
  if (flags.onConflict && !["override", "save-mine", "keep-mine"].includes(flags.onConflict)) {
    throw new CliError(2, "--on-conflict must be override, save-mine, or keep-mine.");
  }
  if (flags.adopt && !["snapshot", "leave"].includes(flags.adopt)) {
    throw new CliError(2, "--adopt must be snapshot or leave.");
  }
  if (flags.planId && !/^[0-9a-f]{64}$/i.test(flags.planId)) {
    throw new CliError(2, "--plan-id must be a 64-character hexadecimal fingerprint.");
  }
  return { command, flags };
}

function writeLine(stream, text) {
  if (stream.write.length < 2) {
    stream.write(text);
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    stream.write(text, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

function createReporter({ stdout, stderr, json, env }) {
  let update = null;
  let outputHandler = null;
  let deferredError = null;
  return {
    json,
    error(message) {
      if (outputHandler) {
        deferredError = message;
        return;
      }
      stderr.write(`Error: ${message}\n`);
    },
    deferOutput(handler) {
      outputHandler = handler;
    },
    flushError() {
      outputHandler = null;
      if (deferredError === null) return null;
      const message = deferredError;
      deferredError = null;
      stderr.write(`Error: ${message}\n`);
      return message;
    },
    notice(message) {
      if (json) return;
      if (outputHandler) {
        outputHandler(String(message).trimEnd().split("\n"));
        return;
      }
      stdout.write(`${message}\n`);
    },
    async phase(message, { interactive }) {
      if (json) return;
      await writeLine(interactive ? stdout : stderr, `${message}\n`);
    },
    diagnostics(messages) {
      if (outputHandler) {
        outputHandler(messages);
        return;
      }
      for (const message of messages) stderr.write(`${message}\n`);
    },
    setUpdate(report) {
      update = comparisonDocument(report);
    },
    check(report) {
      if (json) writeJson(stdout, comparisonDocument(report));
      else stdout.write(renderComparison(report));
    },
    configure(document) {
      if (json) writeJson(stdout, document);
      else if (document.created) stdout.write(`${document.preset}\n`);
    },
    plan(plan, result = null, { includePlan = true, externalChanged = false, configureHint } = {}) {
      if (json) {
        writeJson(stdout, { ...(update ?? {}), plan: publicPlan(plan), result });
        return;
      }
      if (update) stdout.write(renderComparison(update));
      if (includePlan) stdout.write(renderPlan(plan, { includeExit: !result }));
      if (result) stdout.write(renderResult(result, { columns: stdout.isTTY ? stdout.columns : null, plan, externalChanged, configureHint }));
    },
    status(status) {
      if (json) {
        writeJson(stdout, status);
        return;
      }
      stdout.write(renderStatus(status, { env, stream: stdout }));
    },
  };
}

function checkNodeVersion() {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < MINIMUM_NODE_MAJOR) throw new CliError(3, `Node ${MINIMUM_NODE_MAJOR} or newer is required.`);
}

function isMissingFileError(error) {
  return error.code === "ENOENT";
}

function directoryExists(directory) {
  try {
    return fs.statSync(directory).isDirectory();
  } catch (error) {
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

function resolveTargetPaths({ flags, env, cwd }) {
  const targetFlag = flags.target ? path.resolve(cwd, flags.target) : undefined;
  const resolved = resolveTarget({ targetFlag, env });
  if (!directoryExists(resolved.configDir)) {
    throw new CliError(3, `Config directory does not exist: ${resolved.configDir}`);
  }
  return resolved;
}

function resolveExistingSkillsDirectory(skillsDir) {
  const stat = fs.lstatSync(skillsDir);
  const resolvedSkillsDir = stat.isSymbolicLink() ? fs.realpathSync(skillsDir) : skillsDir;
  if (!fs.statSync(resolvedSkillsDir).isDirectory()) {
    throw new CliError(3, `Target is not a directory: ${resolvedSkillsDir}`);
  }
  return resolvedSkillsDir;
}

function prepareReadTarget(options) {
  const resolved = resolveTargetPaths(options);
  let skillsDir = resolved.skillsDir;
  try {
    skillsDir = resolveExistingSkillsDirectory(skillsDir);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    return { ...resolved, skillsDir, stateDir: path.join(skillsDir, ".skills-installer") };
  }
  fs.accessSync(skillsDir, fs.constants.R_OK);
  return { ...resolved, skillsDir, stateDir: path.join(skillsDir, ".skills-installer") };
}

async function prepareWriteTarget(options) {
  const resolved = resolveTargetPaths(options);
  let skillsDir = resolved.skillsDir;
  try {
    skillsDir = resolveExistingSkillsDirectory(skillsDir);
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
    if (options.interactive) {
      const confirmed = await options.prompter.confirm(`Create missing skills directory ${skillsDir}?`, { back: false });
      if (confirmed !== true) throw new CliError(3, `Skills directory does not exist: ${skillsDir}`);
    }
    makeDirectory(skillsDir);
  }
  fs.accessSync(skillsDir, fs.constants.W_OK);
  return { ...resolved, skillsDir, stateDir: path.join(skillsDir, ".skills-installer") };
}

function usableRecord(read, installerVersion = INSTALLER_VERSION) {
  return read.status === "ok" ? read.record : emptyRecord(installerVersion);
}

function formatHolder(holder) {
  return `host ${holder.host ?? "unknown"}, pid ${holder.pid ?? "unknown"}, age ${holder.age_ms ?? "unknown"} ms`;
}

async function lockForWrite({ target, flags, command, interactive, prompter, reporter }) {
  const options = { stateDir: target.stateDir, command };
  try {
    return acquireLock(options);
  } catch (error) {
    if (!(error instanceof LockError)) throw error;
    reporter.diagnostics([`Lock held by ${formatHolder(error.holder)}.`]);
    if (!interactive && !flags.breakLock) throw new CliError(3, "Use --break-lock to replace the held lock.");
    if (interactive) {
      const confirmed = await prompter.confirm("Break the held lock?", { back: false });
      if (confirmed !== true) throw new CliError(3, "Lock left in place.");
    }
    return acquireLock({ ...options, breakLock: true });
  }
}

async function loadWriteContext({ target, flags, interactive, prompter, reporter, env, cwd, resolveSource }) {
  let recordRead = readRecord(target.skillsDir);
  if (["newer", "unsupported-hash"].includes(recordRead.status)) throw new CliError(3, recordRead.error);
  if (recordRead.status === "corrupt") {
    let setAside = Boolean(flags.setAsideRecord);
    if (!setAside && interactive) setAside = (await prompter.confirm(`Record is corrupt: ${recordRead.error}. Set it aside and take over what is on disk?`, { back: false })) === true;
    if (!setAside) throw new CliError(2, `Record is corrupt: ${recordRead.error}. Use --set-aside-record to continue.`);
    const aside = setAsideRecord({ target: target.skillsDir, stateDir: target.stateDir });
    reporter.notice(`Corrupt record set aside: ${aside}`);
    recordRead = { status: "absent" };
  }
  const recovery = recover({
    target: target.skillsDir,
    stateDir: target.stateDir,
    record: usableRecord(recordRead),
  });
  reporter.diagnostics(recovery.messages);
  if (recovery.status === "corrupt" || recovery.status === "incomplete") {
    throw new CliError(3, "Journal recovery is incomplete; repair the reported skills after resolving the problem.");
  }
  recordRead = readRecord(target.skillsDir);
  const record = usableRecord(recordRead);
  const source = resolveSource
    ? await resolveSource({ record })
    : loadSource({ repoRoot: flags.source ? path.resolve(cwd, flags.source) : REPOSITORY_ROOT });
  if (source.errors.length) throw new CliError(3, source.errors.join("; "));
  reportInvalidSkills(source, reporter);
  if (source.isGit && source.dirty && !flags.allowDirtySource) {
    throw new CliError(3, "Source checkout is dirty. Commit the source or pass --allow-dirty-source.");
  }
  prompter?.setContext({
    target: target.skillsDir,
    source: source.commit ?? "unknown",
    sourceDirty: source.dirty,
    sandboxId: env.SKILLS_SANDBOX_ID,
  });
  return {
    target, source, scan: scanTarget({ target: target.skillsDir, record, source }),
    recordRead: { ...recordRead, record }, record,
  };
}

function reportInvalidSkills(source, reporter) {
  const messages = [];
  for (const skill of source.skills) {
    if (skill.errors.length) messages.push(`Invalid source skill ${skill.name}: ${skill.errors.join("; ")}`);
  }
  reporter.diagnostics(messages);
}

function skillAction(skill, command) {
  if (command === "remove") return skill.entry ? "remove" : "skip";
  if (command === "restore") return "restore saved copy";
  if (skill.state === "absent") return "install";
  if (skill.state === "unmanaged") return "you decide";
  if (skill.state === "retired") return "keep · remove separately";
  if (skill.state === "held") return "update skipped";
  if (skill.state === "invalid") return "skip invalid source";
  return "update";
}

function skillHints(skill) {
  const setup = skill.source?.setup ?? skill.entry;
  const hints = [];
  if (skill.linkTarget) hints.push(`link target ${skill.linkTarget}`);
  const yours = [...(setup?.protected ?? []), ...(setup?.keep ?? [])];
  if (yours.length) hints.push(`${YOURS_NOTE}: ${yours.join(", ")}`);
  if (skill.source?.errors?.length) hints.push(...skill.source.errors);
  return hints;
}

function selectionFrom({ flags, interactive, prompter, scan, command, previousSelection }) {
  if (flags.all) return { all: true, names: [] };
  if (flags.skill) return { all: false, names: flags.skill.split(",").map((name) => name.trim()).filter(Boolean) };
  if (!interactive) return null;
  const previous = new Set(previousSelection?.names?.map((name) => name.toLowerCase()) ?? []);
  const skills = scan.map((skill) => ({
    name: skill.name,
    version: skill.source?.version ?? skill.entry?.version ?? null,
    state: skill.state,
    action: skillAction(skill, command),
    hints: skillHints(skill),
    checked: Boolean(previousSelection?.all) || previous.has(skill.name.toLowerCase()),
    disabled: command === "remove" && !skill.entry,
    disabledReason: command === "remove" && !skill.entry ? "not installed by this tool" : null,
  }));
  return prompter.selectSkills(skills);
}

function selectedSkills({ selection, scan, record }) {
  if (selection?.all) return scan;
  if (selection?.names?.length) {
    return selection.names.map((name) => scan.find((skill) => skill.name.toLowerCase() === name.toLowerCase())).filter(Boolean);
  }
  const managed = new Set(Object.keys(record.skills).map((name) => name.toLowerCase()));
  return scan.filter((skill) => managed.has(skill.name.toLowerCase()));
}

function sourceSkillNamed(source, name) {
  return source.skills.find((skill) => skill.name.toLowerCase() === name.toLowerCase());
}

function recordEntryNamed(record, name) {
  const key = findRecordKey({ record, name, caseInsensitive: true });
  return key === null ? undefined : record.skills[key];
}

function restoreProbeSkills({ context, selection, snapshotId }) {
  if (selection || !snapshotId) return selectedSkills({ selection, scan: context.scan, record: context.record });
  return listSnapshots(context.target.stateDir)
    .filter((snapshot) => snapshot.id === snapshotId || `${snapshot.skill}/${snapshot.id}` === snapshotId)
    .map((snapshot) => context.scan.find((skill) => skill.name.toLowerCase() === snapshot.skill.toLowerCase()) ?? {
      name: snapshot.skill,
      source: sourceSkillNamed(context.source, snapshot.skill),
      entry: recordEntryNamed(context.record, snapshot.skill),
    });
}

function busyResults({ command, flags, selection, context, env, cwd }) {
  const busy = {};
  const selected = command === "restore"
    ? restoreProbeSkills({ context, selection, snapshotId: flags.snapshot })
    : selectedSkills({ selection, scan: context.scan, record: context.record });
  for (const skill of selected) {
    const setup = skill.source?.setup ?? skill.entry?.setup;
    if (!setup) continue;
    busy[skill.name] = runBusyProbes({ setup, cwd, env });
  }
  return busy;
}

function decisionsFrom(flags) {
  return {
    onConflict: flags.onConflict,
    adopt: flags.adopt,
    cleanExtras: Boolean(flags.cleanExtras),
    allowDowngrade: Boolean(flags.allowDowngrade),
    allowMajor: Boolean(flags.allowMajor),
    evenIfBusy: Boolean(flags.evenIfBusy),
    convertLinks: Boolean(flags.convertLinks),
    repair: Boolean(flags.repair),
    allowCrossVersion: Boolean(flags.allowCrossVersion),
  };
}

function makePlan({ command, context, selection, flags, busy, decisions = decisionsFrom(flags) }) {
  const options = {
    scan: context.scan,
    source: context.source,
    record: context.recordRead,
    selection,
    decisions,
    busy,
    target: context.target.skillsDir,
    stateDir: context.target.stateDir,
  };
  if (command === "remove") return buildRemovePlan(options);
  if (command === "restore") return buildRestorePlan({ ...options, snapshotId: flags.snapshot });
  return buildInstallPlan({ ...options, command });
}

function decisionKey(flag) {
  return {
    "--on-conflict": "onConflict", "--adopt": "adopt", "--allow-downgrade": "allowDowngrade",
    "--allow-major": "allowMajor", "--even-if-busy": "evenIfBusy", "--convert-links": "convertLinks",
    "--repair": "repair", "--allow-cross-version": "allowCrossVersion",
  }[flag];
}

const RESTORE_LABELS = {
  override: "Restore the saved copy (my files are replaced)",
  "save-mine": "Save my copy, then restore",
  "keep-mine": "Keep my copy (skip this restore)",
};
const RESTORE_CONSEQUENCES = {
  override: "The saved copy replaces your files. Your current files are kept as an old saved copy until pruned.",
  "save-mine": "Your current files are kept as a saved copy you can put back with Restore, then the saved copy is restored.",
  "keep-mine": "Nothing changes. Your files stay and this restore is skipped.",
  skip: "Skip this skill and leave its files unchanged.",
};

function decisionLabel(skill, option, command) {
  const version = skill.version.to ?? "the new version";
  const labels = command === "restore" ? RESTORE_LABELS : {
    snapshot: `Save my copy, then install ${version}`,
    leave: "Leave it as it is",
    override: "Use the new version (my changes are overwritten)",
    "save-mine": "Save my copy, then update",
    "keep-mine": "Keep my files (skip this update)",
  };
  return labels[option] ?? option;
}

function decisionConsequence({ skill, option, command }) {
  const flag = skill.needs.flag;
  const version = skill.version.to ?? "the new version";
  const consequences = command === "restore" ? RESTORE_CONSEQUENCES : {
    snapshot: "Your copy is kept as a saved copy you can put back with Restore.",
    leave: `Nothing changes. ${skill.name} stays on disk, not tracked, and gets no updates.`,
    override: `The new version (${version}) replaces your edited files.`,
    "save-mine": "Your copy is kept as a saved copy you can put back with Restore.",
    "keep-mine": "Nothing changes. Your edited files stay and this update is skipped.",
    skip: "Skip this skill and leave its files unchanged.",
    "leave-setup": "Remove the files this tool installed but leave external setup registered.",
  };
  if (consequences[option]) return consequences[option];
  const actions = {
    "--allow-downgrade": "Allow the older version for this skill.",
    "--allow-major": "Allow the major version increase for this skill.",
    "--even-if-busy": "Continue even though the busy probe reported activity.",
    "--convert-links": "Replace only the link with a copy installed by this tool; keep its target.",
    "--repair": "Repair this skill from the source files after saving a copy.",
    "--allow-cross-version": "Restore this saved copy across skill versions.",
  };
  return actions[flag] ?? "Apply this decision to the current plan.";
}

function decisionQuestion(skill, command) {
  if (skill.needs.flag === "--adopt") return "What should happen to your copy?";
  if (skill.needs.flag === "--on-conflict" && command === "restore") return "What should happen to your current files?";
  if (skill.needs.flag === "--on-conflict") return "What should happen to your edited files?";
  return questionText(skill.needs.question);
}

async function reportPhase({ reporter, prompter }, text, stepName) {
  if (reporter.json) return;
  if (prompter?.isTui) {
    await prompter.showPhase(text, stepName);
    return;
  }
  await reporter.phase(text, { interactive: Boolean(prompter) });
}

async function runVersionsPhase({ reporter, prompter }, text, work) {
  if (reporter.json || !prompter?.isTui) {
    await reportPhase({ reporter, prompter }, text, "Versions");
    return work();
  }
  return prompter.runPhase(text, "Versions", work);
}

function versionSource(flags, cwd) {
  if (flags.source) return path.resolve(cwd, flags.source);
  return flags.remote ?? DEFAULT_REMOTE_URL;
}

function blockedLines(plan) {
  const skill = plan.skills.find((candidate) => candidate.exit >= 2) ?? plan.skills[0];
  if (plan.command === "remove" && skill?.reason === "only managed skills can be removed") {
    return [
      { text: `! ${skill.name} was not installed by this tool, so it cannot be removed here.`, tone: "error" },
      "",
      "  To manage it, run Install and choose \"Save my copy, then install\".",
    ];
  }
  const reason = skill?.needs ? questionText(skill.needs.question) : reasonText(skill?.reason ?? "The plan requires another decision");
  return [
    { text: `! ${reason}${reason.endsWith(".") ? "" : "."}`, tone: "error" },
    "",
    "  Choose another skill, or press q to quit.",
  ];
}

function decisionLines(skill, command) {
  const files = skill.conflicts ?? [];
  const version = skill.version.to ?? "the new version";
  const lines = [];
  if (skill.needs.flag === "--adopt") {
    lines.push(`${skill.name} is already in your skills folder, but this installer did not put it there.`);
    lines.push(`${files.length} file${plural(files.length)} differ${files.length === 1 ? "s" : ""} from the new version (${version}):`);
  } else if (skill.needs.flag === "--on-conflict" && command === "restore") {
    lines.push("Your files differ from the saved copy:");
  } else if (skill.needs.flag === "--on-conflict") {
    lines.push(`Your edited files conflict with the new version (${version}):`);
  }
  lines.push(...files.map((file) => ({ text: `  ~ ${file}`, tone: "warn" })));
  return lines;
}

function recordDecision({ skill, answer, currentDecisions }) {
  const key = decisionKey(skill.needs.flag);
  const booleanDecision = ["allowDowngrade", "allowMajor", "evenIfBusy", "convertLinks", "repair", "allowCrossVersion"].includes(key);
  const value = booleanDecision ? !["skip", "leave"].includes(answer) : answer;
  currentDecisions.perSkill[skill.name] = { ...currentDecisions.perSkill[skill.name], [key]: value };
  return booleanDecision && !value;
}

async function recordInteractiveDecision({
  skill, command, prompter, currentDecisions, position, total, remaining, preselected, preselectedRepeat,
}) {
  const options = skill.needs.options.map((option) => ({
    value: option,
    label: `${decisionLabel(skill, option, command)}${option === skill.needs.default ? " (default)" : ""}`,
    consequence: decisionConsequence({ skill, option, command }),
  }));
  if (remaining > 0 && prompter.isTui) {
    options.push({
      value: "repeat",
      label: `Same answer for the remaining ${remaining} skill${plural(remaining)}`,
      repeat: true,
    });
  }
  const question = decisionQuestion(skill, command);
  const answer = await prompter.choose(prompter.isTui ? question : `${skill.name}: ${question}`, options, {
    initial: preselected ?? skill.needs.default,
    initialRepeat: preselectedRepeat,
    title: `Decision ${position} of ${total} · ${skill.name}`,
    lines: decisionLines(skill, command),
    repeatCount: remaining,
  });
  if (answer === BACK) return { back: true };
  const value = typeof answer === "object" ? answer.value : answer;
  const declined = recordDecision({ skill, answer: value, currentDecisions });
  return { back: false, declined, answer: value, repeat: typeof answer === "object" && answer.repeat === true };
}

function skipDeclinedGates(plan, declinedNames) {
  let changed = false;
  const skills = plan.skills.map((skill) => {
    if (!declinedNames.has(skill.name.toLowerCase())) return skill;
    changed = true;
    return { ...skill, action: "skip", needs: null, exit: 1 };
  });
  if (!changed) return plan;
  const skipped = { ...plan, skills, exit: Math.max(0, ...skills.map((skill) => skill.exit)) };
  return { ...skipped, fingerprint: fingerprint(skipped, skipped.target) };
}

function applyRepeatedAnswer({ skills, answer, currentDecisions, declinedNames }) {
  for (const skill of skills) {
    const declined = recordDecision({ skill, answer, currentDecisions });
    if (declined) declinedNames.add(skill.name.toLowerCase());
  }
}

function decisionCheckpoint(state) {
  return {
    perSkill: structuredClone(state.currentDecisions.perSkill),
    declined: [...state.declinedNames],
    answered: state.answered,
  };
}

function restoreCheckpoint({ state, checkpoint, rebuild }) {
  state.currentDecisions.perSkill = structuredClone(checkpoint.perSkill);
  state.declinedNames = new Set(checkpoint.declined);
  state.answered = checkpoint.answered;
  state.current = skipDeclinedGates(rebuild(state.currentDecisions), state.declinedNames);
}

async function resolveInteractiveDecisions({ plan, prompter, rebuild, decisions, history }) {
  const state = { current: plan, answered: 0, declinedNames: new Set(), currentDecisions: structuredClone(decisions) };
  state.currentDecisions.perSkill = {};
  let preselected;
  let preselectedRepeat;
  const reopened = history.pop();
  if (reopened) {
    restoreCheckpoint({ state, checkpoint: reopened, rebuild });
    preselected = reopened.answer;
    preselectedRepeat = reopened.repeat;
  }
  const maxAttempts = Math.max(1, plan.skills.length * DECISION_ATTEMPTS_PER_SKILL);
  let attempts = 0;
  while (attempts < maxAttempts) {
    const pending = state.current.skills.filter((skill) => skill.needs && decisionKey(skill.needs.flag));
    if (pending.length === 0) return state.current;
    const skill = pending[0];
    const repeatable = ["--adopt", "--on-conflict"].includes(skill.needs.flag);
    const repeated = repeatable ? pending.slice(1).filter((candidate) => candidate.needs.flag === skill.needs.flag) : [];
    const checkpoint = decisionCheckpoint(state);
    const outcome = await recordInteractiveDecision({
      skill, command: plan.command, prompter, currentDecisions: state.currentDecisions, preselected, preselectedRepeat,
      position: state.answered + 1, total: state.answered + pending.length, remaining: repeated.length,
    });
    preselected = undefined;
    preselectedRepeat = undefined;
    if (outcome.back) {
      const previous = history.pop();
      if (!previous) return BACK;
      restoreCheckpoint({ state, checkpoint: previous, rebuild });
      preselected = previous.answer;
      preselectedRepeat = previous.repeat;
      continue;
    }
    attempts += 1;
    history.push({ ...checkpoint, answer: outcome.answer, repeat: outcome.repeat });
    state.answered += 1;
    if (outcome.declined) state.declinedNames.add(skill.name.toLowerCase());
    if (outcome.repeat) {
      applyRepeatedAnswer({
        skills: repeated, answer: outcome.answer, currentDecisions: state.currentDecisions, declinedNames: state.declinedNames,
      });
      state.answered += repeated.length;
    }
    state.current = skipDeclinedGates(rebuild(state.currentDecisions), state.declinedNames);
  }
  return state.current;
}

function reportUnknownSkills(plan, context, reporter) {
  const unknown = plan.skills.filter((skill) => skill.needs?.flag === "--skill" && skill.reason === "unknown skill");
  if (!unknown.length) return;
  const available = context.scan.map((skill) => skill.name).sort().join(", ") || "none";
  reporter.error(`Unknown skill: ${unknown.map((skill) => skill.name).join(", ")}. Available skills: ${available}`);
}

function verifyPlanId(plan, flags) {
  if (flags.planId && plan.fingerprint.toLowerCase() !== flags.planId.toLowerCase()) {
    throw new CliError(3, "Plan id does not match the current plan; re-plan before applying.");
  }
}

function resultWithSetup(result, setup) {
  return { ...result, setup, notices: [...(result.notices ?? [])] };
}

function positionedSetupPrompt(ask, stepIds) {
  return (payload) => {
    const index = stepIds.indexOf(payload.step.id);
    return ask({
      ...payload,
      setupIndex: index < 0 ? 1 : index + 1,
      setupCount: Math.max(1, stepIds.length),
    });
  };
}

async function removeSetup({ plan, context, flags, env, interactive, prompter }) {
  const setup = {};
  let exit = 0;
  let externalChanged = false;
  for (const skill of plan.skills) {
    if (skill.action !== "remove") continue;
    const sourceSkill = sourceSkillNamed(context.source, skill.name);
    const previous = recordEntryNamed(context.record, skill.name)?.setup?.applied ?? {};
    const stepIds = Object.keys(previous);
    const prompted = new Set();
    const positioned = interactive ? positionedSetupPrompt(prompter.ask, stepIds) : null;
    const ask = flags.leaveSetup ? async () => "leave" : interactive ? (payload) => {
      prompted.add(payload.step.id);
      return positioned(payload);
    } : null;
    const outcome = await runSetup({
      skill: skill.name, sourceSkill, entry: recordEntryNamed(context.record, skill.name), mode: "remove",
      target: context.target.skillsDir, configDir: context.target.configDir, env, ask,
    });
    setup[skill.name] = outcome;
    exit = Math.max(exit, outcome.exit);
    if (outcome.external.some((step) => step.status === "gone" && previous[step.id] && prompted.has(step.id))) {
      externalChanged = true;
    }
    if (outcome.exit === 2) break;
  }
  return { setup, exit, externalChanged };
}

function planWithRemoveSetupNeeds(plan, setup) {
  let changed = false;
  const skills = plan.skills.map((skill) => {
    if (setup[skill.name]?.exit !== 2) return skill;
    changed = true;
    return {
      ...skill,
      exit: 2,
      needs: {
        flag: "--leave-setup",
        question: "Leave external setup registered while removing managed files?",
        options: ["leave-setup"],
        default: "leave-setup",
      },
    };
  });
  if (!changed) return plan;
  return { ...plan, skills, exit: Math.max(0, ...skills.map((skill) => skill.exit)) };
}

function setupMode(skill, result) {
  if (result?.status === "applied") return skill.action === "hold" ? "held" : "applied";
  if (result?.status !== "skipped") return null;
  if (skill.action === "hold" && !skill.needs) return "held";
  if (skill.action === "none" && skill.reason === "up to date") return "applied";
  return null;
}

function mergeSetup(record, skill, outcome) {
  if (!Object.keys(outcome.applied).length && !Object.keys(outcome.declined).length) return record;
  const next = structuredClone(record);
  const key = findRecordKey({ record: next, name: skill, caseInsensitive: true });
  const entry = key === null ? undefined : next.skills[key];
  if (!entry) return record;
  entry.setup ??= { applied: {}, declined: {} };
  entry.setup.applied = { ...entry.setup.applied, ...outcome.applied };
  entry.setup.declined = { ...entry.setup.declined, ...outcome.declined };
  return next;
}

function hasPresetExample(sourceSkill) {
  return Object.keys(sourceSkill.files).some((relativePath) => {
    return foldKey(relativePath, true) === foldKey("assets/preset.example.md", true);
  });
}

function hasPresets(target, skill) {
  try {
    return fs.readdirSync(path.join(target, skill, "presets")).length > 0;
  } catch (error) {
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

async function installSetup({ plan, applied, context, env, interactive, prompter }) {
  const setup = {};
  let record = applied.record;
  let exit = 0;
  let externalChanged = false;
  const notices = [];
  for (const skill of plan.skills) {
    const result = applied.results.find((candidate) => candidate.name === skill.name);
    const mode = setupMode(skill, result);
    const sourceSkill = sourceSkillNamed(context.source, skill.name);
    if (!mode || !sourceSkill) continue;
    const stepIds = (sourceSkill.setup?.steps ?? []).filter((step) => step.type === "external").map((step) => step.id);
    const prompted = new Set();
    const positioned = interactive ? positionedSetupPrompt(prompter.ask, stepIds) : null;
    const ask = interactive ? (payload) => {
      prompted.add(payload.step.id);
      return positioned(payload);
    } : null;
    const previous = recordEntryNamed(context.record, skill.name)?.setup?.applied ?? {};
    const outcome = await runSetup({
      skill: skill.name, sourceSkill, entry: recordEntryNamed(record, skill.name), mode,
      target: context.target.skillsDir, configDir: context.target.configDir, env, ask,
    });
    if (Object.keys(outcome.applied).some((step) => prompted.has(step) && outcome.applied[step] !== previous[step])) {
      externalChanged = true;
    }
    setup[skill.name] = outcome;
    exit = Math.max(exit, outcome.exit);
    const nextRecord = mergeSetup(record, skill.name, outcome);
    if (nextRecord !== record) {
      writeRecord(context.target.skillsDir, nextRecord);
      record = nextRecord;
    }
    if (hasPresetExample(sourceSkill) && !hasPresets(context.target.skillsDir, skill.name)) {
      notices.push(`${skill.name}: copy assets/preset.example.md to presets/<name>.md`);
    }
  }
  return { setup, record, exit, notices, externalChanged };
}

function finalExit({ plan, applyExit, setupExit, interrupted }) {
  if (interrupted) return 130;
  const pending = Math.max(0, ...plan.skills
    .filter((skill) => skill.action === "hold" || skill.action === "skip")
    .map((skill) => skill.exit));
  return Math.max(applyExit, setupExit, pending);
}

function commandNotices({ command, env, results, plan }) {
  const applied = results.filter((result) => result.status === "applied");
  const notices = applied.length ? [RESTART_NOTICE, RECONNECT_NOTICE] : [];
  if (command !== "remove") return notices;
  for (const result of applied) {
    const skill = plan.skills.find((candidate) => candidate.name.toLowerCase() === result.name.toLowerCase());
    const externalState = resolveExternalState({ setup: { externalState: skill?.externalState ?? [] }, env });
    for (const entry of externalState) {
      notices.push(`External state left untouched: ${entry.path} (${entry.note})`);
    }
  }
  return notices;
}

function rejectOnConflict({ command, flags }) {
  if (flags.onConflict && !ON_CONFLICT_COMMANDS.includes(command)) {
    throw new CliError(2, "--on-conflict requires install, update, or restore.");
  }
}

function validateCommandFlags({ command, flags, interactive }) {
  if (command !== "restore" && (flags.prune || flags.snapshot || flags.allowCrossVersion || flags.olderThan || flags.includePinned)) {
    throw new CliError(2, "Saved-copy options (--snapshot, --prune, --older-than, --include-pinned) require restore.");
  }
  if (command === "restore" && flags.prune && flags.snapshot) throw new CliError(2, "Use either --prune or --snapshot.");
  if (command === "restore" && flags.prune && flags.planId) throw new CliError(2, "--plan-id does not apply to deleting saved copies.");
  if (command === "restore" && !interactive && !flags.snapshot && !flags.prune) {
    throw new CliError(2, "restore requires --snapshot <id> in non-interactive mode.");
  }
  if (command !== "remove" && flags.leaveSetup) throw new CliError(2, "--leave-setup requires remove.");
  rejectOnConflict({ command, flags });
  if (!["install", "update"].includes(command) && flags.repair) throw new CliError(2, "--repair requires install or update.");
  if (!["check", "update"].includes(command) && flags.remote) throw new CliError(2, "--remote requires check or update.");
  if (!["check", "update", "install", "configure"].includes(command) && flags.source) {
    throw new CliError(2, "--source requires check, update, install, or configure.");
  }
  if (command !== "configure" && flags.preset) throw new CliError(2, "--preset requires configure.");
  if (command === "check" && flags.apply) throw new CliError(2, "check does not accept --apply.");
}

async function runPrune({ context, flags, interactive, prompter, reporter }) {
  if (flags.olderThan === undefined || !Number.isFinite(Number(flags.olderThan)) || Number(flags.olderThan) < 0) {
    throw new CliError(2, "--prune requires a non-negative --older-than <days> value.");
  }
  if (flags.includePinned && interactive) {
    const confirmed = await prompter.confirm("Also delete old saved copies that are kept until you delete them?", { back: false });
    if (confirmed !== true) throw new CliError(2, "Saved copies kept until you delete them were not deleted; confirmation is required.");
  }
  const cutoff = Date.now() - Number(flags.olderThan) * MILLISECONDS_PER_DAY;
  const candidates = listSnapshots(context.target.stateDir).filter((snapshot) => {
    return Date.parse(snapshot.created_at) < cutoff && (!snapshot.pinned || flags.includePinned);
  });
  const plan = {
    command: "restore", target: context.target.skillsDir,
    source: { commit: context.source.commit, dirty: context.source.dirty },
    fingerprint: "prune", skills: [], exit: candidates.length ? 1 : 0,
    prune: { olderThanDays: Number(flags.olderThan), includePinned: Boolean(flags.includePinned), candidates: candidates.map(publicSnapshot) },
  };
  if (!interactive && !flags.apply) {
    reporter.plan(plan);
    return plan.exit;
  }
  if (interactive) {
    const reviewed = await prompter.reviewPlan(plan);
    if (reviewed === BACK) return BACK;
    const confirmed = await prompter.confirm(`Delete ${savedCopiesText(candidates.length)}?`, { back: false, tone: "warn" });
    if (confirmed !== true) {
      if (reporter.json) reporter.plan(plan);
      else await prompter.showResult(null);
      return plan.exit;
    }
  }
  const removed = pruneSnapshots({
    stateDir: context.target.stateDir,
    olderThanDays: Number(flags.olderThan),
    includePinned: Boolean(flags.includePinned),
  });
  const result = { results: [], removed: removed.map(publicSnapshot), exit: 0 };
  await reportCommandResult({ interactive, reporter, prompter, plan, result });
  return 0;
}

function publicSnapshot(snapshot) {
  const { dir, record, ...value } = snapshot;
  return value;
}

function publicPlan(plan) {
  return {
    ...plan,
    skills: plan.skills.map(({ restoreRecord, ...skill }) => ({
      ...skill,
      snapshots: skill.snapshots.map(({ record, ...snapshot }) => snapshot),
    })),
  };
}

function hasEdits(entry, scanSkill) {
  if (!entry || !scanSkill?.disk) return false;
  const caseInsensitive = defaultCaseInsensitive();
  const disk = new Map(Object.entries(scanSkill.disk.files).map(([relativePath, hash]) => {
    return [foldKey(relativePath, caseInsensitive), hash];
  }));
  return Object.entries(entry.files).some(([relativePath, hash]) => {
    return disk.get(foldKey(relativePath, caseInsensitive)) !== hash;
  });
}

function pendingSetup(entry, sourceSkill) {
  if (!entry || !sourceSkill) return [];
  return sourceSkill.setup.steps
    .filter((step) => step.type === "external")
    .filter((step) => !entry.setup?.applied?.[step.id] && !entry.setup?.declined?.[step.id])
    .map((step) => step.id);
}

function statusDocument({ target, source, recordRead, scan }) {
  const snapshots = listSnapshots(target.stateDir).map(publicSnapshot);
  const skills = scan.map((skill) => {
    const entry = skill.entry ?? null;
    return {
      name: skill.name,
      state: skill.state,
      version: { installed: entry?.version ?? null, source: skill.source?.version ?? null },
      held: Boolean(entry?.held),
      hold: entry?.held ?? null,
      retired: skill.state === "retired",
      edited: hasEdits(entry, skill),
      incomplete: entry?.incomplete ?? null,
      pendingSetup: pendingSetup(entry, skill.source),
      snapshots: snapshots.filter((snapshot) => snapshot.skill.toLowerCase() === skill.name.toLowerCase()),
      errors: [...(skill.source?.errors ?? [])],
    };
  });
  return {
    command: "status", target: target.skillsDir,
    source: { commit: source.commit, dirty: source.dirty },
    record: {
      status: recordRead.status,
      schema: recordRead.record?.schema ?? null,
      installer: recordRead.record?.installer ?? null,
    },
    skills,
    snapshots,
    snapshotBytes: snapshotDiskUse(target.stateDir),
  };
}

async function runStatus({ target, reporter, prompter, menuLoop }) {
  const recordRead = readRecord(target.skillsDir);
  if (!["absent", "ok"].includes(recordRead.status)) throw new CliError(3, recordRead.error ?? "Record cannot be read.");
  const record = usableRecord(recordRead);
  const source = loadSource({ repoRoot: REPOSITORY_ROOT });
  if (source.errors.length) throw new CliError(3, source.errors.join("; "));
  reportInvalidSkills(source, reporter);
  const scan = scanTarget({ target: target.skillsDir, record, source });
  const status = statusDocument({ target, source, recordRead, scan });
  if (menuLoop) return await prompter.reviewStatus(status) === QUIT ? 0 : new MenuReturn(0);
  if (prompter && !reporter.json) await prompter.showStatus(status);
  else reporter.status(status);
  return 0;
}

function readCommandRecord(target) {
  const recordRead = readRecord(target.skillsDir);
  if (!["absent", "ok"].includes(recordRead.status)) throw new CliError(3, recordRead.error ?? "Record cannot be read.");
  return usableRecord(recordRead);
}

async function runCheck({ flags, env, cwd, reporter, prompter, menuLoop, signal }) {
  validateCommandFlags({ command: "check", flags, interactive: false });
  const target = prepareReadTarget({ flags, env, cwd });
  const record = readCommandRecord(target);
  const names = managedNames({ record, selection: flags.skill });
  const comparison = await runVersionsPhase(
    { reporter, prompter },
    `Checking ${versionSource(flags, cwd)} for new versions...`,
    () => compareVersions({
      target: target.skillsDir,
      names,
      record,
      sourcePath: flags.source ? path.resolve(cwd, flags.source) : undefined,
      url: flags.remote ?? DEFAULT_REMOTE_URL,
      env,
      installerVersion: INSTALLER_VERSION,
      signal,
    }),
  );
  const exit = comparison.skills.some((skill) => skill.changed && skill.status !== "downgrade") ? 1 : 0;
  if (!prompter?.showVersions || reporter.json) {
    reporter.check(comparison);
    return exit;
  }
  const answer = await prompter.showVersions(renderVersions(comparison), { backToMenu: menuLoop });
  return menuLoop && answer !== QUIT ? new MenuReturn(exit) : exit;
}

async function runConfigure({ flags, env, cwd, reporter, prompter, interactive }) {
  validateCommandFlags({ command: "configure", flags, interactive });
  const target = prepareReadTarget({ flags, env, cwd });
  fs.accessSync(target.skillsDir, fs.constants.W_OK);
  const record = readCommandRecord(target);
  let name = flags.configureSkill;
  if (!name && !interactive) throw new CliError(2, "configure requires exactly one <skill> argument.");
  if (!name) {
    const installed = Object.keys(record.skills);
    if (installed.length === 0) throw new CliError(2, "configure requires an installed skill.");
    const stepName = `${SKILL_OPTION[0].toUpperCase()}${SKILL_OPTION.slice(1)}`;
    name = await prompter.choose("Choose a skill to configure.", installed, { initial: installed[0], stepName });
    if (name === BACK) return BACK;
  }
  const source = loadSource({ repoRoot: flags.source ? path.resolve(cwd, flags.source) : REPOSITORY_ROOT });
  if (source.errors.length) throw new CliError(3, source.errors.join("; "));
  reportInvalidSkills(source, reporter);
  const outcome = configureSkill({
    source,
    record,
    target: target.skillsDir,
    name,
    preset: flags.preset,
  });
  if (outcome.document.created && prompter?.showNotice && !reporter.json) await prompter.showNotice(outcome.document.preset);
  else reporter.configure(outcome.document);
  if (outcome.error) reporter.error(outcome.error);
  return outcome.exit;
}

async function chooseInteractiveSnapshot({ flags, target, prompter, previous }) {
  if (flags.snapshot) return flags.snapshot;
  const snapshots = listSnapshots(target.stateDir);
  if (!snapshots.length) return undefined;
  const ids = snapshots.map((snapshot) => ({
    value: `${snapshot.skill}/${snapshot.id}`,
    label: `${snapshot.skill}/${snapshot.id}`,
    consequence: `${snapshot.created_at} · ${snapshot.bytes} bytes${snapshot.pinned ? ` · ${KEPT_COPY_NOTE}` : ""}`,
  }));
  return prompter.choose("Choose a saved copy to restore.", ids, { initial: previous ?? ids[0].value, stepName: "Saved copy" });
}

async function reportCommandResult({ interactive, reporter, prompter, plan, result, externalChanged = false }) {
  if (interactive && !reporter.json && prompter.isTui) {
    await prompter.showResult(result, plan, { externalChanged });
    return;
  }
  const configureHint = interactive ? undefined : cliConfigureHint;
  reporter.plan(plan, result, { includePlan: !interactive, externalChanged, configureHint });
}

function cleanupInterruptedNewDirectories({ plan, context }) {
  for (const skill of plan.skills) {
    const original = context.scan.find((candidate) => candidate.name.toLowerCase() === skill.name.toLowerCase());
    if (!["absent", "missing"].includes(original?.state)) continue;
    removeEmptyDirs(path.join(context.target.skillsDir, skill.name), context.target.skillsDir);
  }
}

async function applyConfirmedPlan({ options, context, plan }) {
  const { command, flags, env, interactive, prompter, reporter, signal, onOp } = options;
  if (signal?.aborted) return 130;
  options.onApplyStart?.();
  let setup = {};
  let setupExit = 0;
  let externalChanged = false;
  if (command === "remove") {
    const outcome = await removeSetup({ plan, context, flags, env, interactive, prompter });
    setup = outcome.setup;
    setupExit = outcome.exit;
    externalChanged = outcome.externalChanged;
    if (setupExit === 2) {
      plan = planWithRemoveSetupNeeds(plan, setup);
      const result = { results: [], setup, exit: 2, notices: [] };
      await reportCommandResult({ interactive, reporter, prompter, plan, result });
      return 2;
    }
  }
  await reportPhase({ reporter, prompter }, "Checking files...", "Applying");
  const progress = (event) => {
    onOp(event);
    if (interactive) prompter.progress(event);
  };
  const applied = await applyPlan({
    plan,
    target: context.target.skillsDir,
    stateDir: context.target.stateDir,
    record: context.record,
    source: context.source,
    signal,
    onOp: progress,
  });
  if (applied.interrupted) cleanupInterruptedNewDirectories({ plan, context });
  let result = resultWithSetup(applied, setup);
  if (["install", "update"].includes(command) && !applied.interrupted) {
    const outcome = await installSetup({ plan, applied, context, env, interactive, prompter });
    const { externalChanged: changed, ...outcomeResult } = outcome;
    result = { ...result, ...outcomeResult, notices: [...result.notices, ...outcome.notices] };
    externalChanged = changed;
    setupExit = outcome.exit;
  }
  result.notices.push(...commandNotices({ command, env, results: result.results, plan }));
  result.exit = finalExit({ plan, applyExit: applied.exit, setupExit, interrupted: applied.interrupted || signal?.aborted });
  options.onResult?.(result);
  await reportCommandResult({ interactive, reporter, prompter, plan, result, externalChanged });
  return result.exit;
}

function emptyUpdatePlan({ context }) {
  return buildInstallPlan({
    command: "update",
    scan: [],
    source: context.source,
    record: { record: emptyRecord() },
    selection: "*",
    target: context.target.skillsDir,
    stateDir: context.target.stateDir,
  });
}

async function runWriteCommand(options) {
  const { command, env, cwd, interactive, prompter, reporter, signal } = options;
  let { flags } = options;
  let updateComparison = null;
  let updateComparisonDeferred = false;
  validateCommandFlags({ command, flags, interactive });
  const target = await prepareWriteTarget({ flags, env, cwd, interactive, prompter });
  const lock = await lockForWrite({ target, flags, command, interactive, prompter, reporter });
  try {
    const resolveSource = command === "update" ? async ({ record }) => {
      const names = managedNames({ record, selection: flags.skill });
      return runVersionsPhase(
        { reporter, prompter },
        `Checking ${versionSource(flags, cwd)} for new versions...`,
        async () => {
          updateComparison = await compareVersions({
            target: target.skillsDir,
            names,
            record,
            sourcePath: flags.source ? path.resolve(cwd, flags.source) : undefined,
            url: flags.remote ?? DEFAULT_REMOTE_URL,
            env,
            installerVersion: INSTALLER_VERSION,
            signal,
          });
          return sourceForUpdate({ target: target.skillsDir, comparison: updateComparison, env, signal });
        },
      );
    } : null;
    const context = await loadWriteContext({ target, flags, interactive, prompter, reporter, env, cwd, resolveSource });
    if (updateComparison) {
      reporter.setUpdate(updateComparison);
      const tuiSummary = interactive && !reporter.json && prompter.showVersions;
      const names = changedNames(updateComparison);
      if (tuiSummary) {
        const reviewed = await prompter.showVersions(renderVersions(updateComparison), { review: names.length > 0 });
        if (reviewed === BACK) return BACK;
      }
      flags = { ...flags, skill: names.join(","), all: false };
      if (names.length === 0) {
        if (!tuiSummary) reporter.plan(emptyUpdatePlan({ context }));
        return 0;
      }
    }
    if (flags.prune) return await runPrune({ context, flags, interactive, prompter, reporter });
    let previousSelection = null;
    let previousSnapshot;
    let selection;
    let resumeAtSnapshot = false;
    selectionLoop: while (true) {
      if (!resumeAtSnapshot) {
        selection = await selectionFrom({
          flags, interactive, prompter, scan: context.scan, command, previousSelection,
        });
        if (selection === BACK) return BACK;
        previousSelection = selection;
      }
      resumeAtSnapshot = false;
      if (command === "remove" && !interactive && selection === null) {
        throw new CliError(2, "remove requires --skill or --all.");
      }
      const pickedSnapshot = command === "restore" && !flags.snapshot;
      let planFlags = flags;
      if (command === "restore") {
        const snapshot = await chooseInteractiveSnapshot({ flags, target, prompter, previous: previousSnapshot });
        if (snapshot === BACK) continue;
        previousSnapshot = snapshot;
        planFlags = { ...flags, snapshot };
      }
      const busy = busyResults({ command, flags: planFlags, selection, context, env, cwd });
      const rebuild = (decisions) => makePlan({ command, context, selection, flags: planFlags, busy, decisions });
      const decisions = decisionsFrom(flags);
      const decisionHistory = [];
      decisionLoop: while (true) {
        let plan = rebuild(decisions);
        const hadDecisions = plan.skills.some((skill) => skill.needs && decisionKey(skill.needs.flag));
        if (interactive) plan = await resolveInteractiveDecisions({ plan, prompter, rebuild, decisions, history: decisionHistory });
        if (plan === BACK) {
          resumeAtSnapshot = pickedSnapshot;
          continue selectionLoop;
        }
        reportUnknownSkills(plan, context, reporter);
        verifyPlanId(plan, flags);
        if (!interactive && !flags.apply) {
          if (command !== "remove") {
            reporter.plan(plan);
            return plan.exit;
          }
          const outcome = await removeSetup({ plan, context, flags, env, interactive, prompter });
          plan = planWithRemoveSetupNeeds(plan, outcome.setup);
          const exit = Math.max(plan.exit, outcome.exit);
          reporter.plan(plan, { results: [], setup: outcome.setup, exit, notices: [] });
          return exit;
        }
        if (plan.exit >= 2) {
          if (interactive && !reporter.json && prompter.isTui) {
            const returnToPicker = ["install", "remove", "restore"].includes(command);
            const answer = await prompter.showBlocked(blockedLines(plan), { returnToPicker });
            if (answer === QUIT || !returnToPicker) return 2;
            flags = { ...flags, skill: undefined, all: false, snapshot: undefined };
            previousSelection = null;
            previousSnapshot = undefined;
            continue selectionLoop;
          }
          reporter.plan(plan);
          return 2;
        }
        if (!interactive) return applyConfirmedPlan({ options, context, plan });
        const plannedWork = hasPlannedWork(plan);
        const setupOnly = !plannedWork && hasRecheckableInstallSetup(plan, context);
        reviewLoop: while (true) {
          if (updateComparison && !updateComparisonDeferred) {
            prompter.deferOutput(renderVersions(updateComparison));
            updateComparisonDeferred = true;
          }
          const reviewed = await prompter.reviewPlan(plan);
          if (reviewed === BACK) {
            if (hadDecisions) continue decisionLoop;
            resumeAtSnapshot = pickedSnapshot;
            continue selectionLoop;
          }
          if (!plannedWork && !setupOnly) {
            if (reporter.json) reporter.plan(plan, null, { includePlan: false });
            else {
              const result = {
                results: plan.skills
                  .filter((skill) => ["hold", "skip"].includes(skill.action) || skill.exit > 0)
                  .map((skill) => ({ name: skill.name, status: "skipped" })),
                notices: ["Nothing to apply."],
                exit: plan.exit,
              };
              options.onResult?.(result);
              await prompter.showResult(result, plan);
            }
            return plan.exit;
          }
          if (plannedWork) {
            const confirmed = await prompter.confirm("Apply this plan?", { plan });
            if (confirmed === BACK) continue reviewLoop;
            if (!confirmed) {
              if (reporter.json) reporter.plan(plan, null, { includePlan: false });
              else await prompter.showResult(null);
              return plan.exit;
            }
          }
          return applyConfirmedPlan({ options, context, plan });
        }
      }
    }
  } finally {
    lock.release();
  }
}

function hasPlannedWork(plan) {
  return plan.skills.some((skill) => Boolean(
    skill.unlink || skill.ops.length || skill.snapshots.length || skill.pending
    || skill.record !== "keep" || skill.removeEmptyDir || skill.migrateFrom
  ));
}

function hasRecheckableInstallSetup(plan, context) {
  if (plan.command !== "install") return false;
  return plan.skills.some((skill) => {
    if (skill.action !== "none" || skill.reason !== "up to date") return false;
    const sourceSkill = sourceSkillNamed(context.source, skill.name);
    const entry = recordEntryNamed(context.record, skill.name);
    return sourceSkill?.setup.steps.some((step) => {
      return step.type === "external" && !entry?.setup?.declined?.[step.id];
    }) ?? false;
  });
}

function interruptionMessage(applyStarted) {
  return applyStarted ? STOPPED_MESSAGE : QUIT_MESSAGE;
}

function printPlainEnding({ prompter, json, exitCode, applyStarted, failed, stdout }) {
  if (!prompter && !json && failed) stdout.write(`Exit: ${exitCode}\n`);
  if (!prompter || json || exitCode !== 130) return;
  stdout.write(`${interruptionMessage(applyStarted)}\n`);
}

function printTuiEnding({ tui, exitCode, applyStarted, skippedSkills, errorMessage, env, stdout }) {
  const lines = exitCode === 130 || errorMessage !== null ? tui.deferredSummary() : tui.summary();
  if (exitCode === 130) lines.push(interruptionMessage(applyStarted));
  const palette = createPalette(colorEnabled({ env, stream: stdout }));
  const output = lines.map((line) => {
    if (typeof line === "string") return line;
    return palette[line.tone]?.(line.text) ?? line.text;
  });
  if (output.length) stdout.write(`${output.join("\n")}\n`);
  const tone = exitCode === 0 ? "ok" : exitCode === 1 ? "warn" : "error";
  const reason = exitCode === 1 && skippedSkills ? ` (${skippedSkills} skill${plural(skippedSkills)} skipped)` : "";
  stdout.write(`${palette[tone](`Exit: ${exitCode}${reason}`)}\n`);
}

function printEnding(options) {
  if (!options.tui) {
    printPlainEnding(options);
    return;
  }
  printTuiEnding(options);
}

function flushMenuError({ lastError, lastExit, exitCode, stderr }) {
  if (lastError === null || exitCode !== lastExit) return null;
  stderr.write(`Error: ${lastError}\n`);
  return lastError;
}

function menuState({ target, source }) {
  const recordRead = readRecord(target.skillsDir);
  const hasSnapshots = listSnapshots(target.stateDir).length > 0;
  if (!["absent", "ok"].includes(recordRead.status)) {
    return { hasSnapshots, counts: null, recordProblem: recordRead.error ?? "record cannot be read" };
  }
  const scan = scanTarget({ target: target.skillsDir, record: usableRecord(recordRead), source });
  return {
    hasSnapshots,
    recordProblem: null,
    counts: {
      available: scan.filter((skill) => skill.source).length,
      installed: scan.filter((skill) => skill.entry).length,
      untracked: scan.filter((skill) => skill.state === "unmanaged").length,
    },
  };
}

function chooseCommand({ flags, env, cwd, prompter, source, lastExit }) {
  if (prompter.isTui) {
    const target = prepareReadTarget({ flags, env, cwd });
    prompter.setContext(menuState({ target, source }));
  }
  return prompter.selectCommand({ quitValue: lastExit === null ? undefined : QUIT });
}

async function menuReturnAfterError({ error, menuLoop, prompter, signal }) {
  if (!menuLoop || signal.aborted || !(error instanceof CliError)) throw error;
  if (await prompter.showError(error.message) === QUIT) throw error;
  return new MenuReturn(error.exit, error.message);
}

async function runCommand({ command, parsed, ...context }) {
  const { env, cwd, reporter, prompter, interactive, menuLoop, signal } = context;
  if (command === "check") return runCheck({ flags: parsed.flags, env, cwd, reporter, prompter, menuLoop, signal });
  if (command === "configure") {
    return runConfigure({ flags: parsed.flags, env, cwd, reporter, prompter, interactive });
  }
  if (command === "status") {
    if (parsed.flags.apply) throw new CliError(2, "status is read-only and does not accept --apply.");
    rejectOnConflict({ command, flags: parsed.flags });
    const target = prepareReadTarget({ flags: parsed.flags, env, cwd });
    return runStatus({ target, reporter, prompter, menuLoop });
  }
  const exit = await runWriteCommand({ command, flags: parsed.flags, ...context });
  if (exit === BACK || exit instanceof MenuReturn) return exit;
  return signal.aborted ? 130 : exit;
}

export async function main(argv = process.argv.slice(2), options = {}) {
  const {
    env = process.env, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr,
    cwd = process.cwd(), signal, onOp = () => {}, prompterOptions = {},
  } = options;
  if (argv.includes("--help") || argv.includes("-h")) {
    stdout.write(helpText());
    return 0;
  }
  const reporter = createReporter({
    stdout,
    stderr,
    json: argv.includes("--json") || argv.some((arg) => arg.startsWith("--json=")),
    env,
  });
  let prompter = null;
  let menuSource = null;
  let exitCode = 0;
  let applyStarted = false;
  let skippedSkills = 0;
  let lastExit = null;
  let lastError = null;
  let failed = false;
  const controller = new AbortController();
  const finish = (code) => {
    exitCode = code;
    return code;
  };
  const abort = () => controller.abort();
  const forwardSignal = signal ? () => signal.addEventListener("abort", abort, { once: true }) : null;
  if (signal?.aborted) controller.abort();
  else forwardSignal?.();
  process.on("SIGINT", abort);
  try {
    checkNodeVersion();
    if (argv[0] === "sandbox") {
      return finish(await runSandbox({
        argv: argv.slice(1),
        env,
        io: { stdin, stdout, stderr },
        installerPath: INSTALLER_PATH,
      }));
    }
    const parsed = parseArguments(argv);
    if (parsed.flags.version) {
      stdout.write(`${INSTALLER_VERSION}\n`);
      return finish(0);
    }
    const interactive = Boolean(stdin.isTTY) && !parsed.flags.apply;
    if (interactive) {
      const prompterSettings = {
        ...prompterOptions, stdin, stdout, env, signal: controller.signal, onInterrupt: abort,
      };
      const plainRequested = parsed.flags.noTui || NO_TUI_VALUES.includes(env.SKILLS_NO_TUI?.toLowerCase());
      const useTui = !parsed.flags.json && !plainRequested && tuiSupported({ env, stdin, stdout });
      prompter = useTui ? createTuiPrompter(prompterSettings) : createPrompter(prompterSettings);
      if (prompter.isTui) reporter.deferOutput(prompter.deferOutput);
      const target = prepareReadTarget({ flags: parsed.flags, env, cwd });
      menuSource = loadSource({ repoRoot: REPOSITORY_ROOT });
      prompter.setContext({
        target: target.skillsDir,
        source: menuSource.commit ?? "unknown",
        sourceDirty: menuSource.dirty,
        sandboxId: env.SKILLS_SANDBOX_ID,
      });
    }
    let requestedCommand = parsed.command;
    let showInitialStatus = requestedCommand === null && interactive && !prompter.isTui;
    while (true) {
      if (showInitialStatus) {
        const target = prepareReadTarget({ flags: parsed.flags, env, cwd });
        await runStatus({ target, reporter, prompter });
        showInitialStatus = false;
      }
      const menuLoop = requestedCommand === null && Boolean(prompter?.isTui);
      const command = requestedCommand ?? (interactive
        ? await chooseCommand({ flags: parsed.flags, env, cwd, prompter, source: menuSource, lastExit })
        : "status");
      if (command === QUIT) return finish(lastExit);
      prompter?.setContext({ command });
      if (command === "sandbox") {
        prompter?.close();
        prompter = null;
        return finish(await runSandbox({
          argv: [], env, io: { stdin, stdout, stderr }, installerPath: INSTALLER_PATH,
        }));
      }
      let outcome;
      try {
        outcome = await runCommand({
          command, parsed, env, cwd, reporter, prompter, interactive, menuLoop,
          signal: controller.signal,
          onOp,
          onApplyStart: () => { applyStarted = true; },
          onResult: (result) => {
            skippedSkills = skippedSkillCount(result);
          },
        });
      } catch (error) {
        outcome = await menuReturnAfterError({ error, menuLoop, prompter, signal: controller.signal });
      }
      if (outcome !== BACK) lastError = null;
      if (outcome instanceof MenuReturn) {
        lastExit = outcome.exit;
        lastError = outcome.errorMessage;
      }
      if (outcome instanceof MenuReturn || outcome === BACK) {
        requestedCommand = null;
        continue;
      }
      return finish(outcome);
    }
  } catch (error) {
    if (controller.signal.aborted) return finish(130);
    failed = true;
    reporter.error(error instanceof Error ? error.message : String(error));
    if (error instanceof InvalidAnswerError) return finish(2);
    if (error instanceof CliError) return finish(error.exit);
    return finish(Number.isInteger(error?.exit) ? error.exit : 3);
  } finally {
    process.removeListener("SIGINT", abort);
    signal?.removeEventListener("abort", abort);
    const tui = prompter?.isTui ? prompter : null;
    prompter?.close();
    const errorMessage = reporter.flushError() ?? flushMenuError({ lastError, lastExit, exitCode, stderr });
    printEnding({
      tui, prompter, json: reporter.json, exitCode, applyStarted, skippedSkills, errorMessage, failed, env, stdout,
    });
  }
}
