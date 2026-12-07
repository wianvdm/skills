# base

Built-in base when no preset resolves. It is read at `references/default-profile.md` and supplies every section a preset omits. Base-only runs hash that file; preset runs hash it with the selected preset. No project knowledge: grounding greps and reads.

## Detect

None.

## Tracker

Chosen from the ticket URL host:

| Host | Tracker |
|---|---|
| `dev.azure.com` or `*.visualstudio.com` | `ado`, org and project parsed from the URL |
| anything else, or no URL | `manual` |

A bare id gives no host: ask for the ticket URL; with none, use `manual`.

## Secondary sources

None.

## Docs layer

None. Lane 1 is skipped; record "no docs layer" in `context.md` Data sources.

## Object map

Grep and read. Resolve each named thing with a tree-wide search for its name and plausible alternate spellings, then read the decisive lines. Check that the build includes what was found before concluding it exists.

## Lanes

### Build

None. Record "build lane not available" in the row's limits when a requirement turns on compiling.

### Data

None. Record "data lane not available" when a premise is about stored data or a deployed object.

## Risk flags

| Flag | Trigger | Workspace rule | Red on unresolved |
|---|---|---|---|
| `data-changing` | Can change a stored value, a row count or a date | Prove old and new output identical before switching | yes |
| `schema-migration` | Adds, alters or drops a table, column, index or deployed routine | Migrations are reviewed and reversible | yes |
| `ui-visible` | Adds or moves a control, or changes what a user sees | None declared | no |
| `public-api` | Changes a signature, route, payload or contract other code consumes | Consumers are listed before the change | no |

## First-step conventions

None. "What happens first" uses the ordering the sources declare.

## Convention criteria

None.

## Glossary

None. Check any business term against the sources themselves and label a local reading as an assumption.

## Settings

None. Built-in defaults apply.

## Gotchas

None.
