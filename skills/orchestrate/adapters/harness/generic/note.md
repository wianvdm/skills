# Generic harness
Dispatch: use any host-native subagent tool when present.
Selection: confirm the tool before dispatch; with none, ask once for plan-only packets or abort.
Model identity: read provider and model from harness metadata, never self-identification.
Model IDs: ask for an exact ID when no model list exists and independence needs it.
Effort: use a listed effort variant or the host's obvious effort option; otherwise ask.
Options: translate only obvious host option names; otherwise ask.
Stop: use the host's native stop or cancel operation.
Continue: continue a returned agent only when the host supports it.
Isolation: ask when independence requires isolation the host does not clearly support.
Timeout: pass the dispatch timeout when supported; otherwise disclose unenforced time limits.
