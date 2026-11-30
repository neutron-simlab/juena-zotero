// The intent of tests/test_tools.py: tools, scope, prompt and tool errors.

import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { createAgent, tool, toolErrorMiddleware } from "langchain";
import { z } from "zod";
import { cite } from "./citations.ts";
import { toolErrorText } from "./factory.ts";
import { scopeSection, scopedSystemPrompt } from "./prompt.ts";
import { LIBRARY, buildScope } from "./scope.ts";
import { FakeLibrary, ScriptedModel, contentText, fakeFiles, fakeStore } from "./testing.ts";
import { makeTools } from "./tools.ts";

function tools(markdown?: string | null) {
  const store = fakeStore();
  const byName = Object.fromEntries(makeTools({ library: new FakeLibrary(), store, files: fakeFiles(markdown) }).map((t) => [t.name, t]));
  const call = (name: string, args: Record<string, unknown>, scope = LIBRARY) => (byName[name] as any).invoke(args, { context: { scope } }) as Promise<any>;
  return { store, call };
}

test("cite links open the PDF at the page", () => {
  assert.equal(cite("Smith 2020", "ATT00001", 4), "[(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4)");
  assert.equal(cite("Smith 2020", "ATT00001", null), "[(Smith 2020)](/api/zotero/open?item=ATT00001)");
  assert.equal(cite("Smith 2020", "ATT00001", 4, 17), "[(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=17)");
});

test("retrieve searches only indexed PDFs in the run's scope", async () => {
  const { store, call } = tools();
  const result = await call("library_retrieve", { query: "diffusion" }, await buildScope(new FakeLibrary(), { collectionKey: "COLL0001" }));
  assert.equal(store.calls.length, 1);
  const [query, options] = store.calls[0]!;
  assert.equal(query, "diffusion");
  assert.deepEqual(options.sources, ["zotero:ATT00001"]);
  assert.equal(options.rerank, true);
  assert.equal(result.scope, "the collection “NLP”, key COLL0001");
  assert.deepEqual(result.not_indexed, ["Jones 2021: Waiting paper"]);
  const [passage] = result.passages;
  assert.equal(passage.cite, "[(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=0&rev=r1)");
  assert.equal(passage.section, "Results > Diffusion");
  assert.equal(passage.item_key, "ITEM0001");
});

test("a paper scope searches only that paper; nothing indexed says so; no scope is the whole library", async () => {
  const one = tools();
  const paper = await one.call("library_retrieve", { query: "q" }, await buildScope(new FakeLibrary(), { itemKeys: ["ITEM0001"], page: 4 }));
  assert.deepEqual(one.store.calls[0]![1].sources, ["zotero:ATT00001"]);
  assert.deepEqual(paper.not_indexed, []);

  const waiting = tools();
  const none = await waiting.call("library_retrieve", { query: "q" }, await buildScope(new FakeLibrary(), { itemKeys: ["ITEM0002"] }));
  assert.deepEqual(none.passages, []);
  assert.match(none.note, /indexed yet/);
  assert.deepEqual(none.not_indexed, ["Jones 2021: Waiting paper"]);
  assert.equal(waiting.store.calls.length, 0);

  const all = tools();
  await all.call("library_retrieve", { query: "q" });
  assert.equal(all.store.calls[0]![1].sources, null);
});

test("the scope names the open paper and page, and falls back to keys when Zotero does not answer", async () => {
  const text = scopeSection(await buildScope(new FakeLibrary(), { itemKeys: ["ITEM0001"], page: 4 }));
  assert.ok(text.includes("(Smith 2020) “Indexed paper”, item key ITEM0001"));
  assert.ok(text.includes("page 4"));
  class Down extends FakeLibrary {
    override async item(): Promise<never> {
      throw new Error("Zotero is not running");
    }
  }
  assert.equal((await buildScope(new Down(), { itemKeys: ["ITEM0001"] })).description, "items ITEM0001");
});

