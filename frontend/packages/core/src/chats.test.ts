import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from "@langchain/core/messages";
import { FakeToolCallingModel, createAgent, tool } from "langchain";
import { z } from "zod";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { ChatNotFoundError, Chats, NEW_CHAT_TITLE } from "./chats.ts";
import { SqliteSaver } from "./checkpoint/sqlite.ts";
import { transcript } from "./transcript.ts";

function setup() {
  const db = openNodeDb();
  const saver = new SqliteSaver(db);
  const forgotten: string[] = [];
  return { db, saver, forgotten, chats: new Chats(db, saver, async (id) => void forgotten.push(id)) };
}

test("create, rename, list newest first, and the agent check", async () => {
  const { db, chats } = setup();
  const a = await chats.create("thread-a", "zotero", "  Search-R1  ");
  assert.equal(a.title, "Search-R1");
  assert.equal(a.agent_id, "zotero");
  assert.equal(a.summary, "");
  await new Promise((r) => setTimeout(r, 5));
  await chats.create("thread-b", "zotero");
  assert.deepEqual((await chats.list()).map((c) => c.thread_id), ["thread-b", "thread-a"]);
  // A message moves a chat to the top.
  await new Promise((r) => setTimeout(r, 5));
  await chats.beginTurn("thread-a", "zotero");
  assert.deepEqual((await chats.list({ agentId: "zotero" })).map((c) => c.thread_id), ["thread-a", "thread-b"]);
  assert.deepEqual(await chats.list({ agentId: "other" }), []);

  assert.equal((await chats.update("thread-a", { title: "   " })).title, NEW_CHAT_TITLE);
  assert.equal((await chats.update("thread-a", { summary: "About PPO" })).summary, "About PPO");
  await assert.rejects(chats.update("thread-a", { title: "x".repeat(501) }), RangeError);

  // Another agent's thread, a missing one, or a new id that is not a plain name: all "not found".
  await assert.rejects(chats.beginTurn("thread-a", "other-agent"), ChatNotFoundError);
  await assert.rejects(chats.get("nope"), ChatNotFoundError);
  await assert.rejects(chats.ensure("research:job-1", "zotero"), ChatNotFoundError);
  await db.close();
});

test("messages come from the checkpointer; deleting removes the chat and its checkpoints", async () => {
  const { db, saver, forgotten, chats } = setup();
  const lookUp = tool(async () => "found it", { name: "look_up", description: "Look up.", schema: z.object({}) });
  const model = new FakeToolCallingModel({ toolCalls: [[{ name: "look_up", args: {}, id: "c1" }], []] });
  const agent: any = createAgent({ model, tools: [lookUp], checkpointer: saver });
  await chats.beginTurn("thread-c", "zotero");
  await agent.invoke({ messages: [new HumanMessage("What is GRPO?")] }, { configurable: { thread_id: "thread-c" } });

  const chat = await chats.get("thread-c");
  assert.ok("messages" in chat);
  // Tool results are activity, not transcript (the fake model gives its tool-calling message text,
  // so that one stays; the transcript test covers a bare announcement).
  assert.deepEqual(chat.messages.map((m) => m.type), ["human", "ai", "ai"]);
  assert.deepEqual(chat.messages[1]!.tool_calls?.map((c) => c.name), ["look_up"]);
  assert.equal(chat.messages[0]!.content, "What is GRPO?");
  assert.ok(!("messages" in (await chats.get("thread-c", { messages: false }))));

  await chats.delete("thread-c");
  assert.deepEqual(forgotten, ["thread-c"]); // its conversation folder too
  await assert.rejects(chats.get("thread-c"), ChatNotFoundError);
  assert.equal(await saver.getTuple({ configurable: { thread_id: "thread-c" } }), undefined);
  await db.close();
});

test("transcript keeps juena-core's rules", () => {
  const messages = [
    new SystemMessage("system"),
    new HumanMessage({ content: "raw", additional_kwargs: { juena_display_text: "typed" } }),
    new AIMessage({ content: "", tool_calls: [{ name: "t", args: {}, id: "1" }] }),
    new ToolMessage({ content: "result", tool_call_id: "1" }),
    new AIMessage({ content: "Let me check.", tool_calls: [{ name: "t", args: {}, id: "2" }] }),
    new AIMessage({ content: "", additional_kwargs: { reasoning_content: "thinking" } }),
    { not: "a message" },
  ];
  assert.deepEqual(
    transcript(messages).map((m) => [m.type, m.content, m.custom_data?.reasoning ?? null]),
    [["human", "typed", null], ["ai", "Let me check.", null], ["ai", "", "thinking"]],
  );
});
