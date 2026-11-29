// juena_rag/schema/models.py and the chunk classes of registry.py: the same fields, defaults,
// conversions and rules, with juena-rag's own error messages.

import {
  type FieldSpec, type ModelDef, ModelValueError, bool, float, int, list, literal, model, optional, pyIsBlank, pyRepr, str, tuple,
} from "./pydantic.ts";
import { ARTIFACT_FORMATS, CHUNK_KINDS, type ArtifactFormat, type ChunkKind, check_range } from "./vocabulary.ts";

const optStr: FieldSpec = { parse: optional(str()), default: () => null };
const optInt: FieldSpec = { parse: optional(int()), default: () => null };
const strList: FieldSpec = { parse: list(str()), default: () => [] };

// ---------------------------------------------------------------------------------------- source

export interface SourceMetadata {
  source_id: string;
  category: string;
  revision: string;
  title: string | null;
  authors: string[];
  artifact_uri: string | null;
  artifact_format: ArtifactFormat | null;
  artifact_hash: string | null;
  parser: string | null;
}

export const SourceMetadata: ModelDef<SourceMetadata> = {
  name: "SourceMetadata",
  fields: {
    source_id: { parse: str(1) },
    category: { parse: str(1) },
    revision: { parse: str(1) },
    title: optStr,
    authors: strList,
    artifact_uri: optStr,
    artifact_format: { parse: optional(literal(...ARTIFACT_FORMATS)), default: () => null },
    artifact_hash: optStr,
    parser: optStr,
  },
  after: [
    (s) => {
      if (s.artifact_uri && !s.artifact_format) {
        throw new ModelValueError(
          "artifact_uri is set but artifact_format is missing; the retrieval agent branches on the format and cannot read an artifact without it",
        );
      }
    },
  ],
};

// ---------------------------------------------------------------------------------------- details

export interface Table {
  table_ref: string | null;
  table_title: string | null;
  column_descriptors: string[];
  rows: string[][];
  row_offset: number | null;
  n_rows: number | null;
}

export const Table: ModelDef<Table> = {
  name: "Table",
  fields: {
    table_ref: optStr,
    table_title: optStr,
    column_descriptors: strList,
    rows: { parse: list(list(str())), default: () => [] },
    row_offset: optInt,
    n_rows: optInt,
  },
  after: [
    (t) => {
      if (!t.rows.length) return;
      if (!t.column_descriptors.length) {
        throw new ModelValueError(
          "`rows` is positional, so `column_descriptors` must name the columns it lines up against; without them the values carry no meaning",
        );
      }
      const width = t.column_descriptors.length;
      t.rows.forEach((row, i) => {
        if (row.length !== width) {
          throw new ModelValueError(
            `row ${i} holds ${row.length} values but \`column_descriptors\` names ${width} columns; rows are positionally aligned, so they must be the same length`,
          );
        }
      });
    },
  ],
};

export interface Equation {
  latex: string | null;
  label: string | null;
}

export const Equation: ModelDef<Equation> = { name: "Equation", fields: { latex: optStr, label: optStr } };

export interface PageProvenance {
  page_no: number;
  bbox: [number, number, number, number] | null;
  charspan: [number, number] | null;
}

export const PageProvenance: ModelDef<PageProvenance> = {
  name: "PageProvenance",
  fields: {
    page_no: { parse: int() },
    bbox: { parse: optional(tuple(float, float, float, float)), default: () => null },
    charspan: { parse: optional(tuple(int(), int())), default: () => null },
  },
};

// ---------------------------------------------------------------------------------------- chunks

export interface Chunk {
  text: string;
  source_uri: string | null;
  language: string | null;
  chunk_kind: ChunkKind;
  table: Table | null;
  equation: Equation | null;
  heading_path: string[];
  start_line: number | null;
  end_line: number | null;
  /** Pinned by each registered subclass; absent on a plain Chunk. */
  category?: string;
  [field: string]: unknown;
}

const chunkRules: ((c: Chunk) => void)[] = [
  (c) => {
    if (pyIsBlank(c.text)) {
      throw new ModelValueError(
        "`text` is empty or only whitespace; embedding it costs a model call and returns a vector that matches everything weakly and nothing well",
      );
    }
  },
  (c) => {
    if (c.chunk_kind === "table" && c.table === null) throw new ModelValueError("chunk_kind='table' requires `table`");
    if (c.chunk_kind !== "table" && c.table !== null) {
      throw new ModelValueError(`chunk_kind='${c.chunk_kind}' must not set \`table\`; a chunk carrying a table should say so, with chunk_kind='table'`);
    }
    if (c.chunk_kind === "equation" && c.equation === null) throw new ModelValueError("chunk_kind='equation' requires `equation`");
    if (c.chunk_kind !== "equation" && c.equation !== null) {
      throw new ModelValueError(
        `chunk_kind='${c.chunk_kind}' must not set \`equation\`; a chunk carrying a formula should say so, with chunk_kind='equation'`,
      );
    }
  },
  (c) => check_range(c.start_line, c.end_line, "start_line", "end_line"),
];

