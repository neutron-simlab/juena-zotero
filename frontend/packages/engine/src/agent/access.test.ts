// Scope is a boundary: every library tool stays inside the chat's papers, collection or library,
// the trash is hidden, and only the user widens a chat (request_access).

import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { Command, MemorySaver } from "@langchain/langgraph";
import { createAgent } from "langchain";
import { ALLOW, DENY, NONE_OF_THESE, requestAccessTool } from "./access.ts";
import { LIBRARY, buildScope } from "./scope.ts";
import { memoryApprovals } from "./scopeGuard.ts";
import { FakeLibrary, INDEXED, ScriptedModel, fakeFiles, fakeStore } from "./testing.ts";
import { makeTools } from "./tools.ts";

const library = new FakeLibrary();
const paperScope = () => buildScope(library, { itemKeys: ["ITEM0001"] });
const collectionScope = () => buildScope(library, { collectionKey: "COLL0001" });

function tools(approvals = memoryApprovals()) {
  const store = fakeStore();
  const byName = Object.fromEntries(makeTools({ library, store, files: fakeFiles(), approvals }).map((t) => [t.name, t]));
  const call = (name: string, args: Record<string, unknown>, scope = LIBRARY, threadId = "t1") =>
    (byName[name] as any).invoke(args, { context: { scope }, configurable: { thread_id: threadId } }) as Promise<any>;
  return { store, call, approvals };
}

