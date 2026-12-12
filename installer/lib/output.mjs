import { currentShellCommands, wrapCommand } from "./shell-command.mjs";
import { installerNotice } from "./update.mjs";
import { colorEnabled, createPalette } from "./tui/color.mjs";
import { renderTable } from "./tui/render.mjs";
import { RECONNECT_NOTICE, RESTART_NOTICE } from "../targets/claude-code.mjs";

export const QUIT_MESSAGE = "Quit. Nothing was changed.";
export const STOPPED_MESSAGE = "Stopped. Nothing is left half-written.";
export const SKILL_LABEL = "Skills".slice(0, -1);

export const STATE_WORDS = {
  absent: "not installed",
  unmanaged: "on disk, not tracked",
  clean: "installed",
  edited: "installed, you edited it",
  held: "update skipped (your changes kept)",
  missing: "installed, files missing",
  incomplete: "install unfinished",
  invalid: "source invalid",
  retired: "no longer offered",
  linked: "linked folder",
};
export const ACTION_LABELS = { adopt: "take over", hold: "update skipped", none: "leave" };
export const KEPT_COPY_NOTE = "kept until you delete it";
export const NEW_VERSION_WAITING = "new version waiting";
export const YOURS_NOTE = "yours, never overwritten";
export const EXTRA_NOTE = "not part of the skill, left alone";
const INTERRUPTED_ERROR = "Interrupted before apply.";
const RESULT_WORDS = { held: "update skipped (your changes kept)", interrupted: "stopped" };
const REASON_WORDS = new Map([
  ["only managed skills can be removed", "only skills installed by this tool can be removed"],
  ["folder missing; drop managed record entry", "folder missing · drop the install record entry"],
  ["held; upstream unchanged", "update skipped (your changes kept) · no new version"],
  ["install released files", "install the source files"],
  ["left unmanaged", "left on disk, not tracked"],
  ["repair from released files", "repair from the source files"],
  ["adopt existing folder", "take over the existing folder"],
  ["apply released files", "apply the source files"],
  ["keep local files", "update skipped (your changes kept)"],
  ["remove managed files", "remove the files this tool installed"],
  ["snapshot already restored", "saved copy already restored"],
  ["snapshot required", "saved copy required"],
  ["snapshot not found", "saved copy not found"],
  ["unknown skill or snapshot", "unknown skill or saved copy"],
  ["linked", "linked folder"],
  ["busy", "skill is busy"],
  ["downgrade", "older than the installed version"],
  ["major upgrade", "new major version"],
  ["snapshot", "before take over"],
  ["adopt", "before take over"],
  ["repair", "before repair"],
  ["save-mine", "before update"],
  ["override", "before the new version replaced them"],
  ["pending resolved", "new version waiting, resolved"],
  ["pending replacement", "new version waiting"],
  ["remove", "before remove"],
  ["remove restore target exists", "the skill is already in your skills folder"],
  ["keep existing skill", "kept your copy, nothing restored"],
  ["remove held", "before remove"],
  ["restore", "before restore"],
]);
const QUESTION_WORDS = new Map([
  ["Snapshot and adopt this skill?", "What should happen to your copy?"],
  ["Local files conflict with upstream", "What should happen to your edited files?"],
  ["Remove requires a managed skill", "Remove requires a skill installed by this tool"],
  ["Convert the linked folder to a managed copy?", "Replace the linked folder with a copy installed by this tool?"],
  ["Choose a snapshot", "Choose a saved copy"],
  ["Restore over the existing skill?", "What should happen to your current files?"],
  ["Leave external setup registered while removing managed files?", "Leave external setup registered while removing the files this tool installed?"],
]);
const SAVED_COPY_SOURCE_WORDS = { [SKILL_LABEL.toLowerCase()]: "your files", pending: `the ${NEW_VERSION_WAITING}` };
const RESTORE_REASON = /^restore snapshot (.+)$/;

export function plural(count) {
  return count === 1 ? "" : "s";
}

export function reasonText(reason) {
  const restored = RESTORE_REASON.exec(reason);
  if (restored) return `restore saved copy ${restored[1]}`;
  return (REASON_WORDS.get(reason) ?? reason).replaceAll("; ", " · ");
}

export function skillHeading(name, action, state, reason) {
  const shown = state === action || state.startsWith(`${action} `) ? state : `${action} (${state})`;
  const repeats = new Set([action, state, shown]);
  const reasons = reasonText(reason).split(" · ").filter((part) => !repeats.has(part));
  return [`${name}: ${shown}`, ...reasons].join(" · ");
}

export function questionText(question) {
  return (QUESTION_WORDS.get(question) ?? REASON_WORDS.get(question) ?? question).replaceAll("; ", " · ");
}

export function resultErrorText(error) {
  return error === INTERRUPTED_ERROR ? STOPPED_MESSAGE : error;
}

