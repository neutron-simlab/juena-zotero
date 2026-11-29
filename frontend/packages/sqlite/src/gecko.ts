/// <reference path="./gecko.d.ts" />
// The Db interface over Firefox's Sqlite.sys.mjs, inside Zotero.
//
// Not Zotero.DBConnection: for a database outside Zotero's own, Zotero skips its locking, backups,
// vacuum and integrity checks anyway, and its query layer rewrites NULL parameters into the SQL
// text, which breaks `(? IS NULL OR …)`. We set the pragmas ourselves.

import { type Db, type Params, type Row, sqlParams } from "./index.ts";

function geckoRow(row: StorageRow): Row {
  return {
    get(column) {
      const value = row.getResultByName(column);
      // BLOBs come back as plain arrays of byte values.
      return Array.isArray(value) ? Uint8Array.from(value as number[]) : value;
    },
  };
}

export async function openGeckoDb(path: string): Promise<Db> {
  const { Sqlite } = ChromeUtils.importESModule<{ Sqlite: { openConnection(o: { path: string }): Promise<SqliteConnection> } }>(
    "resource://gre/modules/Sqlite.sys.mjs",
  );
  const parent = PathUtils.parent(path);
  if (parent) await IOUtils.makeDirectory(parent, { createAncestors: true, ignoreExisting: true });
  const conn = await Sqlite.openConnection({ path });
  // WAL: readers (search) do not wait for the writer (indexing). foreign_keys: chunks go with their
  // source (juena-rag's ON DELETE CASCADE). NORMAL: WAL stays consistent after a crash.
  await conn.execute("PRAGMA journal_mode = WAL");
  await conn.execute("PRAGMA foreign_keys = ON");
  await conn.execute("PRAGMA synchronous = NORMAL");
  let closed = false;
  return {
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
}
