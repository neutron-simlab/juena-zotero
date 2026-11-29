import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { ChunkBatch, PaperChunk, SourceMetadata, dump, validate } from "../index.ts";
import { chunk_extra, chunk_rows, source_row } from "./rows.ts";

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/rows.json", import.meta.url), "utf8"));

test("rows: extra, every column, and the source row, as juena-rag builds them", () => {
  const source = validate(SourceMetadata, fixture.source);
  const chunks = fixture.chunks.map((c: unknown) => validate(PaperChunk, c));
  assert.deepEqual(chunks.map(chunk_extra), fixture.extras);
  const batch = validate(ChunkBatch, { source, chunks });
  assert.deepEqual(dump(chunk_rows(batch, fixture.vectors, "fake-embedder")), fixture.rows);
  assert.deepEqual(source_row(source), fixture.source_row);
});

test("rows: vectors are matched by position, so their count is checked", () => {
  const batch = validate(ChunkBatch, { source: fixture.source, chunks: fixture.chunks });
  assert.throws(() => chunk_rows(batch, [[1]], "m"), /1 vectors for 3 chunks; they are matched by position/);
});
