// The intent of tests/test_context.py: images on a message, and long chats kept within reach.

import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, type BaseMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { MemorySaver } from "@langchain/langgraph";
import { findModel } from "@juena-zotero/core";
import { createAgent } from "langchain";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { imageAttachmentMiddleware } from "./attachments.ts";
import type { HistoryFiles } from "./history.ts";
import { PLACEHOLDER, clearEarlierAnswers, turnStartSummarization } from "./context.ts";
import { ScriptedModel, contentText } from "./testing.ts";

const PNG_ID = `${"a".repeat(32)}.png`;
const uploads = { read: async (id: string) => (id === PNG_ID ? new Uint8Array([137, 80, 78, 71]) : null) };

test("an attached image reaches the model and stays in history, shown as the user typed it", async () => {
  const model = new ScriptedModel();
  const agent: any = createAgent({ model, tools: [], middleware: [imageAttachmentMiddleware(uploads)], checkpointer: new MemorySaver() } as never);
  const config = { configurable: { thread_id: "t1" }, context: { image_ids: [PNG_ID], model: "alias-glimmer" } };
  await agent.invoke({ messages: [new HumanMessage("What does this figure show?")] }, config);

  const sent = model.seen[0]!.at(-1)!;
  assert.deepEqual((sent.content as { type: string }[]).map((b) => b.type), ["text", "image_url"]);
  const stored = (await agent.getState(config)).values.messages[0];
  assert.equal(stored.additional_kwargs.juena_display_text, "What does this figure show?");
  assert.equal(stored.additional_kwargs.juena_attachments[0].upload_id, PNG_ID);
  // The next message brings no images: nothing is attached again.
  await agent.invoke({ messages: [new HumanMessage("And now?")] }, { configurable: { thread_id: "t1" }, context: {} });
  assert.equal(typeof model.seen[1]!.at(-1)!.content, "string");
});

test("a model without vision is told instead of sent the image", async (t) => {
  // Every current model accepts images. Simulate a text-only entry for this test.
  const entry = findModel("alias-glimmer")!;
  const original = entry.vision;
  t.after(() => { entry.vision = original; });
  entry.vision = false;
  const model = new ScriptedModel();
  const agent: any = createAgent({ model, tools: [], middleware: [imageAttachmentMiddleware(uploads)] } as never);
  await agent.invoke({ messages: [new HumanMessage("Explain")] }, { context: { image_ids: [PNG_ID], model: entry.id } });
  const [block] = model.seen[0]!.at(-1)!.content as { text: string }[];
  assert.match(block!.text, /cannot see images/);
});

test("earlier answers' results are blanked, never the answer in progress's", () => {
  const turn = (question: string, n: number): BaseMessage[] => [
    new HumanMessage(question),
    ...Array.from({ length: n }, (_, i) => [
      new AIMessage({ content: "", tool_calls: [{ name: "library_retrieve", args: {}, id: `${question}${i}` }] }),
      new ToolMessage({ content: "passage ".repeat(500), tool_call_id: `${question}${i}`, name: "library_retrieve" }),
    ]).flat(),
  ];
  const messages = [...turn("first", 3), new AIMessage("first answer"), ...turn("second", 3)];
  clearEarlierAnswers(messages, 1_000, () => 5_000);
  const texts = messages.filter((m) => ToolMessage.isInstance(m)).map((m) => m.content);
  assert.deepEqual(texts.slice(0, 3), [PLACEHOLDER, PLACEHOLDER, PLACEHOLDER]);
  assert.ok(texts.slice(3).every((t) => String(t).startsWith("passage")));
});

