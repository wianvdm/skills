import test from "node:test";
import assert from "node:assert/strict";

import { discover } from "./claude-code.mjs";

const OVERRIDES = ["ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL", "ANTHROPIC_DEFAULT_FABLE_MODEL"];

async function withEnv(values, run) {
  const previous = Object.fromEntries(OVERRIDES.map((name) => [name, process.env[name]]));
  for (const name of OVERRIDES) delete process.env[name];
  Object.assign(process.env, values);
  try {
    return await run();
  } finally {
    for (const name of OVERRIDES) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
}

test("discover lists the four family aliases for the Claude providers", () => withEnv({}, async () => {
  for (const provider of ["claude", "anthropic", "claudeAgent"]) {
    const found = await discover(provider);
    assert.equal(found.source, "claude-code");
    assert.equal(found.kind, "aliases");
    assert.deepEqual(found.models.map(({ id }) => id), ["opus", "sonnet", "haiku", "fable"]);
    assert.deepEqual(found.models[0], { id: "opus", aliases: ["opus"], options: {} });
  }
}));

test("discover maps an alias to the concrete id of its ANTHROPIC_DEFAULT_<FAMILY>_MODEL variable", () => withEnv({ ANTHROPIC_DEFAULT_OPUS_MODEL: "claude-opus-5-5", ANTHROPIC_DEFAULT_FABLE_MODEL: "" }, async () => {
  const found = await discover("claude");
  assert.deepEqual(found.models.map(({ id }) => id), ["claude-opus-5-5", "sonnet", "haiku", "fable"]);
  assert.deepEqual(found.models[0].aliases, ["opus"]);
}));

test("discover returns null for a provider this adapter does not know", () => withEnv({}, async () => {
  assert.equal(await discover("antigravity"), null);
  assert.equal(await discover("pi"), null);
  assert.equal(await discover("Claude"), null);
}));
