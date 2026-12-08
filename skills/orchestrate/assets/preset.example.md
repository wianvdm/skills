# example
Annotated routing overlay: replace placeholder aliases, provider and model families with user-local choices.

POOLS selects registry pools and their ceiling. Ahead sets the pace-only action; `-` inherits. MODELS defines aliases and tiers 1 (strongest) through 3 (cheapest). A Model cell is a family (`light-family`, newest offered), a family with a constraint (`core-family@>=2`; also `@latest` and `@2.1`) or a pinned id with a reason in Why pinned. ROUTES covers every required role; ADVISE and ESCALATE are optional. SETTINGS overrides preset-scoped defaults. For a settings-only preset, omit POOLS, MODELS and ROUTES and keep only SETTINGS: base host-native advisory dispatch remains.

POOLS
| Pool | Level | Ahead | Notes |
| :--- | :--- | :--- | :--- |
| main | ok | ask | Placeholder pool ceiling. |

MODELS
| Alias | Pool | Provider | Model | Options | Tier | Why pinned |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| light | main | provider | light-family | effort=low | 3 | |
| core | main | provider | core-family@>=2 | effort=high | 1 | |
| fixed | main | provider | model-fixed-id | effort=high | 2 | Placeholder pin: behaviour the family's newer versions changed. |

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
