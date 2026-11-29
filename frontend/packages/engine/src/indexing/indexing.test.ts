import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { type Embedder, SqliteStore } from "@juena-zotero/rag";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { type Collection, ItemNotFoundError, type Library, type PdfTarget } from "../library/library.ts";
import type { ItemData } from "../library/metadata.ts";
import type { SdtDocument, SdtNode } from "../parsing/sdt.ts";
import { type DocumentFiles, folderOf } from "./documents.ts";
import { inProcessChunker } from "../parsing/blockChunker.ts";
import { Indexer } from "./indexer.ts";
import { IndexJob, IndexJobRunning } from "./job.ts";
import { IndexService } from "./service.ts";
import { Work } from "../work.ts";
import { IndexState } from "./state.ts";

// ------------------------------------------------------------------------------------- fakes

const paragraph = (text: string, page: number): SdtNode => ({ type: "paragraph", anchor: { pageRects: [[page - 1, 10, 10, 100, 20]] }, content: [{ text }] });
const sdt = (text: string, pages = 1): SdtDocument => ({
  metadata: { processor: { type: "pdf", version: 14 } },
  catalog: { pages: [] },
  blocks: [{ type: "heading", anchor: { pageRects: [[0, 0, 0, 1, 1]] }, content: [{ text: "Intro" }] }, ...Array.from({ length: pages }, (_, i) => paragraph(`${text} (page ${i + 1}).`, i + 1))],
});

interface Paper { item: ItemData; attachmentKey: string; onDisk?: boolean; pages: number; text: string }

class FakeLibrary implements Library {
  papers: Paper[];
  extractions = 0;
  constructor(papers: Paper[]) {
    this.papers = papers;
  }
  async collections(): Promise<Collection[]> {
    return [{ key: "COLL0001", name: "RL", parent_key: null, num_items: this.papers.length }];
  }
  async topItems(): Promise<ItemData[]> {
    return this.papers.map((p) => p.item);
  }
  async item(key: string): Promise<ItemData> {
    const attachment = this.papers.find((p) => p.attachmentKey === key);
    if (attachment) return { key, itemType: "attachment", contentType: "application/pdf", parentItem: attachment.item.key };
    const paper = this.papers.find((p) => p.item.key === key);
    if (!paper) throw new ItemNotFoundError(key);
    return paper.item;
  }
  async children(): Promise<ItemData[]> {
    return [];
  }
  async pdfTargets(items: ItemData[]): Promise<PdfTarget[]> {
    return items.map((item) => {
      const p = this.papers.find((x) => x.item.key === item.key)!;
      return { item, attachmentKey: p.attachmentKey, attachmentId: 1, onDisk: p.onDisk ?? true };
    });
  }
  async pageHeights(): Promise<number[]> {
    return [842, 842, 842, 842, 842];
  }
  async pageCount(target: PdfTarget): Promise<number | null> {
    return this.paper(target).pages;
  }
  async structuredText(target: PdfTarget): Promise<SdtDocument> {
    this.extractions++;
    const p = this.paper(target);
    return sdt(p.text, p.pages);
  }
  private paper(target: PdfTarget) {
    return this.papers.find((p) => p.attachmentKey === target.attachmentKey)!;
  }
}

class CountingEmbedder implements Embedder {
  readonly metadata = { model: "fake-embedder", dimension: 8, max_input_tokens: 512 };
  texts = 0;
  async embed_documents(texts: string[]) {
    this.texts += texts.length;
    return texts.map((t) => Array.from({ length: 8 }, (_, i) => Math.sin(t.length + i)));
  }
  async embed_query(text: string) {
    return Array.from({ length: 8 }, (_, i) => Math.sin(text.length + i));
  }
}

function nodeFiles(root: string): DocumentFiles {
  const file = (s: string, r: string) => join(root, folderOf(s), r, "document.md");
  return {
    async write(s, r, markdown) {
      mkdirSync(join(root, folderOf(s), r), { recursive: true });
      writeFileSync(file(s, r), markdown);
      return pathToFileURL(file(s, r)).href;
    },
    async keepOnly(s, keep) {
      const dir = join(root, folderOf(s));
      if (!existsSync(dir)) return;
      for (const name of readdirSync(dir)) if (name !== keep) rmSync(join(dir, name), { recursive: true });
    },
    async read(s, r) {
      return existsSync(file(s, r)) ? readFileSync(file(s, r), "utf8") : null;
    },
  };
}

