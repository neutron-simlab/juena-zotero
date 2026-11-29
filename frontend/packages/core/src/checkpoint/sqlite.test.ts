import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import { Command, interrupt } from "@langchain/langgraph";
import { FakeToolCallingModel, createAgent, tool } from "langchain";
import { z } from "zod";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { SqliteSaver } from "./sqlite.ts";

const askUser = tool(async ({ question }) => `The user answered: ${String(interrupt({ question }))}`, {
  name: "ask_user",
  description: "Ask the user.",
  schema: z.object({ question: z.string() }),
});

function agentOn(path: string) {
  const db = openNodeDb(path);
  const model = new FakeToolCallingModel({
    toolCalls: [[{ name: "ask_user", args: { question: "PPO or GRPO?" }, id: "q1" }], []],
  });
  // Typed loosely: the test only reads state the way the engine will.
  const agent: any = createAgent({ model, tools: [askUser], checkpointer: new SqliteSaver(db) });
  return { db, agent };
}

test("a pending question survives closing and reopening the database, then resumes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "juena-saver-"));
  const path = join(dir, "juena.sqlite");
  const config = { configurable: { thread_id: "t1" } };
  try {
    // Before the "restart": run until the agent asks.
    const first = agentOn(path);
    await first.agent.invoke({ messages: [new HumanMessage("Explain Search-R1")] }, config);
    const asked = await first.agent.getState(config);
    assert.equal(asked.tasks.flatMap((t: any) => t.interrupts ?? []).length, 1);
    await first.db.close();

    // After: new objects on the same file find the question and resume.
    const second = agentOn(path);
    const pending = (await second.agent.getState(config)).tasks.flatMap((t: any) => t.interrupts ?? []);
    assert.deepEqual(pending.map((i: any) => i.value), [{ question: "PPO or GRPO?" }]);
    await second.agent.invoke(new Command({ resume: "GRPO" }), config);
    const done = await second.agent.getState(config);
    assert.equal(done.tasks.flatMap((t: any) => t.interrupts ?? []).length, 0);
    const answer = done.values.messages.filter((m: unknown) => ToolMessage.isInstance(m)).at(-1);
    assert.equal(answer?.content, "The user answered: GRPO");
    await second.db.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("history is listed newest first, and deleting a thread removes it", async () => {
  const { db, agent } = agentOn(":memory:");
  const config = { configurable: { thread_id: "t2" } };
  await agent.invoke({ messages: [new HumanMessage("hi")] }, config);
  const saver = new SqliteSaver(db);
  const ids: string[] = [];
  for await (const t of saver.list(config)) ids.push(String(t.config.configurable?.checkpoint_id));
  assert.ok(ids.length >= 2);
  assert.deepEqual([...ids].sort().reverse(), ids);
  const limited: unknown[] = [];
  for await (const t of saver.list(config, { limit: 1 })) limited.push(t);
  assert.equal(limited.length, 1);
  await saver.deleteThread("t2");
  assert.equal(await saver.getTuple(config), undefined);
  await db.close();
});

async function rows(db: ReturnType<typeof openNodeDb>, table: string, threadId: string) {
  return (await db.run(`SELECT checkpoint_ns FROM ${table} WHERE thread_id = ?`, [threadId])).map((r) => String(r.get("checkpoint_ns")));
}

test("prune keeps the latest checkpoint; a pending question and its subagent state survive, then resume", async () => {
  const { db, agent } = agentOn(":memory:");
  const saver = new SqliteSaver(db);
  const config = { configurable: { thread_id: "t3" } };
  await agent.invoke({ messages: [new HumanMessage("Explain Search-R1")] }, config);
  // A subagent's checkpoint, as a subgraph that asked would leave it.
  const latest = await saver.getTuple(config);
  await saver.put({ configurable: { thread_id: "t3", checkpoint_ns: "tools:abc" } }, { ...latest!.checkpoint, id: "1f0-sub" }, latest!.metadata!);
  assert.ok((await rows(db, "checkpoints", "t3")).filter((ns) => ns === "").length > 1);

  await saver.prune("t3");
  assert.deepEqual((await rows(db, "checkpoints", "t3")).sort(), ["", "tools:abc"]);
  const pending = (await agent.getState(config)).tasks.flatMap((t: any) => t.interrupts ?? []);
  assert.deepEqual(pending.map((i: any) => i.value), [{ question: "PPO or GRPO?" }]);

  await agent.invoke(new Command({ resume: "GRPO" }), config);
  await saver.prune("t3");
  // Answered: one checkpoint left, no subagent state, and the whole conversation is in it.
  assert.deepEqual(await rows(db, "checkpoints", "t3"), [""]);
  assert.deepEqual(await rows(db, "checkpoint_writes", "t3"), []);
  const messages = (await agent.getState(config)).values.messages;
  assert.equal(messages[0].content, "Explain Search-R1");
  assert.equal(messages.filter((m: unknown) => ToolMessage.isInstance(m)).at(-1)?.content, "The user answered: GRPO");

  // And the chat goes on from it exactly as it would have without pruning.
  await agent.invoke({ messages: [new HumanMessage("Thanks")] }, config);
  const unpruned = agentOn(":memory:");
  await unpruned.agent.invoke({ messages: [new HumanMessage("Explain Search-R1")] }, config);
  await unpruned.agent.invoke(new Command({ resume: "GRPO" }), config);
  await unpruned.agent.invoke({ messages: [new HumanMessage("Thanks")] }, config);
  const contents = async (a: any) => (await a.getState(config)).values.messages.map((m: any) => [m.getType(), m.content]);
  assert.deepEqual(await contents(agent), await contents(unpruned.agent));
  assert.equal((await contents(agent)).at(-1)[1], "Thanks");
  await db.close();
  await unpruned.db.close();
});
