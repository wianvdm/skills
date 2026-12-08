# GitHub provider

Use for GitHub.com and GitHub Enterprise remotes supported by `gh`. The selected repository and hostname come from the PR URL or remote, not from a preset.

## Resolve

For online reads or publication, require `gh` and a successful `gh auth status`. Use `-R <[HOST/]OWNER/REPO>` outside the current repository.

```bash
gh repo view --json nameWithOwner,defaultBranchRef,url
gh pr view <number-or-url> --json number,title,body,state,url,baseRefName,headRefName,headRefOid,closingIssuesReferences,statusCheckRollup
gh pr list --head <branch> --state open --json number,title,body,url,baseRefName,headRefName,headRefOid --limit 2
```

Multiple open PRs for one source branch are ambiguous; stop and ask. Use `baseRefName` as the target and compare `headRefOid` with the resolved source head. Read `defaultBranchRef` for native template discovery.

When an issue is relevant and accessible:

```bash
gh issue view <number> --json number,title,body,url
```

A closing issue listed by the PR is context, not permission to add another closing keyword.

## No CLI

Absent or unauthenticated `gh` before phase 1 selects offline (`SKILL.md`).

## Verification evidence

```bash
gh pr checks <number> --json name,state,bucket,workflow,description,link,startedAt,completedAt
```

Exit code 8 means checks are pending, not an empty successful result. Record passed, failed and pending checks accurately. A green check proves only what that workflow covers. Use the check link as reviewer-accessible evidence when useful.

## Limits and attachments

- Maximum body budget: 65,536 characters unless the provider reports a different limit.
- Check `gh pr edit --help` for `--attach`. Without it, publish text only after asking how to handle images.
- Keep image references in `draft-r<n>.md` relative to that file, for example `./attachments/after-settings.png`.
- Pass each referenced file through `--attach '<path>#<alt text>'`. The CLI rewrites matching body references to hosted asset URLs.

## Publish

Without images:

```bash
gh pr edit <number> --title <approved-title> --body-file <draft-r<n>.md>
```

With images, use one command containing `--title`, `--body-file` and every `--attach`. Do not first append attachments to the old body. The CLI can report a partial attachment failure after changing the PR; on any error, read the PR back and stop before deciding whether a retry is safe.

A title containing `"` is published from bash or with `gh api -X PATCH repos/{owner}/{repo}/pulls/<n> -F title=@title-r<n>.txt`.

Before confirmation and after publication, read back structured data. Use this form in Windows PowerShell 5.1 so redirection writes UTF-8 rather than UTF-16LE:

```powershell
cmd /c "gh pr view <number> --json title,body,headRefOid,state,updatedAt,url > readback.json"
```

Run `compare` with `--field body` against the approved draft without attachments. With attachments, run `expect` using each local path and uploaded URL, then compare `expected.md` exactly. Require the exact approved title and unchanged head, no remaining local reference, and a successful image response with an image content type. 
Do not use `gh pr create --fill` or a commit-derived body to publish this skill's draft. Creation is out of scope.

Vendor references: `gh pr view`, `gh pr edit`, and `gh pr checks` in https://cli.github.com/manual/.
