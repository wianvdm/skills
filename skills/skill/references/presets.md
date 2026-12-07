# Presets

Use presets for repeated variations of one goal and primary output. Use a reference for a conditional instruction set and a separate skill for a new trigger or output.

## Resolution

Define in the target skill:

- Exact preset-name matching and argument position. A named preset wins.
- Selection when no preset is named: skill-specific detection, if any, then `default.md` in `presets/` when it exists, then the base.
- `default` names the user's default preset file, never the base. Resolution lines and stop messages call the built-in behavior `base`.
- Inline instruction precedence and permitted overrides.
- Unknown-name behavior: stop with available names or treat the token as instructions.
- Layering on the base: every base rule and section applies unless the preset explicitly overrides it. A preset never discards the base by existing.
- Self-contained presets: no preset includes another; layering on the base is not stacking.

## Authority and artifacts

Presets request authority; they cannot grant it. Show requested side effects in the resolved run confirmation. A default preset must not silently add commits, publication, external actions, or other skills.

Scope rules follow `references/artifacts.md`. Keep reusable workflow in presets and run-specific goals, paths, and authority in the invocation or state.

## Resume

Stateful runs record the preset name, content hash, and resolved workflow. Resume uses the stored workflow. A changed preset requires an explicit decision to retain the original or start a new run.

## Review

Check that every preset:

- Preserves the skill's trigger, primary output, and hard stops.
- Defines cycle, completion, requested authority, and termination where relevant.
- Avoids duplicated rules that can drift from the canonical contract.
- Has a concrete consumer; remove speculative presets.
- Resolves a named preset first, then skill-specific detection, if any, then `default.md` in `presets/` when present, then the base; never treats `default` as the base.
- Calls the built-in behavior `base` in resolution lines and stop messages.
- Layers on the base: every base rule and section applies unless the preset explicitly overrides it; the preset's existence never discards the base.
- Stays self-contained among presets: no preset includes another.
