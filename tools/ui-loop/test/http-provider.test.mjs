import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { HttpVisionProvider } from "../src/http-provider.mjs";
import { CallBudget } from "../src/provider.mjs";

test("direct transport sends only the task contract and records normalized usage", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "ui-loop-http-"));
  process.env.UI_LOOP_TEST_KEY = "fixture-only-key";
  const budget = new CallBudget(1);
  try {
    const provider = new HttpVisionProvider({ model: "fixture-model", budget, directory, timeoutMs: 1000, provider: { baseUrl: "https://example.invalid/v1", apiKeyEnv: "UI_LOOP_TEST_KEY" }, fetchImpl: async (url, options) => {
      assert.equal(url, "https://example.invalid/v1/chat/completions");
      assert.equal(options.headers.Authorization, "Bearer fixture-only-key");
      const request = JSON.parse(options.body);
      assert.equal(request.messages.length, 2);
      assert.equal(request.messages[1].content[0].text, "Find history");
      assert.equal(request.tools, undefined);
      assert.equal(request.store, false);
      assert.equal(request.response_format.type, "json_schema");
      return { ok: true, json: async () => ({ choices: [{ finish_reason: "stop", message: { content: '{"action":"done"}' } }], usage: { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 50 } } }) };
    } });
    assert.deepEqual(await provider.infer({ prompt: "Find history", schema: { type: "object" }, role: "tester" }), { action: "done" });
    assert.equal(budget.usage[0].usage.cached_input_tokens, 50);
  } finally { delete process.env.UI_LOOP_TEST_KEY; await rm(directory, { recursive: true, force: true }); }
});

test("missing direct credentials fail before reserving paid inference", async () => {
  const budget = new CallBudget(1);
  const provider = new HttpVisionProvider({ model: "fixture", budget, provider: { apiKeyEnv: "UI_LOOP_MISSING_FIXTURE_KEY" } });
  await assert.rejects(provider.infer({}), /Set UI_LOOP_MISSING_FIXTURE_KEY/);
  assert.equal(budget.calls, 0);
});