test("the system prompt carries the run's scope", async () => {
  const model = new ScriptedModel();
  const agent: any = createAgent({ model, tools: [], middleware: [scopedSystemPrompt("BASE\n")] } as never);
  const scope = await buildScope(new FakeLibrary(), { itemKeys: ["ITEM0001"], page: 7 });
  await agent.invoke({ messages: [new HumanMessage("what is this about?")] }, { context: { scope } });
  await agent.invoke({ messages: [new HumanMessage("hi")] }, { context: {} });
  const [first, second] = model.seen.map((messages) => contentText(messages[0]!.content));
  assert.ok(first!.startsWith("BASE\n") && first!.includes("item key ITEM0001") && first!.includes("page 7"));
  assert.ok(second!.includes("whole library"));
});

test("a made-up item key is reported, not fatal", async () => {
  const { store, call } = tools();
  const alone = await call("library_retrieve", { query: "q", item_keys: ["CBJT8K6D"] });
  assert.deepEqual([alone.passages, alone.unknown_keys], [[], ["CBJT8K6D"]]);
  assert.equal(store.calls.length, 0);
  const mixed = await call("library_retrieve", { query: "q", item_keys: ["ITEM0001", "CBJT8K6D"] });
  assert.deepEqual(store.calls[0]![1].sources, ["zotero:ATT00001"]);
  assert.deepEqual(mixed.unknown_keys, ["CBJT8K6D"]);
  assert.match((await call("library_read", { item_key: "CBJT8K6D" })).error, /No item with key CBJT8K6D/);
  assert.match((await call("paper_read", { item_key: "CBJT8K6D" })).error, /No item with key CBJT8K6D/);
});

test("library_read gives metadata, notes and the PDF's annotations", async () => {
  const { call } = tools();
  const item = await call("library_read", { item_key: "ITEM0001" });
  assert.equal(item.label, "Smith 2020");
  assert.deepEqual(item.metadata.authors, ["Smith, Jane"]);
  assert.deepEqual(item.notes, ["My note"]);
  assert.deepEqual(item.attachments, [{ key: "ATT00001", title: "PDF", content_type: "application/pdf", indexed: true }]);
  assert.deepEqual(item.annotations, [{ type: "highlight", text: "key sentence", comment: null, page: "4", color: "#ffd400" }]);
});

test("paper_read gives the outline and pages of the indexed document.md, each page with its cite link", async () => {
  const { call } = tools();
  assert.deepEqual(await call("paper_read", { item_key: "ITEM0001" }), {
    label: "Smith 2020", pages: 4, outline: [{ heading: "Introduction", page: 1 }, { heading: "Results", page: 4 }],
  });
  const page = await call("paper_read", { item_key: "ITEM0001", mode: "pages", pages: [4] });
  assert.equal(page.text, "--- page 4 ---\n# Results\n\nDiffusion was measured at 300 K.");
  assert.deepEqual(page.cites, { 4: "[(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4)" });
  assert.match((await call("paper_read", { item_key: "ITEM0001", mode: "pages" })).error, /Give the pages/);
  assert.match((await call("paper_read", { item_key: "ITEM0002" })).error, /no indexed PDF/);
  // Re-indexed since the search: the agent is told to search again.
  assert.match((await tools(null).call("paper_read", { item_key: "ITEM0001" })).error, /re-indexed meanwhile/);
});

test("a failing tool does not end the answer", async () => {
  const failing = tool(async () => {
    throw new Error("Zotero did not answer");
  }, { name: "library_retrieve", description: "Search papers.", schema: z.object({ query: z.string() }) });
  const model = new ScriptedModel((messages) =>
    ToolMessage.isInstance(messages.at(-1)) ? new AIMessage("Answered without that search.") : new AIMessage({ content: "", tool_calls: [{ name: "library_retrieve", args: { query: "q" }, id: "c1" }] }),
  );
  const agent: any = createAgent({ model, tools: [failing], middleware: [toolErrorMiddleware({ onError: (e, r) => toolErrorText(e, r.toolCall.name) })] } as never);
  const result = await agent.invoke({ messages: [new HumanMessage("q")] });
  assert.match(contentText(model.seen.at(-1)!.at(-1)!.content), /library_retrieve failed \(Zotero did not answer\)/);
  assert.equal(result.messages.at(-1).content, "Answered without that search.");
});

