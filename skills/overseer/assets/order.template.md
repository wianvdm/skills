# Order template

Fill every placeholder. Send the invocation line only at launch; revisions begin at ORDER. Keep the header short and put shared requirements in the linked immutable rules.

```markdown
$orchestrate <preset> <mode> contract phase for order <id> rev <n>

ORDER <id> rev <n>
Goal: <one verifiable outcome and why>
Method: <exact invoked skills and user wording, or none>
Context: <facts, exact paths, contracts, dependencies and scope.md path, or none>
Writable scope: <explicit files, no globs>
Done when: <observable checks; an orchestrate REVIEW child from another model family; user-visible evidence where applicable>
Pre-approved actions: <quoted user words, or none>
Time budget: start <ISO Z>, expected <ISO Z>, maximum <ISO Z>, extension ceiling <minutes>
Overseer thread id: <id>; OVERSEER <id> replaces it
Board: <absolute board path>
Rules: <absolute rules-v<version>.md path>; read before ACK
Report limit: <report_max_lines> lines
Report delivery: <t3 push|claude-code inbox>
Final action: deliver FINAL to the overseer by that method; write nothing afterward
```
