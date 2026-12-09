import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { decide } from "./guard.mjs";

const GUARD_PATH = fileURLToPath(new URL("./guard.mjs", import.meta.url));

function shell(toolName, command, cwd) {
  return { tool_name: toolName, ...(cwd ? { cwd } : {}), tool_input: { command } };
}

function bash(command, cwd) {
  return shell("Bash", command, cwd);
}

function powerShell(command, cwd) {
  return shell("PowerShell", command, cwd);
}

function write(tool, filePath, cwd) {
  return { tool_name: tool, ...(cwd ? { cwd } : {}), tool_input: { file_path: filePath } };
}

function assertDenied(input, message) {
  assert.equal(decide(input)?.hookSpecificOutput.permissionDecision, "deny", message);
}

test("allows board and harness memory writes", () => {
  assert.equal(decide(write("Write", "C:\\repo\\.artifacts\\52982\\overseer\\board.json")), null);
  assert.equal(decide(write("Edit", ".artifacts/52982/overseer/board.md", "C:/repo")), null);
  assert.equal(decide(write("Write", "C:/Users/u/.claude/projects/p/memory/note.md")), null);
});

test("resolves write paths before checking allowed segments", () => {
  assertDenied(write("Write", "C:/repo/.artifacts/../src/app.ts"));
  assertDenied(write("Write", ".artifacts/../src/app.ts", "C:/repo"));
  assertDenied(write("Write", "src/app.ts", "C:/repo"));
  assertDenied(write("Write", "C:/repo/.artifacts-copy/app.ts"));
  assertDenied(write("Write", "C:/repo/.claude/projects-other/note.md"));
});

test("denies source writes", () => {
  for (const tool of ["Edit", "Write"]) {
    assertDenied(write(tool, "C:/repo/src/app.ts"), tool);
  }
  const notebook = { tool_name: "NotebookEdit", tool_input: { notebook_path: "/repo/a.ipynb" } };
  assertDenied(notebook);
});

test("denies shell redirection outside allowed write paths", () => {
  for (const command of [
    "echo x > src/app.ts",
    "echo x >> src/app.ts",
    "echo x 2>src/app.ts",
    'echo x > "src/app.ts"',
    "echo x > .artifacts/../src/app.ts",
  ]) {
    assertDenied(bash(command, "C:/repo"), command);
  }
  assertDenied(powerShell("echo x > src/app.ts", "C:/repo"));
});

test("allows null, file-descriptor and board redirections", () => {
  for (const command of [
    "echo x > /dev/null",
    "echo x 2> /dev/null",
    "echo x 2>&1",
    "echo x >&2",
    "echo x > .artifacts/52982/overseer/board.md",
    'echo "not a write > src/app.ts"',
  ]) {
    assert.equal(decide(bash(command, "C:/repo")), null, command);
  }
  assert.equal(decide(powerShell("echo x > $null", "C:/repo")), null);
  assert.equal(decide(powerShell("echo x > NUL", "C:/repo")), null);
});

test("denies PowerShell file-write cmdlets outside allowed paths", () => {
  for (const command of [
    "Set-Content src/a.ts 'x'",
    "Add-Content -Path src/a.ts -Value x",
    "Out-File -FilePath src/a.ts",
    "New-Item -ItemType File -Path src/a.ts",
    "Remove-Item src/a.ts",
    "Copy-Item .artifacts/a.json src/a.json",
    "Move-Item src/a.ts .artifacts/a.ts",
  ]) {
    assertDenied(powerShell(command, "C:/repo"), command);
  }
});

test("allows PowerShell board writes and WhatIf", () => {
  for (const command of [
    "Set-Content .artifacts/a.md x",
    "Copy-Item src/a.ts .artifacts/a.ts",
    "New-Item -ItemType Directory -Path .artifacts/52982",
    "Remove-Item -WhatIf src/a.ts",
  ]) {
    assert.equal(decide(powerShell(command, "C:/repo")), null, command);
  }
});

test("denies Unix file mutations outside allowed paths", () => {
  for (const command of [
    "rm -rf src",
    "cp .artifacts/a.json src/a.json",
    "mv src/a.ts .artifacts/a.ts",
    "echo x | tee src/a.ts",
    "touch src/a.ts",
    "sed -i s/a/b/ src/a.ts",
    "sed --in-place=.bak s/a/b/ src/a.ts",
  ]) {
    assertDenied(bash(command, "C:/repo"), command);
  }
});

test("allows Unix board writes and read-only forms", () => {
  for (const command of [
    "cp src/a.json .artifacts/a.json",
    "mv .artifacts/a.json .artifacts/b.json",
    "rm -rf .artifacts/tmp",
    "tee -a .artifacts/a.md",
    "touch .artifacts/a.md",
    "sed -i s/a/b/ .artifacts/a.md",
    "sed s/a/b/ src/a.ts",
  ]) {
    assert.equal(decide(bash(command, "C:/repo")), null, command);
  }
});

