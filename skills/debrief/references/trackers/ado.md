# Tracker: Azure Boards via the az CLI

## Parse the URL

```
https://dev.azure.com/contoso/Sample%20Project/_workitems/edit/1234
                      └ org ┘ └─ project ──┘                 └ id ┘
https://contoso.visualstudio.com/Sample%20Project/_workitems/edit/1234
```

URL-decode the project (`%20` to a space). Pass the project explicitly on every project-scoped call: a configured `az devops` default project is often not the item's project. `work-item show` is not project-scoped (ids are unique in the org); `comments` and `attachments` are, and return 404 or an empty list against the wrong project. A bare id needs the org from the preset and takes its project from `System.TeamProject`.

Every `az devops invoke` call needs `--api-version 7.1-preview`, exactly. A dotted suffix (`7.1-preview.4`) crashes the CLI with `could not convert string to float: '7.1.4'`; a bare `7.1` or `7.0` is rejected with "the -preview flag must be supplied".

## Fetch (phase 1)

```bash
node <skill dir>/scripts/ado-fetch.mjs <URL or id> --out <report dir>/raw \
  [--org <url>] [--depth <relations_depth>] [--max-bytes <attachment_max_bytes>] \
  [--secondary-field <field ref>]...
```

Writes `raw-workitem.json`, `comments.json`, `relations.json` and `delta-keys.json`, and prints a JSON summary. Exit 0 ok; 2 inconclusive (comment-count mismatch, suspect attachment, project mismatch, any other az error): re-run or inspect the raw response before trusting the data; 3 authentication failure or `az` missing: offer the manual branch when `manual_fallback` is on, else stop; 4 the id resolves to nothing: hard stop, never the manual branch; 1 usage. Phase 3 re-runs it with `--download --seen-attachments <attachment_ids_seen, comma-separated>`, which saves into the `attachments/` directory beside `--out`, skips files over `--max-bytes`, and flags suspect files. It records each file's attachment id in `attachments/.ids.json` and never overwrites a file holding another id: shared names and new revisions under a known name get the first eight characters of the id as a suffix, so the old copy stays.

Without Node, run the commands below and write the same files by hand.

## Fields

```bash
az boards work-item show --id <n> --org <org> --expand all -o json > "$OUT/raw-workitem.json"
```

`--expand all` carries `relations`. Pull fields from the saved file rather than re-querying:

| Field | Holds |
|---|---|
| `System.WorkItemType` | Task, Bug, User Story, Feature |
| `System.Title`, `System.State`, `System.AssignedTo.displayName` | header line |
| `System.TeamProject` | the project, for bare ids |
| `System.Description` | the ask, as HTML |
| `Microsoft.VSTS.TCM.ReproSteps` | on Bugs, the ask lives here instead |
| `Microsoft.VSTS.Common.AcceptanceCriteria` | requirements, when the author filled it in |
| `System.Rev`, `System.ChangedDate` | delta keys |
| `System.CommentCount` | cross-check against the comments fetch; a mismatch is inconclusive, not zero |
| `System.AreaPath`, `System.IterationPath`, `System.Tags` | routing context |
| preset `--secondary-field` refs | keys of mirrored tickets (preset Secondary sources) |

**Write to a file, never parse off stdout.** These fields are HTML (`<div>`, `&quot;`, `&nbsp;`) and a cp1252 console mangles em dashes and smart quotes into `?`. Decode entities and strip tags from the saved UTF-8 file.

## Discussion

```bash
az devops invoke --area wit --resource comments \
  --route-parameters project="<project>" workItemId=<n> \
  --org <org> --api-version 7.1-preview -o json
```

`text` is HTML like the description. Requirements most often change after the fact in comments: treat a comment that contradicts the description as authoritative, and say so in the report.

An empty list alongside any error, or a count that disagrees with `System.CommentCount`, is **inconclusive**. Re-run with the raw response before ever reporting "no discussion".

## Relations

| `rel` | Meaning | What to do with it |
|---|---|---|
| `AttachedFile` | attachment; `attributes.name` is the filename, `attributes.resourceSize` the bytes, the trailing GUID in `url` the id | download in phase 3 |
| `System.LinkTypes.Hierarchy-Reverse` | parent | title, state and description (`System.Description`, as HTML), to `relations_depth` |
| `System.LinkTypes.Hierarchy-Forward` | child | title and state; open children are report-worthy |
| `System.LinkTypes.Related` | related item | title and state only |
| `ArtifactLink` | linked PR, branch, commit, or build; the kind is in `attributes.name` | record it; review state is out of scope |

Depth is capped by `relations_depth`. Following the graph further costs more than it returns.

## Attachments (phase 3)

The id is the last path segment of the relation `url`:

```
https://dev.azure.com/contoso/<projectGuid>/_apis/wit/attachments/8077efc2-af49-4309-8a4d-f37944c072e1
                                                                  └──────────── id ──────────────────┘
```

```bash
az devops invoke --area wit --resource attachments \
  --route-parameters project="<project>" id=<attachmentGuid> \
  --org <org> --api-version 7.1-preview \
  --http-method GET --accept-media-type "application/octet-stream" \
  --out-file "<report dir>/attachments/<attributes.name>"
```

`--out-file` is required. Without it the CLI refuses any non-JSON response with `Response is not json, you need to provide --out-file where it can be written`, and writes the error into any redirect. Check the byte count afterwards: a plausible-looking file under 200 bytes containing `Response is not json` is that error message, so it is suspect.

## Revision history

When the delta says the item moved but nothing obvious changed:

```bash
az devops invoke --area wit --resource updates \
  --route-parameters project="<project>" id=<n> \
  --org <org> --api-version 7.1-preview \
  --query "value[].{rev:rev, by:revisedBy.displayName, date:revisedDate, changed:keys(fields)}" -o json
```

The route parameter here is `id`, not `workItemId` as on `comments`. Get it wrong and the call 404s on a path with no id in it (`/_apis/wit/workItems/updates`). `keys(fields)` names what each revision touched, which distinguishes "the description was rewritten" from "someone logged four hours".

## Degradation

`az` missing or an authentication failure (exit 3): offer the manual branch (`references/trackers/manual.md`) when `manual_fallback` is on; block only if the user cannot supply the content. Not found (exit 4) is a hard stop: pasting cannot fix a wrong id.

## Writes

None. The skill never posts comments, changes state, reassigns, or edits fields. The user owns the work item.
