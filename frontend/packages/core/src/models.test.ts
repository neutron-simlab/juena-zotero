import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { buildChatModel, findModel, reasoningFields } from "./models.ts";

test("Glimmer keeps the selected thinking level, including when a run resumes", () => {
  const glimmer = findModel("alias-glimmer");
  assert.equal(reasoningFields(glimmer, "quick").reasoning_effort, "low");
  assert.equal(reasoningFields(glimmer, "balanced").reasoning_effort, "medium");
  assert.equal(reasoningFields(glimmer, "deep").reasoning_effort, "high");
  const settings = { apiKey: "test-key", baseURL: "https://example.invalid/v1" };
  assert.equal(buildChatModel(settings, "alias-fast", "deep"), buildChatModel(settings, "alias-glimmer", "deep"));
});

test("a streaming model's invoke() fetches nothing but the chat endpoint (no tiktoken download)", { timeout: 20_000 }, async () => {
  // A stand-in for Blablador's chat endpoint, streaming "OK".
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    res.end(chunk({ role: "assistant", content: "OK" }) + chunk({}, "stop") + "data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  const urls: string[] = [];
  const realFetch = globalThis.fetch;
  const recordingFetch = ((url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(url instanceof Request ? url.url : url));
    return realFetch(url, init);
  }) as typeof fetch;
  // Anything fetched without the configured fetch (tiktoken's download) is recorded and fails at once.
  const stray: string[] = [];
  globalThis.fetch = ((url: string | URL | Request) => {
    stray.push(String(url));
    return Promise.reject(new TypeError("offline"));
  }) as typeof fetch;
  try {
    const model = buildChatModel({ apiKey: "test-key", baseURL: `http://127.0.0.1:${port}/v1`, fetch: recordingFetch }, "some-model", "quick", 0);
    assert.equal((await model.invoke("Say OK.")).content, "OK");
    assert.equal(await model.getNumTokens("abcdefgh"), 2);
    assert.deepEqual(urls, [`http://127.0.0.1:${port}/v1/chat/completions`]);
    assert.deepEqual(stray, []);
  } finally {
    globalThis.fetch = realFetch;
    server.close();
  }
});
