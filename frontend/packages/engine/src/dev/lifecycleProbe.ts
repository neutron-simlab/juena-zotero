// Phase 0: the add-on is disabled/reloaded (or Zotero quits) while the engine is writing. The engine
// must stop the job, close the database, and a fresh engine must find the file intact.

import { openGeckoDb } from "@juena-zotero/sqlite/gecko";
import type { Probe } from "./probes.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const files = (dataDir: string) => ({
  db: PathUtils.join(dataDir, "probe-lifecycle.sqlite"),
  marker: PathUtils.join(dataDir, "probe-lifecycle.json"),
});

/** Writes batches of 500 rows for up to `seconds`; stops when the engine closes. Then records what it did. */
export const lifecycleWrite: Probe = async (env, params, log, signal) => {
  const { db: path, marker } = files(env.dataDir);
  for (const f of [path, `${path}-wal`, `${path}-shm`, marker]) await IOUtils.remove(f, { ignoreAbsent: true });
  const db = await openGeckoDb(path);
  const until = performance.now() + Number(params.seconds ?? 20) * 1000;
  let batches = 0;
  let stoppedBy = "time";
  try {
    await db.run("CREATE TABLE rows (id INTEGER PRIMARY KEY, batch INTEGER, text TEXT, bits BLOB)");
    const bits = new Uint8Array(512);
    while (performance.now() < until) {
      if (signal.aborted) {
        stoppedBy = "engine closing";
        break;
      }
      await db.transaction(async () => {
        for (let i = 0; i < 500; i++) await db.run("INSERT INTO rows (batch, text, bits) VALUES (?, ?, ?)", [batches, `row ${i}`, bits]);
      });
      batches++;
      await sleep(20);
    }
  } finally {
    await db.close();
    // Written after the database is closed: the next engine reads it to check the file.
    await IOUtils.writeUTF8(marker, JSON.stringify({ batches, stoppedBy, closedAt: new Date().toISOString() }));
    log(`wrote ${batches} batches; stopped by ${stoppedBy}; database closed`);
  }
  return { batches, stoppedBy };
};

/** In a fresh engine: the file opens, passes SQLite's integrity check, and holds every committed batch. */
export const lifecycleCheck: Probe = async (env) => {
  const { db: path, marker } = files(env.dataDir);
  const recorded = JSON.parse(await IOUtils.readUTF8(marker)) as { batches: number; stoppedBy: string };
  const db = await openGeckoDb(path);
  try {
    const integrity = (await db.run("PRAGMA integrity_check"))[0]?.get("integrity_check");
    const rows = Number((await db.run("SELECT count(*) AS n FROM rows"))[0]?.get("n"));
    return { recorded, integrity, rows, rowsMatchBatches: rows === recorded.batches * 500 };
  } finally {
    await db.close();
    for (const f of [path, `${path}-wal`, `${path}-shm`, marker]) await IOUtils.remove(f, { ignoreAbsent: true });
  }
};
