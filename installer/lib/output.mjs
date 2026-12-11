import { currentShellCommands, wrapCommand } from "./shell-command.mjs";
import { installerNotice } from "./update.mjs";
import { colorEnabled, createPalette } from "./tui/color.mjs";
import { renderTable } from "./tui/render.mjs";
import { RECONNECT_NOTICE, RESTART_NOTICE } from "../targets/claude-code.mjs";

export const QUIT_MESSAGE = "Quit. Nothing was changed.";
export const STOPPED_MESSAGE = "Stopped. Nothing is left half-written.";
export const SKILL_LABEL = "Skills".slice(0, -1);

export function plural(count) {
  return count === 1 ? "" : "s";
}

export function skippedSkillCount(result) {
  return (result?.results ?? []).filter((item) => item.status === "skipped").length;
}

export function helpText() {
  return `Usage: skills [command] [options]

Commands:
  status                  Show managed state and snapshots (non-interactive default)
  check                   Check installed skills against a remote or local source
  update                  Update managed skills whose source version changed
  install                 Add skills; managed skills are pointed to update
  remove                  Remove managed files
  restore                 Restore or prune snapshots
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
  --adopt <value>         snapshot or leave
  --clean-extras          Snapshot and remove unmanaged extras during adoption
  --allow-downgrade       Allow an older released version
  --allow-major           Allow a major version increase
  --convert-links         Replace a skill link, never its target, with managed files
  --repair                Repair skills marked incomplete

Other decisions:
  --even-if-busy          Continue when a busy probe reports activity
  --leave-setup           Leave external setup registered during remove
  --snapshot <id>         Restore a snapshot id or skill/id
  --allow-cross-version   Allow restore across skill versions
  --prune                 Prune snapshots during restore
  --older-than <days>     Retention age required by --prune
  --include-pinned        Include pinned snapshots when pruning

Safety and source:
  --source <path>         Use a local checkout for check, update, install, or configure
  --remote <url>          Use this remote for check or update (default: GitHub main)
  --break-lock            Replace a held installer lock after reporting its holder
  --set-aside-record      Move a corrupt record aside and adopt from disk
  --allow-dirty-source    Allow a dirty source checkout

General:
  --no-tui                Use the numbered prompts instead of the full-screen UI (or set SKILLS_NO_TUI=1)
  -h, --help              Show this help
  --version               Show the installer version

Exit codes: 0 done, 1 work pending, 2 decision or flag required, 3 error, 130 interrupted.
`;
}

