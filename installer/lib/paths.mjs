import path from "node:path";

const MAX_PATH_LENGTH = 200;
const RESERVED_DEVICE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
const FORBIDDEN_CHARACTER = /[<>:"|?*\u0000-\u001F\u007F]/;

export function defaultCaseInsensitive(platform = process.platform) {
  return platform === "win32" || platform === "darwin";
}

export function foldKey(rel, caseInsensitive) {
  return caseInsensitive ? rel.toLowerCase() : rel;
}

export function validateRelPath(rel) {
  if (typeof rel !== "string") return "path must be a string";
  if (rel.length > MAX_PATH_LENGTH) return `path exceeds ${MAX_PATH_LENGTH} characters`;
  if (rel.includes("\\")) return "path contains a backslash";
  if (path.posix.isAbsolute(rel) || path.win32.isAbsolute(rel)) return "path is absolute";
  if (FORBIDDEN_CHARACTER.test(rel)) return "path contains a forbidden or control character";
  if (rel.length === 0) return "path is empty";

  for (const segment of rel.split("/")) {
    if (segment.length === 0) return "path contains an empty segment";
    if (segment === "." || segment === "..") return "path contains a dot segment";
    if (segment.endsWith(".") || segment.endsWith(" ")) return "path segment ends in a dot or space";
    if (RESERVED_DEVICE.test(segment.split(".")[0])) return "path contains a reserved device name";
  }
  return null;
}

function globPattern(glob) {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index];
    if (character === "*" && glob[index + 1] === "*") {
      index += 1;
      if (glob[index + 1] === "/") {
        index += 1;
        pattern += "(?:[^/]+/)*";
      } else {
        pattern += ".*";
      }
      continue;
    }
    if (character === "*") {
      pattern += "[^/]*";
      continue;
    }
    pattern += /[\\^$.|?+()[\]{}]/.test(character) ? `\\${character}` : character;
  }
  return new RegExp(`^${pattern}$`, "i");
}

export function matchGlob(rel, glob) {
  return globPattern(glob).test(rel);
}

export function isProtected(rel, globs) {
  return globs.some((glob) => matchGlob(rel, glob));
}

export function isKept(rel, keep) {
  const key = foldKey(rel, true);
  return keep.some((entry) => foldKey(entry, true) === key);
}

export function findCaseCollisions(rels) {
  const groups = new Map();
  for (const rel of rels) {
    const key = foldKey(rel, true);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(rel);
  }
  return [...groups.values()].filter((group) => group.length > 1);
}
