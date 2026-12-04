# Presets and trackers

Two axes. A **tracker** is where the ticket comes from: `references/trackers/<name>.md` holds its fetch recipe, delta keys and degradation. A **preset** is a project profile: `presets/<name>.md` names its tracker and carries everything project-specific. The built-in fallback is `references/default-profile.md`; it needs no `presets/` directory and carries no project knowledge.

## Resolution

Defined in `SKILL.md` Resolve:

- Argument: when `presets/` exists, the first word matching a preset filename (case-insensitive) selects it. Naming `default` without a matching file selects the built-in profile.
- Detection: otherwise each preset's Detect substrings are matched, case-insensitively, against `git remote get-url origin`; presets are tried in filename order and the first match wins.
- Fallback: with no `presets/` directory or no detection match, read `references/default-profile.md` as preset `default`, source `default`; its Detect is `None.`
- Unknown first word that is neither a preset name, `fresh`, an audience word nor a ticket: stop and list preset names.
- Precedence: built-in setting defaults, then the preset's Settings, then arguments.

Presets are self-contained: no stacking, no inheritance, no includes. A preset requests no authority. No preset may enable tracker writes, commits, publication or other skills.

## Resume

`state.md` records `preset`, `preset_hash` (first 12 hex of the selected preset or built-in profile's sha256) and `tracker`. On delta or resume, a different hash means the preset changed since the report was written: ask whether to keep the original reading or start fresh. Never switch silently.

## Schema

Twelve headings, in this order, each present. An empty section is the single line `None.`

| Heading | Holds |
|---|---|
| `## Detect` | Substrings matched against the origin remote URL, one per bullet |
| `## Tracker` | Tracker name, then its settings (org URL, project list, script flags, warnings) |
| `## Secondary sources` | Other systems mirroring the ticket: how the key is found, how to fetch, delta key, precedence, degradation, writes |
| `## Docs layer` | Path, reading order, how a document states its ref, citation and re-derive rules |
| `## Object map` | Named thing to where to look first, plus registration checks and bug-origin extras |
| `## Lanes` | `### Build` and `### Data`: command, byproducts, safety guard; `None.` under a lane the project lacks. A Data lane may declare a deployed source of truth that outranks the repo |
| `## Risk flags` | Table: flag, trigger, workspace rule it pulls in, red-on-unresolved (yes or no) |
| `## First-step conventions` | Ordered rules for the brief's "What happens first", each keyed to a flag or kind of change |
| `## Convention criteria` | Criteria drafted even when the sources never mention them, each naming its rule |
| `## Glossary` | Where local vocabulary lives, or terms inline |
| `## Settings` | Overrides of `SKILL.md` Settings, plus optional `legacy_location` |
| `## Gotchas` | Environment traps and maintenance triggers |

`legacy_location` is a report directory pattern containing `<id>`. When that directory exists for the ticket, the run keeps using it, because other documents link there; new ids use the default location (`references/report.md` Artifacts).

A preset or the built-in profile fails resolution when a heading is missing or out of order, or its Tracker names a tracker with no `references/trackers/<name>.md`.

## Adding a preset

1. Copy `assets/preset.example.md` to `presets/<name>.md`; the name is lowercase letters, digits and hyphens.
2. Fill every heading. Keep facts that only hold for this project here, never in core files.
3. Give Detect at least one substring unique to the project's remote, or `None.` when it must be named explicitly.
4. Mark each risk flag red-on-unresolved only when guessing on it is unsafe to start.
5. Run a debrief against a known ticket and compare against a prior report.

## Adding a tracker

1. Write `references/trackers/<name>.md`: URL shapes and id parsing, fetch recipe writing the `raw/` files, the delta keys mapped to `raw/delta-keys.json`, discussion and relations, attachment download, inconclusive cases, degradation to `manual`, and a Writes section that forbids writing.
2. Name it in a preset's Tracker section. Extend `references/default-profile.md` host routing only for a tracker any project could use.

## Maintain core when

- A tracker's CLI or API surface changes (resources move, the api-version string stops parsing).
- The report or state schema changes: bump `state_schema` and add a migration to `references/state.md`.
- A new attachment format shows up that `references/attachments.md` has no reader for.
- A preset needs a heading the schema lacks: change the schema here and every preset together.