export function resultWord(status) {
  return RESULT_WORDS[status] ?? status;
}

export function savedCopyLine(snapshot) {
  const source = SAVED_COPY_SOURCE_WORDS[snapshot.from] ?? snapshot.from;
  const count = snapshot.files.length;
  const kept = snapshot.pinned ? ` · ${KEPT_COPY_NOTE}` : "";
  return `saved copy of ${source}: ${count} file${plural(count)}${kept} · ${reasonText(snapshot.reason)}`;
}

export function pendingFilesText(count) {
  return `${NEW_VERSION_WAITING} (${count} file${plural(count)})`;
}

export function savedCopiesText(count) {
  return `${count} old saved cop${count === 1 ? "y" : "ies"}`;
}

export function skippedSkillCount(result) {
  return (result?.results ?? []).filter((item) => item.status === "skipped").length;
}

export function helpText() {
  return `Usage: skills [command] [options]

Commands:
  status                  Show what is installed and your saved copies (non-interactive default)
  check                   Check installed skills against a remote or local source
  update                  Update installed skills whose source version changed
  install                 Add skills; installed skills are pointed to update
  remove                  Remove the files this tool installed
  restore                 Put back a saved copy, or delete old saved copies
  configure <skill>       Copy a skill's preset example into its presets directory
  sandbox                 Create an isolated installer environment

Sandbox:
  --from <dir>            Seed from this skills directory
  --seed real|empty       Seed from the real target or start empty
  --upstream <dir>        Run the installer from another source checkout
  --list                  List sandboxes
  --clean <id|all>        Remove one or all sandboxes

Selection:
  --skill a,b             Select skills, case-insensitively; repeatable
  --all                   Select every known skill

Configure:
  --preset <name>         Write presets/<name>.md instead of presets/default.md

Write commands:
  -y, --apply             Execute the plan; otherwise print it without writing
  --target <dir>          Use this skills directory instead of the default target
  --json                  Emit machine-readable JSON
  --plan-id <hex>         Require the plan fingerprint to match

Install decisions:
  --on-conflict <value>   override, save-mine, or keep-mine
                          (use the new version, save my copy then update, or skip this update)
  --adopt <value>         snapshot or leave
                          (save my copy then install, or leave it as it is)
  --clean-extras          Save a copy, then remove files that are not part of the skill when taking over
  --allow-downgrade       Allow an older version
  --allow-major           Allow a major version increase
  --convert-links         Replace a skill link, never its target, with a copy installed by this tool
  --repair                Repair skills marked incomplete

Other decisions:
  --even-if-busy          Continue when a busy probe reports activity
  --leave-setup           Leave external setup registered during remove
  --snapshot <id>         Restore a saved copy by id or skill/id
  --allow-cross-version   Allow restore across skill versions
  --prune                 Delete old saved copies during restore
  --older-than <days>     Retention age required by --prune
  --include-pinned        Also delete saved copies that are kept until you delete them

Safety and source:
  --source <path>         Use a local checkout for check, update, install, or configure
  --remote <url>          Use this remote for check or update (default: GitHub main)
  --break-lock            Replace a held installer lock after reporting its holder
  --set-aside-record      Move a corrupt record aside and take over from disk
  --allow-dirty-source    Allow a dirty source checkout

General:
  --no-tui                Use the numbered prompts instead of the full-screen UI (or set SKILLS_NO_TUI=1)
  -h, --help              Show this help
  --version               Show the installer version

Exit codes: 0 done, 1 work left (skipped or waiting), 2 decision or flag required, 3 error, 130 stopped.
`;
}

function downgradeMark(skill) {
  return skill.status === "downgrade" ? " [downgrade]" : "";
}

export function renderVersions(report) {
  const lines = [];
  const notice = installerNotice(report);
  if (notice) lines.push(notice);
  const rows = report.skills.map((skill) => ({
    name: skill.name,
    installed: skill.installed ?? "none",
    available: skill.status === "unavailable"
      ? `unavailable · ${skill.reason}`
      : skill.changed ? `${skill.available}${downgradeMark(skill)}` : "up to date",
  }));
  lines.push(...renderTable({
    columns: [
      { key: "name", label: SKILL_LABEL },
      { key: "installed", label: "Installed" },
      { key: "available", label: "New" },
    ],
    rows,
    palette: {},
  }));
  if (!report.skills.some((skill) => skill.changed)) lines.push("Everything is up to date.");
  return lines;
}

export function renderComparison(report) {
  const lines = [];
  const notice = installerNotice(report);
  if (notice) lines.push(notice);
  const location = report.source.url ?? report.source.path;
  lines.push(`Source: ${location} (${report.source.commit ?? "unknown"})`);
  for (const skill of report.skills) {
    if (skill.status === "unavailable") lines.push(`${skill.name}: unavailable · ${skill.reason}`);
    else if (!skill.changed) lines.push(`${skill.name}: up to date (${skill.installed ?? "none"})`);
    else lines.push(`${skill.name}: ${skill.installed ?? "none"} -> ${skill.available}${downgradeMark(skill)}`);
  }
  return `${lines.join("\n")}\n`;
}

