# Presets and trackers

Two axes. A **tracker** is where the ticket comes from: `references/trackers/<name>.md` holds its fetch recipe, delta keys and degradation. A **preset** is a project profile: `presets/<name>.md` names its tracker and carries project-specific overrides. The base is `references/default-profile.md`; it needs no `presets/` directory and carries no project knowledge.

## Resolution

Defined in `SKILL.md` Resolve:

- Argument: when `presets/` exists, the first word matching a preset filename (case-insensitive) selects it. A named preset wins; `default` names the user's `default.md` in `presets/`, never the base.
- Detection: with no named preset, each preset's Detect substrings are matched, case-insensitively, against `git remote get-url origin`; presets are tried in filename order and the first match wins.
- Default: with no named or detected preset, use `default.md` in `presets/` when it exists, source `default`.
- Base: otherwise read `references/default-profile.md` as `base`, source `base`; its Detect is `None.`
- Unknown first word that is neither a preset name, `fresh`, an audience word nor a ticket: stop, list preset names, and say the base runs when none match.
- Precedence: built-in setting defaults, then merged Settings, then arguments.

A preset layers on the base. Each section present in the preset replaces that base section; each omitted section falls back to the base. Every base rule still applies unless the preset explicitly overrides it. Presets are self-contained among themselves: no preset includes or stacks another, and layering on the base is not stacking. A preset requests no authority. No preset may enable tracker writes, commits, publication or other skills.

## Resume

`state.md` records `preset`, `preset_hash` and `tracker`. A base-only run hashes `references/default-profile.md`. A preset run hashes the concatenation of `references/default-profile.md` bytes then the selected preset bytes; both use the first 12 hex of sha256. Bash: `cat references/default-profile.md presets/<name>.md | sha256sum | cut -c1-12`. PowerShell:

```powershell
$bytes = [IO.File]::ReadAllBytes('references/default-profile.md') + [IO.File]::ReadAllBytes('presets/<name>.md')
$sha = [Security.Cryptography.SHA256]::Create()
try { [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '').Substring(0, 12).ToLower() } finally { $sha.Dispose() }
```

On delta or resume, a different hash means the base or preset changed since the report was written: ask whether to keep the original reading or start fresh. Never switch silently. The hash algorithm change needs no `state_schema` bump: an older preset-run report mismatches once and gets the same keep-or-fresh ask.

## Schema

Twelve known headings, in this order. The base requires each one; a preset may omit sections. An empty section is the single line `None.`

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

A base missing a heading or carrying headings out of order fails resolution. A preset with an unknown heading or headings out of order fails resolution. A section present in the preset replaces that base section; an omitted section falls back to the base, so the merged result carries all twelve. Tracker resolution applies to the merged Tracker; it must name a tracker with a `references/trackers/<name>.md`.

## Adding a preset

1. Copy `assets/preset.example.md` to `presets/<name>.md`; the name is lowercase letters, digits and hyphens.
2. Fill only headings that override the base, in schema order; omitted sections fall back to the base. Keep facts that only hold for this project here, never in core files.
3. Give Detect at least one substring unique to the project's remote. Omit Detect when the preset must be named or saved as `default.md`; it falls back to the base `None.`, so detection never selects it.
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
