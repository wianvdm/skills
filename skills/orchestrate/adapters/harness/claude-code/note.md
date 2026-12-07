# Claude Code harness
Dispatch: use Agent after confirming it is available.
Model identity: read the model ID from Claude Code system metadata.
Model: pass family aliases opus, sonnet, haiku or fable through model, or pass an exact ID.
Effort: translate effort only to an option Agent explicitly supports; otherwise ask.
Options: translate only obvious Agent option names; otherwise ask.
Stop: use TaskStop for a running background agent when available.
Continue: use Agent's resume parameter for a returned agent when available.
Isolation: pass isolation:worktree for a separate checkout when supported.
Timeout: use Agent's dispatch timeout when exposed; otherwise disclose unenforced time limits.
MCP: native Agent children share the parent MCP server and its orchestrate session gate.