export function writeJson(stream, value) {
  stream.write(`${JSON.stringify(value, null, 2)}\n`);
}

export function sourceLine(source) {
  const commit = source?.commit ?? "unknown";
  return `Source commit: ${commit}${source?.dirty ? " (dirty)" : ""}`;
}

export function renderPlan(plan, { includeExit = true } = {}) {
  const lines = [`${plan.command} plan`, `Target: ${plan.target}`, sourceLine(plan.source), `Plan id: ${plan.fingerprint}`];
  if (plan.prune) {
    const kept = plan.prune.includePinned ? "including" : "not deleting";
    lines.push(`Delete saved copies older than ${plan.prune.olderThanDays} days, ${kept} those kept until you delete them`);
    for (const snapshot of plan.prune.candidates) lines.push(`  ${snapshot.skill}/${snapshot.id} · ${snapshot.created_at}`);
    if (plan.prune.candidates.length === 0) lines.push("  No saved copies match.");
  }
  if (!plan.prune && plan.skills.length === 0) lines.push(plan.exit === 0 ? "Everything is up to date." : "No skills selected.");
  for (const skill of plan.skills) {
    const fromVersion = skill.version?.from ?? "none";
    const toVersion = skill.version?.to ?? "none";
    lines.push(`\n${skillHeading(skill.name, ACTION_LABELS[skill.action] ?? skill.action, STATE_WORDS[skill.state] ?? skill.state, skill.reason)}`);
    lines.push(`  version: ${fromVersion} -> ${toVersion} [${skill.version?.label ?? "same"}]`);
    for (const operation of skill.ops) {
      const destination = operation.to ? ` -> ${operation.to}` : "";
      lines.push(`  ${operation.op} ${operation.path}${destination}${operation.row ? ` (row ${operation.row})` : ""}`);
    }
    for (const snapshot of skill.snapshots) lines.push(`  ${savedCopyLine(snapshot)}`);
    if (skill.pending?.delete) lines.push(`  clear the ${NEW_VERSION_WAITING}`);
    if (skill.pending?.replace) lines.push(`  ${pendingFilesText(skill.pending.replace.length)}`);
    if (skill.conflicts.length) lines.push(`  conflicts: ${skill.conflicts.join(", ")}`);
    if (skill.extras.length) lines.push(`  ${EXTRA_NOTE}: ${skill.extras.join(", ")}`);
    if (skill.userOwned.length) lines.push(`  ${YOURS_NOTE}: ${skill.userOwned.join(", ")}`);
    for (const notice of skill.notices) lines.push(`  notice: ${notice}`);
    if (skill.needs) lines.push(`  decision: ${questionText(skill.needs.question)} [${skill.needs.flag ?? "selection"}]`);
  }
  if (includeExit) lines.push(`\nExit: ${plan.exit}`);
  return `${lines.join("\n")}\n`;
}

function resultCommandLines(label, command, columns) {
  if (!Number.isFinite(columns)) return [`  ${label}: ${command.text}`];
  return [`  ${label}:`, ...wrapCommand(command.text, { width: columns - 1, shell: command.shell })];
}

function setupStepLine(skill, step) {
  if (step.status === "pending") return `${skill}: setup step to finish: ${step.id} · ${step.detail}`;
  const status = step.status === "declined" ? "never ask again" : step.status;
  return `${skill}: setup ${step.id}: ${status} · ${step.detail}`;
}

function setupResultLines(skill, setup, { columns, platform }) {
  const lines = [];
  for (const requirement of setup.requires ?? []) {
    if (!requirement.ok) lines.push(`${skill}: requirement ${requirement.name}: ${requirement.detail}${requirement.hint ? ` (${requirement.hint})` : ""}`);
  }
  for (const check of setup.checks ?? []) {
    if (!check.ok) lines.push(`${skill}: check ${check.id}: ${check.detail}`);
  }
  for (const step of setup.external ?? []) {
    lines.push(setupStepLine(skill, step));
    for (const command of currentShellCommands(step.commands ?? [], platform)) lines.push(...resultCommandLines("run", command, columns));
    for (const command of currentShellCommands(step.undo ?? [], platform)) lines.push(...resultCommandLines("undo", command, columns));
    for (const [name, value] of Object.entries(step.env ?? {})) lines.push(`  env: ${name}=${value}`);
  }
  return lines;
}

export function resultVersion(item, plan) {
  const skill = plan?.skills?.find((candidate) => candidate.name.toLowerCase() === item.name.toLowerCase());
  if (!skill?.version) return "";
  return ` · ${skill.version.from ?? "none"} -> ${skill.version.to ?? "none"}`;
}

