# Installer TUI council: UI/UX review

> Provenance: TUI council review of the uncommitted installer v1.1 (2026-12-11), copied verbatim apart from machine paths and links to captures that are not in the repo.

- Order: tui-council rev 1 (read-only). Written 2026-12-11 08:25 SAST.
- Artifact: uncommitted installer v1.1 + alt-screen fix (`installer/install.mjs`, `installer/lib/cli.mjs`, `installer/lib/tui/**`, `installer/lib/tui-prompter.mjs`, `installer/lib/output.mjs`, `installer/lib/prompt.mjs`).
- Evidence: smoke-test gallery frames 01-19 (110x32, PS 5.1 under node-pty), the earlier v1.1 frame captures, the user's live PowerShell and Claude Code transcripts. None of these captures are in the repo; re-capture with the PTY harness to check a claim.
- Constraints held: zero dependencies, PS 5.1 console primary, `specs/decision-tree.md` section 6 semantics unchanged unless flagged **semantics**.
- Members:
  - **A**: Claude Fable 5.2 (`claude-fable-5-2`, effort high), terminal-UX designer lens. Report in Appendix A.
  - **B**: Kimi K3.1 Pro (`kimi-coding/k3.1-pro`, thinking high), code-grounded feasibility and consistency lens. Report in Appendix B. Two earlier dispatches failed on `getaddrinfo EAI_AGAIN api.kimi.com`; the third ran after the overseer's "force kimi".
- Discipline: independent briefs, no peer findings shared, evidence per finding, no scores. Orchestrator spot-checked A2, A3, A5, B-02, B-03, B-06 against code; all hold.

## Verdict

Install works end to end and the core guarantees hold: only listed options are selectable, Enter never confirms, NO_COLOR is honoured, `q`/Ctrl-C exits 130 cleanly. The UX fails the user's ask in four places: decisions speak in flag values, some menu paths reach dead ends that offer "continue", the update flow never shows versions, and setup commands are not reliably copy-ready. One outright bug: the numbered fallback shows `1) yes 2) no` but rejects `1` and `2` (`prompt.mjs:80-86`, `157-164`).

## Ranked improvements

Severity in brackets is the higher of the two members'. IDs point into the appendices.

### Must

1. **Decisions say what happens** [high] (A1, A14 counter, B-11). Human labels in place of `snapshot`/`leave`, `override`/`save-mine`/`keep-mine`; a consequence line under every option; the differing or conflicting files above the options; `Decision 1 of 3 · commit`; `(default)` on the default. Values, defaults and outcomes unchanged. Effort M.
2. **No dead ends** [high] (A2). A blocked plan (`plan.exit >= 2`) currently shows plan review with "enter continue · esc back" and then exits 2 with no reason (`cli.mjs:1004-1007`). Remove lists unmanaged skills it cannot remove; Restore is offered with no snapshots. Fix: picker shows only actionable skills (others disabled with a reason), Restore disabled when empty, and any remaining block renders a notice with the reason and "enter back · q quit". Effort M.
3. **Fallback confirm accepts what it shows** [high] (B-03). Accept `1`/`2` alongside `y`/`n`; error lists the same inputs. Bug fix. Effort S.
4. **Setup commands are copy-ready** [high] (B-01, A7, A19). Never ellipsize `run:`/`undo:` lines (`render.mjs:22-43` truncates after `shell-command.mjs:139-156` wraps); scrollable payload; "Run this in another terminal."; options become "I ran it, check again" / "Skip for now (asked again next run)" / "Never ask again for this step". The spec promised "exact copy-ready commands". Effort M.
5. **Update shows versions** [high] (A3, B-05). The comparison goes through `showNotice` and is wiped by the next prompt (`terminal.mjs:102-108`); plan rows carry no version. Add `from -> to` to plan summary and detail; keep the comparison above the plan and in the final summary. Effort S-M.
6. **Feedback during slow work** [medium] (A10, B-06). Check/Update freeze on the previous frame while `execFileSync` git runs up to 60 s (`remote.mjs:34`); apply does validation and staging before its first yield. Step 1: a phase line ("Checking github.com/... for new versions") written and awaited before the blocking call (TTY writes are asynchronous on Windows, so an unawaited write may not appear). Step 2, later: async `execFile` with abort, then a spinner. Effort S then L.
7. **Every screen says what you are doing** [high] (A4, A15). Command name in the header on every step; Confirm restates verb, skills, counts and target; keys become `y apply now · n cancel, change nothing · esc back to plan`. Drop "Enter alone does not confirm." as a standing line; keep it as the error. Effort S.
8. **One clear ending** [medium] (A9, B-12, B-13). One exit line on the main screen (`Exit: n`, coloured by outcome), not `Exit: 0` plus `exit 0`; tone result lines green/yellow/red with text labels kept; `q` before apply says "Quit. Nothing was changed."; a numbered "Next" list; MCP reconnect notice only when an external step changed; preset hint points at Configure. Effort S.

### Should

