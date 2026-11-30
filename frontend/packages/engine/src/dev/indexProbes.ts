// Phase 3 probes: the library, extraction and indexing on the real Zotero library (dev builds only).
// `library` only reads. `index` writes to a probe database and folder, deleted at the end, and calls
// Blablador's embedding model for the papers it indexes.

import { BlabladorEmbedder, SqliteStore } from "@juena-zotero/rag";
import { blobBytes } from "@juena-zotero/sqlite";
import { openGeckoDb } from "@juena-zotero/sqlite/gecko";
import { ZoteroLibrary } from "../library/zotero.ts";
import { LIBRARY, type Scope } from "../agent/scope.ts";
import { ScopeGuard } from "../agent/scopeGuard.ts";
import { readSdt } from "../parsing/parse.ts";
import { chunkBlocks } from "../parsing/chunker.ts";
import { zoteroChunker } from "../parsing/zoteroChunker.ts";
import { geckoDocumentFiles } from "../indexing/documents.ts";
import { Indexer } from "../indexing/indexer.ts";
import { IndexJob } from "../indexing/job.ts";
import { IndexState } from "../indexing/state.ts";
import { devSettings, parityDir as parity } from "./devSettings.ts";
import type { Probe } from "./probes.ts";


const now = () => performance.now();
const ms = (t: number) => Math.round(now() - t);
const parityDir = () => parity();

/** Zotero's local API, which the Python version read through pyzotero: item keys, in its order. */
async function localApiKeys(fetchImpl: typeof fetch, path: string): Promise<string[] | null> {
  try {
    const response = await fetchImpl(`http://127.0.0.1:23119/api/users/0/${path}`, { headers: { "Zotero-API-Version": "3" } });
    if (!response.ok) return null;
    return ((await response.json()) as { key: string; data: { itemType: string; contentType?: string } }[])
      .filter((r) => !["attachment", "note", "annotation"].includes(r.data.itemType) || r.data.contentType === "application/pdf")
      .map((r) => r.key);
  } catch {
    return null;
  }
}

async function targetOf(library: ZoteroLibrary, Zotero: any, attachmentKey: string) {
  const attachment = await Zotero.Items.getByLibraryAndKeyAsync(Zotero.Libraries.userLibraryID, attachmentKey);
  if (!attachment) throw new Error(`no attachment ${attachmentKey}`);
  const parent = await library.item(attachment.parentKey || attachmentKey);
  const target = (await library.pdfTargets([parent])).find((t) => t.attachmentKey === attachmentKey);
  if (!target) throw new Error(`no PDF target for ${attachmentKey}`);
  return target;
}

/**
 * The scope guard on the real library (reads only): what Zotero's items carry (collections, parent,
 * trash) must give the same answers as the tests' fake library.
 */
export const scope: Probe = async (env) => {
  const lib = new ZoteroLibrary(env.Zotero);
  const guard = new ScopeGuard(lib);
  const collection = (await lib.collections()).find((c) => (c.num_items ?? 0) > 0);
  if (!collection) return { skipped: "no collection with items" };
  const inside = (await lib.topItems({ collectionKey: collection.key }))[0]!;
  const pdf = (await lib.pdfTargets([inside]))[0]?.attachmentKey ?? null;
  const outside = (await lib.topItems({ limit: 500 })).find((i) => !((i.collections as string[] | undefined) ?? []).includes(collection.key)) ?? null;
  const verdict = async (s: Scope, key: string | null, allowed: string[] = []) => {
    if (!key) return "skipped: no such item";
    const access = await guard.check(s, allowed, key);
    return access.ok ? `in (${access.top.key === inside.key ? "the collection's paper" : "another paper"})` : `out: ${access.reason}`;
  };
  const inCollection: Scope = { ...LIBRARY, collection_key: collection.key, description: "probe" };
  const onePaper: Scope = { ...LIBRARY, item_keys: [inside.key], description: "probe" };
  const trashedIDs: number[] = await env.Zotero.Items.getDeleted(env.Zotero.Libraries.userLibraryID, true);
  const trashed = trashedIDs.length ? ((await env.Zotero.Items.getAsync(trashedIDs[0])) as { key: string }).key : null;
  return {
    "collection: its paper": await verdict(inCollection, inside.key),
    "collection: that paper's PDF": await verdict(inCollection, pdf),
    "collection: a paper outside it": await verdict(inCollection, outside?.key ?? null),
    "paper: itself": await verdict(onePaper, inside.key),
    "paper: its PDF": await verdict(onePaper, pdf),
    "paper: another paper": await verdict(onePaper, outside?.key ?? null),
    "paper: another paper, allowed": await verdict(onePaper, outside?.key ?? null, outside ? [outside.key] : []),
    "library: any paper": await verdict(LIBRARY, outside?.key ?? null),
    "library: an unknown key": await verdict(LIBRARY, "ZZZZZZZZ"),
    "library: an item in the trash": await verdict(LIBRARY, trashed),
  };
};