export const chooseConfigureHint = () => "Choose Configure";
export const cliConfigureHint = (skill) => `Run \`skills configure ${skill}\``;

function nextNotice(notice, configureHint) {
  if (notice === RESTART_NOTICE) return RESTART_NOTICE;
  const preset = notice.match(/^([^:]+): copy assets\/preset\.example\.md to presets\/<name>\.md$/);
  if (!preset) return null;
  return `Optional: ${preset[1]} has a preset example. ${configureHint(preset[1])} to copy it.`;
}

function restartFirst(next) {
  return [...next.filter((notice) => notice === RESTART_NOTICE), ...next.filter((notice) => notice !== RESTART_NOTICE)];
}

function skippedExit(result) {
  const count = skippedSkillCount(result);
  if ((result.exit ?? 0) !== 1 || count === 0) return `Exit: ${result.exit ?? 0}`;
  return `Exit: 1 (${count} skill${plural(count)} skipped)`;
}

export function renderResult(result, {
  columns = process.stdout.isTTY ? process.stdout.columns : null,
  platform = process.platform,
  plan = null,
  includeExit = true,
  externalChanged = false,
  configureHint = chooseConfigureHint,
} = {}) {
  if (!result) return "Cancelled. Nothing was changed.\n";
  const lines = [];
  for (const item of result.results ?? []) {
    lines.push(`${item.name}: ${resultWord(item.status)}${resultVersion(item, plan)}${item.error ? ` · ${resultErrorText(item.error)}` : ""}`);
  }
  for (const [skill, setup] of Object.entries(result.setup ?? {})) {
    lines.push(...setupResultLines(skill, setup, { columns, platform }));
  }
  const next = [];
  for (const notice of result.notices ?? []) {
    if (notice === RECONNECT_NOTICE && !externalChanged) continue;
    const nextLine = nextNotice(notice, configureHint);
    if (nextLine) next.push(nextLine);
    else lines.push(notice);
  }
  if (next.length) lines.push("Next", ...restartFirst(next).map((notice, index) => `  ${index + 1}. ${notice}`));
  if (result.removed) {
    for (const snapshot of result.removed) lines.push(`deleted saved copy ${snapshot.skill}/${snapshot.id}`);
  }
  if (lines.length === 0) lines.push("No changes applied.");
  if (includeExit) lines.push(skippedExit(result));
  return `${lines.join("\n")}\n`;
}

function statusFlags(skill) {
  return [
    skill.held ? "update skipped (your changes kept)" : null,
    skill.retired ? STATE_WORDS.retired : null,
    skill.edited ? "you edited it" : null,
    skill.incomplete ? STATE_WORDS.incomplete : null,
    skill.pendingSetup.length ? `setup step to finish: ${skill.pendingSetup.join(", ")}` : null,
  ].filter(Boolean).join(", ");
}

function statusTone(state) {
  if (["clean", "current", "applied"].includes(state)) return "ok";
  if (["held", "pending", "conflict", "edited", "busy"].includes(state)) return "warn";
  if (["invalid", "incomplete", "error"].includes(state)) return "error";
  return "dim";
}

function statusTable(status, palette) {
  const rows = status.skills.map((skill) => ({
    name: skill.name,
    state: skill.state,
    stateWord: STATE_WORDS[skill.state] ?? skill.state,
    installed: skill.version.installed ?? "none",
    source: skill.version.source ?? "none",
    flags: statusFlags(skill),
  }));
  return renderTable({
    columns: [
      { key: "name", label: "Name" },
      { key: "stateWord", label: "State" },
      { key: "installed", label: "Installed" },
      { key: "source", label: "Source" },
      { key: "flags", label: "Flags" },
    ],
    rows,
    palette,
    toneOf: (row, key) => key === "stateWord" ? statusTone(row.state) : null,
  });
}

export function renderStatus(status, { env = process.env, stream = process.stdout } = {}) {
  const lines = [`Target: ${status.target}`, sourceLine(status.source), `Record: ${STATE_WORDS[status.record.status] ?? status.record.status}`];
  const palette = createPalette(colorEnabled({ env, stream }));
  if (status.skills.length === 0) lines.push("Nothing is installed by this tool and no skills are available.");
  else lines.push(...statusTable(status, palette));
  for (const skill of status.skills) {
    for (const snapshot of skill.snapshots) {
      lines.push(`  saved copy ${snapshot.id} · ${snapshot.created_at} · ${snapshot.bytes} bytes${snapshot.pinned ? ` · ${KEPT_COPY_NOTE}` : ""}`);
    }
  }
  lines.push(`Saved copies use ${status.snapshotBytes} bytes`);
  return `${lines.join("\n")}\n`;
}
