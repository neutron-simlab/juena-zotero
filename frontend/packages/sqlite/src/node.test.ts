import assert from "node:assert/strict";
import { test } from "node:test";
import { blobBytes } from "./index.ts";
import { openNodeDb } from "./node.ts";

test("named and positional parameters, booleans as 0/1, BLOBs round-trip as bytes", async () => {
  const db = openNodeDb();
  await db.run("CREATE TABLE t (id TEXT PRIMARY KEY, flag INTEGER, data BLOB, note TEXT)");
  await db.run("INSERT INTO t (id, flag, data, note) VALUES (:id, :flag, :data, :note)", {
    id: "a", flag: true, data: new Uint8Array([1, 2, 255]), note: undefined,
  });
  await db.run("INSERT INTO t (id, flag, data, note) VALUES (?, ?, ?, ?)", ["b", false, new Uint8Array([7]), "x"]);
  const rows = await db.run("SELECT id, flag, data, note FROM t ORDER BY id");
  assert.deepEqual(rows.map((r) => [r.get("id"), r.get("flag"), [...blobBytes(r.get("data"))], r.get("note")]), [
    ["a", 1, [1, 2, 255], null],
    ["b", 0, [7], "x"],
  ]);
  await db.close();
});

test("a transaction rolls back when its function throws", async () => {
  const db = openNodeDb();
  await db.run("CREATE TABLE t (n INTEGER)");
  await assert.rejects(
    db.transaction(async () => {
      await db.run("INSERT INTO t (n) VALUES (1)");
      throw new Error("stop");
    }),
    /stop/,
  );
  assert.equal((await db.run("SELECT count(*) AS c FROM t"))[0]!.get("c"), 0);
  await db.close();
});

test("each streams rows without collecting them", async () => {
  const db = openNodeDb();
  await db.run("CREATE TABLE t (n INTEGER)");
  await db.transaction(async () => {
    for (let i = 0; i < 100; i++) await db.run("INSERT INTO t (n) VALUES (?)", [i]);
  });
  let sum = 0;
  await db.each("SELECT n FROM t", null, (row) => (sum += Number(row.get("n"))));
  assert.equal(sum, 4950);
  await db.close();
});
