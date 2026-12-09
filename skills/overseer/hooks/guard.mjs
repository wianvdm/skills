// PreToolUse guard for the overseer session. Subagents do not inherit it, so Agent calls are
// limited to read-only types. Shell inspection is best effort: interpreter-level writes such as
// node -e, python -c, and scripts stay instruction-only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const FILE_WRITE_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const AGENT_TOOLS = new Set(["Agent", "Task"]);
const READ_ONLY_AGENT_TYPES = new Set(["Plan", "Explore", "claude-code-guide"]);
const ALLOWED_WRITE_SEGMENTS = ["/.artifacts/", "/.claude/projects/"];
const GIT_WRITE_VERBS = new Set([
  "commit", "merge", "push", "tag", "rebase", "reset", "revert", "cherry-pick", "am", "apply",
  "stash", "checkout", "switch", "restore",
]);
const GIT_OPTIONS_WITH_VALUES = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
const GIT_BRANCH_OPTIONS_WITH_VALUES = new Set([
  "--contains", "--no-contains", "--merged", "--no-merged", "--points-at", "--sort", "--format", "--column",
]);
const GIT_WORKTREE_WRITES = new Set(["add", "remove", "move", "prune"]);
const GH_OPTIONS_WITH_VALUES = new Set(["-R", "--repo", "--hostname"]);
const GH_READ_ONLY = {
  pr: new Set(["checks", "diff", "list", "status", "view"]),
  release: new Set(["list", "view"]),
  repo: new Set(["list", "view"]),
  issue: new Set(["list", "status", "view"]),
};
const AZ_OPTIONS_WITH_VALUES = new Set(["--output", "--query", "--subscription", "--tenant", "--endpoint"]);
const AZ_READ_ONLY_NESTED = new Set(["reviewer", "work-item", "comment"]);
const UNIX_OPTIONS_WITH_VALUES = {
  cp: new Set(["-t", "--target-directory", "-S", "--suffix"]),
  mv: new Set(["-t", "--target-directory", "-S", "--suffix"]),
  touch: new Set(["-d", "--date", "-r", "--reference", "-t"]),
  sed: new Set(["-e", "--expression", "-f", "--file"]),
};
const POWERSHELL_OPTIONS_WITH_VALUES = new Set([
  "-path", "-literalpath", "-filepath", "-destination", "-filter", "-include", "-exclude", "-credential",
  "-itemtype", "-name", "-value", "-encoding", "-delimiter", "-inputobject", "-target",
]);
const NULL_REDIRECT_TARGETS = new Set(["/dev/null", "$null", "nul"]);
const GUARD_PATH = fileURLToPath(import.meta.url);

function deny(reason) {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: `overseer labour ban: ${reason} Send it to an orchestrator as an order.`,
    },
  };
}

function isAllowedWritePath(filePath, cwd) {
  if (filePath === undefined || filePath === null || filePath === "") return false;
  const target = String(filePath).replaceAll("\\", "/");
  const base = String(cwd ?? process.cwd()).replaceAll("\\", "/");
  const resolved = `${resolve(base, target).replaceAll("\\", "/")}/`;
  return ALLOWED_WRITE_SEGMENTS.some((segment) => `/${resolved}`.includes(segment));
}

function tokenizeShell(command) {
  const commands = [[]];
  let token = "";
  let quote = null;

  const flushToken = () => {
    if (!token) return;
    commands.at(-1).push(token);
    token = "";
  };
  const flushCommand = () => {
    flushToken();
    if (commands.at(-1).length > 0) commands.push([]);
  };

  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    const next = command[index + 1];
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "\\" && quote === '"' && ['"', "\\", "$", "`"].includes(next)) {
        token += next;
        index += 1;
      } else token += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === "\\") {
      if (next && /[\s'"\\$`;&|()]/.test(next)) {
        token += next;
        index += 1;
      } else token += char;
      continue;
    }
    if (char === "\n" || char === ";" || char === "|" || char === "&" && next !== ">" || char === "(" || char === ")") {
      flushCommand();
      if (char === next && (char === "&" || char === "|")) index += 1;
      continue;
    }
    if (/\s/.test(char)) {
      flushToken();
      continue;
    }
    if (char === ">" || char === "&" && next === ">") {
      const fileDescriptor = /^\d+$/.test(token) ? token : "";
      token = "";
      flushToken();
      let operator = `${fileDescriptor}${char === "&" ? "&" : ""}>`;
      if (next === ">" || next === "|") {
        operator += next;
        index += 1;
      }
      if (command[index + 1] === "&") {
        operator += "&";
        index += 1;
        while (/\d/.test(command[index + 1] ?? "")) {
          operator += command[index + 1];
          index += 1;
        }
      }
      commands.at(-1).push(operator);
      continue;
    }
    token += char;
  }
  flushToken();
  return commands.filter((tokens) => tokens.length > 0);
}

