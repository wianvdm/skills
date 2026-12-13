import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

import { assertInsideSandbox } from "./sandbox.mjs";

const SANDBOX_ROOT = process.env.SKILLS_SANDBOX_ROOT;
const WRITE_OPEN_FLAGS = fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT
  | fs.constants.O_TRUNC | fs.constants.O_APPEND;
const PATH_WRITERS = {
  appendFile: [0],
  chmod: [0],
  chown: [0],
  copyFile: [1],
  cp: [1],
  lchmod: [0],
  lchown: [0],
  link: [0, 1],
  lutimes: [0],
  mkdir: [0],
  mkdtemp: [0],
  mkdtempDisposable: [0],
  rename: [0, 1],
  rm: [0],
  rmdir: [0],
  symlink: [1],
  truncate: [0],
  unlink: [0],
  utimes: [0],
  writeFile: [0],
};

if (!SANDBOX_ROOT) throw new Error("SKILLS_SANDBOX_ROOT is required by the sandbox guard.");

function isWriteOpen(args) {
  const flags = args[1];
  if (typeof flags === "number") return (flags & WRITE_OPEN_FLAGS) !== 0;
  return typeof flags === "string" && /[wax+]/.test(flags);
}

function displayPath(target) {
  if (Buffer.isBuffer(target)) return target.toString();
  return String(target);
}

function guardPath(target) {
  if (typeof target === "number") return;
  if (typeof target === "object" && target !== null && !Buffer.isBuffer(target) && !(target instanceof URL)) return;
  try {
    assertInsideSandbox(SANDBOX_ROOT, target);
  } catch (cause) {
    const message = `sandbox guard: blocked write outside ${SANDBOX_ROOT}: ${displayPath(target)}`;
    process.stderr.write(`${message}\n`);
    const error = new Error(message, { cause });
    error.code = "SANDBOX_WRITE_BLOCKED";
    throw error;
  }
}

function checkArguments(name, indexes, args) {
  if (name.startsWith("open") && !isWriteOpen(args)) return;
  for (const index of indexes) guardPath(args[index]);
}

function wrapMethod(module, name, indexes) {
  const original = module[name];
  if (typeof original !== "function") return;
  module[name] = function (...args) {
    checkArguments(name, indexes, args);
    return original.apply(this, args);
  };
}

function wrapPromiseMethod(name, indexes) {
  const original = fsPromises[name];
  if (typeof original !== "function") return;
  fsPromises[name] = async function (...args) {
    checkArguments(name, indexes, args);
    return original.apply(this, args);
  };
}

for (const [name, indexes] of Object.entries(PATH_WRITERS)) {
  wrapMethod(fs, name, indexes);
  wrapMethod(fs, `${name}Sync`, indexes);
  wrapPromiseMethod(name, indexes);
}
wrapMethod(fs, "open", [0]);
wrapMethod(fs, "openSync", [0]);
wrapPromiseMethod("open", [0]);
wrapMethod(fs, "createWriteStream", [0]);
syncBuiltinESMExports();
