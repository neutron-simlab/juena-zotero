// The privileged globals of a Zotero (Gecko) chrome window that the engine uses. Only the parts we
// call are typed; everything else stays `unknown` until it is needed.

declare const ChromeUtils: {
  importESModule<T = any>(url: string): T;
};

declare const IOUtils: {
  read(path: string, options?: { maxBytes?: number; offset?: number }): Promise<Uint8Array>;
  readUTF8(path: string): Promise<string>;
  write(path: string, data: Uint8Array, options?: { tmpPath?: string }): Promise<number>;
  writeUTF8(path: string, text: string, options?: { tmpPath?: string }): Promise<number>;
  makeDirectory(path: string, options?: { createAncestors?: boolean; ignoreExisting?: boolean }): Promise<void>;
  remove(path: string, options?: { ignoreAbsent?: boolean; recursive?: boolean }): Promise<void>;
  exists(path: string): Promise<boolean>;
  stat(path: string): Promise<{ size: number; type: "regular" | "directory" | "other" }>;
  getChildren(path: string, options?: { ignoreAbsent?: boolean }): Promise<string[]>;
};

declare const PathUtils: {
  join(...parts: string[]): string;
  filename(path: string): string;
  parent(path: string): string | null;
  toFileURI(path: string): string;
};

/** One result row of mozStorage, as Sqlite.sys.mjs hands it to `onRow` and returns it. */
interface StorageRow {
  getResultByIndex(index: number): unknown;
  getResultByName(name: string): unknown;
}

/** A connection from Firefox's Sqlite.sys.mjs (the layer Zotero.DBConnection wraps). */
interface SqliteConnection {
  execute(sql: string, params?: Record<string, unknown> | unknown[] | null, onRow?: ((row: StorageRow, cancel: () => void) => void) | null): Promise<StorageRow[]>;
  executeCached(sql: string, params?: Record<string, unknown> | unknown[] | null, onRow?: ((row: StorageRow, cancel: () => void) => void) | null): Promise<StorageRow[]>;
  executeTransaction<T>(fn: () => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
