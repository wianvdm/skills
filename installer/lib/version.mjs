const VERSION_PATTERN = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(value) {
  if (typeof value !== "string") return null;
  const match = VERSION_PATTERN.exec(value);
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (!parts.every(Number.isSafeInteger)) return null;
  return { major: parts[0], minor: parts[1], patch: parts[2] };
}

export function compareVersions(first, second) {
  const left = typeof first === "string" ? parseVersion(first) : first;
  const right = typeof second === "string" ? parseVersion(second) : second;
  if (!isVersion(left) || !isVersion(right)) {
    throw new TypeError("compareVersions requires two valid versions");
  }
  for (const part of ["major", "minor", "patch"]) {
    if (left[part] < right[part]) return -1;
    if (left[part] > right[part]) return 1;
  }
  return 0;
}

export function classifyVersion({ installed, source, sameContent }) {
  const from = parseVersion(installed);
  const to = parseVersion(source);
  if (!to || (installed != null && !from)) return "unversioned-change";
  if (!from) return "new";

  const comparison = compareVersions(from, to);
  if (comparison > 0) return "downgrade";
  if (comparison < 0) {
    return to.major > from.major ? "major" : "upgrade";
  }
  return sameContent ? "same" : "unversioned-change";
}

function isVersion(value) {
  return value !== null && typeof value === "object"
    && ["major", "minor", "patch"].every((part) => Number.isSafeInteger(value[part]) && value[part] >= 0);
}
