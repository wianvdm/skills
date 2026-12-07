# example
Annotated routing overlay: replace placeholder aliases, provider and model families with user-local choices.

POOLS selects registry pools and their ceiling. Ahead sets the pace-only action; `-` inherits. MODELS defines aliases and tiers 1 (strongest) through 3 (cheapest). ROUTES covers every required role; ADVISE and ESCALATE are optional. SETTINGS overrides preset-scoped defaults. For a settings-only preset, omit POOLS, MODELS and ROUTES and keep only SETTINGS: base host-native advisory dispatch remains.

POOLS
| Pool | Level | Ahead | Notes |
| :--- | :--- | :--- | :--- |
| main | ok | ask | Placeholder pool ceiling. |

MODELS
| Alias | Pool | Provider | Model | Options | Tier | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| light | main | provider | model-light | effort=low | 3 | Placeholder light-role family. |
| core | main | provider | model-core | effort=high | 1 | Placeholder core-role family. |

ROUTES
| Role | Order |
| :--- | :--- |
| [RECON] | light, core |
| [RUNNER] | light, core |
| [UNIT] | core, light |
| [FEATURE] | core, light |
| [REVIEW] | core, light |
| [ARCH] | core |
| [JUDGE] | core |
| [ADVISE] | core, light |
| [ESCALATE] | core |

SETTINGS
| Setting | Value | Notes |
| :--- | :--- | :--- |
| ttl_core_min | 90 | Placeholder preset-scoped lease TTL. |
| pace_ahead | ask | Default action when pace alone turns a pool off. |
