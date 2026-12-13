import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";

import { makeSandbox } from "../test-support.mjs";
import { HASH_ID, hashBuffer, hashFile, hashTree, isBinary } from "./hash.mjs";

test("text hashes normalize a leading BOM and CRLF, while binary hashes stay raw", () => {
  const plain = Buffer.from("alpha\nbeta\n");
  const windows = Buffer.from("\uFEFFalpha\r\nbeta\r\n");
  assert.equal(HASH_ID, "sha256-lf-v1");
  assert.equal(isBinary(plain), false);
  assert.equal(hashBuffer(windows), hashBuffer(plain));

  const binary = Buffer.from([0xEF, 0xBB, 0xBF, 0x41, 0, 0x42]);
  assert.equal(isBinary(binary), true);
  assert.equal(hashBuffer(binary), createHash("sha256").update(binary).digest("hex"));
  assert.equal(isBinary(Buffer.alloc(8192, 1)), false);
  assert.equal(isBinary(Buffer.concat([Buffer.alloc(8192, 1), Buffer.alloc(1, 0)])), false);
  assert.equal(isBinary(Buffer.concat([Buffer.alloc(8191, 1), Buffer.alloc(1, 0)])), true);
});

test("text hashing preserves non-UTF-8 bytes while normalizing BOM and CRLF", () => {
  const latin1 = Buffer.from([0x41, 0x0A, 0xE9]);
  const latin1Windows = Buffer.from([0xEF, 0xBB, 0xBF, 0x41, 0x0D, 0x0A, 0xE9]);
  const editedLatin1 = Buffer.from([0x41, 0x0A, 0xE8]);
  assert.equal(hashBuffer(latin1Windows), hashBuffer(latin1));
  assert.notEqual(hashBuffer(editedLatin1), hashBuffer(latin1));
});

test("hashFile returns null only for a missing file", (t) => {
  const sandbox = makeSandbox("hash-test-");
  t.after(sandbox.cleanup);
  const file = path.join(sandbox.root, "file.txt");
  assert.equal(hashFile(file), null);
  writeFileSync(file, "a\r\nb");
  assert.equal(hashFile(file), hashBuffer(Buffer.from("a\nb")));
});

test("hashTree is independent of insertion order and includes relative names", () => {
  const first = hashTree({ "b.txt": "2", "a.txt": "1" });
  const second = hashTree({ "a.txt": "1", "b.txt": "2" });
  assert.equal(first, second);
  assert.notEqual(first, hashTree({ "a.txt": "1", "c.txt": "2" }));
  const serialized = "a.txt\0" + "1\nb.txt\0" + "2\n";
  assert.equal(first, createHash("sha256").update(serialized).digest("hex"));
});
