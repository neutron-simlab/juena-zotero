// The Db interface over Node's built-in node:sqlite, for tests: the same SQL as in Zotero.

import { DatabaseSync, type StatementSync } from "node:sqlite";
import { type Db, type Params, type Row, sqlParams } from "./index.ts";

function nodeRow(row: Record<string, unknown>): Row {
  return { get: (column) => row[column] };
}

function bind(params: Params | null) {
  if (params === null) return [] as const;
  return Array.isArray(params) ? (params as never[]) : ([params] as never[]);
}

export function openNodeDb(path = ":memory:"): Db {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  if (path !== ":memory:") db.exec("PRAGMA journal_mode = WAL");
  const cache = new Map<string, StatementSync>();
  const prepare = (sql: string) => {
    let statement = cache.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      cache.set(sql, statement);
    }
    return statement;
  };
  let depth = 0;
  let closed = false;
  return {
    path,
    async run(sql: string, params?: Params) {
      const statement = prepare(sql);
      const args = bind(sqlParams(params));
      // Statements that return rows are read with all(); the rest are run().
      if (statement.columns().length > 0) return (statement.all(...args) as Record<string, unknown>[]).map(nodeRow);
      statement.run(...args);
      return [];
    },
    async each(sql, params, onRow) {
      const statement = prepare(sql);
      for (const row of statement.iterate(...bind(sqlParams(params)))) onRow(nodeRow(row as Record<string, unknown>));
    },
    async transaction(fn) {
      // Nested calls join the outer transaction, as Sqlite.sys.mjs does not allow nesting either.
      if (depth > 0) return fn();
      depth++;
      db.exec("BEGIN");
      try {
        const result = await fn();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      } finally {
        depth--;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      db.close();
    },
  };
}
