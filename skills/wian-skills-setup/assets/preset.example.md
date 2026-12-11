# Example preset

Copy this file to `presets/<name>.md` beside `SKILL.md`; name it `default.md` to select it when no preset is named. Use lowercase letters, digits and hyphens in `<name>`. Replace each placeholder with one absolute path, or use `None.` for the fallback. These are the only preset settings.

## Installer

<absolute-path-to-installer/install.mjs>

`None.` uses `npx --yes github:wianvdm/skills`.

## Target

<absolute-path-to-skills-target>

`None.` uses the installer's default target.
