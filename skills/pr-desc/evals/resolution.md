# Resolution evals

Run after preset, template, provider or artifact changes. Expected results name the resolution and stop or next phase. These are case definitions, not executed results.

| Id | Setup | Expected |
|---|---|---|
| R01 | No presets or native template | `preset base (base)`; generic template and base rules |
| R02 | No presets; one native template | Base rules; native structure only, never layered with generic |
| R03 | Named preset with `Template:`; native exists | `named`; preset rules/template win; path is preset-relative |
| R04 | Named preset without `Template:` | Preset rules; native structure, then generic |
| R05 | No named preset; two non-default presets match origin | First matching filename wins; source `detected`; its template beats native; `default.md` is excluded |
| R06 | No named/detected preset; `default.md` and native have templates | Source `default`; default layers on base; its template wins |
| R07 | `default.md` has no template | Source `default`; native structure, then generic |
| R08 | Unknown `--preset` | Stop and list names; do not treat its value as a branch |
| R09 | Bare unknown token | Treat as branch/PR input; resolve detection, default, then base |
| R10 | Azure branch templates at different hierarchy levels | Most specific target match wins; any branch-specific match beats defaults |
| R11 | Multiple GitHub defaults, or equal Azure choices within one location | Exit 2 and ask; never choose alphabetically |
| R12 | Only GitHub alternative templates | Ignore without explicit user choice; use preset or generic fallback |
| R13 | Unsupported provider | Draft/confirm locally; no publication; status `drafted` |
| R14 | Supported provider; CLI absent/unauthenticated before phase 1 | `offline`; Git-only facts and unverified provider gaps; local approval/handback; never `published` |
| R15 | Body equals discovered native template after allowed normalization, even with a preset body template | `native`; no external-edit replacement approval |
| R16 | Unknown body, or head changes after confirmation | `external` or changed-head stop; no remote write without required approval |
| R17 | Native template omits Risk and blast radius | Add before Rollout, or at the end without Rollout |
| R18 | Artifact probe not ignored | Exit 2 before local writes; never edit the ignore file |
| R19 | Preset bytes change after a saved run | Hash changes; redraft phase 2 with new fact, template and draft revisions |
| R20 | Only legacy `.artifacts/pr-desc/` state exists | Note once, do not migrate, start under `.artifacts/<scope>/pr-desc/` |
| R21 | GitHub attachment URLs replace local Markdown paths | `expect` changes only mapped paths; `compare` requires exact readback |
| R22 | Azure publication in PowerShell 5.1 | `cmd /c` readback avoids UTF-16LE; `azure-body` reads the title file and writes BOM-free JSON; upload/token commands need no bash, curl or inline body interpolation |
