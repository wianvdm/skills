# Native template discovery

Use native discovery for body shape only when no selected preset declares `Template:`; always use it for classification. Native means the template the hosting platform would automatically apply, not any file with a similar name.

## Common resolution

1. Resolve the repository's default branch from provider metadata or `refs/remotes/origin/HEAD`. Offline mode uses the Git ref.
2. Run `discover <github|azure-devops> --ref <default-ref> --target <target-branch>`; omit `--target` when no target applies. A leading `refs/heads/` is stripped from `--target`. The script uses `git ls-tree -r --name-only <ref>` and `git show <ref>:<path>`. Without Node, execute those reads and the rules below manually.
3. A template introduced only on the source branch is not yet native. Use the PR target for branch-specific selection; without a PR, use the resolved fallback target.
4. Store discovered bytes as `native-r<n>.md` and record their path and hash in state. When native controls body shape, also store it as `template-r<n>.md`; absence falls through to generic. Exit 1 for an authentication, ref or read error stops; exit 2 for ambiguous candidates stops and asks. Never silently choose after an error.

## Azure DevOps

Names and locations are case-insensitive. Search each location in this order:

1. `.azuredevops/`
2. `.vsts/`
3. `docs/`
4. Repository root

First find a branch-specific template under `<location>/pull_request_template/branches/`. Match the target branch or its branch hierarchy, preferring the most specific matching path and breaking specificity ties by location order. For example, `Development.md` matches target `Development`; `release/october.md` matches `release/october` and its children. A branch-specific template in any location beats every default template.

If no branch-specific template matches, find `<location>/pull_request_template.md` or `.txt`, using location order. Files directly under `pull_request_template/` are additional templates selected by a creator, not native defaults. If several candidates make the intended automatic selection ambiguous, stop and ask rather than choosing alphabetically.

## GitHub

Match these default paths case-insensitively and return the real path:

- `.github/pull_request_template.md`
- `docs/pull_request_template.md`
- `pull_request_template.md`

More than one default is ambiguous: stop and ask which governs instead of inventing precedence GitHub does not document.

Files under `.github/PULL_REQUEST_TEMPLATE/`, `docs/PULL_REQUEST_TEMPLATE/` or `PULL_REQUEST_TEMPLATE/` are alternative templates selected through a query parameter. Without an explicit user choice, ignore them during native discovery and use the next fallback.

## Existing PR descriptions

`classify` recognizes an untouched body from `native-r<n>.md` after CRLF-to-LF conversion and trimming trailing whitespace per line and at end. This normalization applies only to classification; publication `compare` permits none beyond BOM decoding.
