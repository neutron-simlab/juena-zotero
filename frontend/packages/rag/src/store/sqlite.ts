// juena_rag/store/pgvector.py's Store, on SQLite: the same methods, arguments, defaults, results and
// errors. What pgvector does in the database is done here in JavaScript:
//
// - Stage 1 ranks by Hamming distance on each vector's sign bits (pgvector's binary_quantize: a bit
//   is set where the value is > 0) and keeps `k`: an exact scan, the result the HNSW index
//   approximates; ties go by chunk_id. The bits stay in memory (a 700-paper library: ~24 MB).
// - Stage 2 orders those by cosine distance (1 - cos, float32 arithmetic like pgvector) and keeps n.
// - `vector(<dim>)` width checks, ON DELETE CASCADE (foreign keys on), the unique
//   (source_id, source_revision, chunk_index), and `updated_at` ordering (kept strictly increasing).

import type { Db, Row } from "@juena-zotero/sqlite";
import { blobBytes } from "@juena-zotero/sqlite";
import type { Embedder } from "../embedding/base.ts";
import { RerankFailed, type Reranker } from "../reranking/base.ts";
import type { ChunkBatch } from "../schema/boundary.ts";
import type { SearchHit, SearchResult, SourceMetadata, SourceRow } from "../schema/models.ts";
import { pyRepr } from "../schema/pydantic.ts";
import { DEFAULT_K, DEFAULT_N, DEFAULT_RERANK_CANDIDATES, DimensionMismatch, SourceNotFound, type StoreStatus } from "./base.ts";
import { type ChunkRowValues, chunk_rows, source_row } from "./rows.ts";

