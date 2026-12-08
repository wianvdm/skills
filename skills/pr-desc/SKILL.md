---
name: pr-desc
description: "Use on '/pr-desc', or when asked to write, draft, redo or publish a pull request description."
argument-hint: "[preset | --preset <name>] [branch | PR number | PR URL]"
metadata:
  version: "v1.0.0"
---

# PR description

`<skill dir>` is the directory holding this file.

Draft a reviewer-focused pull request description from evidence, get the exact title, body and images approved, then publish them to an existing PR. Creating a PR, committing and pushing are out of scope.

## Preset resolution

1. **Named:** accept `--preset <name>` or a leading argument exactly matching `presets/<name>.md`. A named preset wins. An unknown `--preset` stops and lists available names; a bare unknown token remains a branch or PR input.
2. **Detected:** with no named preset, read `git remote get-url origin`. Each preset's `Detect:` line lists case-sensitive substrings; the first preset in filename order with a substring in the remote wins.
3. **Default:** with no named or detected preset, read presets/default.md when present, source `default`; it is excluded from detection.
4. **Base:** otherwise use only the base, with preset name and source `base`.

Presets are self-contained and never stack or include one another. Every base rule applies unless the preset explicitly overrides a permitted convention; a preset never discards the base by existing. It may override only:

- Provider restriction, `Detect:` substrings, and `Template:`.
- Branch scope refinement, never the `<scope>/pr-desc` order.
- Required issue or work-item context and its lookup.
- Title convention, extra rules cited as `P<n>`, image ceiling, character budget, and per-commit hash coverage.

It never overrides G1-G13, evidence boundaries, hard stops, the approval gate, external-edit protection, publication mechanics or the ignore check. Requested side effects appear in the confirmation; a preset grants no authority.

Record preset name, source and SHA-256 in state. Hash the raw `SKILL.md` bytes for base; for a preset, hash the raw `SKILL.md` bytes followed by the raw preset bytes.

## Provider and template

Use the supplied branch, PR number or PR URL; otherwise use the current branch. Detect the provider from the PR URL or Git remote, never from template directories, and load only the relevant `references/providers/<provider>.md`. Do not switch branches. An existing PR's target is the base; otherwise use the user's target, then the preset's fallback, then the repository default branch.

A preset provider other than `any` must match the detected provider. Check compatibility before entering offline mode. A supported provider whose CLI is absent or unauthenticated before phase 1 resolves as `offline`: use Git and supplied evidence only, disclose the missing provider evidence, draft, check and confirm locally, then hand back the title and body. Never publish in offline mode; state remains `drafted`.

Template precedence is **any selected preset's `Template:` > native repository template > `assets/generic.template.md`**, regardless of preset source. Resolve a preset template relative to the preset file. Native discovery follows [template-discovery.md](references/template-discovery.md) and changes structure, not rules. Record the template path, source and content hash.

Print before phase 1 and repeat in the confirmation header:

```text
pr-desc: preset <name> (named|detected|default|base), provider <github|azure-devops|unsupported|offline>, template <path> (preset|native|generic)
```

## Artifacts

