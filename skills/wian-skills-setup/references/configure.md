# Configure

Handle `--configure <skill> [instructions]` as an interview, not an installer plan. The installer command below is the manual fallback.

## Interview

1. **Resolve paths:** Use the configured target, or read the target reported by `<installer> status --json`. If no target can be resolved, ask; never guess. Resolve the target skill as `<target>/<skill>` and confirm that the requested name matches exactly.
2. **Read instructions:** Read the target skill's `assets/preset.example.md` and the preset section of its `SKILL.md`. Use only those sources for fields, allowed values, overrides and validation. If either is missing or the skill has no preset contract, stop the interview and offer the manual fallback.
3. **Name the preset:** Use an explicit valid name from the invocation. Otherwise use `default` without asking. Match lowercase letters, digits and hyphens, and write `<target>/<skill>/presets/<name>.md`. Ask for a name through the host question tool only when the selected `default.md` already exists. Never overwrite an existing file; show its path and ask for another name or stop.
4. **Draft by section:** Follow the example's section order. Ask the user each section's required decisions through the host question tool, informed by the invocation instructions and target skill docs. Never invent unanswered values. Replace placeholders as directed; use `None.` only where the target skill permits it.
5. **Show and approve:** Before writing, show the complete destination path and full proposed file through the host question tool. Ask whether to write exactly that file. A request to configure without this review is not approval.
6. **Write once:** Create only the new preset and, when needed, its `presets/` directory. Write nothing else in the target skill. Do not edit its example, `SKILL.md`, existing presets or other protected files.
7. **Check and report:** Run the target skill's documented preset or skill validation command when one exists, with a 120-second process timeout. Otherwise report that no check is documented. Return the preset path, validation result and any unanswered instructions.

Without a host question tool, return the next question and write nothing. On a declined write, existing destination, unresolved placeholder or failed validation, leave all existing files untouched. A failed write may leave only the newly approved preset; report it and do not delete it without an explicit answer.

## Protected paths

The preset directory is protected from installer updates, not a licence to change other files. Resolve the destination inside the requested skill's `presets/` directory and reject absolute preset names, path separators, `..`, links and any destination outside it. Respect every additional protected path named by the target skill.

## Manual fallback

When the user requests a scaffold or the interview cannot proceed, run:

```text
<installer> configure <skill> [--preset <name>] --json
```

Do not add `--apply`; this command performs only the requested scaffold. It copies the source skill's `assets/preset.example.md` to `<target>/<skill>/presets/<name>.md`, using `default.md` when no name is given. It never overwrites an existing preset. Parse `{ skill, example, preset, created, exists }` and print the resulting path. Exit 2 means no example or another usage stop; create nothing manually in response.
