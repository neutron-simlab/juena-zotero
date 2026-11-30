// One SQLite interface for the engine's stores (juena-rag's SqliteStore, the LangGraph checkpointer,
// chats, index state). In Zotero it is Firefox's Sqlite.sys.mjs (./gecko.ts); in tests, node:sqlite
// (./node.ts). Both run the same SQL.
//
// Rules for the SQL written against it:
// - named parameters as `:name` with a `{ name: value }` object, or `?` with an array;
// - booleans are sent as 0/1 and undefined as NULL by the adapters;
// - BLOBs go in as Uint8Array and come back as Uint8Array from `get` (Zotero hands them back as
//   plain arrays, which are slow: keep large binary data in files, see the engine's index cache).

export type SqlValue = string | number | bigint | null | Uint8Array;
export type Params = Record<string, unknown> | unknown[];

/** One result row; columns by name. */
export interface Row {
  get(column: string): unknown;
}

export interface Db {
  /** Where the database file is (":memory:" in tests). */
  readonly path: string;
  /** Run one statement and return its rows (none for writes). */
  run(sql: string, params?: Params): Promise<Row[]>;
  /** Stream the rows of one statement to `onRow`, without collecting them. */
  each(sql: string, params: Params | null, onRow: (row: Row) => void): Promise<void>;
  /** Run `fn` in one transaction: committed if it resolves, rolled back if it throws. */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  /** Close the connection. Safe to call twice. */
  close(): Promise<void>;
}

/**
 * The page size of the engine's databases. A passage's vector is 16 KiB (4,096 float32 values): on
 * Firefox's default 32 KiB pages only one passage fits on a page and the rest stays empty, while 8 KiB
 * pages fill up. On a 6,225-passage index: 201 → 116 MiB, the first search after opening 63 → 34 ms,
 * and the same search results.
 */
export const PAGE_SIZE = 8192;

/** What usePageSize did: the page size before and after, the pages rewritten, and why it stopped. */
export interface PageSizeChange {
  from: number;
  to: number;
  pages: number;
  ms: number;
  error?: string;
}

/**
 * Give the database `size`-byte pages. Call it right after opening, before WAL is turned on: in WAL
 * the page size cannot change. A new file simply starts with them; a file with other pages is
 * rewritten once by VACUUM, which is all or nothing: if it fails (no disk space, Zotero quitting),
 * the file keeps its old pages and all its data, and the next open tries again. VACUUM's temporary
 * copy goes to a file, not memory (Firefox's SQLite keeps temporary data in memory by default).
 * Null when the page size is already right.
 */
export async function usePageSize(db: Db, size = PAGE_SIZE): Promise<PageSizeChange | null> {
  const pragma = async (name: string, value?: string) =>
    (await db.run(value === undefined ? `PRAGMA ${name}` : `PRAGMA ${name} = ${value}`))[0]?.get(name);
  const from = Number(await pragma("page_size"));
  if (from === size || db.path === ":memory:") return null;
  const pages = Number(await pragma("page_count"));
  const start = Date.now();
  const result = async (error?: string): Promise<PageSizeChange> => ({
    from, to: Number(await pragma("page_size")), pages, ms: Date.now() - start, ...(error ? { error } : {}),
  });
  try {
    const mode = String(await pragma("journal_mode", "DELETE")).toLowerCase();
    if (mode !== "delete") return result(`the journal stayed in ${mode} mode`);
    await db.run(`PRAGMA page_size = ${size}`);
    await db.run("PRAGMA temp_store = FILE");
    try {
      await db.run("VACUUM");
    } finally {
      await db.run("PRAGMA temp_store = DEFAULT");
    }
    return result();
  } catch (error) {
    return result(error instanceof Error ? error.message : String(error));
  }
}

/** Convert one parameter value to what SQLite stores. */
export function sqlValue(value: unknown): SqlValue {
  if (value === undefined || value === null) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" || typeof value === "number" || typeof value === "bigint") return value;
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError(`cannot store a ${Object.prototype.toString.call(value)} in SQLite; serialize it first`);
}

export function sqlParams(params: Params | null | undefined): Params | null {
  if (!params) return null;
  if (Array.isArray(params)) return params.map(sqlValue);
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, sqlValue(v)]));
}

/** A BLOB as it comes back from either adapter, as bytes. */
export function blobBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError(`not a BLOB: ${Object.prototype.toString.call(value)}`);
}
