/// <reference path="./gecko.d.ts" />
// The Db interface over Firefox's Sqlite.sys.mjs, inside Zotero.
//
// Not Zotero.DBConnection: for a database outside Zotero's own, Zotero skips its locking, backups,
// vacuum and integrity checks anyway, and its query layer rewrites NULL parameters into the SQL
// text, which breaks `(? IS NULL OR …)`. We set the pragmas ourselves.

import { type Db, type Params, type Row, sqlParams, usePageSize } from "./index.ts";

function geckoRow(row: StorageRow): Row {
  return {
    get(column) {
      const value = row.getResultByName(column);
      // BLOBs come back as plain arrays of byte values.
      return Array.isArray(value) ? Uint8Array.from(value as number[]) : value;
    },
  };
}

/** Open (or create) the database at `path`. `log` hears about a page-size change (see usePageSize). */
export async function openGeckoDb(path: string, log?: (line: string) => void): Promise<Db> {
  const { Sqlite } = ChromeUtils.importESModule<{ Sqlite: { openConnection(o: { path: string }): Promise<SqliteConnection> } }>(
    "resource://gre/modules/Sqlite.sys.mjs",
  );
  const parent = PathUtils.parent(path);
  if (parent) await IOUtils.makeDirectory(parent, { createAncestors: true, ignoreExisting: true });
  const conn = await Sqlite.openConnection({ path });
  let closed = false;
  const db: Db = {
    path,
    async run(sql: string, params?: Params) {
      return (await conn.executeCached(sql, sqlParams(params))).map(geckoRow);
    },
    async each(sql, params, onRow) {
      await conn.execute(sql, sqlParams(params), (row) => onRow(geckoRow(row)));
    },
    transaction: (fn) => conn.executeTransaction(fn),
    async close() {
      if (closed) return;
      closed = true;
      await conn.close();
    },
  };
  // The page size first: it cannot change once WAL is on.
  const change = await usePageSize(db);
  if (change) {
    const what = `${PathUtils.filename(path)}: ${change.from}-byte pages → ${change.to} (${change.pages} pages, ${change.ms} ms)`;
    log?.(change.error ? `${what}; not changed: ${change.error}` : what);
  }
  // WAL: readers (search) do not wait for the writer (indexing). foreign_keys: chunks go with their
  // source (juena-rag's ON DELETE CASCADE). NORMAL: WAL stays consistent after a crash.
  await conn.execute("PRAGMA journal_mode = WAL");
  await conn.execute("PRAGMA foreign_keys = ON");
  await conn.execute("PRAGMA synchronous = NORMAL");
  return db;
}
