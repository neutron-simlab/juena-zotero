import assert from "node:assert/strict";
import { test } from "node:test";
import { BlabladorReranker } from "./blablador.ts";

function fakeFetch(reply: (body: any) => { status?: number; text?: string; json?: unknown }) {
  const calls: any[] = [];
  const f = (async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    const r = reply(body);
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
  return { f, calls };
}

/** Scores: the document's length, so the ranking is predictable. */
const byLength = (body: any) => ({ json: { results: body.documents.map((d: string, i: number) => ({ index: i, relevance_score: d.length })) } });

test("reranking: groups of 10, texts cut at 800 code points, best n across all groups", async () => {
  const { f, calls } = fakeFetch(byLength);
  const r = new BlabladorReranker({ apiKey: "k", fetch: f });
  const candidates = Array.from({ length: 23 }, (_, i) => "x".repeat(i + 1));
  candidates[5] = "🧪".repeat(900);
  const best = await r.rerank("q", candidates, 3);
  assert.deepEqual(calls.map((c) => c.documents.length), [10, 10, 3]);
  assert.equal(Array.from(calls[0].documents[5] as string).length, 800);
  assert.deepEqual(best.map(([i]) => i), [5, 22, 21]);
  assert.equal(calls[0].model, "alias-qwen3-4b-reranking");
});

test("reranking: equal scores keep the incoming order", async () => {
  const { f } = fakeFetch((body) => ({ json: { results: body.documents.map((_: string, i: number) => ({ index: i, relevance_score: 1 })) } }));
  assert.deepEqual((await new BlabladorReranker({ apiKey: "k", fetch: f }).rerank("q", ["a", "b", "c"], 3)).map(([i]) => i), [0, 1, 2]);
});

test("reranking: a 503, a plain-text answer, or a result without its fields is RerankFailed", async () => {
  const down = fakeFetch(() => ({ status: 503, text: "Model is temporarily unavailable" }));
  await assert.rejects(new BlabladorReranker({ apiKey: "k", fetch: down.f }).rerank("q", ["a"], 1), { name: "RerankFailed", message: /alias-qwen3-4b-reranking: Error code: 503/ });
  const text = fakeFetch(() => ({ text: "Invalid API key" }));
  await assert.rejects(new BlabladorReranker({ apiKey: "k", fetch: text.f }).rerank("q", ["a"], 1), /answered without a `results` list: 'Invalid API key'/);
  const partial = fakeFetch(() => ({ json: { results: [{ index: 0 }] } }));
  await assert.rejects(new BlabladorReranker({ apiKey: "k", fetch: partial.f }).rerank("q", ["a"], 1), /without an index and a relevance_score/);
  const missing = fakeFetch(() => ({ json: { results: [{ index: 0, relevance_score: 1 }] } }));
  await assert.rejects(new BlabladorReranker({ apiKey: "k", fetch: missing.f }).rerank("q", ["a", "b"], 1), /scored positions \[0\] for 2 documents/);
});