export const library: Probe = async (env, params, log) => {
  const lib = new ZoteroLibrary(env.Zotero);
  const result: Record<string, unknown> = {};
  let t = now();
  const collections = await lib.collections();
  result.collections = { count: collections.length, ms: ms(t), first: collections.slice(0, 3).map((c) => `${c.name} (${c.num_items})`) };
  t = now();
  const top = await lib.topItems();
  result.libraryTop = { count: top.length, ms: ms(t) };
  const collection = collections.find((c) => (c.num_items ?? 0) > 3) ?? null;
  const inCollection = collection ? await lib.topItems({ collectionKey: collection.key }) : [];
  const q = params.q ?? "reinforcement";
  t = now();
  const found = await lib.topItems({ text: q, limit: 20 });
  result.search = { q, count: found.length, ms: ms(t) };

  // Same items, in the same order, as Zotero's local API (what the Python version saw)?
  const fetchImpl = env.fetch ?? fetch;
  const same = (ours: string[], api: string[] | null) => (api === null ? "local API unavailable" : JSON.stringify(ours) === JSON.stringify(api) ? "same" : `differs: ${ours.length} vs ${api.length}`);
  result.vsLocalApi = {
    libraryTop: same(top.map((i) => i.key), await localApiKeys(fetchImpl, "items/top")),
    collection: collection ? same(inCollection.map((i) => i.key), await localApiKeys(fetchImpl, `collections/${collection.key}/items/top`)) : "no collection",
    search: same(found.map((i) => i.key), (await localApiKeys(fetchImpl, `items/top?q=${encodeURIComponent(q)}&qmode=everything`))?.slice(0, 20) ?? null),
  };

  t = now();
  const targets = await lib.pdfTargets(inCollection);
  result.pdfTargets = { items: inCollection.length, pdfs: targets.length, onDisk: targets.filter((x) => x.onDisk).length, ms: ms(t) };
  const pages: unknown[] = [];
  for (const target of targets.slice(0, 5)) {
    const t0 = now();
    const known = await lib.pageCount(target, { read: false });
    const t1 = now();
    const read = await lib.pageCount(target, { read: true });
    pages.push({ key: target.attachmentKey, fromIndex: known, read, readMs: Math.round(now() - t1), indexMs: Math.round(t1 - t0) });
  }
  result.pages = pages;

  // A live extraction gives the same document.md as the extraction cached for the parity tests.
  const key = params.attachment ?? "2R54DL77";
  const target = await targetOf(lib, env.Zotero, key);
  t = now();
  const live = await lib.structuredText(target, { priority: true });
  const extractMs = ms(t);
  const cached = JSON.parse(await IOUtils.readUTF8(PathUtils.join(parityDir(), "sdt", "packs", `sdt-${key}.json`)));
  const a = readSdt(live);
  const b = readSdt(cached);
  result.extraction = { key, ms: extractMs, blocks: live.blocks.length, processor: live.metadata.processor, sameRevisionAsCached: a.revision === b.revision, revision: a.revision };
  log(`library: ${JSON.stringify(result)}`);
  // For comparing with the local API from outside (Zotero refuses it from inside a browser context).
  result.keys = { top: top.map((i) => i.key), collectionKey: collection?.key ?? null, collection: inCollection.map((i) => i.key), search: found.map((i) => i.key) };
  return result;
};