Purpose: give the reviewer an approved, reproducible description and preserve resume and publication evidence.
Location: `<workspace>/.artifacts/<scope>/pr-desc/`.
Scope: default `<scope>` is the branch name with `/` and `\` replaced by `-`; detached HEAD uses `detached-<short sha>`. A preset may refine the scope but cannot reverse scope and `pr-desc`. Resolve it once. Stop outside a Git worktree. Before the first write, require `git rev-parse --is-inside-work-tree` and `git check-ignore <dir>/probe` on the exact scope; never edit an ignore file or generate under `.tmp/`. Historical `.tmp/` evidence is read-only input.
Authority: write only inside this scope locally. External actions remain reserved for an approved existing-PR publication under [publishing.md](references/publishing.md).
Recovery: resume from `Phase` and append-only history. Inspect actual local and remote results before retrying. Create the next revision without reuse; never overwrite reviewed artifacts. Legacy `.artifacts/pr-desc/` is not migrated: when only legacy state exists, note that in one line and start fresh.

| File | Required content | Mutation |
|---|---|---|
| `state.md` | Resolution, phase, approvals, side effects and history | Conductor only; atomic state updates, append-only history |
| `facts-r<n>.md` | Sourced fact-collector return for revision `n` | Immutable |
| `draft-r<n>.md` | Exact proposed or approved body | Immutable |
| `title-r<n>.txt` | Exact proposed or approved title | Immutable |
| `template-r<n>.md` | Exact selected body-shape template bytes | Immutable |
| `native-r<n>.md` | Exact discovered native template bytes, when present | Immutable |
| `attachments/` | Inspected images under final upload names | Mutable before approval; never overwrite an approved image |
| Provider snapshots | `readback.json`, `expected.md`, `body.json` as needed | Replace only before their recorded check; keep publication evidence |

Completion: phase 7 structured readback and image checks pass, or phase 6 ends locally with an approved title and body for a new, unsupported-provider or offline PR.

## Branches of operation

| Case | Action |
|---|---|
| New | Phases 1-6, then 7 for an online existing-PR update |
| Resume, head and configuration unchanged | Reconfirm the saved draft at phase 6; approval never carries over |
| Resume, head, preset hash, provider or template changed | Redraft from phase 2 with new fact and draft revisions |
| Redo or already published | Redraft from phase 1 with new revisions |
| Unsupported provider | Draft and confirm locally; hand back title and body, never publish |
| Blocked | Stop and report the precise missing input or conflict |

## Phases

Load only the references needed for each phase.

| # | Phase | Work | Done when |
|---|---|---|---|
| 1 | Resolve | Load [state.md](references/state.md) and, when supported, the provider reference. Resolve base, head, PR, issue context, preset, template and artifact scope. | Base and head differ; artifact root is ignored; online remote and local heads agree for publication; online PR is open or `none`, offline metadata is marked unverified; configuration and template are recorded |
| 2 | Collect | Run [fact-collector.md](subagents/fact-collector.md) in a fresh context when available. | Current `facts-r<n>.md` classifies behavior, evidence, risk impacts, blast radius, links and rollout with sources |
| 3 | Images | Follow [screenshots.md](references/screenshots.md) when visible changes need images. | Each selected image was inspected and staged, or no image is needed |
| 4 | Draft | Load [content-rules.md](references/content-rules.md) and the selected preset. Fill the selected template. | Title and body are complete, sourced and within provider and preset limits |
| 5 | Check | Run `lint`, then [description-checker.md](subagents/description-checker.md). | CLEAN, or every finding is fixed or explicitly accepted by the user |
| 6 | Confirm | Load [publishing.md](references/publishing.md). Show the resolution header, title, full body and every local image. | The user approves that exact title, body and image set. Without online publication, stop here with the draft location and copyable title and body |
| 7 | Publish | Follow the provider reference and publishing rules. | Title and body read back correctly, images resolve, and state is `published` |

A fresh-context checker is preferred because it can inspect the text without the drafting rationale. If unavailable, run the prompts inline and disclose that limitation in the confirmation.

## Deterministic helpers

With Node 18 or later, run `node <skill dir>/scripts/pr-desc.mjs <command>` from the workspace. Every command prints one JSON line. Exit 0 means ok; exit 1 means usage, I/O or Git error with `ERROR: <message>` on stderr; exit 2 means a negative check. Scope failure, discovery ambiguity and compare mismatch stop; lint findings return to drafting.

| Command | Use |
|---|---|
| `scope <branch>` | Return `slug`, default `dir` and `ignored` |
| `hash <file...>` | SHA-256 each file's raw bytes |
| `classify <body-file> [--field <name>] [--template <file>] [--published <sha256>]` | Return `empty`, `native`, `published` or `external`, plus the raw body hash |
| `discover <github\|azure-devops> --ref <ref> [--target <branch>]` | Select the native template through Git and report its path, hash and candidates |
| `lint <draft> [--template <file>] [--max <n>]` | Report template findings and provider-budget overflow with line numbers |
| `expect <draft> --map <local=url>... --out <file>` | Replace mapped local Markdown image paths and write the exact expected body |
| `compare <expected> <readback> [--field <name>]` | Compare decoded text exactly with a text file or JSON field; no other normalization |
| `azure-body <draft> --title-file <file> <out.json>` | Write UTF-8 JSON without BOM containing `title` and `description` |

`classify --field` reads `body` from GitHub JSON or `description` from Azure DevOps JSON; `--published` matching ignores hex case. File reads in `classify`, `compare`, `lint`, `expect` and `azure-body` accept UTF-8 and UTF-16LE BOMs; `hash` always uses raw bytes.

Without Node, use the manual rules in the references and disclose the fallback at confirmation:

- Hash raw bytes with SHA-256, for example `Get-FileHash -Algorithm SHA256` in PowerShell. Compute the preset hash over concatenated base and preset bytes.
- Build Azure JSON with a serializer as UTF-8 without BOM, never by interpolating the body into shell source.

## Evidence boundaries

- Gather checks that already ran, provider check results and user-supplied evidence. Do not run builds, tests, browsers or database queries merely to decorate the description unless the user asked for that verification.
- A test present in code is not an executed test. Expected behavior is not an observed result.
- Missing evidence means **Not verified**, not omission of the limitation and not an invented success.
- Subagents never write state, publish, push, commit, edit work items or mutate databases.

## Approval and publication

Approval covers one title, body hash and attachment list. Any later edit, including an optional user-requested voice pass, voids it and reruns phase 5. Publish verbatim except for documented provider attachment URL rewriting. G12's attribution ban applies at publication.

Before replacing a non-empty description, follow [publishing.md](references/publishing.md). An untouched native template is not a manual edit; any other unknown description requires separate explicit replacement approval.

## Hard stops

Stop and ask when:

- The input names more than one branch or PR, a preset is ambiguous, or the resolved base and head are identical.
- The selected preset conflicts with the detected provider.
- Local and remote heads differ before publication, or the PR head changed after confirmation.
- The PR is closed, merged or no longer targets the resolved base.
- Required issue context is missing under the selected preset.
- A cited commit is outside the PR source branch.
- The current description changed after confirmation or is an unknown external edit without replacement approval.
- An online authentication, provider lookup or native template read fails; absence or failed authentication detected before phase 1 instead selects the disclosed offline branch. A lookup error alongside empty output is never absence.
- The working folder belongs to another branch, the workspace is not Git, or state is corrupt or unsupported.
- `.artifacts/` is not Git-ignored before the first local write. Never edit an ignore file to proceed.

Never silently fall back after an authentication, API or template-read error, or repeat a remote write whose outcome is unknown.
