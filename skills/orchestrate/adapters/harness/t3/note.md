# T3 harness
Dispatch: use Agent only in the foreground with run_in_background:false for same-provider children with no extra settings; background children use delegate_task.
Model identity: use acquire's provider (T3 instance id), model and descriptor-filtered options; orchestrator_capabilities only if provider is absent.
Delegate target: copy them to target.providerInstanceId, target.model and target.options.
Effort: use acquire's filtered options entry.
Options: use those entries; otherwise ask.
Stop: call task_cancel with the delegate taskId.
Continue: use t3_thread_send on the returned child thread when available.
Isolation: set delegate_task isolation:worktree for a separate checkout; otherwise use shared.
Timeout: set timeoutMs for wait mode; asynchronous dispatch has no enforced timeout.
Reporting: completion wakes the parent; do not poll task_status.