export const index: Probe = async (env, params, log, signal) => {
  const keys = (params.keys ?? "2R54DL77,7YZQ3MF6").split(",");
  const lib = new ZoteroLibrary(env.Zotero);
  const dbPath = PathUtils.join(env.dataDir, "probe-index.sqlite");
  const docsPath = PathUtils.join(env.dataDir, "probe-documents");
  for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(dbPath + suffix, { ignoreAbsent: true });
  await IOUtils.remove(docsPath, { recursive: true, ignoreAbsent: true });
  const db = await openGeckoDb(dbPath);
  const result: Record<string, unknown> = {};
  try {
    const settings = await devSettings(env.fetch);
    const embedder = new BlabladorEmbedder({ apiKey: settings.apiKey, baseURL: settings.baseURL, fetch: env.fetch });
    const store = await SqliteStore.open(db, { embedder });
    const files = geckoDocumentFiles(docsPath);
    const indexer = new Indexer({ library: lib, store, files, chunker: zoteroChunker() });
    const job = new IndexJob(lib, indexer, { maxPages: 50, state: new IndexState(db), onProgress: (_s, target, outcome) => log(`${target.attachmentKey}: ${outcome}`) });
    const itemKeys: string[] = [];
    for (const key of keys) itemKeys.push((await targetOf(lib, env.Zotero, key)).item.key);

    // How late a 10 ms timer fires on Zotero's thread while indexing runs.
    let last = now();
    let worst = 0;
    const timer = setInterval(() => {
      worst = Math.max(worst, now() - last - 10);
      last = now();
    }, 10);
    let t = now();
    job.begin(null, itemKeys);
    const first = structuredClone(await job.run(null, itemKeys, signal));
    clearInterval(timer);
    result.first = { ms: ms(t), state: first.state, indexed: first.indexed, errors: first.errors, worstTimerLateMs: Math.round(worst) };
    t = now();
    job.begin(null, itemKeys);
    const second = structuredClone(await job.run(null, itemKeys, signal));
    result.second = { ms: ms(t), unchanged: second.unchanged, indexed: second.indexed };

    // Against the blind-judged run: the same chunk texts, and the same vectors?
    const reference = new Map<string, { text: string; line: number }[]>();
    (await IOUtils.readUTF8(PathUtils.join(parityDir(), "sdt", "sdt_chunks.jsonl"))).trim().split("\n").forEach((line, i) => {
      const c = JSON.parse(line) as { source_id: string; text: string };
      reference.set(c.source_id, [...(reference.get(c.source_id) ?? []), { text: c.text, line: i }]);
    });
    const papers: unknown[] = [];
    for (const key of keys) {
      const sourceId = `zotero:${key}`;
      const rows = await db.run("SELECT text, embedding FROM chunks WHERE source_id = ? ORDER BY chunk_index", [sourceId]);
      const want = reference.get(sourceId) ?? [];
      let sameText = 0;
      let minCos = 1;
      for (let i = 0; i < Math.min(rows.length, want.length); i++) {
        if (String(rows[i]!.get("text")) === want[i]!.text) sameText++;
        const bytes = blobBytes(rows[i]!.get("embedding"));
        const ours = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
        const theirs = new Float32Array((await IOUtils.read(PathUtils.join(parityDir(), "sdt", "sdt_emb.f32"), { offset: want[i]!.line * 4096 * 4, maxBytes: 4096 * 4 })).buffer);
        let dot = 0, na = 0, nb = 0;
        for (let j = 0; j < 4096; j++) {
          dot += ours[j]! * theirs[j]!;
          na += ours[j]! ** 2;
          nb += theirs[j]! ** 2;
        }
        minCos = Math.min(minCos, dot / Math.sqrt(na * nb));
      }
      const source = await store.get_structure(sourceId);
      const md = source ? await files.read(sourceId, source.active_revision!) : null;
      papers.push({ key, chunks: rows.length, reference: want.length, sameText, minCosine: Number(minCos.toFixed(6)), documentMdBytes: md?.length ?? null, parser: source?.parser });
    }
    result.papers = papers;
    log(`index: ${JSON.stringify(result)}`);
    return result;
  } finally {
    await db.close();
    for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(dbPath + suffix, { ignoreAbsent: true });
    await IOUtils.remove(docsPath, { recursive: true, ignoreAbsent: true });
  }
};