function isRedirection(token) {
  return /^(?:\d+|&)?>>?(?:\||&\d*)?$/.test(token);
}

function withoutRedirections(tokens) {
  const result = [];
  for (let index = 0; index < tokens.length; index += 1) {
    if (!isRedirection(tokens[index])) {
      result.push(tokens[index]);
      continue;
    }
    if (!tokens[index].includes(">&")) index += 1;
  }
  return result;
}

function checkRedirections(tokens, cwd) {
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!isRedirection(token) || token.includes(">&")) continue;
    const target = tokens[index + 1];
    if (!target || NULL_REDIRECT_TARGETS.has(target.toLowerCase())) continue;
    if (!isAllowedWritePath(target, cwd)) return deny(`shell redirection to ${target} is outside allowed write paths.`);
  }
  return null;
}

function executableName(token) {
  return String(token ?? "").split(/[\\/]/).at(-1).toLowerCase().replace(/\.(?:exe|cmd|bat)$/, "");
}

function positionalArguments(args, optionsWithValues = new Set()) {
  const result = [];
  let options = true;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (options && token === "--") {
      options = false;
      continue;
    }
    if (options && optionsWithValues.has(token)) {
      index += 1;
      continue;
    }
    if (options && token.startsWith("-")) continue;
    result.push(token);
  }
  return result;
}

function namedOptionValues(args, names) {
  const values = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const lower = token.toLowerCase();
    if (names.has(lower) && args[index + 1] !== undefined) {
      values.push(args[index + 1]);
      index += 1;
      continue;
    }
    for (const name of names) {
      if (lower.startsWith(`${name}:`)) values.push(token.slice(name.length + 1));
    }
  }
  return values;
}

function subcommand(tokens, optionsWithValues) {
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (optionsWithValues.has(token)) {
      index += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    return { name: token.toLowerCase(), args: tokens.slice(index + 1) };
  }
  return { name: null, args: [] };
}

function isGitBranchWrite(args) {
  const mutation = args.some((arg) => /^-(?=[a-zA-Z]*[dDmMcC])[a-zA-Z]+$/.test(arg) || ["--delete", "--move", "--copy"].includes(arg));
  if (mutation) return true;
  if (args.includes("--list") || args.includes("--show-current")) return false;
  return positionalArguments(args, GIT_BRANCH_OPTIONS_WITH_VALUES).length > 0;
}

function checkGit(tokens) {
  const command = subcommand(tokens, GIT_OPTIONS_WITH_VALUES);
  if (GIT_WRITE_VERBS.has(command.name)) return deny(`git ${command.name} is labour.`);
  if (command.name === "branch" && isGitBranchWrite(command.args)) return deny("git branch creation and mutation are labour.");
  if (command.name === "worktree") {
    const action = positionalArguments(command.args)[0];
    if (GIT_WORKTREE_WRITES.has(action)) return deny(`git worktree ${action} is labour.`);
  }
  return null;
}

function checkGh(tokens) {
  const command = subcommand(tokens, GH_OPTIONS_WITH_VALUES);
  if (!Object.hasOwn(GH_READ_ONLY, command.name)) return null;
  const args = positionalArguments(command.args, GH_OPTIONS_WITH_VALUES);
  const action = args[0];
  if (!action) return null;
  if (GH_READ_ONLY[command.name].has(action)) return null;
  if (command.name === "repo" && action === "deploy-key" && args[1] === "list") return null;
  return deny(`gh ${command.name} ${action} is a write subcommand.`);
}

function checkAz(tokens) {
  const command = subcommand(tokens, AZ_OPTIONS_WITH_VALUES);
  if (command.name !== "repos") return null;
  const args = positionalArguments(command.args, AZ_OPTIONS_WITH_VALUES);
  if (args[0] !== "pr" || !args[1]) return null;
  const action = args[1];
  if (["list", "show"].includes(action)) return null;
  if (AZ_READ_ONLY_NESTED.has(action) && args[2] === "list") return null;
  return deny(`az repos pr ${action} is a write subcommand.`);
}

function checkPaths(paths, cwd, command) {
  const target = paths.find((path) => !isAllowedWritePath(path, cwd));
  return target === undefined ? null : deny(`${command} targets ${target} outside allowed write paths.`);
}

