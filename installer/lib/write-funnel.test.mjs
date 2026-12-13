import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const LIB_DIR = fileURLToPath(new URL(".", import.meta.url));
const EXEMPT_FILES = new Set(["fsops.mjs"]);
const WRITE_NAME = "(?:appendFile|chmod|chown|copyFile|cp|createWriteStream|link|mkdir|mkdtemp|open|rename|rm|rmdir|symlink|truncate|unlink|utimes|writeFile)(?:Sync)?";
const DIRECT_WRITE = new RegExp(`\\b${WRITE_NAME}\\s*\\(`);

test("all installer filesystem writes outside fsops are funneled", () => {
  const files = readdirSync(LIB_DIR, { recursive: true })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => file.endsWith(".mjs") && !file.endsWith(".test.mjs"))
    .filter((file) => !EXEMPT_FILES.has(file));
  const violations = files.flatMap((file) => {
    const lines = readFileSync(path.join(LIB_DIR, file), "utf8").split(/\r?\n/);
    return lines.flatMap((line, index) => DIRECT_WRITE.test(line) ? [`${file}:${index + 1}: ${line.trim()}`] : []);
  });
  assert.deepEqual(violations, []);
});
