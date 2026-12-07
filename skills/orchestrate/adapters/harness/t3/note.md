# T3 harness
Dispatch: use Agent only in the foreground with run_in_background:false for same-provider children with no extra settings; background children use delegate_task.
Model identity: read providers, models and options from orchestrator_capabilities and T3 metadata.
Delegate target: set target.providerInstanceId and target.model from orchestrator_capabilities.
Effort: translate effort variants into target.options entries named by orchestrator_capabilities.
Options: use delegate_task target.options names from orchestrator_capabilities; otherwise ask.
Stop: call task_cancel with the delegate taskId.
Continue: use t3_thread_send on the returned child thread when available.
Isolation: set delegate_task isolation:worktree for a separate checkout; otherwise use shared.
Timeout: set timeoutMs for wait mode; asynchronous dispatch has no enforced timeout.
Reporting: completion wakes the parent; do not poll task_status.
