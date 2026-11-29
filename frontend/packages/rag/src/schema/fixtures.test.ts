// Replays fixtures/*.json, generated from juena-rag at the pinned commit by
// tools/rag-fixtures/generate.py: the TypeScript port must accept, convert and refuse exactly the same.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  BookChunk, CHUNK_COLUMNS, CHUNK_KINDS, ARTIFACT_FORMATS, Chunk, ChunkBatch, CodeChunk, DatasetChunk, Equation, LayoutChunk,
  ManualChunk, PageProvenance, PaperChunk, PresentationChunk, ReportChunk, SCHEMA_VERSION, SearchRequest, SourceMetadata,
  Table, ValidationError, WikiChunk, check_range, compute_content_hash, derive_chunk_id, dump, parse_chunk,
  registered_categories, validate,
} from "../index.ts";
import type { ModelDef } from "./pydantic.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../fixtures/${name}`, import.meta.url), "utf8"));

type Case = { input: unknown; ok: boolean; dump?: unknown; errors?: unknown[] };

function check(def: ModelDef<any>, c: Case, label: string) {
  try {
    const value = validate(def, c.input);
    assert.ok(c.ok, `${label}: juena-rag refuses ${JSON.stringify(c.input)} (${JSON.stringify(c.errors)}), the port accepted it`);
    assert.deepEqual(dump(value), c.dump, `${label}: ${JSON.stringify(c.input)}`);
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;
    assert.ok(!c.ok, `${label}: juena-rag accepts ${JSON.stringify(c.input)}, the port refused it: ${JSON.stringify(error.errors)}`);
    assert.deepEqual(error.errors, c.errors, `${label}: ${JSON.stringify(c.input)}`);
  }
}

test("vocabulary: constants, chunk ids, content hashes, ranges", () => {
  const v = fixture("vocabulary.json");
  assert.equal(SCHEMA_VERSION, v.SCHEMA_VERSION);
  assert.deepEqual([...CHUNK_COLUMNS].sort(), v.CHUNK_COLUMNS);
  assert.deepEqual([...CHUNK_KINDS], v.ChunkKind);
  assert.deepEqual([...ARTIFACT_FORMATS], v.ArtifactFormat);
  for (const c of v.chunk_ids) assert.equal(derive_chunk_id(c.source_id, c.revision, c.index), c.id, JSON.stringify(c));
  for (const c of v.content_hashes) assert.equal(compute_content_hash(c.text), c.hash, JSON.stringify(c.text));
  for (const c of v.check_range) {
    let error: string | null = null;
    try {
      check_range(c.start, c.end, "start_line", "end_line");
    } catch (e) {
      error = (e as Error).message;
    }
    assert.equal(error, c.error, JSON.stringify(c));
  }
});

test("models: every case accepted, converted or refused as juena-rag does", () => {
  const defs: Record<string, ModelDef<any>> = { SourceMetadata, Table, Equation, PageProvenance, PaperChunk, BookChunk, CodeChunk };
  const cases = fixture("models.json") as Record<string, Case[]>;
  for (const [name, list] of Object.entries(cases)) list.forEach((c, i) => check(defs[name]!, c, `${name}[${i}]`));
});

test("registry: categories and parse_chunk", () => {
  const r = fixture("registry.json");
  assert.deepEqual(Object.fromEntries([...registered_categories()].map(([k, v]) => [k, v.name])), r.categories);
  for (const c of r.parse_chunk) {
    try {
      const chunk = parse_chunk(c.category, c.input);
      assert.ok(c.ok, `parse_chunk(${c.category}) should fail`);
      assert.deepEqual(dump(chunk), c.dump);
    } catch (error) {
      assert.ok(!c.ok, `parse_chunk(${c.category}, ${JSON.stringify(c.input)}) failed: ${(error as Error).message}`);
      if (c.error) assert.equal((error as Error).message.split("\n")[0], c.error.split("\n")[0]);
      else assert.deepEqual((error as ValidationError).errors, c.errors);
    }
  }
});

test("boundary: ChunkBatch and SearchRequest", () => {
  const b = fixture("boundary.json");
  b.ChunkBatch.forEach((c: Case, i: number) => check(ChunkBatch, c, `ChunkBatch[${i}]`));
  b.SearchRequest.forEach((c: Case, i: number) => check(SearchRequest, c, `SearchRequest[${i}]`));
});

test("every model has juena-rag's fields, and requires the same ones", () => {
  const schemas = fixture("schemas.json");
  const defs: Record<string, ModelDef<any>> = {
    SourceMetadata, Table, Equation, PageProvenance, Chunk, LayoutChunk, PaperChunk, BookChunk, CodeChunk, ManualChunk,
    ReportChunk, DatasetChunk, PresentationChunk, WikiChunk, ChunkBatch, SearchRequest,
  };
  for (const [name, def] of Object.entries(defs)) {
    const schema = schemas[name];
    assert.deepEqual(Object.keys(def.fields).sort(), Object.keys(schema.properties).sort(), `${name}: fields`);
    const required = Object.entries(def.fields).filter(([, f]) => !f.default).map(([k]) => k).sort();
    assert.deepEqual(required, [...(schema.required ?? [])].sort(), `${name}: required fields`);
  }
});
