// The intent of tests/test_levels.py and the level parts of tests/test_context.py.

import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, type BaseMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { Command, MemorySaver } from "@langchain/langgraph";
import { askUserTool } from "@juena-zotero/core";
import { createAgent, tool } from "langchain";
import { z } from "zod";
import {
  BUDGET_REFUSAL, CUT_OFF, LENGTH_NOTE, LEVELS, type Level, progress, stripLeakedToolCalls, thinkingLevelMiddleware,
} from "./levels.ts";
import { ScriptedModel } from "./testing.ts";

const searchTool = (ran: string[] = []) =>
  tool(async ({ query }) => (ran.push(query), "passage"), { name: "library_retrieve", description: "Search papers.", schema: z.object({ query: z.string() }) });
const webTool = tool(async () => "", { name: "web_search", description: "Search the web.", schema: z.object({ query: z.string() }) });
const call = (id: string, name = "library_retrieve", args: Record<string, unknown> = { query: "x" }) => new AIMessage({ content: "", tool_calls: [{ name, args, id }] });

/** One model call through the level middleware: what tools and system prompt the model got. */
async function adjusted(context: Record<string, unknown>, messages: BaseMessage[] = [new HumanMessage("q")], webAvailable = true) {
  let seen: { tools: string[]; system: string } | null = null;
  const middleware: any = thinkingLevelMiddleware({ webAvailable: () => webAvailable });
  await middleware.wrapModelCall(
    { messages, tools: [searchTool(), webTool], systemPrompt: "BASE", runtime: { context }, state: { messages } },
    async (request: any) => {
      seen = { tools: request.tools.map((t: { name: string }) => t.name), system: request.systemPrompt };
      return new AIMessage("ok");
    },
  );
  return seen!;
}

test("web tools only with a key, the switch on, and not in Quick", async () => {
  assert.deepEqual((await adjusted({ level: "deep", web: true })).tools, ["library_retrieve", "web_search"]);
  assert.deepEqual((await adjusted({ level: "deep", web: false })).tools, ["library_retrieve"]);
  assert.deepEqual((await adjusted({ level: "quick", web: true })).tools, ["library_retrieve"]);
  assert.deepEqual((await adjusted({ level: "deep", web: true }, undefined, false)).tools, ["library_retrieve"]);
});

test("a spent budget asks for the answer but keeps the tools defined", async () => {
  const calls = [0, 1, 2, 3].map((i) => call(`c${i}`));
  const spent = await adjusted({ level: "quick" }, [new HumanMessage("q"), ...calls]);
  // Removing the tools makes DeepSeek write its tool-call markup as answer text, so they stay.
  assert.deepEqual(spent.tools, ["library_retrieve"]);
  assert.match(spent.system, /search budget is used up/);
  // Only after three refused calls past the budget do they go.
  const more = [0, 1, 2].map((i) => call(`d${i}`));
  assert.deepEqual((await adjusted({ level: "quick" }, [new HumanMessage("q"), ...calls, ...more])).tools, []);
  // An earlier answer's tool calls do not count against this one.
  const fresh = await adjusted({ level: "quick" }, [new HumanMessage("old"), ...calls, new AIMessage("answer"), new HumanMessage("new")]);
  assert.doesNotMatch(fresh.system, /budget/);
});

test("leaked tool-call markup is removed from answers; a cut-off answer says so", () => {
  const leaked = new AIMessage('Here is what I found.\n\n<｜DSML｜ calls> <｜DSML｜ invoke name="library_retrieve"> …');
  assert.equal(stripLeakedToolCalls(leaked).content, "Here is what I found.");
  assert.equal(stripLeakedToolCalls(new AIMessage("<｜DSML｜ calls> …")).content, CUT_OFF);
  assert.equal(stripLeakedToolCalls(new AIMessage("<tool_call>{}</tool_call>Done.")).content, "Done.");
  const clean = new AIMessage("No markup here.");
  assert.equal(stripLeakedToolCalls(clean), clean);
  const cut = new AIMessage({ content: "| Paper | Finding |\n| A | [(Smith n", response_metadata: { finish_reason: "length" } });
  assert.ok(String(stripLeakedToolCalls(cut).content).endsWith(LENGTH_NOTE));
  const done = new AIMessage({ content: "Complete.", response_metadata: { finish_reason: "stop" } });
  assert.equal(stripLeakedToolCalls(done), done);
});

