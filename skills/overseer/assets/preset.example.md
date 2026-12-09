# Example preset

Copy to `presets/<name>.md` beside `SKILL.md`, or name it `default.md` in `presets/` for implicit selection. Replace placeholders. Presets layer on base and may override only the sections below.

ORCHESTRATE
| Preset | Mode |
| :--- | :--- |
| <orchestrate preset or base> | <fast|balanced|cheap> |

MODELS
| Role | Pool | Provider | Model | Options |
| :--- | :--- | :--- | :--- | :--- |
| orchestrator | <pool> | <provider> | <model> | <options> |
| advisor | <pool> | <provider> | <different-family model> | <options> |
| advisor-fallback | <pool> | <provider> | <different-family model> | <options> |

LIMITS
| Setting | Value |
| :--- | :--- |
| max_orchestrators | 3 |
| max_advisor_calls | 4 |
| report_max_lines | 40 |
| counter_rounds | 2 |
| brief_max_lines | 15 |
| expected_minutes | 60 |
| first_checkpoint_minutes | 20 |
| maximum_minutes | 120 |
| extension_ceiling_minutes | 180 |

timezone: <IANA timezone>