export function renderVersions(report) {
  const lines = [];
  const notice = installerNotice(report);
  if (notice) lines.push(notice);
  const rows = report.skills.map((skill) => ({
    name: skill.name,
    installed: skill.installed ?? "none",
    available: skill.status === "unavailable"
      ? `unavailable; ${skill.reason}`
      : skill.changed ? skill.available : "up to date",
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
    if (skill.status === "unavailable") lines.push(`${skill.name}: unavailable; ${skill.reason}`);
    else if (!skill.changed) lines.push(`${skill.name}: up to date (${skill.installed ?? "none"})`);
    else lines.push(`${skill.name}: ${skill.installed ?? "none"} -> ${skill.available}`);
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
    lines.push(`Prune snapshots older than ${plan.prune.olderThanDays} days; pinned: ${plan.prune.includePinned ? "included" : "kept"}`);
    for (const snapshot of plan.prune.candidates) lines.push(`  ${snapshot.skill}/${snapshot.id}; ${snapshot.created_at}`);
    if (plan.prune.candidates.length === 0) lines.push("  No snapshots match.");
  }
  if (!plan.prune && plan.skills.length === 0) lines.push("No skills selected.");
  for (const skill of plan.skills) {
    const fromVersion = skill.version?.from ?? "none";
    const toVersion = skill.version?.to ?? "none";
    lines.push(`\n${skill.name}: ${skill.action} (${skill.state}); ${skill.reason}`);
    lines.push(`  version: ${fromVersion} -> ${toVersion} [${skill.version?.label ?? "same"}]`);
    for (const operation of skill.ops) {
      const destination = operation.to ? ` -> ${operation.to}` : "";
      lines.push(`  ${operation.op} ${operation.path}${destination}${operation.row ? ` (row ${operation.row})` : ""}`);
    }
    for (const snapshot of skill.snapshots) {
      lines.push(`  snapshot ${snapshot.from}: ${snapshot.files.length} files; ${snapshot.pinned ? "pinned" : "unpinned"}; ${snapshot.reason}`);
    }
    if (skill.pending?.delete) lines.push("  delete pending upstream copies");
    if (skill.pending?.replace) lines.push(`  replace ${skill.pending.replace.length} pending upstream copies`);
    if (skill.conflicts.length) lines.push(`  conflicts: ${skill.conflicts.join(", ")}`);
    if (skill.extras.length) lines.push(`  extras: ${skill.extras.join(", ")}`);
    if (skill.userOwned.length) lines.push(`  user-owned, untouched: ${skill.userOwned.join(", ")}`);
    for (const notice of skill.notices) lines.push(`  notice: ${notice}`);
    if (skill.needs) lines.push(`  decision: ${skill.needs.question} [${skill.needs.flag ?? "selection"}]`);
  }
  if (includeExit) lines.push(`\nExit: ${plan.exit}`);
  return `${lines.join("\n")}\n`;
}

function resultCommandLines(label, command, columns) {
  if (!Number.isFinite(columns)) return [`  ${label}: ${command.text}`];
  return [`  ${label}:`, ...wrapCommand(command.text, { width: columns - 1, shell: command.shell })];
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
    lines.push(`${skill}: setup ${step.id}: ${step.status}; ${step.detail}`);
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

function nextNotice(notice) {
  if (notice === RESTART_NOTICE) return RESTART_NOTICE;
  const preset = notice.match(/^([^:]+): copy assets\/preset\.example\.md to presets\/<name>\.md$/);
  return preset ? `Optional: ${preset[1]} has a preset example. Choose Configure to copy it.` : null;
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
} = {}) {
  if (!result) return "Cancelled. Nothing was changed.\n";
  const lines = [];
  for (const item of result.results ?? []) {
    lines.push(`${item.name}: ${item.status}${resultVersion(item, plan)}${item.error ? `; ${item.error}` : ""}`);
  }
  for (const [skill, setup] of Object.entries(result.setup ?? {})) {
    lines.push(...setupResultLines(skill, setup, { columns, platform }));
  }
  const next = [];
  for (const notice of result.notices ?? []) {
    if (notice === RECONNECT_NOTICE && !externalChanged) continue;
    const nextLine = nextNotice(notice);
    if (nextLine) next.push(nextLine);
    else lines.push(notice);
  }
  if (next.length) lines.push("Next", ...restartFirst(next).map((notice, index) => `  ${index + 1}. ${notice}`));
  if (result.removed) {
    for (const snapshot of result.removed) lines.push(`pruned ${snapshot.skill}/${snapshot.id}`);
  }
  if (lines.length === 0) lines.push("No changes applied.");
  if (includeExit) lines.push(skippedExit(result));
  return `${lines.join("\n")}\n`;
}

function statusFlags(skill) {
  return [
    skill.held ? "held" : null,
    skill.retired ? "retired" : null,
    skill.edited ? "edited" : null,
    skill.incomplete ? "incomplete" : null,
    skill.pendingSetup.length ? `setup: ${skill.pendingSetup.join(", ")}` : null,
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
    installed: skill.version.installed ?? "none",
    source: skill.version.source ?? "none",
    flags: statusFlags(skill),
  }));
  return renderTable({
    columns: [
      { key: "name", label: "Name" },
      { key: "state", label: "State" },
      { key: "installed", label: "Installed" },
      { key: "source", label: "Source" },
      { key: "flags", label: "Flags" },
    ],
    rows,
    palette,
    toneOf: (row, key) => key === "state" ? statusTone(row.state) : null,
  });
}

export function renderStatus(status, { env = process.env, stream = process.stdout } = {}) {
  const lines = [`Target: ${status.target}`, sourceLine(status.source), `Record: ${status.record.status}`];
  const palette = createPalette(colorEnabled({ env, stream }));
  if (status.skills.length === 0) lines.push("No managed or source skills.");
  else lines.push(...statusTable(status, palette));
  for (const skill of status.skills) {
    for (const snapshot of skill.snapshots) {
      lines.push(`  snapshot ${snapshot.id}; ${snapshot.pinned ? "pinned" : "unpinned"}; ${snapshot.created_at}; ${snapshot.bytes} bytes`);
    }
  }
  lines.push(`Snapshot disk use: ${status.snapshotBytes} bytes`);
  return `${lines.join("\n")}\n`;
}