9. **Plan review summary-first** [medium] (A8, B-10). Totals sentence first, then an aligned table (skill, action, version, non-zero counts with `+`/`~`/`-`). Zero counts hidden. Detail adds conflicts and version, which the CLI already shows. "Scroll" hint only on overflow. Split `keep` into unchanged / yours / extra in detail. Fits 80 columns. Effort M.
10. **Status first, back to the menu after** [high per A, B] (B-02, A5). The command contract says "status then menu" (`setup-skill-spec.md:29`) but the TUI skips it (`cli.mjs:1123`). Show a one-screen status summary (or the state line on the menu, item 14), and after read-only commands and recoverable errors offer "enter back to menu · q quit". **Semantics:** section 6.0 is one command per invocation; a loop needs an exit-code rule (last command's code). Owner decision. Effort M.
11. **Back keeps your answers** [medium] (A13, B-07, B-04). Esc on decision k goes to k-1 with earlier answers retained; Back from Restore review returns to the snapshot picker (today `flags.snapshot` pins the first pick, `cli.mjs:979-981`). Effort S-M.
12. **Skill picker reads as a table** [medium] (A6). Aligned columns with a header; selectable rows at normal weight (today every unfocused row is dim, `tui-prompter.mjs:68-73`); green `[x]`; `2 of 12 selected`; plain state words (glossary); empty-submit error says "skill", not "option" (`reducer.mjs:3`). Effort M.
13. **Header and footer fit** [medium] (A11, B-08, B-14). Short SHA plus `*` for dirty, middle-elided target path; step total per flow (Configure and Restore are not 7-step flows, and their pickers say "Decisions"); footer pinned to the last row, error above it; at 60 columns the footer drops verbs, never `esc`/`q`. Effort S-M.
14. **State-aware menu** [medium] (A12). Description beside every command; one state line ("12 available · 1 installed · 2 on disk, not tracked"); inapplicable commands disabled with a reason; no network call at startup. Default focus stays Status for `[ni]` parity. Effort M.
15. **Plain-mode escape hatch and non-colour error marker** [medium] (A16, B-09). `--no-tui` and `SKILLS_NO_TUI=1` select the numbered prompter; inline errors start with `! `. FORCE_COLOR must not imply alt-screen support. Effort S.
16. **`?` help screen** (overseer note, A new patterns). Full-screen notice: keys plus a five-term glossary. Reuses the `notice` kind (`reducer.mjs:6`). Effort S.
17. **Vocabulary pass** (A22, B string inventory, overseer note). Apply the glossary below everywhere: TUI, numbered fallback and CLI output. One overflow marker (`... n more`), one separator (`·`). Effort S.
18. **Numbered fallback states the allowed answers up front** [medium] (A17). "Skills (numbers separated by commas, or a for all):" before the first wrong answer. Effort S.

### Could

19. Keys: `j`/`k`, Home/End, PgUp/PgDn, digits on select screens (never on Confirm); settle window only on a new screen; redraw on `resize`; erase-to-end-of-line instead of full `2J` (A18, B feasibility). Effort M.
20. "Same answer for the remaining N" on repeated adoption decisions (A14). **Semantics-adjacent**: still one recorded decision per skill. Owner decision. Effort M.
21. `c` copies the focused setup command via `clip.exe` (A new patterns). Effort S-M.
22. CLI output polish (A21): drop "(row 14)", short plan id, "Everything is up to date." instead of "No skills selected.", status snapshot line with `skill/id` and local time, sandbox prints env for the current shell only, sandbox-specific `--help`. Effort M.
23. Apply footer "ctrl-c stop (nothing is left half-written)" (A20). Effort S.
24. Real PS 5.1 conhost check of yellow (SGR 33) and dim (SGR 2); frames come from node-pty only (A23, B-09). Effort S.
25. Type-to-filter `/` in the skill picker: both members say defer at 12 skills (key clashes with `a`/`d`/`q`/`y`/`n`; reopens typed input closed for bug B1). Revisit past ~20 skills.

## Disagreements and judgement

| Topic | A | B | Judgement |
|---|---|---|---|
| Setup command truncation | low (A19) | high (B-01), with 80-col captures | **Must.** B has rendered evidence and the spec promises copy-ready commands. |
| Menu loop vs one command per run | high (A5), semantics-adjacent | Not raised; asks for spec'd initial status (B-02) | **Should**, owner decides the loop. Initial status is spec'd and not a semantics change; the loop is. |
| Progress feedback cost | S: print a line first (A10) | L: sync git blocks timers; make async first (B-06) | Both right at different depths. Ship the awaited phase line now (S); spinner only after async git (L). |
| Exit line | Only when non-zero | One `Exit: n` always | **Always one `Exit: n`**, coloured. Consistent with CLI output and with how the user checks `$LASTEXITCODE`. |
| "Unmanaged" wording | Replace ("on disk, not tracked") | Keep `Unmanaged`, consistently | **Replace.** The overseer and the user's ask both call for plain language; the internal state name stays. |
| Step counter | Breadcrumb `1 Skills > 2 Decide > 3 Plan > 4 Apply` | Per-command step sequence | **Breadcrumb with per-flow count** (`Install · step 2 of 4`), which keeps the spec's literal `step n of m`. |
| Overflow marker | ASCII `...` | `... n more lines` | Same direction; use `... n more` (shorter, ASCII-safe on PS 5.1). |
| Filter | Defer | Defer | Agreed. The user's Claude Code `/skills` screen has search, but at 12 skills it costs more than it gives. |

## Revised flow, screen by screen

Mockups are 80 columns max. `[colour]` marks SGR colour; every colour is paired with a word or glyph so NO_COLOR loses nothing. Header line 2 middle-elides the path. Remote URLs, snapshot ids, commands and counts in mockups are illustrative.

### 1. Menu (entry)

```
 skills installer                                     v1.1.0  source f97179e*
 Target  ~\.claude\skills
 12 available  [green]1 installed[/]  [dim]2 on disk, not tracked[/]

 What do you want to do?

 [cyan]> Status     See what is installed (changes nothing)[/]
   Check      Look for newer versions (changes nothing)
   Update     Install newer versions of installed skills
   Install    Add skills to this folder               11 not installed
   Remove     Remove installed skills, keep your own files
 [dim]  Restore    Put back a saved copy                    no saved copies[/]
   Configure  Create a preset from a skill's example

 [dim]up/down move · enter select · ? help · q quit[/]
```

### 2. Skill picker

```
 Install · step 1 of 4 · Skills                       source f97179e*
 Target  ~\.claude\skills

 Which skills do you want to install?                  [bold]2 of 12 selected[/]

       Skill              Version  On this machine       If selected
   [green][x][/] commit             v1.0.0   on disk, not tracked  [yellow]you decide[/]
 [cyan]> [x] council            v1.0.0   not installed         install[/]
   [ ] debrief            v1.2.0   not installed         install
   [ ] loop               v1.1.0   not installed         install
   ... 7 more
   [ ] wian-skills-setup  v1.0.0   not installed         install

 [dim]council: files you add under presets/ are never overwritten.[/]

 [red]! Press space to select a skill first.[/]       (only after empty enter)
 [dim]space select · a all/none · enter next · esc back · q quit[/]
```

Remove uses the same screen with only removable skills selectable; the rest show `[dim]- not installed by this tool[/]`.

### 3. Decision (adoption; conflict uses the same layout)

```
 Install · step 2 of 4 · Decide                       source f97179e*

 [bold]Decision 1 of 3 · commit[/]

 commit is already in your skills folder, but this installer did not put
 it there. 1 file differs from the released v1.0.0:
   [yellow]~ SKILL.md[/]

 What should happen to your copy?

   Save my copy, then install v1.0.0
     Your copy is kept as a saved copy you can put back with Restore.
 [cyan]> Leave it as it is                                          (default)[/]
     Nothing changes. commit stays untracked and gets no updates.

 [dim]up/down move · enter choose · esc previous decision · ? help · q quit[/]
```

Conflict options: "Use the new version (my changes are overwritten)", "Save my copy, then update", "Keep my files (skip this update)" (default).

### 4. Plan review

```
 Install · step 3 of 4 · Plan                         source f97179e*

 [bold]Install 1 skill, take over 1[/]          8 files written, 1 copy saved

   Skill     Action      Version        Files
   commit    take over   none -> v1.0.0 [yellow]~1 replaced[/]  copy saved
   council   install     none -> v1.0.0 [green]+7 new[/]

 Nothing is written until you confirm.

 [dim]d file list · enter next · esc back · q quit[/]
```

### 5. Confirm

```
 Install · step 4 of 4 · Confirm

 [bold]Apply this plan to ~\.claude\skills?[/]

   install    council   7 new files
   take over  commit    1 file replaced; your copy saved

   [green]y[/]    Apply now
   n    Cancel, change nothing
   esc  Back to the plan

 [red]! Press y to apply or n to cancel.[/]               (only after enter)
 [dim]y apply · n cancel · esc back · q quit[/]
```

Remove: title `[red]Remove 2 skills from ...?[/]`, rows show deleted counts and "your own files stay".

### 6. Apply

```
 Install · Applying

 [cyan]Checking files...[/]                       (phase line, written before work)

   [green]ok[/]  commit    taken over, 1 replaced, copy saved
   [cyan]..[/]  council   writing 4 of 7

 [dim]ctrl-c stop (nothing is left half-written)[/]
```

### 7. Result

```
 Install · Done

 [green]2 skills applied[/] to ~\.claude\skills

   [green]ok[/]  commit    taken over  v1.0.0   undo: Restore > commit
   [green]ok[/]  council   installed   v1.0.0

 Next
   1. Restart Claude Code to load the new skills.
   2. Optional: council has a preset example. Choose Configure to copy it.

 [dim]enter back to menu · q quit[/]
```

Leaving prints the same lines once on the main screen, then `[green]Exit: 0[/]`. A skipped skill reads `[yellow]skipped[/] standards  left as it is (your choice)`; if the exit code stays 1 for that case, say why on the exit line: `[yellow]Exit: 1 (1 skill skipped)[/]`.

### 8. Blocked notice (replaces the dead-end plan review)

```
 Remove · Cannot continue

 [red]! commit was not installed by this tool, so it cannot be removed here.[/]

   To manage it, run Install and choose "Save my copy, then install".

 [dim]enter back to skills · q quit[/]
```

### 9. Status

```
 Status                                               source f97179e*
 Target  ~\.claude\skills

   Skill        Installed  Latest   State
   commit       v1.0.0     v1.0.0   [green]up to date[/]
   council      v1.0.0     v1.0.0   [yellow]changed by you[/] (SKILL.md)
   orchestrate  v1.1.0     v1.2.0   [yellow]update available[/]
   voice        -          v1.0.0   [dim]on disk, not tracked[/]
   ... 8 more (up/down)

 Saved copies: 2 (commit/3f2a 10 Dec 20:43, voice/91bc 10 Dec 20:44) 12 KB
 Pending setup: orchestrate/register

 [dim]up/down scroll · enter back to menu · q quit[/]
```

### 10. Check / Update

```
 Update · step 1 of 3 · Versions

 [cyan]Checking github.com/wianvdm/skills for new versions...[/]   (while git runs)

   Skill        Installed  New
   orchestrate  v1.1.0     [green]v1.2.0[/]
   pr-desc      v1.0.0     [green]v1.1.0[/]
   10 others are up to date.

 [dim]enter review the update plan · esc back · q quit[/]
```

Check ends here with "enter back to menu". Nothing new: `[green]Everything is up to date.[/]` The update plan (screen 4) keeps the Version column.

### 11. Configure

```
 Configure · step 1 of 2 · Skill

 Which skill's example preset do you want to copy?

 [cyan]> council   assets/preset.example.md[/]
   voice     assets/preset.example.md
 [dim]  commit    no example preset[/]

 [dim]up/down move · enter choose · esc back · q quit[/]
```

```
 Configure · Done

 [green]Created[/] presets/smoke.md in council.
 Edit it, then use it with: /council preset smoke

 [dim]enter back to menu · q quit[/]
```

Nothing installed: the menu row is disabled with "install a skill first", not a thrown exit 2.

### 12. Setup step

```
 Install · Setup · 1 of 1 · orchestrate/register

 orchestrate needs an MCP server registered. Run this in another terminal:

   Run:  node ~\.claude\skills\orchestrate\scripts\install.mjs
         --harness claude-code                          (wrapped, never cut)
   Undo: node ~\.claude\skills\orchestrate\scripts\install.mjs
         --uninstall

 [cyan]> I ran it, check again[/]
   Skip for now       asked again next run
   Never ask again    recorded; this step stays off

 [dim]up/down move · enter choose · c copy command · q quit[/]
```

### 13. Sandbox (CLI)

```
PS> node installer/install.mjs sandbox --seed empty install --skill voice
Sandbox 5aad5bf3 at <temp>\skills-sandbox-5aad5bf3
Your real skills folder is not touched.
...install output...
Exit: 0
Clean up: node installer/install.mjs sandbox --clean 5aad5bf3
```

Env lines only for the current shell, behind `--verbose`. `sandbox --help` prints sandbox usage only and fits 24 rows. Interactive TUI inside a sandbox shows `[yellow]SANDBOX 5aad5bf3[/]` at the start of header line 1.

## Wording glossary

Internal state names and flag values stay; only display text changes.

| Current term | Where seen | User-facing term |
|---|---|---|
| unmanaged | F02, status, plan | on disk, not tracked |
| absent | F02, status | not installed |
| adopt / adopt existing folder | F02, F04, F05 | take over |
| Snapshot and adopt this skill? | F03 | What should happen to your copy? |
| snapshot (option) | F03 | Save my copy, then install vX |
| leave (option) | F03 | Leave it as it is |
| snapshot (noun) | status, plan, Restore | saved copy |
| pinned snapshot | plan | saved copy (kept until you delete it) |
| prune / pruned | status, result | delete old saved copies |
| override | conflict | Use the new version (my changes are overwritten) |
| save-mine | conflict | Save my copy, then update |
| keep-mine | conflict | Keep my files (skip this update) |
| held / hold | status, plan | update skipped (your changes kept) |
| protected / kept / user-owned | F02, F05 | yours, never overwritten |
| extra | plan detail | not part of the skill, left alone |
| keep n (summary count) | F04 | unchanged n (detail splits unchanged / yours / extra) |
| pending n / pending upstream copies | F04, plan detail | new version waiting (n files) |
| pending setup | status, result | setup step to finish |
| upstream / released / source | plan.mjs:405, cli.mjs:458 | new version (vX) / source |
| recheck / skip / decline | setup | I ran it, check again / Skip for now / Never ask again |
| managed | menu, help | installed by this tool |
| Plan (verb) | menu "Plan managed skills" | Install newer versions |
| Not applied. / Interrupted. | cancel paths | Cancelled. Nothing was changed. / Stopped. Nothing is left half-written. |
| Exit: 0 + exit 0 | F07, F18 | one `Exit: 0` |
| `...` / `…` overflow | render.mjs:148, 185 | `... n more` |
| Select at least one option. | reducer.mjs:3 | Select at least one skill. |
| Enter alone does not confirm. | F06 | (error only) Press y to apply or n to cancel. |
| No skills selected. (all current) | F11 | Everything is up to date. |

## Not verified

- Real PS 5.1 conhost (non-ConPTY) rendering of alt screen, SGR 33 yellow and SGR 2 dim: frames come from node-pty.
- Screen readers (Narrator, NVDA): no evidence.
- Current-code frames at 80x24, and in-TUI Setup, conflict, Remove, Restore and Update screens: findings there rest on code and v1.1 frames.

## Next step

Owner decides items 10 and 20 (semantics). The musts (1-8) are a coherent first slice: wording and layout in `tui-prompter.mjs`/`render.mjs`, the dead-end gate in `cli.mjs`, the fallback fix in `prompt.mjs`, and an awaited phase line before `compareVersions`.

---

# Appendix A: Member A (Claude Fable 5.2, effort high)

## Findings

Evidence key: `F01`..`F19` = smoke-test gallery frame NN (current code, 110x32). `v11/<name>` = earlier v1.1 frame capture `<name>` (pre-alt-screen, 64 or 80 cols). Neither set is in the repo. Paths are under `installer/lib/`.

No current-code frame exists for Setup, the conflict decision, Remove, Restore or Update inside the TUI, the in-TUI error line, or 80x24. Claims about those rest on code or v11 frames and are marked `unknown (visual)`.

| ID | Severity | Screen / area | Finding and evidence | Proposed fix | Effort |
|---|---|---|---|---|---|
| A1 | high | Decisions | Question and options do not match. F03 line 4 asks "commit: Snapshot and adopt this skill?" (yes/no shape); the answers are raw flag values `snapshot` / `leave`. Only the focused option shows its consequence (F03 line 7), against tui-spec line 16. Nothing says which files differ or how many. No "decision k of n". Conflict prompt is a statement, "Local files conflict with upstream" (`plan.mjs:405`), with options `override` / `save-mine` / `keep-mine`. | Human labels, consequence under every option, evidence block above the options via the existing `lines` payload (`render.mjs:210`), "Decision 1 of 3 · commit" title, `(default)` tag on the `[ni]` default. Defaults unchanged. | M |
| A2 | high | Blocked plan (exit 2) | Dead end with false affordances. When `plan.exit >= 2` the TUI shows plan review, ignores the answer and returns 2 (`cli.mjs:1004-1007`). Footer still offers "enter continue · esc back". The reason is absent: `planDetail` omits `skill.needs` (`tui-prompter.mjs:104-118`), and the main screen prints only `exit 2`. Reachable from the menu: Remove lists every source skill, and an unmanaged one gates with "Remove requires a managed skill" (`plan.mjs:91`); Restore with no snapshots (`cli.mjs:854`). The user can pick answers outside the question, against the ask. `unknown (visual)`. | Show only removable skills in the Remove picker, or render the rest disabled with a reason. Disable Restore when no snapshots exist. For remaining blocks use a notice screen: reason, "enter back to skills · q quit". | M |
| A3 | high | Update (returning user) | Versions never reach the user. The comparison goes through `showNotice` (`cli.mjs:958`), which prints and returns at once; the next prompt redraws over it and clears `pendingSummary` (`terminal.mjs:106-107`). Plan summary and detail carry no version line (`tui-prompter.mjs:96-118`); CLI `renderPlan` does (`output.mjs:107`). The user confirms an update without seeing `v1.0.0 -> v1.1.0`. `unknown (visual)`. | Add from -> to version to the plan summary row and the detail header. Keep the comparison as deferred lines above the plan. | S |
| A4 | high | Steps 2-5 context | The chosen command is not on screen after step 1. Header is `step n of 7 · <step>` (`tui-prompter.mjs:140-149`); F02 reads "Skills / Select at least one skill." for install, remove and restore alike. Confirm is "Apply this plan?" with no recap (F06 lines 4-5), also for Remove. | Command in the header on every step. Confirm restates verb, counts and target. | S |
| A5 | high | Session shape | One command, then the shell. Status, Check, Configure and every write command return from `main` (`cli.mjs:1138-1156`). Thrown errors close the TUI and print on the main screen (`cli.mjs:1159-1176`): Configure with nothing installed exits 2 with "configure requires an installed skill." (`cli.mjs:831`). The ask was "a menu the user can go through". | After read-only commands and recoverable errors, show the result with "enter back to menu · q quit". **Semantics-adjacent:** section 6.0 defines one command per invocation; a loop needs a rule for the session exit code (suggest the last command's). | M |
| A6 | medium | Skill picker | Hierarchy inverted: every unfocused row is dim, including the checked `[x] commit` row (F02 lines 5, 8-17), because `stateTone` maps `absent` / `unmanaged` to dim (`tui-prompter.mjs:68-73`). Rows are dot-joined, not aligned. Jargon: `absent`, `unmanaged`, `adopt or leave`, `protected presets/**`. No selected count. Empty submit error says "option", prompt says "skill" (`reducer.mjs:3`). | Aligned columns with a header row; normal weight for selectable rows; green `[x]`; dim only for disabled rows. Plain labels: "not installed", "on disk, not tracked". "2 of 12 selected". | M |
| A7 | medium | Setup | Options are bare `recheck` / `skip` / `decline` with no consequences (`tui-prompter.mjs:228-231`; v11/full-install-11-setup). Skip (ask again next run) versus decline (recorded for good, section 6.6.4) is invisible. Prompt is a statement: "alpha/register: external setup is absent." | "I ran it, check again" / "Skip for now (asked again next run)" / "Never ask again for this step", each with a consequence line. | S |
| A8 | medium | Plan review | Summary row is seven dot-joined counts, mostly zeros (F04 lines 5-6), uncoloured. At 80 cols every row truncates: "commit: adopt" plus the fixed tail is 81 chars (`tui-prompter.mjs:99`; v11/full-install-07-plan shows `· s...` at 64). Detail drops conflicts and version, which the CLI shows (user transcript lines 73, 77 vs `tui-prompter.mjs:104-118`). "up/down scroll" shown when nothing scrolls (F04 line 7). "Press d" appears twice. Wording: "snapshot skill: 1 files; adopt" (F05 line 7). | Table: skill, action, version, non-zero counts with `+` `~` `-` signs, totals line first. Scroll hint only on overflow (already done for confirm, `render.mjs:100`). | M |
| A9 | medium | Apply / result | "applied" is not green (F07 lines 3-4 carry no colour spans; tui-spec line 23 says green applied). Two exit lines: "Exit: 0" then "exit 0" (F18 lines 23-24). `q` prints "Interrupted." (`cli.mjs:1173`). Preset hint "copy assets/preset.example.md to presets/<name>.md" (F07 line 5) does not mention Configure, which does exactly that. "Reconnect Claude Code MCP clients..." appears on every apply captured (F07, F08, F14, F16). | Tone the result lines (`ok` / `warn` / `error`). One exit line, shown only when non-zero. "Quit. Nothing was changed." for `q` before apply. Numbered "Next" list; MCP notice only when an external step changed. | S |
| A10 | medium | Loading | No feedback while Check or Update compares against the remote, or while busy probes run: `compareVersions` runs with no prior print (`cli.mjs:803-817`, `941-954`), so the menu frame stays frozen. `unknown (visual)`. | Print "Checking <remote>..." under the header before the call. | S |
| A11 | medium | Layout, all screens | No whitespace or regions: header, title, prompt, options and hints run together on rows 1-13, rows 14-32 empty (F01). Hints float (row 13, 18, 8, 7, 16, 6 across F01-F06). "Command" appears three times (F01 lines 1, 3, 4). Header line 2 truncates the source SHA to `f...` (F01 line 2); with the real target it is 85 chars, so it truncates at 80 too. `step n of 7` is fixed (`tui-prompter.mjs:26`): F03 to F04 to F06 to F07 ends on "6 of 7", and flows without decisions skip step 3. | Blank separator rows, hints pinned to the last row, error on the row above. Short SHA plus dirty mark, middle-truncated path. Step total computed per flow, or a breadcrumb. | M |
| A12 | medium | Command menu | Only the focused command has a description (F01 lines 5-12). Jargon in details: "managed", "source version", "Plan" as a verb (`tui-prompter.mjs:9-16`). No state on entry: the status table is no longer shown before the TUI menu (`cli.mjs:1123`). Focus starts on Status even on a fresh target. Inapplicable commands are selectable. | Description beside every command, one state line, badges ("1 update", "no snapshots"), focus on the most relevant command, disabled rows with reasons. `[ni]` default stays `status`. | M |
| A13 | medium | Back navigation | Esc on decision k returns to the skill picker, not decision k-1 (`cli.mjs:516`, `990`), and discards earlier answers. Hint says only "esc back". | Step back one decision, keeping earlier answers as initial focus; or label "esc back to skills". | S-M |
| A14 | medium | Many decisions | The user's own first run had 11 unmanaged skills (transcript lines 24-34). `a` then Enter yields up to 11 identical screens with no counter. | Counter (A1) plus "same answer for the remaining N". **Borderline semantics:** section 6.4.6 says one decision per skill; this still records one per skill but changes how it is asked. | M |
| A15 | medium | Confirm | Three negatives with unclear outcomes: "n no" exits the installer with "Not applied." (`cli.mjs:1029-1032`), esc returns to the plan, `q` exits 130. "Enter alone does not confirm." describes a non-action (F06 line 5). | "y apply now · n cancel and exit · esc back to plan". Drop the Enter line; keep the error on Enter (`reducer.mjs:5`). | S |
| A16 | medium | Accessibility | No way to force the plain prompter on a capable terminal (`cli.mjs:1110`; `color.mjs:45-54`). Every key clears and redraws the whole screen with the cursor hidden (`terminal.mjs:150`, `185`), which screen readers re-read in full. `unknown` (not tested with Narrator or NVDA). The in-screen error is distinguished by colour only: v11/confirm-enter-01 shows it as a plain line. | `--no-tui` and `SKILLS_NO_TUI=1`. Prefix errors with `! `. Park the visible cursor on the focused row. | S |
| A17 | medium | Narrow fallback | Skills prompt is "Available skills:" then a bare `>` (v11/narrow-fallback-01); "comma-separated numbers, or a for all" appears only after a wrong answer (`prompt.mjs:205-206`). Command prompt lists raw values without descriptions (`prompt.mjs:176-179`). | Put the allowed-answer hint in the prompt. Use labels and details in the command list. | S |
| A18 | low | Keys and redraw | Arrows, space, enter, esc, a, d, y, n, q only (`keys.mjs:15-36`): no j/k, Home/End, PgUp/PgDn, digits or `?`. Input is ignored for 30 ms after every redraw, including cursor moves (`terminal.mjs:153-164`), so key repeat can drop. Full `2J` clear per key may flicker on conhost. No resize listener. All `unknown (visual)`. | Add the keys. Apply the settle window only when a new screen opens; multi-char paste is already ignored by exact-match decoding (`keys.mjs:41`). Redraw with home plus erase-to-end-of-line. Redraw on `resize`. | M |
| A19 | low | Setup commands | Every TUI line passes through `fitLine` (`render.mjs:169-170`), so a command token longer than the width is cut with `...` and is no longer copy-ready. Payload cannot scroll on select screens. The user needs a second terminal while the prompt waits; nothing says so. `unknown (visual)`. | Never truncate `run:` / `undo:` lines; hard-wrap them. "Run this in another terminal." Optional `c` copy. | S-M |
| A20 | low | Apply | `q` aborts mid-apply (`tui-prompter.mjs:130-138`) with no hint: the apply screen has no footer (`render.mjs:229-234`). | Ctrl-C only during apply, with a one-line hint. | S |
| A21 | low | CLI output (F08-F19) | "(row 14)" exposes an internal table (F08 line 19). 64-hex "Plan id" in every plan. "Exit: 1" printed before a successful apply (F08 lines 25-30). "No skills selected." when everything is current (F11 line 28). Status snapshot line has no skill name, UTC ISO time, raw bytes (F15 line 28; `output.mjs:211-215`). Configure prints a bare path (F12 line 29). Sandbox prints 11 env lines for both shells before each command (F08 lines 1-11). `sandbox --help` prints the global help, taller than 32 rows (F19). | Drop row numbers from human output; short plan id; "Everything is up to date."; `skill/id`, local time, KB; "Created <path>. Edit it, then ..."; current shell only; sandbox-specific help. | M |
| A22 | low | Vocabulary | One concept, several words: source / upstream / released / installer (F01 line 2; `plan.mjs:405`; `cli.mjs:458`; `tui-prompter.mjs:12`). Separators `·` and `;` mixed (F04 vs F05). Two overflow markers, `...` and `…` (`render.mjs:2`, `186`). | One term per concept, one separator, one ASCII overflow marker. | S |
| A23 | low | Colour on PS 5.1 | Warn is SGR 33. The classic PowerShell 5.1 shortcut palette remaps that slot to off-white, so yellow can read as normal text. Dim is SGR 2, ignored by older conhost builds. `unknown` on this machine: frames come from a pty renderer, not conhost. | Never let colour be the only carrier: `!` / `ok` / `x` prefixes. Test once in a real PS 5.1 window. | S |

## Criteria

| Criterion | Result | Evidence |
|---|---|---|
| Primary scenarios complete without unexplained assumptions | fail | Adoption decision gives no evidence of what differs (F03). Update never shows versions (A3). `unmanaged`, `absent`, `protected`, `pending`, `snapshot skill: 1 files` unexplained (F02, F04, F05). |
| Controls, labels and feedback communicate actions and outcomes | fail | "enter continue · esc back" on a blocked plan both exit 2 (A2). "n no" exits the session (A15). "up/down scroll" with nothing to scroll (F04 line 7). Decision labels are flag values (F03). |
| States define behaviour and recovery | fail | Empty: Configure with nothing installed and Restore with no snapshots eject to the shell (A2, A5). Loading: none (A10). Error: thrown errors leave the TUI (`cli.mjs:1159-1176`). Success: uncoloured, duplicate exit lines (F07, F18). Cancel: "Not applied." for `n`, "Interrupted." for `q`. In-screen validation errors recover well (v11/confirm-enter-01, v11/esc-command-01). |
| Keyboard and accessibility | fail, partly unknown | Pass: focus uses `>` and `[x]`, not colour (v11/no-color-01); `NO_COLOR` / `FORCE_COLOR` honoured (`color.mjs:12-18`); under 60x12 falls back to numbered prompts (v11/narrow-fallback-01). Fail: no opt-out flag, colour-only error line, thin key set (A16, A18). Unknown: screen readers, real conhost colours (A23). |
| Layout fits 80x24 and 110x32 | 110x32 pass; 80x24 fail | 110x32: F01-F07 fit, 19+ rows unused, header line 2 truncated. 80x24: plan rows need 81+ cols, real-target header 85 (A8, A11); checkbox hints (77 chars) fit, and truncate below 77 (v11/full-install-03 ends `· e...`). No rendered 80x24 frame of current code: `unknown (visual)`. |
| Consistency | fail | Wording: A22. Marker style passes (`>` and `[x]` throughout). Exit line: "Exit: N", "exit N", "Interrupted." (F18 lines 23-24, 29-30). |

## Journeys

### First-time user, nothing installed

1. `node installer/install.mjs`: menu, focus on Status (F01). Six bare one-word commands; must arrow through each to learn it. No hint that nothing is installed (A12).
2. Picks Status to look around: table prints, installer exits (A5). Runs it again.
3. Picks Install: "Select at least one skill." (F02). All rows dim. "absent · install" needs translating (A6).
4. Presses Enter expecting to pick the focused row: "Select at least one option." Recovers with space.
5. Plan review (F04): "replace 0 · create 7 · delete 0 · keep 0 · snapshot 0 · pending 0". Presses `d` for the file list (F05), which is clear.
6. Confirm (F06): "Apply this plan?" with no recap and no target (A4). Enter is refused with a clear message. Presses `y`.
7. Apply flashes by; the shell shows "council: applied ... Exit: 0 / exit 0" in plain text (F18 lines 18-24). The preset hint gives no reason and no command (A9).

### First-time user, existing skill folders (the user's real first run, transcript lines 24-34)

1. Install, `a`, Enter: up to 11 decisions, one per differing skill, no counter (A14).
2. Each asks "Snapshot and adopt this skill?" with `snapshot` / `leave`, focus on `leave` (F03). "Adopt" is undefined; the differing files are not shown; the consequence of `snapshot` is hidden until focused (A1).
3. Esc on the third decision to recheck the first: lands on the skill picker, answers lost (A13).
4. Holding Enter leaves everything unmanaged and ends on "Nothing to apply." Safe, and the default is right, but it should be labelled as the default.
5. Plan review after choosing snapshot: "commit: adopt · replace 1 · ... · snapshot 1" (F04 line 5). Does not say the old copy can be restored, or how.

### Returning user: updates and local edits

1. Menu gives no sign that updates exist (A12). Picks Update.
2. Screen freezes during the remote comparison (A10). The version comparison is overwritten at once (A3).
3. No skill picker: changed skills are forced (`cli.mjs:960`). To update a subset the user must know to use Install instead. `unknown` whether intended.
4. Local edit conflicts with a new release: "Local files conflict with upstream" with `override` / `save-mine` / `keep-mine`, focus on `keep-mine`. Conflicted files not listed. `unknown (visual)`.
5. Plan review shows counts without versions or conflict paths (A8). Confirm has no recap.
6. Setup after an orchestrate update: `recheck` / `skip` / `decline` with no consequences; the command must be run in another terminal and nothing says so (A7, A19).
7. Remove: picker lists all 12 skills, most marked `skip` but selectable; choosing one ends in a silent `exit 2` (A2). Restore needs `skill/id`, but the status snapshot line omits the skill (A21).

## Mockups

All ASCII, 80 columns or fewer, SGR colours only. Every colour is paired with a word or glyph.

### Menu

```
 skills installer                                      v1.1.0  source f97179e*
 Target  ~\.claude\skills
 12 available  [green]1 installed[/]  [yellow]! 1 update[/]  [dim]2 on disk, not tracked[/]

 What do you want to do?

 [cyan]> Install    Add skills to this folder                   11 not installed[/]
   Update     Apply newer versions of installed skills    [yellow]! 1 update[/]
   Status     Show what is installed (read-only)
   Check      Look for newer versions (read-only)
   Remove     Remove installed skills, keep your own files
 [dim]  Restore    Put back a saved snapshot                   no snapshots yet[/]
   Configure  Create a preset from a skill's example
   Sandbox    Try the installer in a throwaway folder



 [dim]up/down move  enter select  ? help  q quit[/]
```

### Skill picker

```
 skills installer  [bold]Install[/]        [cyan][1 Skills][/] > [dim]2 Decide > 3 Plan > 4 Apply[/]
 Target  ~\.claude\skills                         source f97179e*

 Which skills do you want to install?                        [bold]2 of 12 selected[/]

       Skill              Version  On this machine       If selected
   [green][x][/] commit             v1.0.0   on disk, not tracked  [yellow]you decide: adopt[/]
 [cyan]> [x] council            v1.0.0   not installed         install[/]
   [ ] debrief            v1.2.0   not installed         install
   [ ] loop               v1.1.0   not installed         install
   [ ] orchestrate        v1.2.0   not installed         install
   ... 6 more below
   [ ] wian-skills-setup  v1.0.0   not installed         install

 [dim]council: files you add under presets/ are never overwritten.[/]

 [red]! Press space to select a skill first.[/]          (only after empty Enter)
 [dim]space select  a all/none  enter next  esc back  ? help  q quit[/]
```

### Decision

```
 skills installer  [bold]Install[/]        [green]1 Skills[/] > [cyan][2 Decide][/] > [dim]3 Plan > 4 Apply[/]
 Target  ~\.claude\skills                         source f97179e*

 [bold]Decision 1 of 3 - commit[/]

 commit is already in your skills folder but was not put there by this
 installer. 1 of 1 files differs from the released v1.0.0:
   [yellow]~ SKILL.md[/]

 What should happen to your copy?

   ( ) Snapshot, then update
       Save your copy as a pinned snapshot, then write the released files.
       Restore can put your copy back later.
 [cyan]> (o) Leave it as it is                                          (default)[/]
       Change nothing. commit stays untracked and gets no updates.

 [dim]up/down move  enter choose  esc previous decision  ? help  q quit[/]
```

### Plan review

```
 skills installer  [bold]Install[/]        [green]1 Skills > 2 Decide[/] > [cyan][3 Plan][/] > [dim]4 Apply[/]
 Target  ~\.claude\skills                         source f97179e*

 [bold]Plan: install 1 skill, adopt 1[/]          8 files written, 1 snapshot saved

   Skill     Action    Version            Files
   commit    adopt     (none) -> v1.0.0   [yellow]~1 replaced[/]   snapshot (pinned)
   council   install   (none) -> v1.0.0   [green]+7 new[/]

 Nothing is written until you confirm on the next step.



 [dim]d file list  enter next  esc back  q quit[/]
```

### Confirm

```
 skills installer  [bold]Install[/]        [green]1 Skills > 2 Decide > 3 Plan[/] > [cyan][4 Apply][/]

 [bold]Apply this plan to ~\.claude\skills ?[/]

   install  council   7 new files
   adopt    commit    1 file replaced; your copy saved as a pinned snapshot

   [green]y[/]  Apply now
   [bold]n[/]  Cancel and exit, change nothing
   esc  Back to the plan

 [red]! Press y to apply or n to cancel.[/]                    (only after Enter)
 [dim]y apply  n cancel  esc back  q quit[/]
```

For Remove the title becomes `[red]Remove 2 skills from ...?[/]` with deleted-file counts and "your own files stay".

### Apply progress

```
 skills installer  [bold]Install[/]        [green]1 Skills > 2 Decide > 3 Plan[/] > [cyan][4 Apply][/]

 Applying  [cyan][##########----------][/]  skill 1 of 2

   [green]ok[/]  commit    adopted, 1 replaced, snapshot saved
   [cyan]..[/]  council   writing 4 of 7   domains/ui.md

 [dim]ctrl-c stop (nothing is left half-written)[/]
```

### Result

```
 skills installer  [bold]Install[/]                                          [green]Done[/]

 [green]2 skills applied[/] to ~\.claude\skills

   [green]ok[/]  commit    adopted    v1.0.0   your old copy: Restore > commit
   [green]ok[/]  council   installed  v1.0.0

 Next
   1. Restart Claude Code to load the new skills.
   2. Optional: council ships a preset example. Choose Configure to copy it.

 [dim]enter back to menu  q quit[/]
```

On leaving, the same lines go to the main screen once. Exit line only when non-zero, e.g. `[yellow]exit 1: 1 setup step still pending[/]`. Exit codes unchanged.

## New patterns

| Pattern | What it does | Cost | Risk; zero-dep / PS 5.1 check |
|---|---|---|---|
| Breadcrumb header with command | Replaces fixed "step n of 7"; done steps green, current cyan and bracketed, later dim. | S | None. ASCII `>` separator. tui-spec line 13 asks for "step n of m"; keep a real per-flow count beside it if literal compliance matters. |
| Summary-first plan | One totals sentence, then an aligned table of non-zero counts; `d` keeps the file list. | M | None. Reuses `renderTable` (`render.mjs:252`). |
| Evidence block on decisions | Differing or conflicted files above the options. | S | Long lists need a cap ("and 9 more, d to list"). Data is already in the plan (`conflicts`, differing files). |
| Always-visible consequences | Consequence under every option when the screen has four or fewer options. | S | Uses more rows; fall back to focused-only when rows run short. |
| Return-to-menu loop | Read-only results and recoverable errors end with "enter back to menu". | M | Semantics-adjacent (A5): needs a session exit-code rule. Write commands can keep exiting if the owner prefers. |
| State-aware menu | Counts line, badges, disabled rows with reasons, focus on the likely command. | M | Needs a status scan before the menu. Do not touch the network at startup; show update badges only from a cached Check. |
| Inline help overlay (`?`) | Notice screen: key list plus a five-line glossary (tracked, snapshot, pinned, held, preset). | S | None. Uses the existing `notice` kind (`reducer.mjs:6`). |
| Pinned footer, error row, partial redraw | Hints on the last row, error above it, erase-to-end-of-line instead of `2J`. | M | Low. `ESC[K` and `ESC[J` work wherever the alternate screen already works. |
| Same answer for the rest | On decision k of n with identical options: "use this for the remaining n-k". | M | Borderline semantics (A14): per-skill decisions still recorded. Owner decides. |
| Plain-mode switch | `--no-tui` / `SKILLS_NO_TUI=1` selects the numbered prompter. | S | New flag in the CLI surface; no flow change. |
| Copy command (`c`) on Setup | Pipes the focused command to `clip.exe` (pbcopy / wl-copy elsewhere) through `child_process`. | S-M | Built-ins only. Clipboard write is a side effect, so only on keypress; hide the hint when the tool is missing. |
| Digit hotkeys | `1`-`9` jump to an option on select screens. | S | Low. Never auto-submit on confirm. |
| Type-to-filter (`/`) | Narrows the skill list. | M | Clashes with letter hotkeys (a, d, q, y, n) and reopens typed input, which the spec closed for bug B1. Not worth it at 12 skills. |
| Undo hint in the receipt | After adopt, override or remove, name the snapshot and the Restore path. | S | None. Ids are already in the result. |

---

# Appendix B: Member B (Kimi K3.1 Pro, thinking high)

## Findings

| ID | Severity | Screen / area | Finding and evidence | Proposed fix | Effort |
| :-- | :-- | :-- | :-- | :-- | :-- |
| B-01 | high | Setup commands | **Commands are not reliably copy-ready.** At 80 columns, required `run` and `undo` paths end in `...` in `setup-result-80-01-setup.txt` and `full-install-11-setup.txt`. `wrapCommand` leaves overlong tokens intact (`installer/lib/shell-command.mjs:139-156`), after which `fitLine` ellipsizes them (`installer/lib/tui/render.mjs:22-43`). Vertical overflow also keeps only the payload tail (`installer/lib/tui/render.mjs:185-203`), while select-screen keys scroll options, not payload (`installer/lib/tui/reducer.mjs:26-31`). | Give setup commands a scrollable preformatted region and a full-command detail view. Never replace command characters with ellipses; wrap only at shell-safe boundaries. Add a round-trip fixture with a path longer than 80 columns and vertical overflow. | M |
| B-02 | high | No-argument entry | **The TUI skips the required initial status.** The command contract says "status then menu" (`specs/setup-skill-spec.md`, section 3, no-args row), but `showInitialStatus` explicitly excludes the TUI (`installer/lib/cli.mjs:1123-1131`). Frame 01 opens directly on Command. | Show a readable status step inside the alternate screen, with scrolling and Enter to reach Command. Do not restore pre-alternate-screen output. | M |
| B-03 | high | Narrow/dumb-terminal confirmation | **The fallback displays answers its parser rejects.** It prints `1) yes`, `2) no` through `numberedPrompt`, but `parseConfirmation` accepts only y/yes/n/no (`installer/lib/prompt.mjs:80-86,157-164`). `narrow-fallback-02-numbered-confirm.txt` shows the misleading numbered prompt. A user following it three times exits with `InvalidAnswerError`. | Accept the displayed 1/2 choices, retaining y/yes/n/no if desired, and make the error text list the same accepted inputs. Add tests that answer every displayed choice literally. | S |
| B-04 | medium | Restore → Plan review → Back | **Back cannot change an interactively chosen snapshot.** The chosen id is written into `flags.snapshot` (`installer/lib/cli.mjs:979-981`); subsequent calls return it immediately without showing the picker (`installer/lib/cli.mjs:851-860`). Plan-review Back returns to skill selection, not snapshot selection (`installer/lib/cli.mjs:1014-1018`), so the user can only quit to choose another snapshot. | Track whether the snapshot came from the CLI or the picker. On Back from review, return to the picker and clear only the interactively chosen value. | S |
| B-05 | medium | Status, Check, Update notices | **Long output is tail-only and update comparisons are transient.** `renderOutput` discards every line above the last screenful (`installer/lib/tui/render.mjs:229-233`), with no scroll interaction in `showStatus`/`showNotice` (`installer/lib/tui-prompter.mjs:247-254`). The next prompt clears the frame and resets `pendingSummary` (`installer/lib/tui/terminal.mjs:102-108`). Update prints its comparison and immediately continues planning (`installer/lib/cli.mjs:957-964`), so it is neither reviewable nor retained in the final summary. | Use a scrollable notice/review screen requiring Enter. Include the comparison in the update plan or preserve it in the final summary; combine "No skill updates" with the comparison instead of replacing it. | M |
| B-06 | medium | Remote check/update and apply progress | **Slow work has no responsive loading state.** Check calls `compareVersions` before displaying anything (`installer/lib/cli.mjs:803-817`). Git uses `execFileSync`, including a 60-second fetch (`installer/lib/remote.mjs:31-43,68-76`), blocking timers and keyboard callbacks. Apply performs validation, staging and preparation before its first yield (`installer/lib/apply.mjs:52-98`), so Confirm can remain visible without feedback. Progress writes are also fire-and-forget (`installer/lib/cli.mjs:895-899`). | Print phase messages before remote and apply work. Convert git execution to async `execFile` with abort handling before adding a spinner; a timer alone would freeze. Serialize and await TUI writes. | L |
| B-07 | medium | Decisions → Back | **Back discards earlier decisions.** `resolveInteractiveDecisions` creates a fresh `perSkill` object on every invocation (`installer/lib/cli.mjs:505-524`). Returning from plan review invokes it again with the original decisions (`installer/lib/cli.mjs:985-990,1014-1017`), and Esc during decisions has the same effect. Multi-skill users must repeat answers. | Lift per-skill interactive decisions into the outer selection loop and retain them until command exit or an explicit reset. Keep the same defaults and outcomes. | M |
| B-08 | medium | Supported-width header and footer | **Supported sizes hide source context and controls.** Frames 01–07 reduce the source commit to `f...` at 110 columns because target and source share one ellipsized line (`installer/lib/tui/render.mjs:81-87,169-172`). At the supported 60-column minimum, the checkbox snapshot expects `enter continue...`, dropping Back and Quit (`installer/lib/tui/render.test.mjs:44-66`; `installer/lib/tui/color.mjs:1-2`). | Reserve space for a short but useful source id and middle-elide the target. Add compact or two-line responsive footers so every available action remains visible. | S |
| B-09 | medium | VT and alternate-screen detection | **TTY detection does not establish alternate-screen support.** `tuiSupported` checks TTY, raw mode, TERM and dimensions (`installer/lib/tui/color.mjs:45-54`), then the terminal unconditionally emits DEC private-mode and cursor sequences (`installer/lib/tui/terminal.mjs:8-13,181-185`). Evidence covers PowerShell 5.1 under node-pty (smoke-test results, not in the repo), not a legacy conhost session. Legacy-console behaviour is **unknown**. | Add a documented `--no-tui` escape hatch and test the actual supported console matrix. Keep colour detection separate from VT capability; FORCE_COLOR must not imply alternate-screen support. | M |
| B-10 | low | Plan summary | **Dense zero counts obscure the action, and "keep" combines different meanings.** Frame 04 repeats six counts, mostly zero. `keepCount` sums unchanged baseline files, user-owned files and extras (`installer/lib/tui-prompter.mjs:90-100`), although detail presents them differently. | Put action/version on one line and the required counts on another. Separate unchanged, user-owned and extra files in detail while retaining the specified summary counts. | S |
| B-11 | low | Decisions and overflow wording | **Raw flag values and mixed marker styles leak into the interface.** Frame 03 shows `snapshot` / `leave`; decision construction also exposes `save-mine` and `keep-mine` (`installer/lib/cli.mjs:456-489`). Setup exposes `recheck`, `skip`, `decline` (`installer/lib/tui-prompter.mjs:224-230`). Overflow uses both `... n more` and `… n more lines` (`installer/lib/tui/render.mjs:148-149,185-186`). | Map values to consequence-led labels such as "Snapshot, then adopt", "Leave unmanaged" and "Keep my files". Keep internal values unchanged and use one overflow marker. | S |
| B-12 | low | Apply result and exit | **Success prints two exit lines.** Frame 18 contains both `Exit: 0` and `exit 0`, produced by `renderResult` and TUI finalisation (`installer/lib/output.mjs:149-164`; `installer/lib/cli.mjs:1167-1176`). The capture itself records this duplication. | Suppress the result's exit line for TUI rendering and emit one consistently styled `Exit: n` after leaving the alternate screen. | S |
| B-13 | low | Result and error colour | **Semantic colour stops before the result.** Frame 07 shows `applied` as plain text. `renderResult` returns un-toned strings (`installer/lib/output.mjs:149-164`), and `resultLines` splits them without adding tones (`installer/lib/tui-prompter.mjs:120-122`). Errors and stops therefore also lack the requested result-level colour. | Return structured result lines with tones, or tone results from status fields rather than parsing display strings. Preserve all text labels for NO_COLOR. | M |
| B-14 | low | Flow headers | **Step metadata does not match short flows.** Every flow uses seven steps (`installer/lib/tui-prompter.mjs:20-26,140-147`). Configure and snapshot pickers reuse the generic Decisions header (`installer/lib/tui-prompter.mjs:192-199`; `installer/lib/cli.mjs:832,851-860`), and `showNotice` retains whichever header preceded it (`installer/lib/tui-prompter.mjs:252-254`). | Give each command its own step sequence and explicit result header; label the pickers Configure and Restore rather than Decisions. | S |

## Criteria

| Criterion | Result | Evidence |
| :-- | :-- | :-- |
| Primary scenarios complete without unexplained assumptions | fail | Main install/apply works in frames 01–07, but B-01 prevents reliable manual setup, B-02 skips the specified entry status, B-03 rejects displayed fallback answers, and B-04 prevents changing a restore selection through Back. |
| Controls, labels and feedback communicate actions and outcomes | fail | Constrained TUI choices and explicit confirmation are clear (`installer/lib/tui/reducer.mjs:56-76,100-109`), but fallback confirmation is contradictory and slow operations lack feedback. Raw decision labels, transient comparisons and duplicate exits weaken outcome communication. |
| Empty, loading, error, success and cancel states define behaviour and recovery | fail | Empty selection, invalid confirmation, cancellation and interruption have defined reducer behaviour (`installer/lib/tui/reducer.mjs:3-5,56-76,86-109`). Frame 18 confirms interrupt recovery. Loading is missing for synchronous remote/apply phases, and long error/result output is not scrollable. |
| Keyboard and accessibility: colour reliance, NO_COLOR, narrow terminals, screen readers | fail | Text markers and state names avoid colour-only meaning. NO_COLOR and FORCE_COLOR behaviour is implemented and tested (`installer/lib/tui/color.mjs:12-18`; `installer/lib/tui/color.test.mjs:6-22`). Narrow confirmation and truncated controls fail. Screen-reader behaviour is **unknown**: no assistive-technology evidence is present. |
| Layout fits 80x24 and the 110x32 capture | fail | Frames 01–07 fit the 110x32 flow, although the source id is truncated. The 80-column setup captures truncate required commands; 60-column snapshots truncate controls. |
| Consistency: one wording per concept, one marker style, one exit line | fail | Raw flags coexist with consequence prose, `hold`/`held`/`keep-mine` and two pending concepts coexist, two overflow markers exist, short-flow headers are inaccurate, and both `Exit: 0` and `exit 0` appear. |

## String inventory

Display-label changes below preserve internal state names, flags, defaults and decision semantics.

| Area | Current terms, markers or hints and location | Proposed single display wording |
| :-- | :-- | :-- |
| Commands | Title Case `Status` through `Sandbox` in TUI (`installer/lib/tui-prompter.mjs:8-16`); lowercase values in fallback and help (`installer/lib/prompt.mjs:174-180`; `installer/lib/output.mjs:9-17`) | Title Case in menus; lowercase only when naming the actual command. |
| Update description | "Plan managed skills…" in the menu versus "Update managed skills…" in help (`installer/lib/tui-prompter.mjs:11`; `installer/lib/output.mjs:12`) | "Review and update managed skills whose source versions changed." |
| Target/source | Header `target … · source …`; plan `Target:` / `Source commit:`; comparison `Source:` (`installer/lib/tui/render.mjs:81-86`; `installer/lib/output.mjs:77,90-96`) | `Target` and `Source commit` everywhere; use `Source` alone only for a URL. |
| Missing versions | `none` in skill options, plans and comparison (`installer/lib/tui-prompter.mjs:79`; `installer/lib/output.mjs:80,103-104`) | Keep `none` consistently for an absent version. |
| Unmanaged/adoption | `unmanaged`, `adopt or leave`, `Snapshot and adopt`, options `snapshot` / `leave` (`installer/lib/cli.mjs:339-351,456-467,478-489`) | State `Unmanaged`; action `Adopt or leave`; options `Snapshot, then adopt` and `Leave unmanaged`. |
| Conflicts | Options `override`, `save-mine`, `keep-mine`; actions `hold`; state `held` (`installer/lib/cli.mjs:456-489`; `installer/lib/tui-prompter.mjs:96-100`) | `Replace with released files`, `Save my copy, then update`, `Keep my files`; plan `Hold`; status `Held`. |
| Protected ownership | `protected`, `kept`, `user-owned, untouched`, `keep`, `extra` (`installer/lib/cli.mjs:352-361`; `installer/lib/tui-prompter.mjs:104-116`; `installer/lib/output.mjs:117-119`) | `Protected`, `Kept`, `User-owned`, `Extra`, always followed by `untouched` where true. |
| File operations | `replace`, `create`, `delete` in summary, detail and progress (`installer/lib/tui-prompter.mjs:96-116,234-237`) | Keep these lowercase verbs consistently. |
| Keep count | `keep n` combines unchanged baseline, user-owned and extras (`installer/lib/tui-prompter.mjs:90-100`) | Use `unchanged` for baseline files; count user-owned and extras separately in detail. |
| Pending files | `pending n`, `pending delete upstream copies`, `pending replace`, CLI `replace n pending upstream copies` (`installer/lib/tui-prompter.mjs:86-87,112-113`; `installer/lib/output.mjs:115-116`) | `Pending released files`; detail `delete pending released files` / `replace with pending released files`. |
| Pending setup | Status flag `setup: ids`, result `setup id: status`, prompt `external setup is state` (`installer/lib/output.mjs:141-143,167-174`; `installer/lib/tui-prompter.mjs:224-230`) | Always qualify as `Pending setup` or `External setup`; never leave `pending` unqualified. |
| Setup choices | `recheck`, `skip`, `decline`; remove uses `leave`, `cancel` (`installer/lib/tui-prompter.mjs:224-230`; `installer/lib/prompt.mjs:167-172`) | `Re-check`, `Skip for now`, `Decline permanently`, `Leave registered`, `Cancel`. |
| Snapshots | `snapshot`, `pinned`/`unpinned`, `Prune`, `pruned` (`installer/lib/output.mjs:97-100,112-113,159-160,212-216`) | `Snapshot` for creation, `Pinned snapshot` for retention state, `Prune snapshots` for deletion. |
| Confirmation | `y yes · n no`, `Enter alone does not confirm.`, `Press y to confirm or n to decline.` (`installer/lib/tui/render.mjs:100-102`; `installer/lib/tui-prompter.mjs:214-218`; `installer/lib/tui/reducer.mjs:5`) | Keep `y yes · n no`; use `Enter does not confirm; press y or n.` for both explanation and error. |
| Navigation | Select, checkbox, review, confirm and notice footers vary in order and wording (`installer/lib/tui/render.mjs:89-105`) | Common order: `up/down`, action keys, `enter`, `esc`, `q`; use `d detail` / `d summary`. |
| Empty selection | Prompt `Select at least one skill.` but reducer error `Select at least one option.` (`installer/lib/tui-prompter.mjs:181-188`; `installer/lib/tui/reducer.mjs:3,58-61`) | On the Skills screen, use `Select at least one skill.` for both. |
| Selection markers | `>` focus, `[x]` / `[ ]` checks (`installer/lib/tui/render.mjs:108-119`); numbered `1)` fallback (`installer/lib/prompt.mjs:61-67`) | Keep `>` and checkboxes for TUI, numbers only for fallback. |
| Overflow | `... n more` versus `… n more lines` (`installer/lib/tui/render.mjs:148-149,185-186`) | `... n more lines` in both directions. |
| Command labels | Lowercase `run:`, `undo:`, `env:` in TUI, fallback and result (`installer/lib/tui-prompter.mjs:48-64`; `installer/lib/prompt.mjs:45-58`; `installer/lib/output.mjs:126-145`) | `Run:`, `Undo:`, `Env:` everywhere. |
| No-op/cancel results | `Nothing to apply.`, `No changes applied.`, `Not applied.` (`installer/lib/cli.mjs:1021`; `installer/lib/output.mjs:149-163`) | Keep these for distinct states: no planned work, no resulting changes, user-declined apply. |
| Exit | `Exit: n` in plans/results and `exit n` after TUI (`installer/lib/output.mjs:123,163`; `installer/lib/cli.mjs:1175`) | One final `Exit: n`; no duplicate inside the TUI result. |
| Main-screen errors | `Error: message` after alternate-screen cleanup; inline reducer errors have no prefix (`installer/lib/cli.mjs:137-153`; `installer/lib/tui/reducer.mjs:3-5`) | Keep `Error:` only for final stderr; inline errors remain concise and red. |
| Notices | `Restart Claude Code…`, `Reconnect Claude Code MCP clients…`, preset copy hint (`installer/lib/cli.mjs:628-637,643-650`) | Keep these exact action-oriented notices; render them with their related result. |

## Feasibility notes

| Improvement area | What works with Node built-ins and PowerShell 5.1 | Risk and bounded approach |
| :-- | :-- | :-- |
| Progress and spinner | `setInterval`, ANSI redraw and async `child_process.execFile` need no dependency. Phase lines such as "Fetching remote versions" and "Staging files" are simpler than animation. | Current `execFileSync` blocks spinner timers and Ctrl-C handling. Make remote work async first; then add cancellation and serialize writes. A spinner added before that would be cosmetic and freeze. |
| Help overlay | A pure reducer state plus `?` decoding can reuse the existing alternate screen and scrollable notice renderer. A full-screen help page is simpler than a positioned overlay. | Preserve the prior screen, cursor and checked values explicitly. Do not introduce a second input loop. Compact responsive footers should land first because they solve the immediate discoverability failure. |
| Skill filter | `/` can enter a query mode backed by a string in reducer state; filtering options is cheap for the current list. | Printable input conflicts with global `a`, `d`, `q`, `y` and `n`. Define mode-specific keys, no-results behaviour, Esc handling and whether hidden selections remain checked. Medium complexity for little value at 12 skills; defer until lists grow. |
| Colour and NO_COLOR | Existing 16-colour SGR palette and NO_COLOR/FORCE_COLOR precedence are dependency-free. Text labels already preserve meaning without colour. | FORCE_COLOR indicates colour preference, not DEC alternate-screen support. Keep those decisions separate. Dim contrast in the captures does not establish real-console contrast; verify essential footer text without relying on dimming. |
| Narrow widths | The existing below-60 fallback is sound. The custom width functions support wide characters without a dependency. Responsive footers and structured two-line plan rows are localized changes. | Commands need content-preserving treatment, not more aggressive truncation. Tests currently assert fitting and round-tripping separately; add long-token cases that prove both simultaneously. |
| Resize | `stdout.on("resize", …)` can redraw the existing pure state using current columns/rows; cursor and checked selections already live independently of rendering. | Debounce and serialize redraws so an older asynchronous write cannot overwrite a newer frame. Preserve the input-settle guard without starving input during continuous resize. Real-console behaviour needs verification alongside node-pty. |
| Alternate screen and non-TTY fallback | `?1049h/l`, cursor visibility and raw mode work in the captured ConPTY sessions, and restoration paths are tested. A `--no-tui` route can reuse the existing numbered prompter. | `isTTY` cannot prove legacy conhost support. Actual legacy behaviour is **unknown**; avoid heuristic claims until manually tested. NO_COLOR should not disable cursor control or alternate-screen navigation. |
| Key decoding | Exact-chunk decoding currently prevents pasted or coalesced input from selecting unintended answers, and Ctrl-C still wins (`installer/lib/tui/keys.mjs:31-41`). | Fast coalesced arrows are intentionally dropped. A future streaming decoder must preserve paste rejection; do not relax it merely to support filtering or faster navigation. |

All proposed flow changes preserve adoption, conflict, version-gate, confirmation and apply semantics. B-03 only makes the fallback accept the choices it already displays; B-04 and B-07 implement the specified Back behaviour without changing any decision outcome.
