---
name: prototype
description: Use on /prototype, or for disposable UI variations, clickable logic/state models, decision pages, or throwaway high-fidelity builds before implementation.
argument-hint: "[preset | preset:<name>] [question]"
metadata:
  version: "v1.0.0"
---

# Prototype

## Preset resolution

1. A first token matching `presets/<token>.md` case-insensitively selects that preset; remaining text is the question. The explicit form is `preset:<name>`; an unknown explicit name stops the run, lists available names and asks.
2. Otherwise the whole input is the question. Read `default.md` in `presets/` when it exists.
3. With neither, use the base. There is no skill-specific detection.

`default` names the user's file, never the base. No presets ship with the skill; `assets/preset.example.md` shows their shape. Read only the selected preset and the references this run needs. Presets are self-contained: none includes another, and an explicit selection replaces the default.

A preset layers on the base and explicitly names what it replaces; its existence never discards the base. Overridable only: scope refinement, never the `<scope>/<skill>` order; inline styles and their source order; the shell template; the baseline source; component vocabulary and feature class prefix; domain cautions. Never overridable: Rules 1-9, branch choice, pricing, round immutability, the ignore check, publication, or other skill invocation. Inline instructions in the question win over the preset within the overridable list.

Print this before the first artifact is written and repeat it in the artifact's note. Base uses `<name>` = `base`:

```text
prototype: preset <name> (named|default|base), branch <ui|logic|decisions|build>, scope <scope>
```

## Branch

| Question | Read |
|---|---|
| Appearance: layout, hierarchy, density | `references/ui.md` |
| Behaviour: rule, calculation, threshold, state model | `references/logic.md` |
| The arc: decisions, settled build, rounds, record | `references/rounds.md` |

Ambiguous and the user is present: ask. Otherwise follow the kind of code the question touches and state the assumption in the artifact header.

## Rules

1. **One shareable file.** One artifact per round: a single HTML file that opens from `file://`, an email attachment, or a download, with no repo, server, bundler, framework, or build step present. Inline all CSS and JS and embed every image, font, and icon it uses. No external stylesheet, script, import, fetch, or runtime dependency.
2. **Self-explaining.** A client or first-time viewer reads it cold, with no conversation, earlier round, or record: plain-language purpose and context, the feedback wanted, and any assumption or open question that bears on the answer, visible in the artifact.
3. **Generic fallback.** Base runs use neutral self-contained inline CSS, system fonts, one accent, no remote asset, and `assets/generic.shell.html` as the shell. Placeholders substitute literally; no template engine.
4. **Prototype only.** No production edits to source, template, bundle, config, or build; the artifact never ships and the skill never publishes. State lives in memory, data faked inline: no persistence, network call, or write.
5. **Real data, domain language.** Labels, columns, and magnitudes read like the business. No lorem ipsum, no `foo`, no placeholder emails.
6. **Chrome is marked.** Proto bar, note, variant, and price-block styles sit in a `PROTOTYPE CHROME ONLY` block, apart from proposed styles. Nothing in the chrome ships.
7. **Priced alternatives, declared axes.** Declare two to four structural axes before drafting; every option moves at least one. Each option ends with its price: new CSS rules, new classes, precedent, risk, cost, gain.
8. **Immutable rounds.** A revision is a new file. Never edit a reviewed file; the folder is the decision history.
9. **Record.** `{feature}-record.md` in the same scope is the living decision record; schema lives in `references/rounds.md`. Write it at capture only. It is separate metadata: never required to interpret an artifact.

## Artifacts

Purpose: a client-readable decision file for the current question.
Location: `.artifacts/<scope>/prototype/`, files directly inside. Explicit user output paths take precedence.
Scope: established ticket or work item, then thread, project, or feature when nothing broader is known. A preset may refine scope without reversing the `<scope>/<skill>` order. Add nesting only for a known collision or actual child scopes. Resolve once per arc; never invent identifiers or reorganize earlier rounds. When discovery finds multiple active scopes, ask.
Authority: write only inside the resolved scope. Production implementation, commits, and publication are reserved for separate user requests.
Recovery: a file is incomplete until `check` passes; fix it in place until it is surfaced, and stop with the errors after two failed fixes. Once surfaced it is immutable under Rule 8. Resume from `{feature}-record.md` and the highest round in scope.

| File | Required content | Mutation |
|---|---|---|
| `{feature}-{artifact}-r<n>[-<label>].html` | Self-contained question, resolution line, and branch content | Immutable |
| `{feature}-record.md` | Decisions and artifact links per `references/rounds.md` | State; capture only |

Before the first write, run `git rev-parse --is-inside-work-tree`. Inside a Git worktree, require project `.artifacts/` to pass `git check-ignore`; stop and surface a failure, and never edit an ignore file. Outside one, proceed without the check and record `Git ignore: not applicable (non-Git workspace).` in the hand-over output beside the resolution line.

Completion: `check` passes, the resolution line is printed, and the artifact path and any record path are surfaced.

## Check and hand over

Run `node scripts/prototype.mjs check <file>`. It prints JSON `{file, ok, errors:[{rule,line,text}]}` and exits 0 when okay, 1 on violations, or 2 on usage errors.

Without Node, check the same rules manually: no `<link` (`external-link`), script `src` attribute (`external-script`), `@import` (`css-import`), or HTTP, HTTPS, or protocol-relative `url()`, `src`, `srcset`, `poster`, `data`, `action`, `xlink:href`, or SVG `image`/`use` `href` (`remote-url`); no `fetch(`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `navigator.sendBeacon`, `import(`, remote static `import ... from`, `new Worker(`, or `new SharedWorker(` (`network`); no `localStorage`, `sessionStorage`, or `indexedDB` (`storage`) or remaining `PROTOTYPE_*` or `{{TITLE}}` tokens (`placeholder`); require `PROTOTYPE CHROME ONLY` (`chrome-block`) and a `proto-bar` class (`proto-bar`). Reword visible text that trips a check; there is no allow-list.

The base requires no browser, preview, or Artifact tool. When the host offers a local browser preview, open the file once and fix layout breaks before hand-over; otherwise state `not rendered`.

Surface the artifact path and one line per option, plus the record path when one exists. Do not pre-pick a winner. On an answer, capture it in the record and stop. Implementing the winner is a separate request.