test("an agent that keeps searching is stopped and still answers", async () => {
  const ran: string[] = [];
  const model: ScriptedModel = new ScriptedModel((messages): AIMessage => {
    const last = messages.at(-1);
    if (ToolMessage.isInstance(last) && last.content === BUDGET_REFUSAL) return new AIMessage("Final answer from the passages.");
    return call(`c${model.seen.length}`, "library_retrieve", { query: `q${model.seen.length}` });
  });
  const agent: any = createAgent({ model, tools: [searchTool(ran)], middleware: [thinkingLevelMiddleware({ webAvailable: () => false })] } as never);
  const result = await agent.invoke({ messages: [new HumanMessage("compare everything")] }, { context: { level: "quick" } });
  assert.equal(ran.length, 4); // Quick's budget; the fifth call was refused, not run
  assert.equal(result.messages.at(-1).content, "Final answer from the passages.");
});

test("Deep research pauses at each round and resumes with the user's choice", async () => {
  // Deep with tiny rounds: 2 searches each, at most 3 rounds.
  const levels: Record<string, Level> = { ...LEVELS, deep: { ...LEVELS.deep!, tool_budget: 2, rounds: 3, strategy: "Research." } };
  const ran: string[] = [];
  const model: ScriptedModel = new ScriptedModel((_messages, system): AIMessage => {
    const n: number = model.seen.length;
    if (system.includes("asked you to answer now")) return new AIMessage("Final answer, built on both progress reports.");
    if (system.includes("Research round")) {
      return new AIMessage({
        content: "### Found so far\n- a finding\n### Still open\n- x\n### Next round\n- y",
        tool_calls: [{ name: "ask_user", id: `ask${n}`, args: { question: "How should I continue?", options: ["Continue researching", "Answer now", "Focus on x"] } }],
      });
    }
    return call(`c${n}`, "library_retrieve", { query: `q${n}` });
  });
  const agent: any = createAgent({
    model, tools: [searchTool(ran), askUserTool("zotero")],
    middleware: [thinkingLevelMiddleware({ webAvailable: () => false, levels })], checkpointer: new MemorySaver(),
  } as never);
  const config = { configurable: { thread_id: "deep" }, context: { level: "deep" } };

  const first = await agent.invoke({ messages: [new HumanMessage("compare everything")] }, config);
  const [pause] = first.__interrupt__;
  assert.equal(pause.value.question, "How should I continue?");
  assert.deepEqual(pause.value.options.slice(0, 2), ["Continue researching", "Answer now"]);
  assert.equal(ran.length, 2); // one round
  assert.match(first.messages.at(-1).content, /### Found so far/); // the report is in the chat

  const second = await agent.invoke(new Command({ resume: "Continue researching" }), config);
  assert.ok(second.__interrupt__); // a second round, then the next checkpoint
  assert.equal(ran.length as number, 4);

  const final = await agent.invoke(new Command({ resume: "Answer now" }), config);
  assert.ok(!final.__interrupt__?.length);
  assert.equal(ran.length as number, 4);
  assert.equal(final.messages.at(-1).content, "Final answer, built on both progress reports.");
  const answers = final.messages.filter((m: BaseMessage) => ToolMessage.isInstance(m) && m.name === "ask_user").map((m: BaseMessage) => m.content);
  assert.deepEqual(answers, ["Continue researching", "Answer now"]);
});

test("progress: only a research checkpoint starts a new round, however it is worded", () => {
  const deep: Level = { ...LEVELS.deep!, tool_budget: 2, rounds: 3 };
  const ask = (id: string, question: string) => call(id, "ask_user", { question });
  const reply = (id: string, content: string) => new ToolMessage({ content, tool_call_id: id, name: "ask_user" });
  const messages: BaseMessage[] = [
    new HumanMessage("q"),
    call("a"), ask("w", "Which collection do you mean?"), reply("w", "NLP"),
    call("b"),
    ask("k", "Would you like me to continue?"), reply("k", "Focus on methods"),
    call("c"),
  ];
  // The clarification keeps the round's calls; the question asked once the round was spent is its checkpoint.
  assert.deepEqual(progress(messages, deep), { calls: ["c"], rounds_done: 1, answer_now: false });
  const done = progress([...messages, call("d"), ask("k2", "Shall I go on?"), reply("k2", "Answer now")], deep);
  assert.deepEqual(done, { calls: [], rounds_done: 2, answer_now: true });
});

test("a clarification does not give Quick a fresh budget", async () => {
  const ran: string[] = [];
  const model: ScriptedModel = new ScriptedModel((messages): AIMessage => {
    const n: number = model.seen.length;
    const last = messages.at(-1);
    if (ToolMessage.isInstance(last) && last.content === BUDGET_REFUSAL) return new AIMessage("Final answer.");
    if (n === 2) return new AIMessage({ content: "", tool_calls: [{ name: "ask_user", id: "ask", args: { question: "Which temperature?", options: ["100 K", "300 K"] } }] });
    return call(`c${n}`, "library_retrieve", { query: `q${n}` });
  });
  const agent: any = createAgent({
    model, tools: [searchTool(ran), askUserTool("zotero")],
    middleware: [thinkingLevelMiddleware({ webAvailable: () => false })], checkpointer: new MemorySaver(),
  } as never);
  const config = { configurable: { thread_id: "quick" }, context: { level: "quick" } };
  const paused = await agent.invoke({ messages: [new HumanMessage("what changes with temperature?")] }, config);
  assert.ok(paused.__interrupt__?.length);
  const result = await agent.invoke(new Command({ resume: "300 K" }), config);
  assert.equal(ran.length, 4); // Quick's 4 calls in all, the one before the question included
  assert.equal(result.messages.at(-1).content, "Final answer.");
});

test("Deep counts its rounds however the model words the checkpoint", async () => {
  const levels: Record<string, Level> = { ...LEVELS, deep: { ...LEVELS.deep!, tool_budget: 2, rounds: 3, strategy: "Research." } };
  const ran: string[] = [];
  const rounds: string[] = [];
  const model: ScriptedModel = new ScriptedModel((_messages, system): AIMessage => {
    const n: number = model.seen.length;
    if (system.includes("budget is used up")) return new AIMessage("Final answer after three rounds.");
    const round = system.match(/Research round (\d+)/)?.[1];
    if (round) {
      rounds.push(round);
      return new AIMessage({
        content: "Progress so far.",
        tool_calls: [{ name: "ask_user", id: `ask${n}`, args: { question: "Would you like me to continue?", options: ["Continue researching", "Answer now"] } }],
      });
    }
    return call(`c${n}`, "library_retrieve", { query: `q${n}` });
  });
  const agent: any = createAgent({
    model, tools: [searchTool(ran), askUserTool("zotero")],
    middleware: [thinkingLevelMiddleware({ webAvailable: () => false, levels })], checkpointer: new MemorySaver(),
  } as never);
  const config = { configurable: { thread_id: "deep-wording" }, context: { level: "deep" } };
  let result = await agent.invoke({ messages: [new HumanMessage("compare everything")] }, config);
  for (let i = 0; i < 5 && result.__interrupt__?.length; i++) result = await agent.invoke(new Command({ resume: "Continue researching" }), config);
  assert.deepEqual(rounds, ["1", "2"]); // two checkpoints, then the third round is the last
  assert.equal(ran.length, 6);
  assert.equal(result.messages.at(-1).content, "Final answer after three rounds.");
});
