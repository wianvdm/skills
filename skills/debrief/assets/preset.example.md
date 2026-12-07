# example

Annotated starting point for `presets/<name>.md`. Replace every `<placeholder>` in sections you override. A preset may omit `##` sections; omitted sections fall back to the base in `references/default-profile.md`. Keep present sections in the order below and use `None.` for an empty override. Save the file as `default.md` in `presets/` to make it the default when no preset is named or detected.

## Detect

- <unique-case-insensitive-substring-in-the-origin-remote>

## Tracker

<tracker-name-with-a-matching-references-trackers-file>

<tracker-setting>: <placeholder-value>

## Secondary sources

- <source-name>: <how-to-find-the-key>; <read-only-fetch-recipe>; <delta-key>; <precedence>; <degradation>

## Docs layer

- <documentation-location>: <reading-order>; <ref-rule>; <citation-rule>; <re-derive-rule>

## Object map

- <name-used-in-tickets>: <where-to-look-first>; <registration-or-build-check>; <bug-origin-extra>

## Lanes

### Build

- Command: <placeholder-command>
- Byproducts: <generated-paths-the-command-may-rewrite>
- Safety guard: <check-that-preserves-pre-existing-changes>

### Data

- Connection: <local-read-only-connection-recipe>
- Guard: <no-production-no-ddl-no-dml-no-scratch-objects>
- Deployed source of truth: <placeholder-or-none>

## Risk flags

| Flag | Trigger | Workspace rule | Red on unresolved |
|---|---|---|---|
| `<flag-name>` | <observable-trigger> | <rule-the-flag-pulls-in> | <yes-or-no> |

## First-step conventions

1. When <flag-or-change-kind>, <first-action-from-the-project-convention>.

## Convention criteria

- <criterion-the-project-expects-even-when-the-ticket-omits-it>. Rule: <workspace-rule-name>.

## Glossary

- <business-term>: <local-meaning-and-how-it-differs-from-plain-language>

## Settings

<setting-name>: <placeholder-value>

## Gotchas

- <environment-trap>: <how-to-detect-it-and-what-to-do>
