import assert from "node:assert/strict";
import { test } from "node:test";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import { Command, MemorySaver } from "@langchain/langgraph";
import { FakeToolCallingModel, createAgent } from "langchain";
import { askUserTool, clarification } from "./askUser.ts";

test("the payload is juena-core's: trimmed, blank options dropped, at most 4, a JSON envelope recovered", () => {
  assert.deepEqual(clarification("zotero", "  Which one? ", [" PPO ", "", "GRPO", "A", "B", "C"]), {
    kind: "clarification", asked_by: "zotero", question: "Which one?", options: ["PPO", "GRPO", "A", "B"],
  });
  assert.deepEqual(clarification("zotero", '{"question": "Which one?", "options": ["PPO", "GRPO"]}', []).options, ["PPO", "GRPO"]);
  // Ordinary JSON in a question is left alone.
  assert.equal(clarification("zotero", '{"a": 1}', []).question, '{"a": 1}');
});

test("the answer comes back as the user gave it", async () => {
  const model = new FakeToolCallingModel({ toolCalls: [[{ name: "ask_user", args: { question: "How should I continue?", options: ["Answer now"] }, id: "k" }], []] });
  const agent: any = createAgent({ model, tools: [askUserTool("zotero")], checkpointer: new MemorySaver() });
  const config = { configurable: { thread_id: "t" } };
  const first = await agent.invoke({ messages: [new HumanMessage("q")] }, config);
  assert.equal(first.__interrupt__[0].value.question, "How should I continue?");
  const done = await agent.invoke(new Command({ resume: "Answer now" }), config);
  assert.equal(done.messages.filter((m: unknown) => ToolMessage.isInstance(m)).at(-1).content, "Answer now");
});