/** A store whose vector search returns passages from three papers (closest first), with a reranker. */
function surveyStore(reranker: { name: string; rerank: (q: string, texts: string[], n: number) => Promise<[number, number][]> } | null) {
  const calls: Record<string, unknown>[] = [];
  const source = (id: string, title: string, authors: string[]) => ({ source_id: id, category: "paper", active_revision: "r1", title, authors, artifact_uri: null, artifact_format: "markdown", artifact_hash: null, parser: null, chunk_count: 3, updated_at: "" });
  const sources = [source("zotero:AAAAAAA1", "Paper A", ["Alpha, A"]), source("zotero:BBBBBBB1", "Paper B", ["Beta, B"]), source("zotero:CCCCCCC1", "Paper C", ["Gamma, C"])];
  const hit = (src: string, item: string, chunk: number, distance: number, text: string) => ({
    source_id: src, source_revision: "r1", chunk_index: chunk, chunk_id: `${src}-${chunk}`, text, source_uri: `zotero://select/library/items/${item}`,
    category: "paper", chunk_kind: "text", content_hash: "h", extra: { pages: [chunk + 1], year: 2024, heading_path: ["Results"] }, embedding_model: "m", schema_version: 1, distance, rerank_score: null,
  });
  const store = {
    reranker,
    async list_sources() {
      return sources;
    },
    async search(_query: string, options: Record<string, unknown>) {
      calls.push(options);
      return {
        sources,
        hits: [
          hit("zotero:AAAAAAA1", "ITEMAAA1", 3, 0.1, "A's best passage. " + "x".repeat(700)),
          hit("zotero:AAAAAAA1", "ITEMAAA1", 4, 0.12, "A again"),
          hit("zotero:BBBBBBB1", "ITEMBBB1", 0, 0.2, "B's best passage"),
          hit("zotero:CCCCCCC1", "ITEMCCC1", 7, 0.3, "C's best passage"),
          hit("zotero:AAAAAAA1", "ITEMAAA1", 9, 0.31, "A once more"),
          hit("zotero:CCCCCCC1", "ITEMCCC1", 8, 0.4, "C again"),
        ],
        reranked_by: null,
        rerank_error: null,
      };
    },
  };
  // The library knows these PDFs (AAAAAAA1 …) and their papers, so none is hidden as deleted.
  const library = new (class extends FakeLibrary {
    override async item(key: string) {
      if (/^([ABC])\1{6}1$/.test(key)) return { key, itemType: "attachment", contentType: "application/pdf", parentItem: `ITEM${key[0]!.repeat(3)}1` };
      if (/^ITEM[ABC]{3}1$/.test(key)) return { key, itemType: "journalArticle", title: key };
      return super.item(key);
    }
  })();
  const tools = Object.fromEntries(makeTools({ library, store: store as never, files: fakeFiles() }).map((t) => [t.name, t]));
  return { calls, survey: (args: Record<string, unknown>) => (tools.library_survey as any).invoke(args, { context: { scope: LIBRARY } }) as Promise<any> };
}

test("library_survey: one vector search, answered per paper, ordered by reranking each paper's best passage", async () => {
  // The reranker prefers C, then A, then B.
  const prefer = ["C", "A", "B"];
  const { calls, survey } = surveyStore({
    name: "fake",
    rerank: async (_q, texts) => prefer.map((p) => texts.findIndex((t) => t.startsWith(p))).filter((i) => i >= 0).map((i, rank) => [i, 1 - rank / 10] as [number, number]),
  });
  const result = await survey({ query: "loss masking" });
  assert.deepEqual(calls, [{ sources: null, categories: ["paper", "book"], k: 200, n: 200, rerank: false }]);
  assert.deepEqual(result.papers.map((p: any) => [p.item_key, p.matching_passages]), [["ITEMCCC1", 2], ["ITEMAAA1", 3], ["ITEMBBB1", 1]]);
  const a = result.papers[1];
  assert.equal(a.cite, "[(Alpha 2024, p. 4)](/api/zotero/open?item=AAAAAAA1&page=4&chunk=3&rev=r1)");
  assert.ok(a.text.endsWith(" …") && [...a.text].length === 602, "long passages are shortened");
  assert.equal(result.rerank_error, null);
  assert.match(result.note, /library_retrieve/);
  // At most top_n papers.
  assert.equal((await survey({ query: "q", top_n: 2 })).papers.length, 2);
});

