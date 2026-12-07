# pools
Annotated placeholder registry. Replace `main`, `provider`, model and window tokens with local values; replace the `example` usage-adapter token with an installed reader.

POOLS defines machine-wide pool ids, positive caps and optional usage bindings. A trailing `?` marks an optional idle window. MODEL WINDOWS adds model-specific bindings. COSTS declares optional percentage-point estimates for bound windows. SETTINGS overrides defaults; machine-wide keys belong here, while preset-scoped keys may also appear in a preset.

POOLS
| Pool | Cap | Usage | Notes |
| :--- | :--- | :--- | :--- |
| main | 3 | example:provider/short_window,long_window? | Placeholder pool; use `-` for no usage source. |

MODEL WINDOWS
| Pool | Model | Usage |
| :--- | :--- | :--- |
| main | model-core | example:provider/model_window |

COSTS
| Key | Window | Points |
| :--- | :--- | :--- |
| main:model-core | model_window | 5 |

SETTINGS
| Setting | Value | Notes |
| :--- | :--- | :--- |
| stale_minutes | 15 | Machine-wide reading staleness threshold. |
| pace_ahead | ask | Registry default for preset-scoped pace action. |
