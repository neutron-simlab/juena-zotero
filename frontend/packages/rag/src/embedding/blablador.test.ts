import assert from "node:assert/strict";
import { test } from "node:test";
import { BlabladorEmbedder } from "./blablador.ts";

/** A fetch that answers from `reply` and records every request. */
function fakeFetch(reply: (body: any, call: number) => { status?: number; json?: unknown; headers?: Record<string, string> }) {
  const calls: any[] = [];
  const f = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    const r = reply(body, calls.length);
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: r.headers });
  }) as unknown as typeof fetch;
  return { f, calls };
}

const vectorsFor = (body: any, dim = 3) => ({ data: body.input.map((_: string, i: number) => ({ index: i, embedding: Array(dim).fill(i) })) });

test("embeddings: batches of 64, encoding_format float, the model name verbatim", async () => {
  const { f, calls } = fakeFetch((body) => ({ json: vectorsFor(body) }));
  const e = new BlabladorEmbedder({ apiKey: "k", dimension: 3, fetch: f });
  const out = await e.embed_documents(Array.from({ length: 130 }, (_, i) => `t${i}`));
  assert.equal(out.length, 130);
  assert.deepEqual(calls.map((c) => c.input.length), [64, 64, 2]);
  assert.equal(calls[0].encoding_format, "float");
  assert.equal(calls[0].model, "alias-qwen3-8b-embeddings");
  assert.equal(await e.embed_documents([]).then((v) => v.length), 0);
  assert.equal(calls.length, 3); // no request for nothing
});

test("embeddings: vectors are placed by their index, and refused when the answer does not fit", async () => {
  const reversed = fakeFetch((body) => ({ json: { data: body.input.map((_: string, i: number) => ({ index: body.input.length - 1 - i, embedding: [body.input.length - 1 - i, 0, 0] })) } }));
  assert.deepEqual(await new BlabladorEmbedder({ apiKey: "k", dimension: 3, fetch: reversed.f }).embed_documents(["a", "b"]), [[0, 0, 0], [1, 0, 0]]);
  const short = fakeFetch(() => ({ json: { data: [{ index: 0, embedding: [1, 2, 3] }] } }));
  await assert.rejects(new BlabladorEmbedder({ apiKey: "k", dimension: 3, fetch: short.f }).embed_documents(["a", "b"]), /asked for 2 vectors and got 1/);
  const twice = fakeFetch(() => ({ json: { data: [{ index: 0, embedding: [1, 2, 3] }, { index: 0, embedding: [1, 2, 3] }] } }));
  await assert.rejects(new BlabladorEmbedder({ apiKey: "k", dimension: 3, fetch: twice.f }).embed_documents(["a", "b"]), /carries index 0 twice/);
  const wide = fakeFetch((body) => ({ json: vectorsFor(body, 4) }));
  await assert.rejects(new BlabladorEmbedder({ apiKey: "k", dimension: 3, fetch: wide.f }).embed_query("q"), /vector #0 has 4 numbers but the configured dimension is 3/);
});

test("embeddings: only queries are wrapped in the instruction", async () => {
  const { f, calls } = fakeFetch((body) => ({ json: vectorsFor(body) }));
  const e = new BlabladorEmbedder({ apiKey: "k", dimension: 3, queryInstruction: "Find passages", fetch: f });
  await e.embed_query("what is x");
  await e.embed_documents(["doc"]);
  assert.deepEqual(calls.map((c) => c.input[0]), ["Instruct: Find passages\nQuery: what is x", "doc"]);
});

test("embeddings: a 429 or 503 is retried, a 401 is not", async () => {
  const flaky = fakeFetch((body, n) => (n < 3 ? { status: n === 1 ? 429 : 503, headers: { "retry-after": "0" } } : { json: vectorsFor(body) }));
  assert.equal((await new BlabladorEmbedder({ apiKey: "k", dimension: 3, fetch: flaky.f }).embed_query("q")).length, 3);
  assert.equal(flaky.calls.length, 3);
  const denied = fakeFetch(() => ({ status: 401, json: { detail: "bad key" } }));
  await assert.rejects(new BlabladorEmbedder({ apiKey: "k", dimension: 3, fetch: denied.f }).embed_query("q"), /Error code: 401/);
  assert.equal(denied.calls.length, 1);
});
