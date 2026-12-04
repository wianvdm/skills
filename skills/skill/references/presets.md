# Presets

Use presets for repeated variations of one goal and primary output. Use a reference for a conditional instruction set and a separate skill for a new trigger or output.

## Resolution

Define in the target skill:

- Exact preset-name matching and argument position.
- Optional default selection when no preset is named.
- Inline instruction precedence and permitted overrides.
- Unknown-name behavior: stop with available names or treat the token as instructions.
- Self-contained presets with no implicit stacking or inheritance.

Add composition only when repeated duplication proves it necessary.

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
