# Azure DevOps provider

Use for Azure Repos URLs at `dev.azure.com` or `*.visualstudio.com`. Derive organization, project and repository from the PR URL or remote. A preset may supply defaults, but do not change the user's Azure CLI defaults.

The Azure DevOps resource id is `499b84ac-1321-427f-aa17-267ca6975798`. Maximum description length: 4,000 characters including attachment Markdown. Examples use PowerShell; `$Res = "499b84ac-1321-427f-aa17-267ca6975798"`.

## Resolve

For online reads or publication, require `az` and successful authentication. Parse `https://dev.azure.com/<org>/<project>/_git/<repo>` or the equivalent legacy URL without guessing URL-encoded names.

```powershell
az repos pr list --org <organization-url> --project <project> --repository <repo> --source-branch <branch> --status active -o json
az repos pr show --id <n> --org <organization-url> --project <project> --repository <repo> --query "{status:status,title:title,description:description,target:targetRefName,source:sourceRefName,repoId:repository.id,projectId:repository.project.id,head:lastMergeSourceCommit.commitId}" -o json
az repos pr work-item list --id <n> --org <organization-url> --project <project> --repository <repo> -o json
```

Multiple active PRs for one source branch are ambiguous. Require `status: active`, the resolved target and an unchanged head before publication.

For linked or preset-required work items:

```powershell
az boards work-item show --id <id> --org <organization-url> -o json
az rest --method get --resource $Res --uri "<organization-url>/<work-item-project>/_apis/wit/workItems/<id>/comments?api-version=7.1-preview.4" -o json
```

Read comments only when needed through that project-scoped endpoint. Provider check evidence can come from `az repos pr policy list --id <n> --org <organization-url> --project <project> --repository <repo> -o json` when available. Record only returned statuses and distinguish build validation from manual verification.

## No CLI

Absent or unauthenticated `az` before phase 1 selects offline (`SKILL.md`).

## Attachments

For PR `<n>`, project id `<projectId>` and repository id `<repoId>`:

```powershell
$Pr = "<organization-url>/<projectId>/_apis/git/repositories/<repoId>/pullRequests/<n>"
$Base = "$Pr/attachments"
az rest --resource $Res --uri "${Base}?api-version=7.1" --query "value[].displayName" -o tsv
$Token = az account get-access-token --resource $Res --query accessToken -o tsv
$Headers = @{ Authorization = "Bearer $Token" }
```

Never print or persist the token. Put token use in `try/finally` and run `Remove-Variable Token, Headers -ErrorAction SilentlyContinue` in `finally`.

For each staged image, download an existing attachment with `Invoke-WebRequest -Uri "$Base/<name>" -Headers $Headers -OutFile <downloaded-file>` and run `hash` on both files before reuse. If the name exists with different bytes, choose `-r2`, then `-r3`, and update the draft before confirmation. Never overwrite the existing attachment. A rename after confirmation voids approval and returns to phase 5.

Upload new or renamed images after approval and before changing the body:

```powershell
$Response = Invoke-WebRequest -Method Post -Uri "$Base/<kebab-case-file>?api-version=7.1" -Headers $Headers -ContentType "application/octet-stream" -InFile <file>
```

Require `$Response.StatusCode -eq 201`. The body image URL is `$Base/<kebab-case-file>` without a query string. Any upload failure stops before the title or body changes.

## Publish

Run `azure-body <draft-r<n>.md> --title-file <title-r<n>.txt> <body.json>` to create the UTF-8 JSON body without BOM; the no-Node serializer fallback is in `SKILL.md`. One trailing newline (`\n` or `\r\n`) is dropped from the title file. The same object fits `az devops invoke --in-file` or this REST PATCH:

```powershell
az rest --method patch --resource $Res --headers "Content-Type=application/json" --body "@<body.json>" --uri "${Pr}?api-version=7.1"
cmd /c "az repos pr show --id <n> --org <organization-url> --project <project> --repository <repo> -o json > readback.json"
```

Before confirmation and after publication, use that PowerShell 5.1-safe readback. Run `compare` with `--field description` and require the exact approved title and unchanged head. Do not compare TSV output; it reformats multiline text. Fetch every attachment URL with `$Headers` and require HTTP 200 with an `image/*` content type. Remove the token and record publication only after all comparisons pass.

Platform pre-population never substitutes for this skill's draft and confirmation workflow.