test("a paper chat reads only its paper (and the paper's PDF), nothing else", async () => {
  const { call } = tools();
  const scope = await paperScope();
  assert.equal((await call("library_read", { item_key: "ITEM0001" }, scope)).key, "ITEM0001");
  assert.equal((await call("library_read", { item_key: "ATT00001" }, scope)).key, "ATT00001");
  for (const name of ["library_read", "paper_read"]) {
    const refused = await call(name, { item_key: "ITEM0002" }, scope);
    assert.match(refused.error, /outside this chat's scope/);
    assert.match(refused.error, /request_access/);
  }
});

test("a paper chat's searches never leave the paper", async () => {
  const { store, call } = tools();
  const scope = await paperScope();
  const outside = await call("library_retrieve", { query: "q", item_keys: ["ITEM0002"] }, scope);
  assert.deepEqual([outside.passages, outside.outside_scope], [[], ["ITEM0002"]]);
  assert.equal(store.calls.length, 0); // nothing outside was searched
  const mixed = await call("library_survey", { query: "q", item_keys: ["ITEM0001", "ITEM0002"] }, scope);
  assert.deepEqual(store.calls[0]![1].sources, ["zotero:ATT00001"]);
  assert.deepEqual(mixed.outside_scope, ["ITEM0002"]);
  // Zotero's search finds both papers; the paper chat sees its own only.
  const found = await call("library_search", { text: null }, scope);
  assert.deepEqual(found.items.map((i: any) => i.key), ["ITEM0001"]);
  assert.deepEqual((await call("library_search", { text: "Smith" }, scope)).items.map((i: any) => i.key), ["ITEM0001"]);
  assert.deepEqual((await call("library_search", { text: "Jones" }, scope)).items, []);
  assert.deepEqual((await call("list_collections", {}, scope)).collections, []);
});

test("a collection chat stays in its collection", async () => {
  const { call } = tools();
  const scope = await collectionScope();
  assert.equal((await call("library_read", { item_key: "ITEM0002" }, scope)).key, "ITEM0002"); // in the collection
  assert.match((await call("library_search", { collection_key: "OTHER001" }, scope)).error, /outside this chat's scope/);
  assert.deepEqual((await call("list_collections", {}, scope)).collections.map((c: any) => c.key), ["COLL0001"]);
  const other = await buildScope(library, { collectionKey: "OTHER001" });
  assert.match((await call("library_read", { item_key: "ITEM0001" }, other)).error, /outside this chat's scope/);
});

test("the trash is hidden from every chat, also the whole library", async () => {
  const { call } = tools();
  assert.match((await call("library_read", { item_key: "TRASH001" })).error, /trash/);
  assert.match((await call("paper_read", { item_key: "TRASH001" })).error, /trash/);
  // A whole-library search leaves out an indexed PDF whose paper went to the trash.
  const trashing = new (class extends FakeLibrary {
    override async item(key: string) {
      const item = await super.item(key);
      return key === "ITEM0001" ? { ...item, deleted: true } : item;
    }
  })();
  const store = fakeStore();
  const byName = Object.fromEntries(makeTools({ library: trashing, store, files: fakeFiles() }).map((t) => [t.name, t]));
  await (byName.library_retrieve as any).invoke({ query: "q" }, { context: { scope: LIBRARY } });
  assert.deepEqual(store.calls[0]![1].sources, []);
});

/** An agent whose model asks for the outside paper, then reads it. */
function widening(request: Record<string, unknown>) {
  const approvals = memoryApprovals();
  const model: ScriptedModel = new ScriptedModel((messages) => {
    const last = messages.at(-1);
    if (ToolMessage.isInstance(last) && last.name === "request_access") {
      return new AIMessage({ content: "", tool_calls: [{ name: "library_read", id: "read", args: { item_key: "ITEM0002" } }] });
    }
    if (ToolMessage.isInstance(last)) return new AIMessage("done");
    return new AIMessage({ content: "", tool_calls: [{ name: "request_access", id: "ask", args: request }] });
  });
  const agent: any = createAgent({
    model,
    tools: [...makeTools({ library, store: fakeStore() as never, files: fakeFiles(), approvals }), requestAccessTool({ library, approvals, askedBy: "zotero" })],
    checkpointer: new MemorySaver(),
  } as never);
  return { agent, approvals };
}

test("request_access by key: the user's Allow widens this chat, and only this chat", async () => {
  const { agent, approvals } = widening({ item_key: "ITEM0002", reason: "To compare." });
  const config = { configurable: { thread_id: "chat-a" }, context: { scope: await paperScope() } };
  const first = await agent.invoke({ messages: [new HumanMessage("compare with Jones")] }, config);
  const [pause] = first.__interrupt__;
  assert.match(pause.value.question, /“Waiting paper” \(Jones 2021\)/);
  assert.deepEqual(pause.value.options, [ALLOW, DENY]);
  assert.deepEqual(await approvals.approved("chat-a"), []); // nothing before the click

  const done = await agent.invoke(new Command({ resume: ALLOW }), config);
  const read = done.messages.find((m: any) => ToolMessage.isInstance(m) && m.name === "library_read");
  assert.match(String(read.content), /"key":"ITEM0002"/);
  assert.deepEqual(await approvals.approved("chat-a"), ["ITEM0002"]);
  assert.deepEqual(await approvals.approved("chat-b"), []);
});

test("request_access: Don't allow, or any other answer, keeps the scope", async () => {
  for (const answer of [DENY, "sure, go ahead"]) {
    const { agent, approvals } = widening({ item_key: "ITEM0002", reason: "To compare." });
    const config = { configurable: { thread_id: "chat" }, context: { scope: await paperScope() } };
    await agent.invoke({ messages: [new HumanMessage("compare")] }, config);
    const done = await agent.invoke(new Command({ resume: answer }), config);
    const asked = done.messages.find((m: any) => ToolMessage.isInstance(m) && m.name === "request_access");
    assert.match(String(asked.content), /"allowed":false/);
    assert.match(asked.artifact.answered_question.question, /“Waiting paper” \(Jones 2021\)/);
    assert.equal(asked.artifact.answered_question.answer, answer);
    const read = done.messages.find((m: any) => ToolMessage.isInstance(m) && m.name === "library_read");
    assert.match(String(read.content), /outside this chat's scope/);
    assert.deepEqual(await approvals.approved("chat"), []);
  }
});

test("request_access by search: the user picks from the matches; the model sees nothing before", async () => {
  const { agent, approvals } = widening({ query: "Jones", reason: "The user mentioned Jones." });
  const config = { configurable: { thread_id: "chat" }, context: { scope: await paperScope() } };
  const first = await agent.invoke({ messages: [new HumanMessage("and Jones?")] }, config);
  const [pause] = first.__interrupt__;
  // Only papers outside the scope are offered; the paper in scope is not.
  assert.deepEqual(pause.value.options, ["(Jones 2021) Waiting paper", NONE_OF_THESE]);
  assert.ok(!first.messages.some((m: any) => ToolMessage.isInstance(m) && m.name === "request_access"));
  await agent.invoke(new Command({ resume: "(Jones 2021) Waiting paper" }), config);
  assert.deepEqual(await approvals.approved("chat"), ["ITEM0002"]);
  assert.equal(INDEXED.key, "ITEM0001");
});
