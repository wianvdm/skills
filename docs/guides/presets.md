# Presets

A preset is an optional `<skill>/presets/<name>.md` file in an installed skill. It layers over the base skill and overrides only what it names; omitted rules and sections still come from the base. The base works without configuration, and no skill ships a populated `presets/` directory.

`default` names your `presets/default.md` file, never the base. Presets do not include or stack on other presets.

## Resolution order

Skills resolve configuration in this order:

1. A preset named at invocation.
2. Skill-specific detection, where supported.
3. Your `presets/default.md`.
4. The base skill.

| Detection | Skills |
|---|---|
| Case-sensitive substrings in `git remote get-url origin` | `pr-desc` |
| Case-insensitive substrings in `git remote get-url origin` | `debrief` |
| Provider and model through `presets/detect.json` | `orchestrate` |
| None: named preset, then `default.md`, then base | `council`, `loop`, `overseer`, `prototype`, `standards`, `voice`, `wian-skills-setup` |
| No preset support | `commit`, `skill` |

Remote detection uses the first matching preset filename. `default.md` is excluded from `pr-desc` detection. Orchestrate takes provider and model from harness metadata.

## Shipped examples

Ten skills include `assets/preset.example.md` as an annotated starting point:

| Skill | What the example sets |
|---|---|
| `council` | Review focus, criteria, lenses, evidence, approval-requiring changes and round budget. |
| `debrief` | Tracker, project sources and documentation, work lanes, risks, conventions, glossary and settings. |
| `loop` | Delivery cycle, completion, requested authority, reserved decisions and termination. |
| `orchestrate` | Model pools, aliases, role routes and preset-scoped settings. |
| `overseer` | Orchestrate preset and mode, orchestrator and advisor models, limits and timezone. |
| `pr-desc` | Provider and remote detection, template, scope, issue context, title, output limits and extra rules. |
| `prototype` | Scope, inline styles, shell template, baseline and component vocabulary. |
| `standards` | Additional and overridden rules, workflow additions, exclusions and judgment calls. |
| `voice` | Audience, targets, prose rules, output and verification additions, and exclusions. |
| `wian-skills-setup` | Installer path and skills target only. |

`commit` and `skill` ship no preset example because they do not support presets.

## Create a preset

The installer's `configure` command copies the example into the installed skill. Without `--preset`, it creates `default.md`:

```powershell
npx --yes github:wianvdm/skills configure voice
npx --yes github:wianvdm/skills configure voice --preset concise
```

The commands create `<target>/voice/presets/default.md` and `<target>/voice/presets/concise.md`. From a clone, use `node installer/install.mjs configure ...` instead. Edit the new file and replace its placeholders according to its instructions.

Configure never overwrites: an existing preset exits 2 with `Preset already exists` and leaves the file unchanged. The skill must be installed by this tool. A skill without an example also exits 2. Do not add `--apply`; configure performs only this scaffold write.

Guided configuration runs:

```text
/wian-skills-setup --configure voice
```

Add instructions after the skill name when useful. The setup skill reads the installed example and preset contract, interviews you section by section, shows the complete draft and destination, then writes only after approval. It never overwrites an existing preset.

## Updates and removal

`presets/**` is protected in every skill. Your presets survive updates, removal and restores. Remove saves the managed skill files but leaves protected presets in place; restore writes the saved skill files without touching those presets.

Next: [daily commands](usage.md) or the [installer reference](../../installer/README.md).