/** Where indexing blocks Zotero's thread: loading the tokenizer, reading, and chunking (synchronous). */
export const blocking: Probe = async (env, params, log) => {
  const lib = new ZoteroLibrary(env.Zotero);
  const result: Record<string, unknown> = {};
  let t = now();
  const json = async (name: string) => (await fetch(`chrome://juena-zotero/content/tokenizer/${name}`)).text();
  const [tokText, cfgText] = await Promise.all([json("tokenizer.json"), json("tokenizer_config.json")]);
  result.fetchMs = ms(t);
  t = now();
  const parsed = [JSON.parse(tokText), JSON.parse(cfgText)];
  result.parseMs = ms(t);
  t = now();
  const { tokenCounter } = await import("../parsing/tokenizer.ts");
  const counter = tokenCounter(parsed[0], parsed[1]);
  counter.count("warm up");
  result.buildMs = ms(t);
  const papers: unknown[] = [];
  for (const key of (params.keys ?? "2R54DL77,6QQD3U3E,2A382U44").split(",")) {
    const target = await targetOf(lib, env.Zotero, key);
    const doc = await lib.structuredText(target);
    t = now();
    const read = readSdt(doc);
    const readMs = ms(t);
    t = now();
    const chunks = chunkBlocks(read.blocks, counter);
    papers.push({ key, pages: doc.catalog.pages.length, blocks: doc.blocks.length, readMs, chunkMs: ms(t), chunks: chunks.length });
  }
  result.papers = papers;
  // The same in the worker: how late does a 10 ms timer on Zotero's thread fire meanwhile?
  const chunker = zoteroChunker();
  let last = now();
  let worst = 0;
  const timer = setInterval(() => {
    worst = Math.max(worst, now() - last - 10);
    last = now();
  }, 10);
  const inWorker: { key: string; ms: number; blocks: any[]; chunks: unknown[] }[] = [];
  try {
    for (const key of (params.keys ?? "2R54DL77,6QQD3U3E,2A382U44").split(",")) {
      const doc = await lib.structuredText(await targetOf(lib, env.Zotero, key));
      t = now();
      inWorker.push({ key, ms: 0, blocks: doc.blocks, chunks: await chunker.chunk(doc.blocks) });
      inWorker.at(-1)!.ms = ms(t);
    }
  } finally {
    clearInterval(timer);
    chunker.release();
  }
  // Compared after the timer stopped, since chunking here blocks the thread.
  result.worker = {
    worstTimerLateMs: Math.round(worst),
    papers: inWorker.map((p) => ({ key: p.key, ms: p.ms, chunks: p.chunks.length, sameAsOnThread: JSON.stringify(p.chunks) === JSON.stringify(chunkBlocks(p.blocks, counter)) })),
  };
  log(`blocking: ${JSON.stringify(result)}`);
  return result;
};

/** Every paper of the parity set: does Zotero's live extraction give the cached copy's document.md? */
export const extractions: Probe = async (env, params, log, signal) => {
  const lib = new ZoteroLibrary(env.Zotero);
  const dir = PathUtils.join(parityDir(), "sdt", "packs");
  const files = (await IOUtils.getChildren(dir)).filter((f) => f.endsWith(".json")).sort();
  const differ: string[] = [];
  const failed: string[] = [];
  let same = 0;
  // With chunks=1, also chunk each live extraction in the worker and compare with the reference chunks.
  const chunker = params.chunks === "1" ? zoteroChunker() : null;
  const reference = new Map<string, string[]>();
  if (chunker) {
    for (const line of (await IOUtils.readUTF8(PathUtils.join(parityDir(), "sdt", "sdt_chunks.jsonl"))).trim().split("\n")) {
      const c = JSON.parse(line) as { source_id: string; text: string };
      reference.set(c.source_id, [...(reference.get(c.source_id) ?? []), c.text]);
    }
  }
  let chunks = 0;
  const chunksDiffer: string[] = [];
  const t = now();
  try {
    for (const file of files) {
      signal.throwIfAborted();
      const key = PathUtils.filename(file).replace(/^sdt-|\.json$/g, "");
      try {
        const doc = await lib.structuredText(await targetOf(lib, env.Zotero, key));
        const live = readSdt(doc);
        const cached = readSdt(JSON.parse(await IOUtils.readUTF8(file)));
        if (live.revision === cached.revision) same++;
        else differ.push(key);
        if (chunker) {
          const texts = live.locate(await chunker.chunk(live.blocks)).map((c) => c.text);
          chunks += texts.length;
          if (JSON.stringify(texts) !== JSON.stringify(reference.get(`zotero:${key}`) ?? [])) chunksDiffer.push(key);
        }
      } catch (error) {
        failed.push(`${key}: ${error instanceof Error ? error.message : error}`);
      }
    }
  } finally {
    chunker?.release();
  }
  const result = { papers: files.length, sameRevision: same, differ, failed, ms: ms(t), ...(chunker ? { chunks, chunksDiffer } : {}) };
  log(`extractions: ${JSON.stringify(result)}`);
  return result;
};
