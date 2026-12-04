# Bug origin

Applies when `bug_origin` is on and the ticket type is `Bug`, or when any ticket's description reports something that used to work. Skip it for new features.

A bug's most useful missing field is when the behaviour changed and what changed it. The reporter rarely knows, and the answer reframes the requirements: a symptom present since 2019 is a design decision someone relies on, and a symptom introduced three weeks ago is a regression with a diff you can read.

A heuristic: report it as one, and never let it set a requirement status on its own.

## Recipe

1. **Resolve the symptom to lines.** Grounding resolves the named object; take the file and the lines that produce the reported behaviour.

   ```bash
   git log --oneline -20 -- <path>
   git blame -L <start>,<end> -- <path>
   ```

2. **Skip fix-shaped commits.** A blame landing on a commit whose message matches `fix|bug|patch|hotfix|regression|correct|issue` is usually a later repair, not the origin. Walk back through that commit's parent for the same lines:

   ```bash
   git log --format='%h %ad %an %s' --date=short -L <start>,<end>:<path>
   ```

   `-L` follows the lines through renames and gives the full change history for exactly that range. Slower than `blame`, and the one worth running.

3. **Search for the ticket id and every secondary-source id.** Mirrored tickets appear in commit messages under either:

   ```bash
   git log --all --format='%h %ad %s' --date=short --grep='<ticket id>'
   git log --all --format='%h %ad %s' --date=short --grep='<secondary id>'
   ```

4. **Apply the preset's bug-origin extras** (Object map). Dated migration scripts carry the date an object last legitimately changed; a script the build never registers never ran, which is an origin in itself; a deployed source of truth caps a repo-derived origin at `medium` until the deployed body is compared.

## What to report

One `Origin` row in `context.md` Item facts:

```
Origin: 4919a350 (2026-08-14, "Scope tile-coverage assert to Debug builds"), medium (70%)
Basis: git log -L on src/web/orders/list.js:88-104; the three later commits
       touching these lines are fix-shaped and were walked past.
Means: regression, roughly five weeks old. The diff at that commit is readable and small.
```

Confidence bands are the same as everywhere else, and blame-derived origins rarely exceed `medium`: a line's last toucher is not always the behaviour's author. When the walk is inconclusive, say `unknown` and name what you tried. An unknown origin is a fine answer; a confident wrong one sends the fix to the wrong place.

## What it never does

Assign blame to a person. Report the commit, the date, and the diff. `%an` is in the recipe because it helps find who can answer a question, not because the report names who broke it.
