import assert from "node:assert/strict";
import { test } from "node:test";
import { SqliteSaver, toChatMessage } from "@juena-zotero/core";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { type AgentDeps, buildZoteroAgent, toolErrorText } from "./factory.ts";
import { LENGTH_NOTE } from "./levels.ts";
import { FakeLibrary, fakeFiles, fakeStore } from "./testing.ts";

test("the agent has the library, web and ask_user tools, and the Python version's middleware order", () => {
  const agent = buildZoteroAgent({
    library: new FakeLibrary(), store: fakeStore(), files: fakeFiles(), uploads: { read: async () => null },
    saver: new SqliteSaver(openNodeDb()), settings: () => ({ apiKey: "test-key", baseURL: "http://127.0.0.1:9/v1" }), tavilyKey: () => null,
  });
  const nodes = Object.keys(agent.graph.nodes);
  assert.ok(nodes.includes("tools") && nodes.includes("model_request"), nodes.join(", "));
  const tools = [...agent.options.tools.map((t: { name: string }) => t.name)];
  assert.deepEqual(tools, ["list_collections", "library_search", "library_read", "library_retrieve", "library_survey", "paper_read", "request_access", "web_search", "web_read", "ask_user"]);
  assert.deepEqual(agent.options.middleware.map((m: { name: string }) => m.name), [
    "ZoteroSystemPrompt", "ClearEarlierAnswers", "TurnStartSummarization", "ImageAttachment", "RuntimeModel", "modelRetryMiddleware", "ThinkingLevel", "UncheckedAnswer", "CitationLinks", "toolErrorMiddleware",
  ]);
});

test("a tool error reads as a hint, without a stack trace", () => {
  assert.equal(toolErrorText(new Error("Zotero did not answer\n  at x.js:1"), "library_read"), "The tool library_read failed (Zotero did not answer). Try other arguments, another tool, or continue without it.");
  assert.equal(toolErrorText(Object.assign(new Error(""), { name: "TypeError" }), "t"), "The tool t failed (TypeError). Try other arguments, another tool, or continue without it.");
});

const HZDR = "deepseek-v4.1-flash-at-hzdr";
const JUWELS = "alias-deepseek-v41-flash-booster";
let hosts = 0;

/** The agent on a Blablador where the models in `failing` answer with that status; `asked` records each request's model. */
function agentWith(failing: Record<string, number>, retryAfter = "60", deps: Partial<AgentDeps> = {}) {
  const asked: string[] = [];
  const bodies: any[] = [];
  const baseURL = `http://backup-${++hosts}.invalid/v1`; // chat models are cached per endpoint
  const agent = buildZoteroAgent({
    library: new FakeLibrary(), store: fakeStore(), files: fakeFiles(), uploads: { read: async () => null }, saver: new SqliteSaver(openNodeDb()), tavilyKey: () => null,
    settings: () => ({
      apiKey: "k", baseURL,
      fetch: async (_url, init) => {
        const body = JSON.parse(String(init!.body));
        asked.push(body.model);
        bodies.push(body);
        const status = failing[body.model];
        if (status) return new Response('{"error":{"message":"no"}}', { status, headers: status === 429 ? { "Retry-After": retryAfter } : {} });
        const frame = { id: `c${asked.length}`, object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: { role: "assistant", content: "Fine." }, finish_reason: "stop" }] };
        return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
      },
    }),
    ...deps,
  });
  let turns = 0;
  const ask = async (model?: string, earlier: { role: string; content: string }[] = []) => {
    const result = await agent.invoke({ messages: [...earlier, { role: "user", content: "hi" }] }, { configurable: { thread_id: `t${++turns}` }, context: { model, level: "quick", web: false } });
    return result.messages.at(-1).content as string;
  };
  return { ask, asked, bodies, failing };
}

test("a model at its limit is answered for by the backup at once, which rests it for a minute and says so", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { ask, asked, bodies, failing } = agentWith({ [HZDR]: 429 });
  assert.equal(await ask(), "Fine.\n\n_DeepSeek V4.1 Flash (HZDR) was not available, so DeepSeek V4.1 Flash (JUWELS) wrote this answer._");
  assert.deepEqual(asked, [HZDR, JUWELS]);
  assert.deepEqual(bodies[1].chat_template_kwargs, { thinking: false }); // the message's thinking level holds
  delete failing[HZDR];
  await ask();
  assert.deepEqual(asked.splice(0), [HZDR, JUWELS, JUWELS]);
  t.mock.timers.setTime(1_061_000);
  assert.equal(await ask(), "Fine.");
  assert.deepEqual(asked, [HZDR]);
});