test("library_survey: without a working reranker, papers come in vector order and the error is reported", async () => {
  const { survey } = surveyStore({ name: "fake", rerank: async () => { throw new Error("reranker down"); } });
  const result = await survey({ query: "q" });
  assert.deepEqual(result.papers.map((p: any) => p.item_key), ["ITEMAAA1", "ITEMBBB1", "ITEMCCC1"]);
  assert.equal(result.rerank_error, "reranker down");
  const none = await surveyStore(null).survey({ query: "q" });
  assert.deepEqual(none.papers.map((p: any) => p.item_key), ["ITEMAAA1", "ITEMBBB1", "ITEMCCC1"]);
});

test("library_survey keeps library_retrieve's scope rules: nothing indexed, unknown keys", async () => {
  const { call } = tools();
  const waiting = await call("library_survey", { query: "q" }, await buildScope(new FakeLibrary(), { itemKeys: ["ITEM0002"] }));
  assert.deepEqual([waiting.papers, waiting.not_indexed], [[], ["Jones 2021: Waiting paper"]]);
  assert.match(waiting.note, /indexed yet/);
  const unknown = await call("library_survey", { query: "q", item_keys: ["CBJT8K6D"] });
  assert.deepEqual([unknown.papers, unknown.unknown_keys], [[], ["CBJT8K6D"]]);
});

test("citations written without their link get it back, only when a tool gave exactly that citation", async () => {
  const { citeLinks, relinkCitations } = await import("./citations.ts");
  const links = citeLinks([
    JSON.stringify({ passages: [{ cite: "[(Zaki et al. 2023, p. 13)](/api/zotero/open?item=AAAAAAA1&page=13&chunk=4)" }, { cite: "[(Zaki et al. 2023, p. 13)](/api/zotero/open?item=AAAAAAA1&page=13&chunk=5)" }] }),
    JSON.stringify({ passages: [{ cite: "[(Lee 2021, p. 2)](/api/zotero/open?item=BBBBBBB1&page=2&chunk=1)" }, { cite: "[(Lee 2021, p. 2)](/api/zotero/open?item=CCCCCCC1&page=2&chunk=7)" }] }),
  ]);
  const answer = "GPT-4 reached 62% [(Zaki et al. 2023, p. 13)]. Two Lee papers [(Lee 2021, p. 2)]. Made up [(Nobody 2020, p. 1)]. Kept [(Zaki et al. 2023, p. 13)](/api/zotero/open?item=AAAAAAA1&page=13&chunk=5).";
  assert.equal(
    relinkCitations(answer, links),
    // Same page of the same PDF: the first link. Two different PDFs with that text: left alone. Unknown: left alone.
    "GPT-4 reached 62% [(Zaki et al. 2023, p. 13)](/api/zotero/open?item=AAAAAAA1&page=13&chunk=4). Two Lee papers [(Lee 2021, p. 2)]. Made up [(Nobody 2020, p. 1)]. Kept [(Zaki et al. 2023, p. 13)](/api/zotero/open?item=AAAAAAA1&page=13&chunk=5).",
  );
});

test("an answer that drops its citation links is stored with them", async () => {
  const { citationLinksMiddleware } = await import("./levels.ts");
  const search = tool(async () => JSON.stringify({ passages: [{ cite: "[(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=0)" }] }), {
    name: "library_retrieve", description: "Search.", schema: z.object({ query: z.string() }),
  });
  const model = new ScriptedModel((messages) =>
    ToolMessage.isInstance(messages.at(-1)) ? new AIMessage("Diffusion was measured at 300 K [(Smith 2020, p. 4)].") : new AIMessage({ content: "", tool_calls: [{ name: "library_retrieve", args: { query: "q" }, id: "c1" }] }),
  );
  const agent: any = createAgent({ model, tools: [search], middleware: [citationLinksMiddleware()] } as never);
  const result = await agent.invoke({ messages: [new HumanMessage("q")] });
  assert.equal(result.messages.at(-1).content, "Diffusion was measured at 300 K [(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=0).");
});
