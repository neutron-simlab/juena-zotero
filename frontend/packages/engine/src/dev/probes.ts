// Phase 0 probes: measurements of the Zotero host that decide how the engine is built. Run only in
// dev builds, through the dev harness (frontend/apps/zotero/dev/harness.js).

import { blobBytes } from "@juena-zotero/sqlite";
import { openGeckoDb } from "@juena-zotero/sqlite/gecko";
import { chats, checkpointResume, checkpointStart, concurrency, windowClose } from "./agentProbes.ts";
import { tokenizer } from "./tokenizerProbe.ts";
import { lifecycleCheck, lifecycleWrite } from "./lifecycleProbe.ts";
import { blocking, extractions, index, library, scope } from "./indexProbes.ts";
import { agentAsk, agentClean, agentIndex, globals, history, modelPing } from "./agentRunProbes.ts";
import { services } from "./servicesProbe.ts";
import { ui } from "./uiProbe.ts";
import { css } from "./cssProbe.ts";
import { menus } from "./menuProbe.ts";
import type { HostEnv } from "../host.ts";

export type ProbeLog = (line: string) => void;
export type Probe = (env: HostEnv, params: Record<string, string>, log: ProbeLog, signal: AbortSignal) => Promise<Record<string, unknown>>;

const now = () => performance.now();
const ms = (t: number) => Math.round(now() - t);

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

/**
 * The SQLite file: pragmas, a 40,000-row sign-bit table (512 bytes each, like 700 papers), and 2,000
 * float32 vectors (16 KB each). Times the three ways to get the bits back into one buffer: BLOB rows,
 * hex text, and a cache file. The probe's database is deleted at the end.
 */
const db: Probe = async (env, params, log) => {
  const rows = Number(params.rows ?? 40000);
  const vectors = Number(params.vectors ?? 2000);
  const path = PathUtils.join(env.dataDir, "probe.sqlite");
  for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
  const result: Record<string, unknown> = {};
  let t = now();
  const conn = await openGeckoDb(path);
  result.openMs = ms(t);
  result.journalMode = (await conn.run("PRAGMA journal_mode"))[0]?.get("journal_mode");
  result.foreignKeys = (await conn.run("PRAGMA foreign_keys"))[0]?.get("foreign_keys");
  try {
    await conn.run("CREATE TABLE sources (source_id TEXT PRIMARY KEY)");
    await conn.run("CREATE TABLE chunk_bits (chunk_id TEXT PRIMARY KEY, source_id TEXT NOT NULL REFERENCES sources(source_id) ON DELETE CASCADE, bits BLOB NOT NULL)");
    await conn.run("CREATE TABLE vectors (chunk_id TEXT PRIMARY KEY, embedding BLOB NOT NULL)");
    await conn.run("INSERT INTO sources (source_id) VALUES ('zotero:PROBE001'), ('zotero:PROBE002')");

    const bits = new Uint8Array(512);
    t = now();
    await conn.transaction(async () => {
      for (let i = 0; i < rows; i++) {
        crypto.getRandomValues(bits);
        await conn.run("INSERT INTO chunk_bits (chunk_id, source_id, bits) VALUES (:id, :src, :bits)", {
          id: `c${i}`, src: i % 2 ? "zotero:PROBE001" : "zotero:PROBE002", bits,
        });
      }
    });
    result.insertBitsMs = ms(t);
    log(`inserted ${rows} sign-bit rows in ${result.insertBitsMs} ms`);

    const vec = new Float32Array(4096);
    t = now();
    await conn.transaction(async () => {
      for (let i = 0; i < vectors; i++) {
        for (let d = 0; d < vec.length; d++) vec[d] = Math.random() - 0.5;
        await conn.run("INSERT INTO vectors (chunk_id, embedding) VALUES (:id, :e)", { id: `c${i}`, e: new Uint8Array(vec.buffer) });
      }
    });
    result.insertVectorsMs = ms(t);
    log(`inserted ${vectors} float32 vectors in ${result.insertVectorsMs} ms`);

    // 1. BLOB rows, streamed into one buffer.
    const all = new Uint8Array(rows * 512);
    let n = 0;
    let kind = "";
    t = now();
    await conn.each("SELECT bits FROM chunk_bits ORDER BY rowid", null, (row) => {
      const v = row.get("bits");
      if (!kind) kind = Object.prototype.toString.call(v);
      all.set(blobBytes(v), n * 512);
      n++;
    });
    result.readBitsBlobMs = ms(t);
    result.blobComesBackAs = kind;
    log(`read ${n} BLOB rows in ${result.readBitsBlobMs} ms (comes back as ${kind})`);

    // 2. Hex text.
    n = 0;
    t = now();
    await conn.each("SELECT hex(bits) AS h FROM chunk_bits ORDER BY rowid", null, (row) => {
      all.set(hexBytes(String(row.get("h"))), n * 512);
      n++;
    });
    result.readBitsHexMs = ms(t);
    log(`read ${n} rows as hex in ${result.readBitsHexMs} ms`);

    // 3. A cache file.
    const file = PathUtils.join(env.dataDir, "probe-bits.bin");
    t = now();
    await IOUtils.write(file, all);
    result.writeBitsFileMs = ms(t);
    t = now();
    const back = await IOUtils.read(file);
    result.readBitsFileMs = ms(t);
    result.fileRoundTripEqual = back.length === all.length && back.every((b, i) => b === all[i]);
    await IOUtils.remove(file, { ignoreAbsent: true });
    log(`bits file: write ${result.writeBitsFileMs} ms, read ${result.readBitsFileMs} ms`);

    // Re-scoring: 100 vectors by id, as a search reads them.
    const ids = Array.from({ length: 100 }, (_, i) => `c${(i * 17) % vectors}`);
    t = now();
    const got = await conn.run(`SELECT embedding FROM vectors WHERE chunk_id IN (${ids.map(() => "?").join(",")})`, ids);
    const floats = got.map((r) => new Float32Array(blobBytes(r.get("embedding")).slice().buffer));
    result.read100VectorsMs = ms(t);
    result.vectorWidth = floats[0]?.length;
    log(`read 100 vectors in ${result.read100VectorsMs} ms (width ${result.vectorWidth})`);

    // juena-rag's ON DELETE CASCADE.
    await conn.run("DELETE FROM sources WHERE source_id = 'zotero:PROBE001'");
    result.cascadeLeft = (await conn.run("SELECT count(*) AS n FROM chunk_bits"))[0]?.get("n");
    result.fileBytes = (await IOUtils.stat(path)).size;
  } finally {
    await conn.close();
    for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
  }
  return result;
};

export const PROBES: Record<string, Probe> = {
  db,
  "checkpoint-start": checkpointStart,
  "checkpoint-resume": checkpointResume,
  concurrency,
  "window-close": windowClose,
  tokenizer,
  "lifecycle-write": lifecycleWrite,
  "lifecycle-check": lifecycleCheck,
  chats,
  library,
  scope,
  index,
  blocking,
  extractions,
  "agent-index": agentIndex,
  "agent-ask": agentAsk,
  "agent-clean": agentClean,
  "model-ping": modelPing,
  history,
  globals,
  services,
  ui,
  css,
  menus,
};