const paper = (key: string, attachmentKey: string, pages: number, extra: Partial<Paper> = {}): Paper => ({
  item: { key, itemType: "journalArticle", title: `Paper ${key}`, creators: [{ lastName: "Doe", firstName: "J" }], date: "2024-05-01", DOI: "10.1/x" },
  attachmentKey,
  pages,
  text: `Text of ${key}`,
  ...extra,
});

async function setup(papers: Paper[]) {
  const root = mkdtempSync(join(tmpdir(), "juena-index-"));
  const db = openNodeDb();
  const embedder = new CountingEmbedder();
  const store = await SqliteStore.open(db, { embedder });
  const library = new FakeLibrary(papers);
  const files = nodeFiles(root);
  let tokenizerLoads = 0;
  const chunker = inProcessChunker(async () => (tokenizerLoads++, { count: (s: string) => s.length }));
  const indexer = new Indexer({ library, store, files, chunker });
  const state = new IndexState(db);
  const job = new IndexJob(library, indexer, { maxPages: 50, state });
  const run = async (collection: string | null = "COLL0001", items: string[] = [], force = false) => {
    job.begin(collection, items, force);
    return structuredClone(await job.run(collection, items));
  };
  return { root, db, embedder, store, library, files, state, job, run, tokenizerLoads: () => tokenizerLoads, done: () => { rmSync(root, { recursive: true }); return db.close(); } };
}

// ------------------------------------------------------------------------------------- tests

