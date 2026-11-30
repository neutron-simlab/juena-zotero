import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { PAGE_SIZE, blobBytes, usePageSize } from "./index.ts";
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

/** A file database with 32 KiB pages in WAL mode, like the ones Zotero made before PAGE_SIZE, with 40 vector-sized rows. */
function oldDatabase(): { dir: string; file: string } {
  const dir = mkdtempSync(join(tmpdir(), "juena-sqlite-"));
  const file = join(dir, "old.sqlite");
  const raw = new DatabaseSync(file);
  raw.exec("PRAGMA page_size = 32768");
  raw.exec("PRAGMA journal_mode = WAL");
  raw.exec("CREATE TABLE chunks (id INTEGER PRIMARY KEY, text TEXT, embedding BLOB)");
  const insert = raw.prepare("INSERT INTO chunks (id, text, embedding) VALUES (?, ?, ?)");
  for (let i = 0; i < 40; i++) insert.run(i, `passage ${i}`, new Uint8Array(16384).fill(i));
  raw.close();
  return { dir, file };
}

const contents = async (db: Awaited<ReturnType<typeof openNodeDb>>) =>
  (await db.run("SELECT id, text, embedding FROM chunks ORDER BY id")).map((r) => `${r.get("id")}:${r.get("text")}:${[...blobBytes(r.get("embedding"))].reduce((a, b) => a + b, 0)}`);
const pragma = async (db: Awaited<ReturnType<typeof openNodeDb>>, name: string) => (await db.run(`PRAGMA ${name}`))[0]!.get(name);

test("usePageSize rewrites a file with other pages once, keeping every row, and WAL can be turned on again", async () => {
  const { dir, file } = oldDatabase();
  try {
    const db = openNodeDb(file);
    const before = await contents(db);
    const change = await usePageSize(db);
    assert.equal(change?.from, 32768);
    assert.equal(change?.to, PAGE_SIZE);
    assert.equal(change?.error, undefined);
    assert.ok(change!.pages > 40);
    assert.deepEqual(await contents(db), before);
    assert.equal(await pragma(db, "integrity_check"), "ok");
    assert.equal((await db.run("PRAGMA journal_mode = WAL"))[0]!.get("journal_mode"), "wal");
    assert.equal(await usePageSize(db), null, "nothing to do the second time");
    await db.close();
    const reopened = openNodeDb(file);
    assert.equal(await pragma(reopened, "page_size"), PAGE_SIZE);
    assert.deepEqual(await contents(reopened), before);
    await reopened.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usePageSize leaves a database another connection is reading as it is, and says why", async () => {
  const { dir, file } = oldDatabase();
  const reader = new DatabaseSync(file);
  try {
    reader.exec("BEGIN");
    reader.prepare("SELECT count(*) FROM chunks").get();
    const db = openNodeDb(file);
    const before = await contents(db);
    const change = await usePageSize(db);
    assert.equal(change?.to, 32768);
    assert.match(change?.error ?? "", /wal|locked/);
    assert.deepEqual(await contents(db), before);
    await db.close();
  } finally {
    reader.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("usePageSize leaves in-memory databases alone", async () => {
  const db = openNodeDb();
  assert.equal(await usePageSize(db), null);
  await db.close();
});
