// Replays fixtures/search.json: what juena-rag's Store returned on pgvector, for the same sources,
// vectors, searches, rerankers, replace and delete. SqliteStore must give the same answers.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { ChunkBatch, RerankFailed, type Embedder, type Reranker, validate } from "../index.ts";
import { SqliteStore } from "./sqlite.ts";

const fx = JSON.parse(readFileSync(new URL("../../fixtures/search.json", import.meta.url), "utf8"));

/** juena-rag's FakeEmbedder, by its recorded vectors. */
const embedder: Embedder = {
  metadata: { model: fx.embedder.model, dimension: fx.dimension, max_input_tokens: 8192 },
  embed_documents: async (texts) => texts.map((t) => fx.vectors[t]),
  embed_query: async (t) => fx.vectors[t],
};

/** juena-rag's FakeReranker("alpha") and FailingReranker. */
const favourite: Reranker = {
  name: "fake-reranker",
  rerank: async (_q, candidates, n) => candidates.map((t, i) => [i, t.includes("alpha") ? 1 : 0] as [number, number]).sort((a, b) => b[1] - a[1]).slice(0, n),
};
const failing: Reranker = {
  name: "failing-reranker",
  rerank: async () => {
    throw new RerankFailed("failing-reranker: Error code: 503 - Model is temporarily unavailable");
  },
};

function same(actual: any, expected: any, label: string) {
  assert.deepEqual(actual.hits.map((h: any) => [h.chunk_id, h.source_id, h.chunk_index, h.rerank_score]),
    expected.hits.map((h: any) => [h.chunk_id, h.source_id, h.chunk_index, h.rerank_score]), `${label}: hits`);
  actual.hits.forEach((h: any, i: number) => assert.ok(Math.abs(h.distance - expected.hits[i].distance) < 1e-6, `${label}: distance ${h.distance} vs ${expected.hits[i].distance}`));
  assert.deepEqual(actual.sources.map((s: any) => s.source_id).sort(), expected.sources, `${label}: sources`);
  assert.equal(actual.reranked_by, expected.reranked_by, `${label}: reranked_by`);
  assert.equal(actual.rerank_error, expected.rerank_error, `${label}: rerank_error`);
}

test("search, replace and delete answer as juena-rag's Store on pgvector", async () => {
  const store = await SqliteStore.open(openNodeDb(), { embedder, reranker: favourite, k: 100, n: 5 });
  for (const b of fx.batches) await store.replace_source(validate(ChunkBatch, b));

  for (const s of fx.scenarios) {
    store.reranker = s.reranker === "failing" ? failing : favourite;
    same(await store.search(s.query, s.args), s.result, `${s.query} ${JSON.stringify(s.args)}${s.reranker ? " (failing reranker)" : ""}`);
  }
  store.reranker = favourite;
  for (const r of fx.refusals) await assert.rejects(store.search("x", r.args), { message: r.error });

  const smaller = validate(ChunkBatch, { ...fx.batches[0], source: { ...fx.batches[0].source, revision: "r2" }, chunks: fx.batches[0].chunks.slice(0, 3) });
  await store.replace_source(smaller);
  const a = fx.after_replace;
  assert.deepEqual((await store.list_sources()).map((s) => ({ source_id: s.source_id, active_revision: s.active_revision, chunk_count: s.chunk_count })), a.list_sources);
  assert.equal((await store.get_structure("zotero:AAAA0001", { revision: "r1" }))?.source_id ?? null, a.structure_r1);
  assert.equal((await store.get_structure("zotero:AAAA0001", { revision: "r2" }))?.source_id ?? null, a.structure_r2);
  assert.equal((await store.get_structure("zotero:AAAA0001"))?.active_revision ?? null, a.structure_any);
  assert.deepEqual(await store.status(), a.status);
  same(await store.search("alpha chunk"), a.search_alpha, "after replace");

  const d = fx.after_delete;
  assert.equal(await store.delete_source("zotero:CCCC0003"), d.delete_source);
  assert.equal(await store.delete_source("zotero:CCCC0003"), d.again);
  assert.deepEqual(await store.status(), d.status);
});

test("the vector width is fixed when the table is created", async () => {
  const db = openNodeDb();
  await SqliteStore.open(db, { embedder });
  const wider: Embedder = { ...embedder, metadata: { ...embedder.metadata, dimension: 64 } };
  await assert.rejects(SqliteStore.open(db, { embedder: wider }), /the `embedding` column is vector\(32\) but 'fake-embedder' makes vectors of 64/);
});

test("upsert_chunks needs the source to exist, and adds beside the published rows", async () => {
  const store = await SqliteStore.open(openNodeDb(), { embedder });
  const batch = validate(ChunkBatch, { ...fx.batches[0], mode: "upsert" });
  await assert.rejects(store.upsert_chunks(batch), { name: "SourceNotFound", message: /no source 'zotero:AAAA0001'\. upsert_chunks\(\) changes part of an existing source/ });
  await store.replace_source(validate(ChunkBatch, fx.batches[0]));
  assert.equal(await store.upsert_chunks(batch), batch.chunks.length);
  assert.equal((await store.status()).chunks, batch.chunks.length);
});