test("a model Blablador blocks for longer is left alone for that long", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const { ask, asked } = agentWith({ [HZDR]: 429 }, "120");
  await ask();
  t.mock.timers.setTime(1_119_000);
  await ask();
  assert.deepEqual(asked.splice(0), [HZDR, JUWELS, JUWELS]);
  t.mock.timers.setTime(1_121_000);
  await ask();
  assert.deepEqual(asked, [HZDR, JUWELS]);
});

test("another model's backup is the default one; a failing server is tried three times first", async () => {
  const gone = agentWith({ "alias-huge": 404 });
  assert.match(await gone.ask("alias-huge"), /MiMo.* was not available, so DeepSeek V4\.1 Flash \(HZDR\) wrote this answer/);
  assert.deepEqual(gone.asked, ["alias-huge", HZDR]);
  const broken = agentWith({ "alias-huge": 503 });
  await broken.ask("alias-huge");
  assert.deepEqual(broken.asked, ["alias-huge", "alias-huge", "alias-huge", HZDR]);
});

test("a failure no other model can fix ends the answer as an error, not as the answer", async () => {
  const rejected = agentWith({ [HZDR]: 401 });
  await assert.rejects(rejected.ask(), (error: { status?: number }) => error.status === 401);
  assert.deepEqual(rejected.asked, [HZDR]);
  const busy = agentWith({ [HZDR]: 429, [JUWELS]: 429 });
  await assert.rejects(busy.ask(), (error: { status?: number }) => error.status === 429);
  assert.deepEqual(busy.asked, [HZDR, JUWELS]);
});

test("the backup also writes the summary of a long chat, and the older messages are kept once", async () => {
  const kept: string[] = [];
  const history = { read: async () => null, write: async (thread: string) => void kept.push(thread), removeThread: async () => {} };
  const long = ["user", "assistant", "user", "assistant"].map((role) => ({ role, content: "fact ".repeat(12_000) }));
  const deps = { history, summaryTrigger: [{ type: "messages" as const, value: 4 }] };

  // The refused model is not asked again for the answer.
  const refused = agentWith({ [HZDR]: 429 }, "60", deps);
  assert.match(await refused.ask(undefined, long), /^Fine\..*JUWELS\) wrote this answer/s);
  assert.deepEqual(refused.asked, [HZDR, JUWELS, JUWELS]);
  assert.match(JSON.stringify(refused.bodies[1].messages), /summar/i);
  assert.deepEqual(kept, ["t1"]);

  // A model that works still writes its own answer, without a note.
  const other = agentWith({ [HZDR]: 429 }, "60", deps);
  assert.equal(await other.ask("alias-huge", long), "Fine.");
  assert.deepEqual(other.asked, [HZDR, JUWELS, "alias-huge"]);

  // A server error is tried again before the backup is asked, as for an answer.
  const broken = agentWith({ [HZDR]: 503 }, "60", deps);
  await broken.ask("alias-huge", long);
  assert.deepEqual(broken.asked, [HZDR, HZDR, HZDR, JUWELS, "alias-huge"]);
});

test("a streamed answer cut off at the length limit says so, and names the model that was asked", async () => {
  const frame = (delta: object, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", created: 0, model: "Blablador's own name", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  const body = `${frame({ role: "assistant", content: "| Paper | Finding |" })}${frame({}, "length")}data: [DONE]\n\n`;
  const agent = buildZoteroAgent({
    library: new FakeLibrary(), store: fakeStore(), files: fakeFiles(), uploads: { read: async () => null }, saver: new SqliteSaver(openNodeDb()), tavilyKey: () => null,
    settings: () => ({ apiKey: "k", baseURL: "http://cut.invalid/v1", fetch: async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }) }),
  });
  // As the panel runs it: LangChain drops both fields from a message it streams.
  const config = { configurable: { thread_id: "t" }, context: { model: "alias-huge", level: "quick", web: false } };
  for await (const _ of await agent.stream({ messages: [{ role: "user", content: "hi" }] }, { ...config, streamMode: ["messages", "updates"] }));
  const answer = toChatMessage((await agent.getState(config)).values.messages.at(-1));
  assert.equal(answer.content, `| Paper | Finding |${LENGTH_NOTE}`);
  assert.equal(answer.response_metadata!.model_name, "alias-huge");
});
