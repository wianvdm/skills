<!-- State for one branch. Delete this comment when filling. Subagents never edit this file. -->
# PR description state: {Branch}

## Current state

- **Schema:** 1
- **Status:** {collecting/drafted/published/blocked}
- **Phase:** {1-7; first incomplete phase, or last phase reached when terminal}
- **Revision:** {n}
- **Approved:** {no, or yes with date and draft SHA-256}
- **Next step:** {one line}

## Resolved

| Field | Value |
|---|---|
| Branch | {source branch} |
| Base | {target branch} @ `{merge-base sha}` |
| Head | `{head sha}`; remote matches: {yes/no/unverified offline} |
| Provider | {github/azure-devops/unsupported/offline}; offline source: {github/azure-devops/n/a} |
| Preset | {name or base}; source: {named/detected/default/base} |
| Preset hash | {SHA-256 of base bytes, or base then preset bytes} |
| Template | {body-shape path}; source: {preset/native/generic}; SHA-256 {hash} |
| Native template | `native-r<n>.md`, or none; SHA-256 {hash or n/a} |
| Issue or work item | {id, title and project, or none} |
| PR | {number, URL, or none}; metadata: {verified/unverified offline} |
| Working folder | `.artifacts/<scope>/pr-desc/` |
| Facts | `facts-r<n>.md` |
| Title | `title-r<n>.txt` |
| Draft | `draft-r<n>.md` (body only); SHA-256 {hash} |
| Remote title at confirmation | {title and hash, or unverified offline} |
| Remote body at confirmation | {empty/native template/previous publication/external edit/unverified offline}; SHA-256 {hash or n/a} |
| Published body | {none, or SHA-256 and date} |

## Attachments

| File | SHA-256 | Shows | Name action | Uploaded |
|---|---|---|---|---|

## History

| Date | Event | Phase completed | Head | Note |
|---|---|---|---|---|