test("a collection: indexed, too long (skipped), not on this computer (error); state and folders follow", async () => {
  const t = await setup([paper("ITEMAAAA", "ATTAAAAA", 3), paper("ITEMBBBB", "ATTBBBBB", 120), paper("ITEMCCCC", "ATTCCCCC", 2, { onDisk: false })]);
  const status = await t.run();
  assert.equal(status.state, "done");
  assert.deepEqual([status.total, status.done, status.indexed, status.unchanged], [3, 3, 1, 0]);
  assert.deepEqual(status.skipped, [{ item_key: "ITEMBBBB", title: "Paper ITEMBBBB", pages: 120 }]);
  assert.deepEqual(status.errors.map((e) => e.title), ["Paper ITEMCCCC"]);
  // The long paper was not extracted, only counted.
  assert.equal(t.library.extractions, 1);

  const [source] = await t.store.list_sources();
  assert.equal(source!.source_id, "zotero:ATTAAAAA");
  assert.equal(source!.artifact_format, "markdown");
  assert.equal(source!.parser, "zotero-sdt/pdf-14");
  assert.deepEqual(source!.authors, ["Doe, J"]);
  const folder = join(t.root, "zotero_ATTAAAAA");
  assert.deepEqual(readdirSync(folder), [source!.active_revision]);
  assert.equal(source!.artifact_uri, pathToFileURL(join(folder, source!.active_revision!, "document.md")).href);
  assert.match((await t.files.read("zotero:ATTAAAAA", source!.active_revision!))!, /^<!-- page 1 -->\n\n# Intro\n/);

  assert.deepEqual(await t.state.items(new Set(["ATTAAAAA"])), { ITEMAAAA: { state: "indexed" }, ITEMBBBB: { state: "skipped", pages: 120 } });
  await t.done();
});

test("a second run re-reads but does not re-embed; a changed text gets a new revision and folder", async () => {
  const t = await setup([paper("ITEMAAAA", "ATTAAAAA", 2)]);
  await t.run();
  const embedded = t.embedder.texts;
  const first = (await t.store.list_sources())[0]!.active_revision!;

  const again = await t.run();
  assert.deepEqual([again.indexed, again.unchanged], [0, 1]);
  assert.equal(t.embedder.texts, embedded);
  // An unchanged paper does not even load the tokenizer.
  assert.equal(t.tokenizerLoads(), 1);

  t.library.papers[0]!.text = "Corrected text";
  const changed = await t.run();
  assert.deepEqual([changed.indexed, changed.unchanged], [1, 0]);
  const second = (await t.store.list_sources())[0]!.active_revision!;
  assert.notEqual(second, first);
  assert.deepEqual(readdirSync(join(t.root, "zotero_ATTAAAAA")), [second]);
  await t.done();
});

test("Index anyway indexes a skipped paper; an indexed long paper is unchanged, not skipped", async () => {
  const t = await setup([paper("ITEMBBBB", "ATTBBBBB", 120)]);
  assert.equal((await t.run()).skipped.length, 1);
  const forced = await t.run(null, ["ITEMBBBB"], true);
  assert.deepEqual([forced.target, forced.indexed, forced.skipped.length], ["items", 1, 0]);
  assert.deepEqual(await t.state.items(new Set(["ATTBBBBB"])), { ITEMBBBB: { state: "indexed" } });
  const later = await t.run();
  assert.deepEqual([later.unchanged, later.skipped.length], [1, 0]);
  await t.done();
});

test("papers asked for while a job runs go next", async () => {
  const t = await setup([paper("ITEMAAAA", "ATTAAAAA", 1), paper("ITEMBBBB", "ATTBBBBB", 1), paper("ITEMCCCC", "ATTCCCCC", 1)]);
  const order: string[] = [];
  const job = new IndexJob(t.library, (t.job as any).indexer, {
    onProgress: (_s, target) => {
      order.push(target.item.key);
      if (order.length === 1) assert.ok(job.addFirst([{ item: t.library.papers[2]!.item, attachmentKey: "ATTCCCCC", attachmentId: 1, onDisk: true }], ["ITEMCCCC"]));
    },
  });
  t.library.papers = t.library.papers.slice(0, 2).concat(t.library.papers[2]!);
  job.begin("COLL0001");
  assert.throws(() => job.begin("COLL0001"), /already running/);
  const status = await job.run("COLL0001");
  assert.deepEqual(order, ["ITEMAAAA", "ITEMCCCC", "ITEMBBBB", "ITEMCCCC"]);
  assert.deepEqual([status.total, status.done, status.indexed, status.unchanged, status.requested_items], [4, 4, 3, 1, ["ITEMCCCC"]]);
  assert.equal(job.addFirst([], []), false);
  await t.done();
});

test("the service: a job in the background, papers asked for go next, a second job is refused, parents learned", async () => {
  const t = await setup([paper("ITEMAAAA", "ATTAAAAA", 1), paper("ITEMBBBB", "ATTBBBBB", 1)]);
  // ATTAAAAA was indexed before the state knew its item (by a job without state).
  const bare = new IndexJob(t.library, (t.job as any).indexer);
  bare.begin(null, ["ITEMAAAA"]);
  await bare.run(null, ["ITEMAAAA"]);

  const work = new Work();
  const service = new IndexService(t.job, t.library, t.state, work);
  assert.deepEqual(await service.items(), { ITEMAAAA: { state: "indexed" } });

  const started = await service.start({ collection_key: "COLL0001" });
  assert.equal(started.state, "running");
  await assert.rejects(service.start({ collection_key: "COLL0001" }), IndexJobRunning);
  const next = await service.start({ item_keys: ["ITEMBBBB"] });
  assert.deepEqual(next.requested_items, ["ITEMBBBB"]);
  while (service.status().state === "running") await new Promise((r) => setTimeout(r, 2));
  const done = service.status();
  assert.deepEqual([done.state, done.total, done.indexed, done.unchanged], ["done", 3, 1, 2]);
  assert.deepEqual(await service.items(), { ITEMAAAA: { state: "indexed" }, ITEMBBBB: { state: "indexed" } });

  // The engine closing: a job that cannot start is not left "running".
  await work.closeAll(1000);
  const refused = await service.start({ collection_key: "COLL0001" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(refused.state, "running");
  assert.equal(service.status().state, "failed");
  await t.done();
});
