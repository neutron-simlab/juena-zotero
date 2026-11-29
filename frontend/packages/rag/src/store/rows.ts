// juena_rag/store/rows.py: a batch as table rows.

import type { ChunkBatch } from "../schema/boundary.ts";
import type { Chunk, SourceMetadata } from "../schema/models.ts";
import { dump } from "../schema/pydantic.ts";
import { CHUNK_COLUMNS, SCHEMA_VERSION, compute_content_hash, derive_chunk_id } from "../schema/vocabulary.ts";

/** model_dump(mode="json", exclude_none=True): nulls go, at every depth; empty lists and false stay. */
function withoutNone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNone);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, withoutNone(v)]));
  }
  return value;
}

/** A chunk's fields without a column of their own, as JSON values, leaving out unset ones. */
export function chunk_extra(chunk: Chunk): Record<string, unknown> {
  const all = dump(chunk) as Record<string, unknown>;
  return withoutNone(Object.fromEntries(Object.entries(all).filter(([k]) => !CHUNK_COLUMNS.has(k)))) as Record<string, unknown>;
}

export interface ChunkRowValues {
  chunk_id: string;
  source_id: string;
  source_revision: string;
  chunk_index: number;
  category: string;
  language: string | null;
  chunk_kind: string;
  source_uri: string | null;
  text: string;
  content_hash: string;
  extra: Record<string, unknown>;
  embedding: number[];
  embedding_model: string;
  schema_version: number;
}

/** One chunk as a row. `category` comes from the source, not the chunk. */
export function chunk_row(source: SourceMetadata, chunk: Chunk, chunk_index: number, embedding: number[], embedding_model: string): ChunkRowValues {
  return {
    chunk_id: derive_chunk_id(source.source_id, source.revision, chunk_index),
    source_id: source.source_id,
    source_revision: source.revision,
    chunk_index,
    category: source.category,
    language: chunk.language,
    chunk_kind: chunk.chunk_kind,
    source_uri: chunk.source_uri,
    text: chunk.text,
    content_hash: compute_content_hash(chunk.text),
    extra: chunk_extra(chunk),
    embedding,
    embedding_model,
    schema_version: SCHEMA_VERSION,
  };
}

/** One row per chunk, in order; vectors are matched by position, so their count is checked. */
export function chunk_rows(batch: ChunkBatch, embeddings: number[][], embedding_model: string): ChunkRowValues[] {
  if (embeddings.length !== batch.chunks.length) {
    throw new Error(
      `${embeddings.length} vectors for ${batch.chunks.length} chunks; they are matched by position, so an uneven pair would attach vectors to the wrong text without ever raising`,
    );
  }
  return batch.chunks.map((chunk, i) => chunk_row(batch.source, chunk, i, embeddings[i]!, embedding_model));
}

/** The source's row, without `active_revision` (set when a revision is published). */
export function source_row(source: SourceMetadata) {
  return {
    source_id: source.source_id,
    category: source.category,
    title: source.title,
    authors: source.authors,
    artifact_uri: source.artifact_uri,
    artifact_format: source.artifact_format,
    artifact_hash: source.artifact_hash,
    parser: source.parser,
  };
}
