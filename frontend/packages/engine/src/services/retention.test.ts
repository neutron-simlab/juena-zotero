// Derived data goes with its source: deleted PDFs leave the index, a deleted chat's images go
// unless another chat shows them, the image cache has a cap; and history lists find old chats.

import assert from "node:assert/strict";
import { test } from "node:test";
import { Chats, SqliteSaver } from "@juena-zotero/core";
import { type Embedder, SqliteStore } from "@juena-zotero/rag";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { FakeLibrary } from "../agent/testing.ts";
import { chunkBatch } from "../indexing/batch.ts";
import { pruneDeleted } from "../indexing/prune.ts";
import { IndexState } from "../indexing/state.ts";
import { Work } from "../work.ts";
import { ChatService } from "./chat.ts";
import { Threads } from "./threads.ts";
import { UploadStore } from "./uploads.ts";

const embedder: Embedder = { metadata: { model: "fake", dimension: 4, max_input_tokens: 512 }, embed_documents: async (t) => t.map(() => [1, 0, 0, 0]), embed_query: async () => [1, 0, 0, 0] };

/** An index of these attachments (one chunk each), with their index records and document folders. */
async function indexOf(keys: string[]) {
  const db = openNodeDb();
  const store = await SqliteStore.open(db, { embedder });
  const state = new IndexState(db);
  const folders = new Map<string, string | null>();
  const files = { write: async () => "file:///d.md", read: async () => null, keepOnly: async (id: string, keep: string | null) => void folders.set(id, keep) };
  for (const key of keys) {
    const chunk = { text: `Text of ${key}`, heading_path: [], start_line: 1, end_line: 1, pages: [1], provenance: [] };
    const parsed = { markdown: new Uint8Array(), revision: "r1", artifact_hash: "h", parser: "zotero-sdt/pdf-14", chunks: [chunk] };
    await store.replace_source(chunkBatch(parsed, { source_id: `zotero:${key}`, category: "paper", title: key, authors: [] }, "file:///d.md", {}));
    await state.indexed(key, `P${key}`);
  }
  return { db, store, state, files, folders };
}

const sourcesOf = async (store: SqliteStore) => (await store.list_sources()).map((s) => s.source_id).sort();

test("a PDF deleted for good leaves the index: chunks, document folders and index records", async () => {
  // ATT00001 is in the fake library; GONE0001 was deleted.
  const { store, state, files, folders } = await indexOf(["ATT00001", "GONE0001"]);
  const result = await pruneDeleted({ library: new FakeLibrary(), store, files, state });
  assert.deepEqual(result.removed, ["GONE0001"]);
  assert.deepEqual(await sourcesOf(store), ["zotero:ATT00001"]);
  assert.deepEqual([...folders], [["zotero:GONE0001", null]]); // every revision folder removed
  assert.deepEqual([...(await state.knownAttachments())], ["ATT00001"]);
  // A second sweep has nothing left to do.
  assert.deepEqual((await pruneDeleted({ library: new FakeLibrary(), store, files, state })).removed, []);
});

test("a PDF in the trash keeps its index (the tools hide it), so restoring needs no re-indexing", async () => {
  const trashing = new (class extends FakeLibrary {
    override async item(key: string) {
      return { ...(await super.item(key)), deleted: true };
    }
  })();
  const { store, state, files } = await indexOf(["ATT00001"]);
  assert.deepEqual((await pruneDeleted({ library: trashing, store, files, state })).removed, []);
  assert.deepEqual(await sourcesOf(store), ["zotero:ATT00001"]);
});