function checkUnixWrite(tokens, cwd) {
  const command = executableName(tokens[0]);
  if (!["rm", "mv", "cp", "tee", "touch", "sed"].includes(command)) return null;
  const args = tokens.slice(1);
  const options = UNIX_OPTIONS_WITH_VALUES[command] ?? new Set();
  const positionals = positionalArguments(args, options);
  if (["rm", "tee", "touch"].includes(command)) return checkPaths(positionals, cwd, command);
  if (command === "sed") {
    const inPlace = args.some((arg) => /^-i/.test(arg) || /^--in-place(?:=|$)/.test(arg));
    if (!inPlace) return null;
    const hasExpression = args.some((arg) => ["-e", "--expression", "-f", "--file"].includes(arg));
    return checkPaths(hasExpression ? positionals : positionals.slice(1), cwd, command);
  }
  const targetDirectory = namedOptionValues(args, new Set(["-t", "--target-directory"]))[0];
  if (command === "cp") {
    const targets = targetDirectory ? [targetDirectory] : positionals.slice(-1);
    return checkPaths(targets, cwd, command);
  }
  const targets = targetDirectory ? [...positionals, targetDirectory] : positionals;
  return checkPaths(targets, cwd, command);
}

function checkPowerShellWrite(tokens, cwd) {
  const command = executableName(tokens[0]);
  const targetsByCommand = {
    "set-content": ["-path", "-literalpath"],
    "add-content": ["-path", "-literalpath"],
    "out-file": ["-filepath"],
    "new-item": ["-path", "-literalpath"],
    "remove-item": ["-path", "-literalpath"],
    "copy-item": ["-path", "-literalpath"],
    "move-item": ["-path", "-literalpath"],
  };
  const pathNames = targetsByCommand[command];
  if (!pathNames || tokens.some((token) => token.toLowerCase() === "-whatif")) return null;
  const args = tokens.slice(1);
  const positionals = positionalArguments(args, POWERSHELL_OPTIONS_WITH_VALUES);
  const namedPaths = namedOptionValues(args, new Set(pathNames));
  if (command === "copy-item" || command === "move-item") {
    const destinations = namedOptionValues(args, new Set(["-destination"]));
    const targets = command === "copy-item" ? destinations : [...namedPaths, ...positionals, ...destinations];
    if (command === "copy-item" && targets.length === 0 && positionals.length > 0) targets.push(positionals.at(-1));
    return checkPaths(targets, cwd, command);
  }
  const targets = namedPaths.length > 0 ? namedPaths : positionals.slice(0, 1);
  return checkPaths(targets, cwd, command);
}

function checkShellCommand(tokens, cwd) {
  const redirection = checkRedirections(tokens, cwd);
  if (redirection) return redirection;
  const cleanTokens = withoutRedirections(tokens);
  const executable = executableName(cleanTokens[0]);
  if (executable === "git") return checkGit(cleanTokens);
  if (executable === "gh") return checkGh(cleanTokens);
  if (executable === "az") return checkAz(cleanTokens);
  return checkUnixWrite(cleanTokens, cwd) ?? checkPowerShellWrite(cleanTokens, cwd);
}

function decideShell(commandInput, cwd) {
  const command = String(commandInput ?? "");
  if (command.includes("overseer-guard-probe")) return deny("guard active: probe denied.");
  for (const tokens of tokenizeShell(command)) {
    const decision = checkShellCommand(tokens, cwd);
    if (decision) return decision;
  }
  return null;
}

export function decide(input) {
  const tool = input?.tool_name;
  const toolInput = input?.tool_input ?? {};
  if (FILE_WRITE_TOOLS.has(tool)) {
    const target = toolInput.file_path ?? toolInput.notebook_path;
    if (isAllowedWritePath(target, input?.cwd)) return null;
    return deny(`${tool} on ${target} is outside .artifacts/ and .claude/projects/.`);
  }
  if (SHELL_TOOLS.has(tool)) return decideShell(toolInput.command, input?.cwd);
  if (AGENT_TOOLS.has(tool) && !READ_ONLY_AGENT_TYPES.has(toolInput.subagent_type)) {
    const agentType = toolInput.subagent_type ?? "general-purpose (default)";
    return deny(`Agent type ${agentType} can write files. Advisors use subagent_type Plan or the host delegate tool.`);
  }
  return null;
}

function main() {
  let input;
  try {
    input = JSON.parse(readFileSync(0, "utf8"));
  } catch {
    return;
  }
  const decision = decide(input);
  if (decision) process.stdout.write(JSON.stringify(decision));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--hook-command")) process.stdout.write(`node "${GUARD_PATH}"\n`);
  else main();
}
