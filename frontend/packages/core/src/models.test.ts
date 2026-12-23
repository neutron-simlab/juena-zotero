import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import { HumanMessage } from "@langchain/core/messages";
import { createAgent, tool } from "langchain";
import { z } from "zod";
import { buildChatModel, currentModelId, findModel, reasoningFields } from "./models.ts";

test("Glimmer keeps the selected thinking level, including when a run resumes", () => {
  const glimmer = findModel("alias-glimmer");
  assert.equal(reasoningFields(glimmer, "quick").reasoning_effort, "low");
  assert.equal(reasoningFields(glimmer, "balanced").reasoning_effort, "medium");
  assert.equal(reasoningFields(glimmer, "deep").reasoning_effort, "high");
  const settings = { apiKey: "test-key", baseURL: "https://example.invalid/v1" };
  assert.equal(buildChatModel(settings, "alias-fast", "deep"), buildChatModel(settings, "alias-glimmer", "deep"));
});

test("a model saved under its previous id is still one JüNA offers", () => {
  for (const id of ["alias-fast", "alias-qwen3.8-flash-next"]) assert.ok(!findModel(id) && findModel(currentModelId(id)));
  assert.equal(currentModelId("alias-huge"), "alias-huge");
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

/** A Blablador model whose server streams `replies` (each a list of deltas) in order and records the requests. */
function modelAnswering(replies: object[][], requests: { messages: Record<string, any>[] }[]) {
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    requests.push(JSON.parse(String(init?.body)));
    const frames = replies[requests.length - 1]!.map((delta) => ({ id: `c${requests.length}`, object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta, finish_reason: null }] }));
    const body = [...frames.map((frame) => JSON.stringify(frame)), "[DONE]"].map((data) => `data: ${data}\n\n`).join("");
    return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
  }) as typeof fetch;
  // Its own endpoint name: buildChatModel keeps one model per (settings, model, level).
  return buildChatModel({ apiKey: "test-key", baseURL: `https://${crypto.randomUUID()}.invalid/v1`, fetch: fetchImpl }, "some-model", "balanced");
}

// HZDR's DeepSeek names the field "reasoning_content"; the other Blablador models "reasoning".
for (const field of ["reasoning_content", "reasoning"]) {
  test(`a model's thinking, streamed as "${field}", goes back with its tool call`, async () => {
    const requests: { messages: Record<string, any>[] }[] = [];
    const model = modelAnswering([
      [
        { role: "assistant" },
        { [field]: "Search" },
        { [field]: " first." },
        { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "library_retrieve", arguments: "" } }] },
        { tool_calls: [{ index: 0, function: { arguments: '{"query": "diffusion"}' } }] },
      ],
      [{ role: "assistant", [field]: "Enough." }, { content: "At 300 K." }],
      [{ role: "assistant", content: "You're welcome." }],
    ], requests);
    const retrieve = tool(() => "Diffusion was measured at 300 K.", { name: "library_retrieve", description: "Search.", schema: z.object({ query: z.string() }) });
    const agent: any = createAgent({ model, tools: [retrieve] });

    const first = await agent.invoke({ messages: [new HumanMessage("At which temperature?")] });
    assert.equal(first.messages.at(-1).content, "At 300 K.");
    assert.equal(first.messages.at(-1).additional_kwargs.reasoning_content, "Enough.");
    await agent.invoke({ messages: [...first.messages, new HumanMessage("Thanks")] });

    const sent = requests.map((request) => request.messages.map((m) => [m.role, m.reasoning]));
    assert.deepEqual(sent, [
      [["user", undefined]],
      [["user", undefined], ["assistant", "Search first."], ["tool", undefined]],
      [["user", undefined], ["assistant", "Search first."], ["tool", undefined], ["assistant", "Enough."], ["user", undefined]],
    ]);
    assert.equal(requests[1]!.messages[1]!.tool_calls[0].function.name, "library_retrieve");
  });
}