test("a sweep that finds too much gone removes nothing; deletions Zotero reports are removed regardless", async () => {
  const { store, state, files } = await indexOf(["ATT00001", "GONE0001", "GONE0002", "GONE0003"]);
  const sweep = await pruneDeleted({ library: new FakeLibrary(), store, files, state });
  assert.deepEqual(sweep.removed, []);
  assert.match(sweep.refused!, /3 of 4 indexed PDFs seem gone/);
  assert.equal((await sourcesOf(store)).length, 4);
  // Zotero said these two were deleted (and one key it never indexed).
  const reported = await pruneDeleted({ library: new FakeLibrary(), store, files, state }, ["GONE0001", "GONE0002", "NEVER001"]);
  assert.deepEqual(reported.removed, ["GONE0001", "GONE0002"]);
  assert.deepEqual(await sourcesOf(store), ["zotero:ATT00001", "zotero:GONE0003"]);
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]);
const uploadStore = (files: Map<string, Uint8Array>, maxChars?: number) =>
  new UploadStore(
    { read: async (id) => files.get(id) ?? null, write: async (id, b) => void files.set(id, b), remove: async (id) => void files.delete(id) },
    async () => true,
    maxChars,
  );

test("deleting a chat removes its images, except those another chat sent too", async () => {
  const db = openNodeDb();
  const saver = new SqliteSaver(db);
  let threads: Threads;
  const chats = new Chats(db, saver, async (id) => threads.forget(id));
  threads = new Threads(db, new FakeLibrary(), chats);
  const files = new Map<string, Uint8Array>();
  const uploads = uploadStore(files);
  const [only, shared] = [(await uploads.save(PNG, "image/png")).id, (await uploads.save(PNG, "image/png")).id];
  await chats.create("chat-a", "zotero", "A");
  await chats.create("chat-b", "zotero", "B");
  await threads.recordUploads("chat-a", [only, shared]);
  await threads.recordUploads("chat-b", [shared]);
  // The chat's messages show both images.
  const shown = { messages: [{ custom_data: { attachments: [{ upload_id: only }, { upload_id: shared }] } }] };
  const service = new ChatService({
    chats: Object.assign(Object.create(chats), { get: async () => shown }), saver, threads, uploads, work: new Work(), agent: () => null as never, hasKey: async () => true,
  });
  await service.deleteChat("chat-a");
  assert.deepEqual([files.has(only), files.has(shared)], [false, true]);
  assert.equal(uploads.url(only), "");
  assert.deepEqual([...(await threads.uploadsInUse([only, shared]))], [shared]);
});

test("the image cache keeps the most recently used images within its cap", async () => {
  const files = new Map<string, Uint8Array>();
  const big = uploadStore(files, 100); // room for about two data URLs of these tiny images
  const a = (await big.save(PNG, "image/png")).id;
  const b = (await big.save(PNG, "image/png")).id;
  assert.ok(big.url(a)); // a is now the most recently used
  const c = (await big.save(PNG, "image/png")).id;
  assert.ok(big.cachedChars <= 100);
  assert.deepEqual([Boolean(big.url(a)), Boolean(big.url(b)), Boolean(big.url(c))], [true, false, true]);
  // Gone from memory, not from disk: opening its chat loads it again.
  await big.preload([b]);
  assert.ok(big.url(b));
});

test("a paper's history list finds its chats however many newer chats there are", async () => {
  const db = openNodeDb();
  const chats = new Chats(db, new SqliteSaver(db));
  const threads = new Threads(db, new FakeLibrary(), chats);
  await chats.create("old-paper-chat", "zotero", "About the indexed paper");
  await threads.setTurn("old-paper-chat", { context: { kind: "paper", item_key: "ITEM0001" } });
  for (let i = 0; i < 120; i++) await chats.create(`library-${i}`, "zotero", `Library chat ${i}`);
  const paper = await threads.list({ kind: "paper", item_key: "ITEM0001" });
  assert.deepEqual(paper.map((r) => r.thread_id), ["old-paper-chat"]);
  const library = await threads.list({ kind: "library" }, 100);
  assert.equal(library.length, 100);
  assert.ok(library.every((r) => r.thread_id.startsWith("library-")));
});
