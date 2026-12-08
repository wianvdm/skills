// Model discovery for Claude Code: the Agent tool takes family aliases and the harness picks the version.
// ANTHROPIC_DEFAULT_<FAMILY>_MODEL, when set, maps that alias to a concrete id. Used only when no T3 cache answered for the provider.

const CLAUDE_PROVIDERS = new Set(["claude", "anthropic", "claudeAgent"]);
const FAMILIES = ["opus", "sonnet", "haiku", "fable"];

function aliasModel(family) {
  const mapped = process.env[`ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`];
  return { id: mapped || family, aliases: [family], options: {} };
}

export async function discover(provider) {
  if (!CLAUDE_PROVIDERS.has(provider)) return null;
  return { source: "claude-code", checked_at: null, kind: "aliases", models: FAMILIES.map(aliasModel) };
}