export const Chunk: ModelDef<Chunk> = {
  name: "Chunk",
  fields: {
    text: { parse: str() },
    source_uri: optStr,
    language: optStr,
    chunk_kind: { parse: literal(...CHUNK_KINDS), default: () => "text" },
    table: { parse: optional(model(Table)), default: () => null },
    equation: { parse: optional(model(Equation)), default: () => null },
    heading_path: strList,
    start_line: optInt,
    end_line: optInt,
  },
  after: chunkRules,
};

/** A subclass: the parent's fields first, then its own; the parent's rules, then its own. */
function subclass<T extends Chunk>(parent: ModelDef<any>, name: string, fields: Record<string, FieldSpec>, after: ((c: T) => void)[] = []): ModelDef<T> {
  return { name, parent, fields: { ...parent.fields, ...fields }, after: [...(parent.after ?? []), ...after] as ((c: T) => void)[] };
}

const category = (name: string): FieldSpec => ({ parse: literal(name), default: () => name });

/** Chunks from laid-out documents (never registered itself). */
export const LayoutChunk = subclass<Chunk>(Chunk, "LayoutChunk", {
  doc_item_refs: strList,
  pages: { parse: list(int()), default: () => [] },
  provenance: { parse: list(model(PageProvenance)), default: () => [] },
  year: optInt,
  publisher: optStr,
});

export const CodeChunk = subclass<Chunk>(
  Chunk,
  "CodeChunk",
  { category: category("code"), symbol: optStr, is_doc: { parse: bool, default: () => false }, start_index: optInt, end_index: optInt },
  [(c) => check_range(c.start_index as number | null, c.end_index as number | null, "start_index", "end_index")],
);
export const PaperChunk = subclass<Chunk>(LayoutChunk, "PaperChunk", { category: category("paper"), doi: optStr, venue: optStr, section: optStr });
export const ManualChunk = subclass<Chunk>(LayoutChunk, "ManualChunk", { category: category("manual"), instrument: optStr, manual_version: optStr });
export const ReportChunk = subclass<Chunk>(LayoutChunk, "ReportChunk", { category: category("report"), report_number: optStr });
export const DatasetChunk = subclass<Chunk>(LayoutChunk, "DatasetChunk", { category: category("dataset"), doi: optStr, instrument: optStr });
export const PresentationChunk = subclass<Chunk>(LayoutChunk, "PresentationChunk", { category: category("presentation"), event: optStr });
export const WikiChunk = subclass<Chunk>(Chunk, "WikiChunk", { category: category("wiki") });
export const BookChunk = subclass<Chunk>(LayoutChunk, "BookChunk", {
  category: category("book"), isbn: optStr, chapter_title: optStr, ref_chapter: optStr, editors: strList,
});

// ---------------------------------------------------------------------------------------- read side

/** A source as the store returns it (lenient: what the database holds). */
export interface SourceRow {
  source_id: string;
  category: string;
  active_revision: string | null;
  title: string | null;
  authors: string[];
  artifact_uri: string | null;
  artifact_format: string | null;
  artifact_hash: string | null;
  parser: string | null;
  chunk_count: number;
  updated_at: string;
}

/** A chunk row as the store returns it; the vector is never read back. */
export interface ChunkRow {
  source_id: string;
  source_revision: string;
  chunk_index: number;
  chunk_id: string;
  text: string;
  source_uri: string | null;
  language: string | null;
  category: string;
  chunk_kind: string;
  content_hash: string;
  extra: Record<string, unknown>;
  embedding_model: string;
  schema_version: number;
}

export interface SearchHit extends ChunkRow {
  /** Cosine distance, 1 - cos, over float32 values. */
  distance: number;
  rerank_score: number | null;
}

export interface SearchResult {
  sources: SourceRow[];
  hits: SearchHit[];
  reranked_by: string | null;
  rerank_error: string | null;
}

/** juena-rag's SearchResult.source_of: the source a hit came from. */
export function source_of(result: SearchResult, hit: SearchHit): SourceRow {
  const source = result.sources.find((s) => s.source_id === hit.source_id);
  if (!source) {
    const error = new Error(
      `no source ${pyRepr(hit.source_id)} in this result; a hit and its source always travel together, so this means the two lists were built apart`,
    );
    error.name = "KeyError";
    throw error;
  }
  return source;
}
