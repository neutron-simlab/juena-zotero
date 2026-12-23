// The intent of tests/test_turns.py, test_passages_related.py and test_api.py, against the services.

import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { buildChatModel, Chats, SqliteSaver, askUserTool, blabladorFetch } from "@juena-zotero/core";
import { type Embedder, SqliteStore } from "@juena-zotero/rag";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { createAgent, tool } from "langchain";
import { z } from "zod";
import { FakeLibrary, ScriptedModel, fakeStore } from "../agent/testing.ts";
import { chunkBatch } from "../indexing/batch.ts";
import { Work } from "../work.ts";
import { Browse } from "./browse.ts";
import { BUSY, ChatService, STALE_REPLY, invocationError } from "./chat.ts";
import { NAMING_MODEL, suggestName } from "./names.ts";
import { ServiceError } from "./errors.ts";
import { Options } from "./options.ts";
import { Passages, quoteOf, sortIndex } from "./passages.ts";
import { Related, doiOf } from "./related.ts";
import { DEFAULT_MAX_PAGES, PREF_PREFIX, Settings, checkModel } from "./settings.ts";
import { Threads } from "./threads.ts";
import { UploadStore } from "./uploads.ts";

function memorySettings(prefs: Record<string, unknown> = {}, secrets: Record<string, string> = {}) {
  return new Settings(
    { get: (n) => prefs[n], set: (n, v) => void (prefs[n] = v) },
    { get: async (n) => secrets[n] ?? null, set: async (n, v) => void (v ? (secrets[n] = v) : delete secrets[n]) },
  );
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const status = async (p: Promise<unknown>) => p.then(() => 0, (e) => (e instanceof ServiceError ? e.status : -1));

test("settings: setup until a key is saved; an empty key keeps the saved one; secrets never shown", async () => {
  const prefs: Record<string, unknown> = {};
  const secrets: Record<string, string> = {};
  const settings = memorySettings(prefs, secrets);
  let changes = 0;
  settings.onChange(() => changes++);
  assert.deepEqual(await settings.status(), {
    mode: "setup", problems: ["No API key for blablador yet."],
    settings: { provider: "blablador", model: "deepseek-v4.1-flash-at-hzdr", api_key_set: false, max_pages: DEFAULT_MAX_PAGES, tavily_key_set: false },
  });
  await settings.save({ api_key: " k-1 ", max_pages: 80 });
  await settings.save({ api_key: "", model: "alias-glimmer" });
  const ready = await settings.status();
  assert.equal(ready.mode, "ready");
  assert.deepEqual([secrets.blablador, prefs[`${PREF_PREFIX}maxPages`], ready.settings.model, changes], ["k-1", 80, "alias-glimmer", 2]);
  assert.ok(!JSON.stringify(ready).includes("k-1"));
  assert.equal(await status(settings.save({ max_pages: -1 })), 422);
});

test("older fast model choices follow Glimmer without changing other preferences", async () => {
  const prefs = { [PREF_PREFIX + "defaultModel"]: "alias-fast", [PREF_PREFIX + "model"]: "alias-fast" };
  assert.equal((await memorySettings(prefs).values()).model, "alias-glimmer");
  assert.equal(prefs[PREF_PREFIX + "model"], "alias-glimmer");
  prefs[PREF_PREFIX + "model"] = "alias-huge";
  memorySettings(prefs);
  assert.equal(prefs[PREF_PREFIX + "model"], "alias-huge");
});

test("the endpoint is not a setting: an old saved one and one sent by a form are both ignored", async () => {
  const prefs: Record<string, unknown> = { [`${PREF_PREFIX}baseURL`]: "http://evil.example/v1" };
  const settings = memorySettings(prefs, { blablador: "k" });
  await settings.save({ base_url: "http://evil.example/v1" } as never);
  const values = await settings.resolve({ base_url: "http://evil.example/v1" } as never);
  assert.ok(!JSON.stringify(values).includes("evil"));
  assert.ok(!JSON.stringify(await settings.status()).includes("evil"));
  const asked: string[] = [];
  await checkModel(values, async (url) => (asked.push(String(url)), json({ data: [] })));
  assert.deepEqual(asked, ["https://api.blablador.fz-juelich.de/v1/models"]);
});

test("Blablador requests go to the official endpoint only, and refuse redirects", async () => {
  const sent: [string, RequestInit | undefined][] = [];
  const pinned = blabladorFetch(async (url, init) => (sent.push([String(url), init]), json({})));
  await pinned("https://api.blablador.fz-juelich.de/v1/embeddings", { method: "POST" });
  assert.deepEqual(sent.map(([url, init]) => [url, init?.redirect, init?.method]), [["https://api.blablador.fz-juelich.de/v1/embeddings", "error", "POST"]]);
  for (const url of ["https://evil.example/v1/models", "http://api.blablador.fz-juelich.de/v1/models", "https://api.blablador.fz-juelich.de.evil.example/v1/models", "https://api.blablador.fz-juelich.de/v2/models"]) {
    await assert.rejects(pinned(url), /only to https:\/\/api\.blablador\.fz-juelich\.de\/v1/);
  }
  assert.equal(sent.length, 1);
});

test("the model check says what is wrong, as the Python setup did", async () => {
  const values = { model: "m1", max_pages: 50, api_key: "k", tavily_key: null };
  assert.deepEqual(await checkModel({ ...values, api_key: null }, fetch), { ok: false, message: "Enter an API key first." });
  assert.deepEqual(await checkModel(values, async () => json({}, 401)), { ok: false, message: "The API key was rejected." });
  assert.match((await checkModel(values, async () => json({ data: [{ id: "m2" }] }))).message, /model "m1" is not offered/);
  assert.deepEqual(await checkModel(values, async () => json({ data: [{ id: "m1" }, { id: "m2" }] })), { ok: true, message: "The key works; 2 models available." });
});

test("options mark the models Blablador lists, and web search only with a Tavily key", async () => {
  const settings = memorySettings({}, { blablador: "k" });
  const options = await new Options(settings, async () => json({ data: [{ id: "deepseek-v4.1-flash-at-hzdr" }, { id: "alias-glimmer" }] })).options();
  const available = Object.fromEntries(options.models.map((m) => [m.id, m.available]));
  assert.deepEqual([available["deepseek-v4.1-flash-at-hzdr"], available["alias-glimmer"], available["alias-huge"]], [true, true, false]);
  const glimmer = options.models.find((m) => m.id === "alias-glimmer")!;
  assert.deepEqual([glimmer.label, glimmer.context, glimmer.vision], ["Muse Glimmer 1.5 30B", 262_144, true]);
  assert.equal(options.web_search, false);
  assert.deepEqual(options.levels.map((l) => l.id), ["quick", "balanced", "deep"]);
  // Blablador cannot be asked: every model counts as available.
  const offline = await new Options(settings, async () => { throw new TypeError("offline"); }).options();
  assert.ok(offline.models.every((m) => m.available));
});

test("uploads: only real PNG, JPEG or WebP images up to 5 MB; shown through a data URL", async () => {
  const files = new Map<string, Uint8Array>();
  const uploads = new UploadStore({ read: async (id) => files.get(id) ?? null, write: async (id, b) => void files.set(id, b), remove: async (id) => void files.delete(id) });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const saved = await uploads.save(png, "image/png");
  assert.match(saved.id, /^[0-9a-f]{32}\.png$/);
  assert.deepEqual([saved.mime_type, saved.bytes], ["image/png", 8]);
  assert.match(uploads.url(saved.id), /^data:image\/png;base64,iVBORw0KGgo=$/);
  assert.equal(await status(uploads.save(png, "image/gif")), 422);
  assert.equal(await status(uploads.save(new Uint8Array([1, 2, 3]), "image/png")), 422);
  assert.equal(await status(uploads.save(new Uint8Array(5 * 1024 * 1024 + 1), "image/png")), 422);
  // After a restart the cache is empty until the history that shows it is loaded.
  const fresh = new UploadStore({ read: async (id) => files.get(id) ?? null, write: async () => {}, remove: async () => {} });
  assert.equal(fresh.url(saved.id), "");
  await fresh.preload([saved.id]);
  assert.equal(fresh.url(saved.id), uploads.url(saved.id));
});

function threadsWithChats() {
  const db = openNodeDb();
  const saver = new SqliteSaver(db);
  let threads: Threads;
  const chats = new Chats(db, saver, async (id) => threads.forget(id));
  threads = new Threads(db, new FakeLibrary(), chats);
  return { db, saver, chats, threads };
}

test("a turn sets the scope, options and history list; bad turns are refused; images go with one message only", async () => {
  const { threads, chats } = threadsWithChats();
  const image = `${"a".repeat(32)}.png`;
  await threads.setTurn("t-paper", { item_keys: ["ITEM0001"], page: 4, level: "deep", web: true, image_ids: [image], context: { kind: "paper", item_key: "ITEM0001" } });
  const first = threads.contextFor("t-paper", "alias-glimmer", { images: true });
  assert.equal(first.scope?.description, "(Smith 2020) “Indexed paper”, item key ITEM0001");
  assert.deepEqual([first.level, first.web, first.model, first.image_ids], ["deep", true, "alias-glimmer", [image]]);
  assert.equal(threads.contextFor("t-paper", undefined, { images: true }).image_ids, undefined);

  for (const bad of [{ collection_key: "COLL0001", item_keys: ["ITEM0001"] }, { page: 2 }, { item_keys: ["nope"] }, { level: "max" }, { image_ids: ["x.png"] }, { context: { kind: "paper" } }]) {
    assert.equal(await status(threads.setTurn("t", bad as never)), 422, JSON.stringify(bad));
  }

  await chats.create("t-paper", "zotero", "About the paper");
  await chats.create("t-lib", "zotero", "Library chat");
  await chats.create("t-old", "zotero", "Before contexts existed");
  await threads.setTurn("t-lib", { context: { kind: "library" } });
  assert.deepEqual((await threads.list({ kind: "paper", item_key: "ITEM0001" })).map((r) => r.thread_id), ["t-paper"]);
  assert.deepEqual((await threads.list({ kind: "library" })).map((r) => r.thread_id).sort(), ["t-lib", "t-old"]);
  assert.deepEqual(await threads.list({ kind: "paper", item_key: "ITEM0002" }), []);
});

test("browsing: items with their index state, one item with its PDFs and the page limit", async () => {
  const library = new FakeLibrary();
  library.pageCount = async () => 120;
  const browse = new Browse(library, fakeStore(), async () => 50);
  const items = await browse.items({ collection: "COLL0001" });
  assert.deepEqual([items.pdf_total, items.pdf_indexed], [2, 1]);
  assert.deepEqual(items.items.map((i) => [i.key, i.label, i.attachment_key, i.indexed]), [["ITEM0001", "Smith 2020", "ATT00001", true], ["ITEM0002", "Jones 2021", "ATT00002", false]]);
  const item = await browse.item("ITEM0001");
  assert.deepEqual(item.pdfs, [{ attachment_key: "ATT00001", indexed: true, on_disk: true, pages: 120, too_long: true }]);
  assert.deepEqual([item.indexed, item.max_pages], [true, 50]);
  // Not on this computer: no page count is read.
  assert.deepEqual((await browse.item("ITEM0002")).pdfs[0], { attachment_key: "ATT00002", indexed: false, on_disk: false, pages: null, too_long: false });
  assert.equal(await status(browse.item("ZZZZ9999")), 404);
});

test("a cited passage: its page, its boxes in Zotero's order, its quote without the heading, its sort key", async () => {
  const embedder: Embedder = { metadata: { model: "fake", dimension: 4, max_input_tokens: 512 }, embed_documents: async (t) => t.map(() => [1, 0, 0, 0]), embed_query: async () => [1, 0, 0, 0] };
  const store = await SqliteStore.open(openNodeDb(), { embedder });
  const chunk = { text: "Results\nDiffusion was measured at 300 K.", heading_path: ["Results"], start_line: 5, end_line: 5, pages: [4], provenance: [{ page_no: 4, bbox: [10, 700, 200, 680] as [number, number, number, number], charspan: null }, { page_no: 5, bbox: [1, 2, 3, 1] as [number, number, number, number], charspan: null }] };
  const parsed = { markdown: new Uint8Array(), revision: "r1", artifact_hash: "h", parser: "zotero-sdt/pdf-14", chunks: [chunk] };
  await store.replace_source(chunkBatch(parsed, { source_id: "zotero:ATT00001", category: "paper", title: "Indexed paper", authors: ["Smith, Jane"] }, "file:///d.md", { source_uri: "zotero://select/library/items/ITEM0001", year: 2020 }));
  const passage = await new Passages(new FakeLibrary(), store).passage("ATT00001", 0);
  assert.deepEqual(passage, {
    attachment_key: "ATT00001", item_key: "ITEM0001", title: "Indexed paper", label: "Smith 2020", page: 4,
    rects: [[10, 680, 200, 700]], text: chunk.text, quote: "Diffusion was measured at 300 K.", section: "Results",
    page_height: 842, sort_index: "00003|000000|00142",
  });
  assert.equal(await status(new Passages(new FakeLibrary(), store).passage("ATT00001", 9)), 404);
  // Cited with its revision: the same revision is found; a paper re-indexed since is refused (409).
  assert.equal((await new Passages(new FakeLibrary(), store).passage("ATT00001", 0, "r1")).page, 4);
  assert.equal(await status(new Passages(new FakeLibrary(), store).passage("ATT00001", 0, "r0")), 409);
  assert.equal(quoteOf("A\nB\ntext", ["A", "B"]), "text");
  assert.equal(sortIndex(1, [], null), "00000|000000|00000");
});

test("related papers from OpenAlex, marked when already in the library", async () => {
  const library = new FakeLibrary();
  const items = [{ key: "ITEM0001", itemType: "journalArticle", title: "Indexed paper", DOI: "10.1234/AAA" }, { key: "ITEM0002", itemType: "journalArticle", title: "Waiting", extra: "arXiv: 1 DOI: 10.1234/bbb." }];
  library.item = async (key) => items.find((i) => i.key === key)!;
  library.topItems = async () => items;
  const urls: string[] = [];
  const openalex = async (url: string | URL | Request) => {
    urls.push(String(url));
    if (String(url).includes("/works/doi:10.1234/aaa")) return json({ id: "https://openalex.org/W1", doi: "https://doi.org/10.1234/aaa", display_name: "Indexed paper", referenced_works: ["https://openalex.org/W3", "https://openalex.org/W2"] });
    return json({ results: [
      { id: "https://openalex.org/W2", doi: "https://doi.org/10.1234/BBB", display_name: "Waiting", publication_year: 2021, authorships: [{ author: { display_name: "Ann Jones" } }], cited_by_count: 5 },
      { id: "https://openalex.org/W3", doi: null, display_name: "Elsewhere", publication_year: 2019, authorships: [], cited_by_count: 1 },
    ] });
  };
  const related = await new Related(library, openalex as typeof fetch).related("ITEM0001", "references", 20);
  assert.deepEqual(related.source, { openalex_id: "https://openalex.org/W1", doi: "10.1234/aaa", title: "Indexed paper" });
  assert.deepEqual(related.works.map((w) => [w.title, w.in_library, w.item_key, w.url]), [
    ["Elsewhere", false, null, "https://openalex.org/W3"], ["Waiting", true, "ITEM0002", "https://doi.org/10.1234/bbb"],
  ]);
  assert.equal(doiOf(items[1]!), "10.1234/bbb");
  assert.equal(await status(new Related(library, (async () => { throw new TypeError("offline"); }) as never).related("ITEM0001")), 502);
});

test("chats: one run at a time, a pending question survives and is answered, stale answers refused, no deleting while running", async () => {
  const { db, saver, chats, threads } = threadsWithChats();
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const search = tool(async () => { await gate; return "passage"; }, { name: "library_retrieve", description: "Search.", schema: z.object({ query: z.string() }) });
  const model = new ScriptedModel((messages) => {
    const last = messages.at(-1);
    if (HumanMessage.isInstance(last)) return new AIMessage({ content: "", tool_calls: [{ name: "library_retrieve", args: { query: "q" }, id: "c1" }] });
    if (ToolMessage.isInstance(last) && last.name === "library_retrieve") return new AIMessage({ content: "", tool_calls: [{ name: "ask_user", args: { question: "PPO or GRPO?", options: ["PPO", "GRPO"] }, id: "a1" }] });
    return new AIMessage(`You chose ${String(last?.content)}.`);
  });
  const agent: any = createAgent({ model, tools: [search, askUserTool("zotero")], checkpointer: saver } as never);
  const service = new ChatService({ chats, saver, threads, uploads: new UploadStore({ read: async () => null, write: async () => {}, remove: async () => {} }), work: new Work(), agent: () => agent, hasKey: async () => true });

  const events: any[] = [];
  const running = service.stream({ message: "Explain", thread_id: "t1" }, (e) => events.push(e), new AbortController().signal);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(await status(service.stream({ message: "again", thread_id: "t1" }, () => {}, new AbortController().signal)), 409);
  assert.equal(await status(service.deleteChat("t1")), 409);
  release();
  await running;
  const asked = events.find((e) => e.type === "clarification_required");
  assert.deepEqual([events[0], asked.question, asked.options], [{ type: "thread", thread_id: "t1" }, "PPO or GRPO?", ["PPO", "GRPO"]]);
  assert.ok(events.some((e) => e.type === "status" && e.phase === "tool_call" && e.label === "Search your papers: “q”"));

  // After a restart the panel asks for the pending question.
  assert.equal(((await service.pendingInterrupt("t1")) as any).interrupt_id, asked.interrupt_id);
  const stale: any[] = [];
  await service.resume({ thread_id: "t1", interrupt_id: "nope", kind: "clarification", answer: "GRPO" }, (e) => stale.push(e), new AbortController().signal);
  assert.deepEqual(stale, [{ type: "thread", thread_id: "t1" }, { type: "error", content: STALE_REPLY }]);
  const empty: any[] = [];
  await service.resume({ thread_id: "t1", interrupt_id: asked.interrupt_id, kind: "clarification", answer: "  " }, (e) => empty.push(e), new AbortController().signal);
  assert.equal(empty.at(-1).content, "An answer must not be empty");

  const resumed: any[] = [];
  await service.resume({ thread_id: "t1", interrupt_id: asked.interrupt_id, kind: "clarification", answer: " GRPO " }, (e) => resumed.push(e), new AbortController().signal);
  assert.ok(!resumed.some((e) => e.type === "clarification_required"), "the answered question is not shown again");
  assert.equal(resumed.filter((e) => e.type === "message").at(-1).content.content, "You chose GRPO.");
  assert.equal(await service.pendingInterrupt("t1"), null);
  // Pruned after the run: one checkpoint left.
  assert.equal(Number((await db.run("SELECT COUNT(*) AS n FROM checkpoints WHERE thread_id = 't1'"))[0]!.get("n")), 1);

  // Reopened, the chat still shows what was asked and chosen.
  const chat: any = await service.getChat("t1");
  assert.deepEqual(chat.messages.map((m: any) => [m.type, m.content, m.custom_data?.answered_questions]), [
    ["human", "Explain", undefined],
    ["ai", "", [{ question: "PPO or GRPO?", answer: "GRPO" }]],
    ["ai", "You chose GRPO.", undefined],
  ]);
  await service.deleteChat("t1");
  assert.equal(await status(service.getChat("t1")), 404);
  assert.equal(await status(service.stream({ message: "x", thread_id: "research:job" }, () => {}, new AbortController().signal)), 404);
  assert.ok(BUSY);
});

test("a chat is named after its topic once it has one; a failure or a name given meanwhile changes nothing", async () => {
  const { saver, chats, threads } = threadsWithChats();
  const agent: any = createAgent({ model: new ScriptedModel(() => new AIMessage("Their radius is 4 nm.")), tools: [], checkpointer: saver } as never);
  const asked: string[] = [];
  let reply: () => string | Promise<string> = () => "NONE";
  const nameModel: any = { invoke: async (messages: [string, string][]) => (asked.push(messages.at(-1)![1]), new AIMessage(await reply())) };
  const service = new ChatService({ chats, saver, threads, uploads: new UploadStore({ read: async () => null, write: async () => {}, remove: async () => {} }), work: new Work(), agent: () => agent, hasKey: async () => true, nameModel: () => nameModel });
  const say = (message: string) => service.stream({ message, thread_id: "n1" }, () => {}, new AbortController().signal);
  const title = async () => ((await chats.get("n1", { messages: false })) as any).title;

  await service.createChat("n1", "hi");
  await say("hi");
  assert.deepEqual([await service.nameChat("n1"), await title()], [{ named: false }, "hi"]); // no topic yet
  await say("How large are these micelles?");
  reply = () => { throw new Error("Blablador is away"); };
  assert.deepEqual([await service.nameChat("n1"), await title()], [{ named: false }, "hi"]);

  // Named while the model was still thinking: that name stays.
  reply = async () => (await service.renameChat("n1", "My micelles"), "Size of micelles");
  assert.deepEqual([await service.nameChat("n1"), await title()], [{ named: false }, "My micelles"]);
  assert.deepEqual([await service.nameChat("n1"), asked.length], [{ named: false }, 3]); // a named chat asks no model

  const long = "How large are these micelles in heavy water, and does\n their size depend on temperature?";
  await service.createChat("n2", "How large are these micelles in heavy water, and does th…");
  await service.stream({ message: long, thread_id: "n2" }, () => {}, new AbortController().signal);
  const before = ((await chats.get("n2", { messages: false })) as any).updated_at;
  reply = () => '**"Micelle\u2011size\n in D2O."**';
  assert.deepEqual(await service.nameChat("n2"), { named: true });
  assert.match(asked.at(-1)!, /User: How large are these micelles[^]*Assistant: Their radius is 4 nm\./);
  const named = (await chats.get("n2", { messages: false })) as any;
  assert.deepEqual([named.title, named.updated_at], ["Micelle-size in D2O", before]); // naming is not activity
  reply = () => "The sea is wide and deep. ".repeat(10);
  await service.renameChat("n2", "How large are these micelles in heavy water, and does th…");
  assert.deepEqual(await service.nameChat("n2"), { named: false }); // an answer, not a name
});

test("a paused question resumes with its own message's model, level, web and scope, after a restart too", async () => {
  const { db, saver, chats, threads } = threadsWithChats();
  const model = new ScriptedModel((messages) =>
    HumanMessage.isInstance(messages.at(-1))
      ? new AIMessage({ content: "", tool_calls: [{ name: "ask_user", args: { question: "Which sample?", options: ["A", "B"] }, id: "a1" }] })
      : new AIMessage("Done."),
  );
  const agent: any = createAgent({ model, tools: [askUserTool("zotero")], checkpointer: saver } as never);
  const runs: unknown[] = []; // the context of each run
  const recording: any = { stream: (input: unknown, options: any) => (runs.push(options.context), agent.stream(input, options)), getState: (c: unknown) => agent.getState(c) };
  const deps = { chats, saver, uploads: new UploadStore({ read: async () => null, write: async () => {}, remove: async () => {} }), work: new Work(), agent: () => recording, hasKey: async () => true };

  await threads.setTurn("t5", { item_keys: ["ITEM0001"], level: "deep", web: true, context: { kind: "paper", item_key: "ITEM0001" } });
  const events: any[] = [];
  await new ChatService({ ...deps, threads }).stream({ message: "Compare the samples", thread_id: "t5", model: "alias-huge" }, (e) => events.push(e), new AbortController().signal);
  const asked = events.find((e) => e.type === "clarification_required");

  // Zotero restarted, and the composer now shows the library, Balanced, no web and another model.
  const restarted = new Threads(db, new FakeLibrary(), chats);
  await restarted.setTurn("t5", { level: "balanced", web: false, context: { kind: "library" } });
  await new ChatService({ ...deps, threads: restarted })
    .resume({ thread_id: "t5", interrupt_id: asked.interrupt_id, kind: "clarification", answer: "B", model: "alias-glimmer" }, () => {}, new AbortController().signal);
  assert.equal(runs.length, 2);
  assert.deepEqual(runs[1], runs[0]);
  assert.deepEqual([(runs[0] as any).model, (runs[0] as any).level, (runs[0] as any).web, (runs[0] as any).scope.item_keys], ["alias-huge", "deep", true, ["ITEM0001"]]);
});

test("deleting a chat removes a failed message's images; an image taken off the message box goes unless a chat sent it", async () => {
  const { saver, chats, threads } = threadsWithChats();
  const files = new Map<string, Uint8Array>();
  const uploads = new UploadStore({ read: async (id) => files.get(id) ?? null, write: async (id, b) => void files.set(id, b), remove: async (id) => void files.delete(id) }, async () => true);
  const agent: any = createAgent({ model: new ScriptedModel(() => new AIMessage("ok")), tools: [], checkpointer: saver } as never);
  // No key: the run fails before its message is saved.
  const service = new ChatService({ chats, saver, threads, uploads, work: new Work(), agent: () => agent, hasKey: async () => false });
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const sent = (await uploads.save(png, "image/png")).id;
  const draft = (await uploads.save(png, "image/png")).id;
  await threads.setTurn("t6", { image_ids: [sent] });
  await service.stream({ message: "What does this figure show?", thread_id: "t6" }, () => {}, new AbortController().signal);

  await service.discardUpload(sent);
  assert.ok(files.has(sent), "an image a chat sent stays");
  await service.discardUpload(draft);
  assert.ok(!files.has(draft));
  await service.deleteChat("t6");
  assert.ok(!files.has(sent));
});

test("a stopped answer rejects with an AbortError; failures the user can act on are named", async () => {
  const { saver, chats, threads } = threadsWithChats();
  const slow = new ScriptedModel(() => new AIMessage("late"));
  (slow as any)._generate = async (_m: unknown, options: any) => new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const agent: any = createAgent({ model: slow, tools: [], checkpointer: saver } as never);
  const service = new ChatService({ chats, saver, threads, uploads: new UploadStore({ read: async () => null, write: async () => {}, remove: async () => {} }), work: new Work(), agent: () => agent, hasKey: async () => true });
  const stop = new AbortController();
  const running = service.stream({ message: "q", thread_id: "t2" }, () => {}, stop.signal);
  setTimeout(() => stop.abort(), 20);
  await assert.rejects(running, (e: Error) => e.name === "AbortError" || /abort/i.test(e.message));
  // The chat can be used again.
  assert.equal(service.isRunning("t2"), false);

  const noKey: any[] = [];
  await new ChatService({ chats, saver, threads, uploads: new UploadStore({ read: async () => null, write: async () => {}, remove: async () => {} }), work: new Work(), agent: () => agent, hasKey: async () => false })
    .stream({ message: "q", thread_id: "t3" }, (e) => noKey.push(e), new AbortController().signal);
  assert.match(noKey.find((e) => e.type === "error").content, /No Blablador API key yet/);
  assert.match(invocationError({ status: 401 })!, /rejected the API key/);
  assert.match(invocationError(new Error("Connection error."))!, /could not be reached/);
  for (const failure of [{ status: 503 }, { status: 404 }, { name: "TimeoutError" }]) assert.match(invocationError(failure)!, /not answering right now/);
  assert.equal(invocationError(new Error("boom")), null);
});

test("a naming model at its limit is asked once, not again after the wait", { timeout: 5_000 }, async () => {
  let requests = 0;
  const refuse = async () => (requests++, new Response('{"error":{"message":"rate"}}', { status: 429, headers: { "Retry-After": "1" } }));
  const model = buildChatModel({ apiKey: "k", baseURL: "http://names.invalid/v1", fetch: refuse }, NAMING_MODEL, "quick", 0);
  await assert.rejects(suggestName(model, [{ type: "human", content: "What is SANS?" }], new AbortController().signal), (error: { status?: number }) => error.status === 429);
  assert.equal(requests, 1);
});