/** The tables, as juena-rag's ddl.sql on SQLite, plus `chunk_bits` (the stand-in for the HNSW index). */
export const STORE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rag_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sources (
    source_id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    title TEXT,
    authors TEXT NOT NULL DEFAULT '[]',
    active_revision TEXT,
    artifact_uri TEXT,
    artifact_format TEXT,
    artifact_hash TEXT,
    parser TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chunks (
    chunk_id TEXT PRIMARY KEY,
    source_id TEXT NOT NULL REFERENCES sources(source_id) ON DELETE CASCADE,
    source_revision TEXT NOT NULL,
    chunk_index INTEGER NOT NULL,
    category TEXT NOT NULL,
    language TEXT,
    chunk_kind TEXT NOT NULL DEFAULT 'text',
    source_uri TEXT,
    text TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    extra TEXT NOT NULL DEFAULT '{}',
    embedding BLOB NOT NULL,
    embedding_model TEXT NOT NULL,
    schema_version INTEGER NOT NULL,
    ingested_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS chunks_revision_idx ON chunks (source_id, source_revision, chunk_index)`,
  `CREATE INDEX IF NOT EXISTS chunks_category_idx ON chunks (category)`,
  `CREATE INDEX IF NOT EXISTS chunks_kind_idx ON chunks (chunk_kind) WHERE chunk_kind <> 'text'`,
  `CREATE TABLE IF NOT EXISTS chunk_bits (
    chunk_id TEXT PRIMARY KEY REFERENCES chunks(chunk_id) ON DELETE CASCADE,
    source_id TEXT NOT NULL,
    bits BLOB NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS chunk_bits_source_idx ON chunk_bits (source_id)`,
];

/** pgvector's binary_quantize, packed most significant bit first. */
export function signBits(vector: ArrayLike<number>): Uint8Array {
  const out = new Uint8Array(Math.ceil(vector.length / 8));
  for (let i = 0; i < vector.length; i++) if (vector[i]! > 0) out[i >> 3]! |= 0x80 >> (i & 7);
  return out;
}

const POPCOUNT = new Uint8Array(256).map((_, i) => {
  let n = 0;
  for (let x = i; x; x >>= 1) n += x & 1;
  return n;
});

function hamming(a: Uint8Array, b: Uint8Array): number {
  let d = 0;
  for (let i = 0; i < a.length; i++) d += POPCOUNT[a[i]! ^ b[i]!]!;
  return d;
}

/** pgvector's `<=>`: 1 - cosine similarity, accumulated in float32 as pgvector does; NaN for a zero vector. */
export function cosineDistance(a: Float32Array, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const f = Math.fround;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = f(b[i]!);
    dot = f(dot + f(x * y));
    na = f(na + f(x * x));
    nb = f(nb + f(y * y));
  }
  const similarity = dot / Math.sqrt(na * nb);
  if (Number.isNaN(similarity)) return NaN;
  return 1 - Math.max(-1, Math.min(1, similarity));
}

interface IndexEntry {
  chunk_id: string;
  source_id: string;
  category: string;
  chunk_kind: string;
  bits: Uint8Array;
}

export interface StoreOptions {
  embedder: Embedder;
  reranker?: Reranker | null;
  k?: number;
  n?: number;
  rerank_candidates?: number;
}

/** Python's ValueError (a refused argument; a 400 over HTTP). */
function valueError(message: string): Error {
  const error = new Error(message);
  error.name = "ValueError";
  return error;
}

const str = (row: Row, column: string) => {
  const v = row.get(column);
  return v === null || v === undefined ? null : String(v);
};

export class SqliteStore {
  readonly db: Db;
  readonly embedder: Embedder;
  reranker: Reranker | null;
  k: number;
  n: number;
  rerank_candidates: number;
  private readonly dimension: number;
  private index: Map<string, IndexEntry> | null = null;
  private lastStamp = 0;

  private constructor(db: Db, options: StoreOptions) {
    this.db = db;
    this.embedder = options.embedder;
    this.reranker = options.reranker ?? null;
    this.k = options.k ?? DEFAULT_K;
    this.n = options.n ?? DEFAULT_N;
    this.rerank_candidates = options.rerank_candidates ?? DEFAULT_RERANK_CANDIDATES;
    this.dimension = options.embedder.metadata.dimension;
  }

  /** Open the store on `db`: create the tables if missing, then check the vector width, as juena-rag's Store does at construction. */
  static async open(db: Db, options: StoreOptions): Promise<SqliteStore> {
    const store = new SqliteStore(db, options);
    for (const sql of STORE_SCHEMA) await db.run(sql);
    const width = (await db.run("SELECT value FROM rag_meta WHERE key = 'dimension'"))[0]?.get("value");
    if (width === undefined) await db.run("INSERT INTO rag_meta (key, value) VALUES ('dimension', ?)", [String(store.dimension)]);
    else if (Number(width) !== store.dimension) {
      throw new DimensionMismatch(
        `the \`embedding\` column is vector(${width}) but ${pyRepr(options.embedder.metadata.model)} makes vectors of ${store.dimension}. The column's width is fixed when the table is created, so this is either the wrong database or the wrong model.`,
      );
    }
    return store;
  }

  /** A strictly increasing timestamp (microseconds), so `updated_at` orders writes as they happened. */
  private stamp(): number {
    this.lastStamp = Math.max(Date.now() * 1000, this.lastStamp + 1);
    return this.lastStamp;
  }

  // ---------------------------------------------------------------------------------- writes

  private async upsertSource(source: SourceMetadata, updatedAt: number) {
    const row = source_row(source);
    await this.db.run(
      `INSERT INTO sources (source_id, category, title, authors, artifact_uri, artifact_format, artifact_hash, parser, updated_at)
       VALUES (:source_id, :category, :title, :authors, :artifact_uri, :artifact_format, :artifact_hash, :parser, :updated_at)
       ON CONFLICT (source_id) DO UPDATE SET category = excluded.category, title = excluded.title, authors = excluded.authors,
         artifact_uri = excluded.artifact_uri, artifact_format = excluded.artifact_format, artifact_hash = excluded.artifact_hash,
         parser = excluded.parser, updated_at = excluded.updated_at`,
      { ...row, authors: JSON.stringify(row.authors), updated_at: updatedAt },
    );
  }

  private async insertChunks(rows: ChunkRowValues[], onConflictUpdate: boolean, ingestedAt: number) {
    for (const row of rows) {
      const embedding = new Uint8Array(Float32Array.from(row.embedding).buffer);
      const values = { ...row, extra: JSON.stringify(row.extra), embedding, ingested_at: ingestedAt };
      await this.db.run(
        `INSERT INTO chunks (chunk_id, source_id, source_revision, chunk_index, category, language, chunk_kind, source_uri, text,
           content_hash, extra, embedding, embedding_model, schema_version, ingested_at)
         VALUES (:chunk_id, :source_id, :source_revision, :chunk_index, :category, :language, :chunk_kind, :source_uri, :text,
           :content_hash, :extra, :embedding, :embedding_model, :schema_version, :ingested_at)
         ${onConflictUpdate ? `ON CONFLICT (chunk_id) DO UPDATE SET source_id = excluded.source_id, source_revision = excluded.source_revision,
           chunk_index = excluded.chunk_index, category = excluded.category, language = excluded.language, chunk_kind = excluded.chunk_kind,
           source_uri = excluded.source_uri, text = excluded.text, content_hash = excluded.content_hash, extra = excluded.extra,
           embedding = excluded.embedding, embedding_model = excluded.embedding_model, schema_version = excluded.schema_version,
           ingested_at = excluded.ingested_at` : ""}`,
        values,
      );
      await this.db.run(
        `INSERT INTO chunk_bits (chunk_id, source_id, bits) VALUES (?, ?, ?)
         ON CONFLICT (chunk_id) DO UPDATE SET source_id = excluded.source_id, bits = excluded.bits`,
        [row.chunk_id, row.source_id, signBits(row.embedding)],
      );
    }
  }

  private indexRows(rows: ChunkRowValues[]) {
    if (!this.index) return;
    for (const r of rows) {
      this.index.set(r.chunk_id, { chunk_id: r.chunk_id, source_id: r.source_id, category: r.category, chunk_kind: r.chunk_kind, bits: signBits(r.embedding) });
    }
  }

  private unindex(test: (e: IndexEntry) => boolean) {
    if (!this.index) return;
    for (const [id, entry] of this.index) if (test(entry)) this.index.delete(id);
  }

  /** Add or update a source's metadata; its published revision is left as it is. */
  async register_source(metadata: SourceMetadata): Promise<void> {
    await this.upsertSource(metadata, this.stamp());
  }

  /** Embed the batch, then in one transaction replace every chunk of the source and publish the revision. */
  async replace_source(batch: ChunkBatch, signal?: AbortSignal): Promise<string> {
    const embeddings = await this.embedder.embed_documents(batch.chunks.map((c) => c.text), signal);
    const rows = chunk_rows(batch, embeddings, this.embedder.metadata.model);
    const stamp = this.stamp();
    await this.db.transaction(async () => {
      await this.upsertSource(batch.source, stamp);
      await this.db.run("DELETE FROM chunks WHERE source_id = ?", [batch.source.source_id]);
      await this.insertChunks(rows, false, stamp);
      await this.db.run("UPDATE sources SET active_revision = ?, updated_at = ? WHERE source_id = ?", [batch.source.revision, stamp, batch.source.source_id]);
    });
    this.unindex((e) => e.source_id === batch.source.source_id);
    this.indexRows(rows);
    return batch.source.revision;
  }

  /** Add or update some chunks of an existing source; nothing is deleted and the revision is not moved. */
  async upsert_chunks(batch: ChunkBatch, signal?: AbortSignal): Promise<number> {
    const embeddings = await this.embedder.embed_documents(batch.chunks.map((c) => c.text), signal);
    const rows = chunk_rows(batch, embeddings, this.embedder.metadata.model);
    if (!rows.length) return 0;
    await this.db.transaction(async () => {
      const exists = await this.db.run("SELECT 1 AS one FROM sources WHERE source_id = ?", [batch.source.source_id]);
      if (!exists.length) {
        throw new SourceNotFound(
          `no source ${pyRepr(batch.source.source_id)}. upsert_chunks() changes part of an existing source; use replace_source() to create one.`,
        );
      }
      await this.insertChunks(rows, true, this.stamp());
    });
    this.indexRows(rows);
    return rows.length;
  }

  /** Delete the chunks of one file of a source (by its source_uri). */
  async delete_chunks(source_id: string, { uri }: { uri: string }): Promise<number> {
    const rows = await this.db.run("SELECT chunk_id FROM chunks WHERE source_id = ? AND source_uri = ?", [source_id, uri]);
    const ids = new Set(rows.map((r) => String(r.get("chunk_id"))));
    await this.db.run("DELETE FROM chunks WHERE source_id = ? AND source_uri = ?", [source_id, uri]);
    this.unindex((e) => ids.has(e.chunk_id));
    return ids.size;
  }

  /** Delete a source and (cascading) its chunks. */
  async delete_source(source_id: string): Promise<boolean> {
    const existed = (await this.db.run("SELECT 1 AS one FROM sources WHERE source_id = ?", [source_id])).length > 0;
    await this.db.run("DELETE FROM sources WHERE source_id = ?", [source_id]);
    this.unindex((e) => e.source_id === source_id);
    return existed;
  }

  // ---------------------------------------------------------------------------------- reads

  private async loadIndex(): Promise<Map<string, IndexEntry>> {
    if (this.index) return this.index;
    const index = new Map<string, IndexEntry>();
    await this.db.each(
      `SELECT b.chunk_id AS chunk_id, b.source_id AS source_id, c.category AS category, c.chunk_kind AS chunk_kind, b.bits AS bits
       FROM chunk_bits b JOIN chunks c ON c.chunk_id = b.chunk_id`,
      null,
      (row) => {
        const id = String(row.get("chunk_id"));
        index.set(id, {
          chunk_id: id, source_id: String(row.get("source_id")), category: String(row.get("category")),
          chunk_kind: String(row.get("chunk_kind")), bits: blobBytes(row.get("bits")),
        });
      },
    );
    this.index = index;
    return index;
  }

  private sourceRow(row: Row): SourceRow {
    return {
      source_id: String(row.get("source_id")),
      category: String(row.get("category")),
      active_revision: str(row, "active_revision"),
      title: str(row, "title"),
      authors: JSON.parse(String(row.get("authors") ?? "[]")),
      artifact_uri: str(row, "artifact_uri"),
      artifact_format: str(row, "artifact_format"),
      artifact_hash: str(row, "artifact_hash"),
      parser: str(row, "parser"),
      chunk_count: Number(row.get("chunk_count") ?? 0),
      updated_at: new Date(Math.floor(Number(row.get("updated_at")) / 1000)).toISOString(),
    };
  }

  private static readonly SOURCE_SELECT = `SELECT s.source_id, s.category, s.active_revision, s.title, s.authors, s.artifact_uri,
    s.artifact_format, s.artifact_hash, s.parser, s.updated_at,
    (SELECT count(*) FROM chunks WHERE source_id = s.source_id) AS chunk_count FROM sources s`;

  /** The two-stage search; `rerank` has the reranker re-order the closest candidates. */
  async search(
    query: string,
    options: { sources?: string[] | null; categories?: string[] | null; chunk_kinds?: string[] | null; k?: number | null; n?: number | null; rerank?: boolean } = {},
    signal?: AbortSignal,
  ): Promise<SearchResult> {
    const k = options.k ?? this.k;
    const n = options.n ?? this.n;
    const rerank = options.rerank ?? false;
    if (n > k) {
      throw valueError(`n=${n} exceeds k=${k}: the database retrieves k candidates and only those can be returned, so asking for more yields fewer, quietly.`);
    }
    if (rerank && !this.reranker) {
      throw valueError("rerank=True, but this store was built without a reranker. Pass one -- BlabladorReranker.from_env() in production.");
    }
    const wanted = rerank ? Math.min(Math.max(n, this.rerank_candidates), k) : n;
    const q = await this.embedder.embed_query(query, signal);
    const qBits = signBits(q);

    // None means no filter; an empty list matches nothing (as `= ANY('{}')`).
    const inList = (list: string[] | null | undefined) => (list === null || list === undefined ? () => true : (v: string) => list.includes(v));
    const bySource = inList(options.sources);
    const byCategory = inList(options.categories);
    const byKind = inList(options.chunk_kinds);
    const candidates: [string, number][] = [];
    for (const e of (await this.loadIndex()).values()) {
      if (bySource(e.source_id) && byCategory(e.category) && byKind(e.chunk_kind)) candidates.push([e.chunk_id, hamming(e.bits, qBits)]);
    }
    candidates.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    const ids = candidates.slice(0, k).map(([id]) => id);

    let hits: SearchHit[] = [];
    let sources: SourceRow[] = [];
    if (ids.length) {
      const rows = await this.db.run(
        `SELECT chunk_id, source_id, source_revision, chunk_index, text, source_uri, language, category, chunk_kind, content_hash,
                extra, embedding_model, schema_version, embedding FROM chunks WHERE chunk_id IN (${ids.map(() => "?").join(",")})`,
        ids,
      );
      const qf = Float32Array.from(q);
      hits = rows
        .map((row) => {
          const bytes = blobBytes(row.get("embedding"));
          const vector = new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
          return {
            chunk_id: String(row.get("chunk_id")),
            source_id: String(row.get("source_id")),
            source_revision: String(row.get("source_revision")),
            chunk_index: Number(row.get("chunk_index")),
            text: String(row.get("text")),
            source_uri: str(row, "source_uri"),
            language: str(row, "language"),
            category: String(row.get("category")),
            chunk_kind: String(row.get("chunk_kind")),
            content_hash: String(row.get("content_hash")),
            extra: JSON.parse(String(row.get("extra") ?? "{}")),
            embedding_model: String(row.get("embedding_model")),
            schema_version: Number(row.get("schema_version")),
            distance: cosineDistance(vector, qf),
            rerank_score: null,
          } as SearchHit;
        })
        .sort((a, b) => a.distance - b.distance || (a.chunk_id < b.chunk_id ? -1 : 1))
        .slice(0, wanted);
      const sourceIds = [...new Set(hits.map((h) => h.source_id))].sort();
      if (sourceIds.length) {
        sources = (await this.db.run(`${SqliteStore.SOURCE_SELECT} WHERE s.source_id IN (${sourceIds.map(() => "?").join(",")})`, sourceIds)).map((r) => this.sourceRow(r));
      }
    }

    let reranked_by: string | null = null;
    let rerank_error: string | null = null;
    if (rerank && hits.length) {
      try {
        const order = await this.reranker!.rerank(query, hits.map((h) => h.text), n, signal);
        hits = order.map(([index, score]) => ({ ...hits[index]!, rerank_score: score }));
        reranked_by = this.reranker!.name;
      } catch (error) {
        if (!(error instanceof RerankFailed)) throw error;
        hits = hits.slice(0, n);
        rerank_error = error.message;
      }
      // Candidates that did not make the cut take their sources with them.
      const kept = new Set(hits.map((h) => h.source_id));
      sources = sources.filter((s) => kept.has(s.source_id));
    }
    return { sources, hits, reranked_by, rerank_error };
  }

  /** Every source with its chunk count, most recently updated first. */
  async list_sources(): Promise<SourceRow[]> {
    return (await this.db.run(`${SqliteStore.SOURCE_SELECT} ORDER BY s.updated_at DESC, s.source_id`)).map((r) => this.sourceRow(r));
  }

  /** One source, if it exists (and, with `revision`, only while that revision is published). */
  async get_structure(source_id: string, { revision = null }: { revision?: string | null } = {}): Promise<SourceRow | null> {
    const rows = revision === null
      ? await this.db.run(`${SqliteStore.SOURCE_SELECT} WHERE s.source_id = ?`, [source_id])
      : await this.db.run(`${SqliteStore.SOURCE_SELECT} WHERE s.source_id = ? AND s.active_revision = ?`, [source_id, revision]);
    return rows[0] ? this.sourceRow(rows[0]) : null;
  }

  async status(): Promise<StoreStatus> {
    const row = (await this.db.run("SELECT (SELECT count(*) FROM sources) AS sources, (SELECT count(*) FROM chunks) AS chunks"))[0]!;
    const models = (await this.db.run("SELECT DISTINCT embedding_model AS m FROM chunks ORDER BY m")).map((r) => String(r.get("m")));
    return { dimension: this.dimension, sources: Number(row.get("sources")), chunks: Number(row.get("chunks")), embedding_models: models };
  }

  async ping(): Promise<void> {
    await this.db.run("SELECT 1 AS one");
  }
}
