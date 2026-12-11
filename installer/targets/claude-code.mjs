import os from "node:os";
import path from "node:path";

export const RESTART_NOTICE = "Restart Claude Code to load skill changes.";
export const RECONNECT_NOTICE = "Reconnect Claude Code MCP clients after changing external setup.";

function homeDirectory(env, home) {
  if (home) return path.resolve(home);
  const configured = process.platform === "win32" ? env.USERPROFILE ?? env.HOME : env.HOME;
  return path.resolve(configured || os.homedir());
}

export function resolveTarget({ targetFlag, env = process.env, home } = {}) {
  if (targetFlag) {
    const skillsDir = path.resolve(targetFlag);
    return { configDir: path.dirname(skillsDir), skillsDir, explicit: true };
  }
  const configDir = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(homeDirectory(env, home), ".claude"));
  return { configDir, skillsDir: path.join(configDir, "skills"), explicit: false };
}

export function claudeJsonPath(configDir, env = process.env) {
  if (env.CLAUDE_CONFIG_DIR) return path.join(path.resolve(configDir), ".claude.json");
  return path.join(homeDirectory(env), ".claude.json");
}

export function isReservedTargetName(name) {
  return name.startsWith(".") || name.toLowerCase() === "synced";
}
