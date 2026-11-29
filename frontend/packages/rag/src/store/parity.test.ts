// Search parity on a real library (local only: needs juena-for-zotero/.data/parity, see its README).
// The same 14,765 chunks and vectors as today's pgvector index, the same 36 question vectors: the top
// 20 must be the ones juena-rag's search SQL returns on pgvector (pgvector_top20.json), in the same
// order, except within exact ties. (This library holds one PDF twice, as two attachments: their
// chunks have identical vectors, so pgvector and SQLite may list the twins either way round.)

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { ChunkBatch, type Embedder, validate } from "../index.ts";
import { SqliteStore } from "./sqlite.ts";

const dir = fileURLToPath(new URL("../../../../../.data/parity/docling/", import.meta.url));
const present = existsSync(`${dir}pgvector_top20.json`);

test("the 36 questions get pgvector's top 20 on 14,765 real chunks", { skip: !present && "no .data/parity" }, async () => {
  const chunks = readFileSync(`${dir}chunks.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const dim = 4096;
  const emb = new Float32Array(readFileSync(`${dir}emb.f32`).buffer.slice(0));
  const meta = JSON.parse(readFileSync(`${dir}queries.json`, "utf8"));
  const qAll = new Float32Array(readFileSync(`${dir}queries.f32`).buffer.slice(0));
  const expected = JSON.parse(readFileSync(`${dir}pgvector_top20.json`, "utf8"));
  const questionVector = new Map<string, number[]>(meta.questions.map((q: string, i: number) => [q, Array.from(qAll.subarray(i * dim, (i + 1) * dim))]));

  let next: number[][] = [];
  const embedder: Embedder = {
    metadata: { model: "alias-qwen3-8b-embeddings", dimension: dim, max_input_tokens: 8192 },
    embed_documents: async () => next,
    embed_query: async (q) => questionVector.get(q)!,
  };
  const store = await SqliteStore.open(openNodeDb(), { embedder, k: 100, n: 20 });

  // One batch per source, in chunk_index order; the store's chunk_index is the position.
  const bySource = new Map<string, number[]>();
  chunks.forEach((c: { source_id: string }, i: number) => bySource.set(c.source_id, [...(bySource.get(c.source_id) ?? []), i]));
  const originalIndex = new Map<string, number[]>();
  for (const [sourceId, rows] of bySource) {
    rows.sort((a, b) => chunks[a].chunk_index - chunks[b].chunk_index);
    originalIndex.set(sourceId, rows.map((i) => chunks[i].chunk_index));
    next = rows.map((i) => Array.from(emb.subarray(i * dim, (i + 1) * dim)));
    await store.replace_source(validate(ChunkBatch, {
      source: { source_id: sourceId, category: "paper", revision: "parity" },
      chunks: rows.map((i) => ({ text: chunks[i].text })),
    }));
  }

  let same = 0;
  for (const [qi, question] of meta.questions.entries()) {
    const result = await store.search(question, { n: 20 });
    const got = result.hits.map((h) => `${h.source_id}:${originalIndex.get(h.source_id)![h.chunk_index]}`);
    const want = expected[qi].map((h: { source_id: string; chunk_index: number }) => `${h.source_id}:${h.chunk_index}`);
    // Runs of exactly equal distances (on both sides) compare as sets; everything else in order.
    const runs = (keys: string[], distances: number[]) => {
      const out: string[] = [];
      for (let i = 0; i < keys.length; ) {
        let j = i + 1;
        while (j < keys.length && distances[j] === distances[i]) j++;
        out.push(keys.slice(i, j).sort().join("|"));
        i = j;
      }
      return out;
    };
    assert.deepEqual(runs(got, result.hits.map((h) => h.distance)), runs(want, expected[qi].map((h: { distance: number }) => h.distance)), `question ${qi}: ${question}`);
    result.hits.forEach((h, i) => assert.ok(Math.abs(h.distance - expected[qi][i].distance) < 1e-5, `question ${qi} hit ${i}: ${h.distance} vs ${expected[qi][i].distance}`));
    same++;
  }
  assert.equal(same, 36);
});