test("denies git commit, merge and push in any position", () => {
  for (const command of [
    "git commit -m x",
    'git -C "C:/a b" commit -m x',
    "git -c user.name=x merge main",
    "cd repo && git push origin HEAD",
    "git --no-pager push",
  ]) {
    assertDenied(bash(command), command);
  }
});

test("allows read-only git and other commands", () => {
  for (const command of [
    "git status",
    "git log --grep=commit",
    "git diff --stat main...HEAD",
    "git show --stat abc123",
    "git branch",
    "git branch --show-current",
    "git branch --list main",
    "git worktree list",
    "node loop_state.mjs start 52982",
    "echo commit",
    'echo "git push"',
  ]) {
    assert.equal(decide(bash(command)), null, command);
  }
});

test("denies other git writes and PowerShell git writes", () => {
  for (const command of ["git tag v1", "git rebase main", "git reset --hard", "git checkout -- a.txt", "git stash"]) {
    assertDenied(bash(command), command);
  }
  assertDenied(powerShell("git commit -m x"));
  assert.equal(decide(powerShell("git status")), null);
});

test("denies git branch mutations and branch creation", () => {
  for (const command of [
    "git branch -d foo",
    "git branch -D foo",
    "git branch -m old new",
    "git branch -M old new",
    "git branch -c old new",
    "git branch -C old new",
    "git branch foo",
    "git -C repo branch foo",
  ]) {
    assertDenied(bash(command), command);
  }
});

test("denies git worktree mutations", () => {
  for (const command of [
    "git worktree add ../x",
    "git worktree remove ../x",
    "git worktree move ../x ../y",
    "git worktree prune",
  ]) {
    assertDenied(bash(command), command);
  }
});

test("denies gh pull request, release, repository and issue writes", () => {
  for (const command of [
    "gh pr create --fill",
    "gh pr merge 1",
    "gh release create v1",
    "gh release upload v1 dist.zip",
    "gh repo create example --private",
    "gh repo clone owner/example",
    "gh issue create --title x",
    "gh issue close 1",
  ]) {
    assertDenied(bash(command), command);
  }
});

test("allows gh read-only subcommands", () => {
  for (const command of ["gh pr status", "gh pr diff 1", "gh release view v1", "gh repo view owner/example", "gh issue list"]) {
    assert.equal(decide(bash(command)), null, command);
  }
});

test("denies az repos pr writes", () => {
  for (const command of [
    "az repos pr create --title x",
    "az repos pr update --id 1 --description x",
    "az repos pr reviewer add --id 1 --reviewers user",
    "az repos pr work-item add --id 1 --work-items 2",
  ]) {
    assertDenied(bash(command), command);
  }
});

test("allows az repos pr reads", () => {
  for (const command of ["az repos pr list", "az repos pr show --id 1", "az repos pr reviewer list --id 1"]) {
    assert.equal(decide(bash(command)), null, command);
  }
});

test("always denies the guard probe with an active-guard reason", () => {
  for (const input of [bash("echo overseer-guard-probe"), powerShell("Write-Output overseer-guard-probe")]) {
    const decision = decide(input);
    assert.equal(decision?.hookSpecificOutput.permissionDecision, "deny");
    assert.match(decision.hookSpecificOutput.permissionDecisionReason, /guard active/);
  }
});

function agent(subagentType) {
  return { tool_name: "Agent", tool_input: { subagent_type: subagentType, prompt: "x" } };
}

test("allows read-only agent types", () => {
  for (const type of ["Plan", "Explore", "claude-code-guide"]) {
    assert.equal(decide(agent(type)), null, type);
  }
});

test("denies agent types that can write", () => {
  for (const type of ["general-purpose", "fork", "claude", undefined]) {
    assertDenied(agent(type), String(type));
  }
  assertDenied({ tool_name: "Task", tool_input: { subagent_type: "general-purpose" } });
});

test("ignores other tools", () => {
  assert.equal(decide({ tool_name: "Read", tool_input: { file_path: "/repo/src/app.ts" } }), null);
});

test("fails open on unreadable input when run as a hook", () => {
  const result = spawnSync(process.execPath, [GUARD_PATH], { input: "not json" });
  assert.equal(result.status, 0);
  assert.equal(result.stdout.toString(), "");
});

test("prints a deny decision when run as a hook", () => {
  const result = spawnSync(process.execPath, [GUARD_PATH], { input: JSON.stringify(bash("git push")) });
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout.toString()).hookSpecificOutput.permissionDecision, "deny");
});

test("prints a frontmatter-ready command for this install", () => {
  const result = spawnSync(process.execPath, [GUARD_PATH, "--hook-command"]);
  assert.equal(result.status, 0);
  assert.equal(result.stderr.toString(), "");
  assert.match(result.stdout.toString(), /^node ".+"\r?\n?$/);
  assert.ok(isAbsolute(GUARD_PATH));
  assert.ok(result.stdout.toString().includes(GUARD_PATH));
});