test("long chats are compacted for the model when a question starts, never mid-answer; history stays whole", async () => {
  // deepagents summarizes with the request's own model (the chat's model), so one scripted model does both.
  const summarizing = (messages: BaseMessage[]) => messages.some((m) => /summar/i.test(contentText(m.content)) && HumanMessage.isInstance(m) && !/^fact/.test(contentText(m.content)));
  const model = new ScriptedModel((messages) => new AIMessage(summarizing(messages) ? "A summary of the earlier facts." : "ok"));
  const summarize = turnStartSummarization({ model, trigger: [{ type: "messages", value: 6 }], keep: { type: "messages", value: 2 } });
  const agent: any = createAgent({ model, tools: [], middleware: [summarize], checkpointer: new MemorySaver() } as never);
  const config = { configurable: { thread_id: "long" } };
  for (let i = 0; i < 6; i++) await agent.invoke({ messages: [new HumanMessage(`fact ${i}`)] }, config);
  const last = model.seen.at(-1)!;
  assert.ok(last.some((m) => contentText(m.content).includes("A summary of the earlier facts.")), "the model got the summary");
  assert.ok(last.length < 12, "plus only the recent messages");
  const history = (await agent.getState(config)).values.messages.filter((m: BaseMessage) => HumanMessage.isInstance(m)).map((m: BaseMessage) => contentText(m.content));
  assert.deepEqual(history.slice(0, 2), ["fact 0", "fact 1"]);

  // Mid-answer (the last message is a tool result), the same thresholds do not compact.
  const quiet = new ScriptedModel(() => new AIMessage("never"));
  const mid: any = turnStartSummarization({ model: quiet, trigger: [{ type: "messages", value: 2 }], keep: { type: "messages", value: 1 } });
  const midAnswer = [new HumanMessage("a"), new AIMessage("b"), new HumanMessage("c"), new AIMessage({ content: "", tool_calls: [{ name: "t", args: {}, id: "x" }] }), new ToolMessage({ content: "r", tool_call_id: "x", name: "t" })];
  let sent: BaseMessage[] = [];
  await mid.wrapModelCall({ messages: midAnswer, state: { messages: midAnswer }, tools: [], systemPrompt: "", runtime: { context: {} }, model: quiet }, async (r: { messages: BaseMessage[] }) => ((sent = r.messages), new AIMessage("ok")));
  assert.equal(quiet.seen.length, 0);
  assert.equal(sent.length, midAnswer.length);
});

/** The conversation folders on Node's file system. */
function nodeHistory(root: string): HistoryFiles {
  return {
    async read(thread, name) {
      const path = join(root, thread, name);
      return existsSync(path) ? new Uint8Array(readFileSync(path)) : null;
    },
    async write(thread, name, bytes) {
      mkdirSync(join(root, thread), { recursive: true });
      writeFileSync(join(root, thread, name), bytes);
    },
    async removeThread(thread) {
      rmSync(join(root, thread), { recursive: true, force: true });
    },
  };
}

test("the summarized messages are kept in the chat's own folder, appended at each summary", async () => {
  const root = mkdtempSync(join(tmpdir(), "juena-history-"));
  const warnings: unknown[] = [];
  const warn = console.warn;
  console.warn = (...args: unknown[]) => void warnings.push(args);
  try {
    const summarizing = (messages: BaseMessage[]) => messages.some((m) => HumanMessage.isInstance(m) && /summar/i.test(contentText(m.content)) && !/^fact/.test(contentText(m.content)));
    const model = new ScriptedModel((messages) => new AIMessage(summarizing(messages) ? "A summary." : "ok"));
    const summarize = turnStartSummarization({ trigger: [{ type: "messages", value: 6 }], keep: { type: "messages", value: 2 }, history: nodeHistory(root) });
    const agent: any = createAgent({ model, tools: [], middleware: [summarize], checkpointer: new MemorySaver() } as never);
    for (let i = 0; i < 9; i++) await agent.invoke({ messages: [new HumanMessage(`fact ${i}`)] }, { configurable: { thread_id: "chat-7" } });

    assert.deepEqual(readdirSync(root), ["chat-7"]);
    const [file] = readdirSync(join(root, "chat-7"));
    const kept = readFileSync(join(root, "chat-7", file!), "utf8");
    assert.ok(kept.includes("fact 0") && kept.includes("fact 3"), kept.slice(0, 200));
    assert.ok((kept.match(/## Summarized at/g) ?? []).length >= 2, "a later summary appends");
    // The summary points the model at the kept file.
    assert.ok(model.seen.at(-1)!.some((m) => contentText(m.content).includes(`/conversation_history/${file}`)));
    assert.deepEqual(warnings, []);

    await nodeHistory(root).removeThread("chat-7");
    assert.deepEqual(readdirSync(root), []);
  } finally {
    console.warn = warn;
    rmSync(root, { recursive: true, force: true });
  }
});
