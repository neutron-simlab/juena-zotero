// juena_rag/schema/boundary.py: what crosses into the store (a ChunkBatch) and a query coming to it
// (a SearchRequest).

import { Chunk, SourceMetadata } from "./models.ts";
import {
  type ModelDef, ModelValueError, bool, int, isInstance, list, literal, model, modelOf, optional, pyRepr, str, validate,
} from "./pydantic.ts";
import { chunk_class, parse_chunk } from "./registry.ts";

export interface ChunkBatch {
  source: SourceMetadata;
  chunks: Chunk[];
  mode: "replace" | "upsert";
}

/** One entry of `ChunkBatch.chunks`, resolved against the batch's category. */
function coerceChunk(value: unknown, target: ModelDef<Chunk>, category: string, index: number): unknown {
  const cls = modelOf(value);
  if (cls) {
    if (isInstance(value, target as ModelDef)) return value;
    // A bare Chunk is upgraded to the category's class.
    if (cls === (Chunk as ModelDef)) return validate(target, { ...(value as object) });
    throw new ModelValueError(`chunk ${index} is a ${cls.name}, but the batch declares category=${pyRepr(category)}, whose class is ${target.name}`);
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) return parse_chunk(category, value);
  return value;
}

export const ChunkBatch: ModelDef<ChunkBatch> = {
  name: "ChunkBatch",
  fields: {
    source: { parse: model(SourceMetadata) },
    chunks: { parse: list(model(Chunk)) },
    mode: { parse: literal("replace", "upsert"), default: () => "replace" },
  },
  before: (input) => {
    if (input === null || typeof input !== "object" || Array.isArray(input)) return input;
    const data = input as Record<string, unknown>;
    const source = data.source as Record<string, unknown> | undefined;
    const category = source && typeof source === "object" ? source.category : undefined;
    if (typeof category !== "string" || !Array.isArray(data.chunks)) return input;
    const target = chunk_class(category);
    return { ...data, chunks: data.chunks.map((value, i) => coerceChunk(value, target, category, i)) };
  },
  after: [
    (batch) => {
      if (batch.mode === "replace" && batch.chunks.length === 0) {
        throw new ModelValueError(
          `mode='replace' with no chunks would delete every chunk of source ${pyRepr(batch.source.source_id)} and report success; use delete_source() to remove a source deliberately`,
        );
      }
      batch.chunks.forEach((chunk, index) => {
        const refs = (chunk.doc_item_refs as string[] | undefined) ?? [];
        const pages = (chunk.pages as number[] | undefined) ?? [];
        // Coordinates into a file require the file to be named.
        if ((refs.length || pages.length) && !batch.source.artifact_uri) {
          const carried = [refs.length ? "doc_item_refs" : null, pages.length ? "pages" : null].filter(Boolean).join(" and ");
          throw new ModelValueError(`chunk ${index} carries ${carried} but the source names no artifact_uri, so the coordinates point at nothing`);
        }
        if (refs.length && batch.source.artifact_format !== "docling-json") {
          throw new ModelValueError(
            `chunk ${index} sets doc_item_refs but artifact_format is ${pyRepr(batch.source.artifact_format)}. An address like ${pyRepr(refs[0])} names one entry of a docling-json tree; a markdown artifact is a flat file with no addressable entries, so record start_line/end_line instead`,
          );
        }
      });
    },
  ],
};

export interface SearchRequest {
  query: string;
  sources: string[] | null;
  categories: string[] | null;
  chunk_kinds: string[] | null;
  k: number | null;
  n: number | null;
  rerank: boolean;
}

/** The arguments of `Store.search` as an object (over HTTP they arrive as somebody else's JSON). */
export const SearchRequest: ModelDef<SearchRequest> = {
  name: "SearchRequest",
  fields: {
    query: { parse: str(1) },
    sources: { parse: optional(list(str())), default: () => null },
    categories: { parse: optional(list(str())), default: () => null },
    chunk_kinds: { parse: optional(list(str())), default: () => null },
    k: { parse: optional(int(0)), default: () => null },
    n: { parse: optional(int(0)), default: () => null },
    rerank: { parse: bool, default: () => false },
  },
};
