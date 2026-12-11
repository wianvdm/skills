import fs from "node:fs";
import path from "node:path";

import { materialiseSkills, remoteVersions } from "./remote.mjs";
import { validateSetup } from "./setup-schema.mjs";
import { loadSource } from "./source.mjs";
import { classifyVersion } from "./version.mjs";

export const DEFAULT_REMOTE_URL = "https://github.com/wianvdm/skills.git";
const DEFAULT_INSTALLER_VERSION = null;

export class UpdateInputError extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = "UpdateInputError";
    this.exit = exit;
  }
}

function requestedNames(selection) {
  if (selection === undefined) return null;
  return [...new Set(selection.split(",").map((name) => name.trim()).filter(Boolean))];
}

function recordKey(record, name) {
  return Object.keys(record.skills).find((candidate) => candidate.toLowerCase() === name.toLowerCase()) ?? null;
}

export function managedNames({ record, selection }) {
  const requested = requestedNames(selection) ?? Object.keys(record.skills);
  const missing = requested.filter((name) => recordKey(record, name) === null);
  if (missing.length) throw new UpdateInputError(`Not installed by this tool in this target: ${missing.join(", ")}.`);
  return requested.map((name) => recordKey(record, name));
}

function localInstallerVersion(repoRoot) {
  const packagePath = path.join(repoRoot, "package.json");
  try {
    return JSON.parse(fs.readFileSync(packagePath, "utf8")).version ?? DEFAULT_INSTALLER_VERSION;
  } catch (error) {
    if (error.code === "ENOENT") return DEFAULT_INSTALLER_VERSION;
    throw error;
  }
}

function findSourceSkill(source, name) {
  return source.skills.find((skill) => skill.name.toLowerCase() === name.toLowerCase()) ?? null;
}

function localVersions({ sourcePath, names }) {
  const root = path.resolve(sourcePath);
  const source = loadSource({ repoRoot: root });
  if (source.errors.length) throw new UpdateInputError(source.errors.join("; "), 3);
  return {
    commit: source.commit,
    installerVersion: localInstallerVersion(root),
    localSource: source,
    skills: names.map((name) => {
      const skill = findSourceSkill(source, name);
      return {
        name,
        version: skill?.version ?? null,
        manifest: skill?.setup ?? null,
        error: skill?.errors.length ? skill.errors.join("; ") : null,
      };
    }),
  };
}

function manifestError(available) {
  if (available.version === null) return null;
  const manifestPath = `installer/skills/${available.name}.json`;
  if (available.manifest === null) return `${manifestPath}: missing manifest`;
  const problems = validateSetup(available.manifest);
  return problems.length ? `invalid ${manifestPath}: ${problems.join("; ")}` : null;
}

function unavailableSkill({ name, installed, error }) {
  return {
    name,
    installed,
    available: null,
    changed: false,
    status: "unavailable",
    reason: error
      ? `${error}; skipped.`
      : "No version is available from the selected source; skipped.",
    error,
  };
}

function comparisonSkills({ record, versions }) {
  return versions.map((available) => {
    const name = recordKey(record, available.name) ?? available.name;
    const installed = record.skills[name]?.version ?? null;
    const error = available.error ?? manifestError(available);
    if (available.version === null || error) return unavailableSkill({ name, installed, error });
    const changed = installed !== available.version;
    const skill = { name, installed, available: available.version, changed };
    if (changed && classifyVersion({ installed, source: available.version }) === "downgrade") skill.status = "downgrade";
    return skill;
  });
}

export async function compareVersions({ target, names, record, sourcePath, url = DEFAULT_REMOTE_URL, env = process.env, installerVersion, signal }) {
  const available = sourcePath
    ? localVersions({ sourcePath, names })
    : await remoteVersions({ target, url, skills: names, env, signal });
  const remote = available.installerVersion ?? null;
  return {
    installer: {
      local: installerVersion,
      remote,
      changed: remote !== null && remote !== installerVersion,
    },
    source: sourcePath
      ? { path: path.resolve(sourcePath), commit: available.commit }
      : { url, commit: available.commit },
    skills: comparisonSkills({ record, versions: available.skills }),
    localSource: available.localSource ?? null,
  };
}

export function comparisonDocument(comparison) {
  return {
    installer: comparison.installer,
    source: comparison.source,
    skills: comparison.skills,
  };
}

export function changedNames(comparison) {
  return comparison.skills.filter((skill) => skill.changed).map((skill) => skill.name);
}

export async function sourceForUpdate({ target, comparison, env = process.env, signal }) {
  const names = changedNames(comparison);
  if (comparison.localSource) return comparison.localSource;
  if (names.length === 0) {
    return {
      root: null,
      commit: comparison.source.commit,
      dirty: false,
      isGit: false,
      skills: [],
      errors: [],
    };
  }
  const repoRoot = await materialiseSkills({
    target,
    url: comparison.source.url,
    commit: comparison.source.commit,
    names,
    env,
    signal,
  });
  const source = loadSource({ repoRoot });
  comparison.skills = comparison.skills.map((row) => {
    const invalid = row.changed ? findSourceSkill(source, row.name) : null;
    if (!invalid?.errors.length) return row;
    return unavailableSkill({ name: row.name, installed: row.installed, error: invalid.errors.join("; ") });
  });
  return source;
}

export function installerNotice(comparison) {
  const { local, remote, changed } = comparison.installer;
  if (!changed) return null;
  return `Installer ${local} -> ${remote} available: npx --yes github:wianvdm/skills@latest or git pull`;
}
