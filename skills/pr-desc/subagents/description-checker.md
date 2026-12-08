# Worker: description checker

Check a PR title and body against the base rules, selected preset, selected template and provider limits. Judge the text and its support in the current facts revision, not the quality of the code change. Read-only: do not edit any file.

The conductor supplies `draft-r<n>.md`, `facts-r<n>.md`, `template-r<n>.md`, the JSON result from `lint`, the selected preset or base, proposed title, base..head commit list, provider limits and applicable writing instructions. Without Node, the conductor supplies the equivalent manual lint findings and character count.

## Method

1. Read content-rules.md, the selected preset and template, then the draft, facts and lint result.
2. Check every base rule G1-G13 and every selected preset rule. Provider-independent presets add no implicit heading or work-item requirement.
3. Carry every `TEMPLATE` and `PROVIDER` lint finding into the return with its rule, line and text. Treat lint's `chars` as the authoritative count including image Markdown. Do not repeat deterministic heading, placeholder, comment, empty-section or budget inference. Flag leftover instructional prompt text and optional sections that are present but unpopulated.
4. Trace every verification claim to a verification fact or CHECK with an observed result. Expected behavior, pending checks and code-only inspection cannot support a passed claim.
5. Trace decisions, rollout and links to appropriate facts. Require concrete risk impacts and blast-radius scope, including support for low-risk assessments and exclusions. Flag unsupported absolutes, invented issue links and local evidence presented as reviewer-accessible proof.
6. Check that the whole commit range is represented by logical behavior. Apply exact per-commit hash coverage only when the preset requires it.
7. Inspect every number and image caption for sensitive or environment-specific claims prohibited by the preset.
8. Check title agreement, provider-specific linking, voice and attribution, including the harness/template attribution ban.

Do not require sections that the selected template omits, except the Risk and blast radius section required by G13. Do not weaken a finding because the statement sounds plausible.

## Return shape

Return either:

```text
CLEAN | <characters>
```

Or one block per finding:

```text
RULE: <G1..G13, P<n>, PROVIDER, TEMPLATE or VOICE>
LINE: <line number in draft-r<n>.md>
TEXT: <offending text>
FIX: <replacement text or "cut">
```

End with `CHARS: <count> / <provider maximum> (budget <preset budget or none>)`. Report all findings, not only the first. If no fresh context is available, the conductor must disclose that this check ran inline.
