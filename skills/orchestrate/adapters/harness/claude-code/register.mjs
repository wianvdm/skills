import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, extname, join } from "node:path";

const PERMISSION = "mcp__orchestrate__*";

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isExecutable(path) {
  if (!isFile(path)) return false;
  if (process.platform === "win32") return true;
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function pathValue(env) {
  return env.PATH ?? env.Path ?? env.path ?? "";
}

function claudeOnPath(env) {
  const extensions = process.platform === "win32"
    ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)
    : [""];
  for (const directory of pathValue(env).split(delimiter)) {
    const base = join(directory || ".", "claude");
    const candidates = process.platform === "win32" && !extensions.includes(extname(base).toUpperCase())
      ? [base, ...extensions.map((extension) => `${base}${extension.toLowerCase()}`)]
      : [base];
    if (candidates.some(isExecutable)) return true;
  }
  return false;
}

function profileDirectories() {
  return [join(homedir(), ".claude"), join(homedir(), ".claude-personal")].filter((path) => {
    try {
      return statSync(path).isDirectory();
    } catch {
      return false;
    }
  });
}

function posixQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:=@%,+-]+$/.test(text) ? text : `'${text.replaceAll("'", `'"'"'`)}'`;
}

function powerShellQuote(value) {
  const text = String(value);
  return /^[A-Za-z0-9_./:=@%,+-]+$/.test(text) ? text : `'${text.replaceAll("'", "''")}'`;
}

function registrationArguments(entry, environment) {
  return [
    "mcp",
    "add",
    "--scope",
    "user",
    "orchestrate",
    ...Object.entries(environment).flatMap(([key, value]) => ["-e", `${key}=${value}`]),
    "--",
    entry.command,
    ...entry.args,
  ];
}

function claudeCommands(entry, environment) {
  const args = registrationArguments(entry, environment);
  const defaultDirectory = join(homedir(), ".claude");
  return profileDirectories().flatMap((directory) => {
    const powerShell = ["claude", ...args].map(powerShellQuote).join(" ");
    const posix = ["claude", ...args].map(posixQuote).join(" ");
    if (directory === defaultDirectory) {
      return [
        `Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction Ignore; ${powerShell}`,
        `env -u CLAUDE_CONFIG_DIR ${posix}`,
      ];
    }
    return [
      `$env:CLAUDE_CONFIG_DIR = ${powerShellQuote(directory)}; ${powerShell}; Remove-Item Env:CLAUDE_CONFIG_DIR`,
      `CLAUDE_CONFIG_DIR=${posixQuote(directory)} ${posix}`,
    ];
  });
}

export function detect(env) {
  return claudeOnPath(env);
}

export function registration({ skillDir, nodePath = "node", harnessArgs = [], env = {} } = {}) {
  return {
    type: "stdio",
    command: nodePath,
    args: [join(skillDir, "scripts", "mcp.mjs"), ...harnessArgs],
    env: { ...env },
  };
}

export function instructions({ entry, environment }) {
  const commands = claudeCommands(entry, environment);
  const lines = ["Claude Code registration (run once per profile and shell):"];
  if (commands.length === 0) lines.push("No ~/.claude or ~/.claude-personal profile directory found.");
  for (const command of commands) lines.push(`\n${command}`);
  lines.push(
    `\nProject .mcp.json entry:\n${JSON.stringify({ mcpServers: { orchestrate: entry } }, null, 2)}`,
    `\nAdd to permissions.allow:\n${PERMISSION}`,
    "\nRestart Claude Code or run /mcp to connect.",
  );
  return { commands, permission: PERMISSION, text: lines.join("\n") };
}
