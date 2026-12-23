import assert from "node:assert/strict";
import { test } from "node:test";
import { AIMessage, type BaseMessage, HumanMessage } from "@langchain/core/messages";
import { DISPLAY_ATTACHMENTS_KEY, toChatMessage } from "@juena-zotero/core";
import { MemorySaver } from "@langchain/langgraph";
import { createAgent, toolErrorMiddleware } from "langchain";
import { toolErrorText } from "./factory.ts";
import { citationLinksMiddleware } from "./levels.ts";
import { LIBRARY } from "./scope.ts";
import { FakeLibrary, ScriptedModel, fakeFiles, fakeStore } from "./testing.ts";
import { makeTools } from "./tools.ts";
import { uncheckedAnswerMiddleware } from "./unchecked.ts";
import { READ_FAILED, makeWebTools } from "./web.ts";

/** An agent with the real tools whose model makes the given calls, one per step, then answers. */
function agentThat() {
  let calls: { name: string; args: Record<string, unknown> }[] = [];
  let answer = "";
  let id = 0;
  const model: ScriptedModel = new ScriptedModel(() => {
    const call = calls.shift();
    return call ? new AIMessage({ content: "Let me look.", tool_calls: [{ ...call, id: `c${++id}` }] }) : new AIMessage(answer);
  });
  const web = async (url: unknown) => new Response(JSON.stringify(String(url).endsWith("/search") ? { results: [{ title: "SLD", url: "https://example.org/sld", content: "6.37" }] } : { results: [] }));
  const store = fakeStore();
  const agent: any = createAgent({
    model, checkpointer: new MemorySaver(),
    tools: [...makeTools({ library: new FakeLibrary(), store, files: fakeFiles() }), ...makeWebTools({ tavilyKey: () => "k", fetch: web as never })],
    middleware: [uncheckedAnswerMiddleware(), citationLinksMiddleware(), toolErrorMiddleware({ onError: (e, request) => toolErrorText(e, request.toolCall.name) })],
  } as never);
  /** Whether the answer to `question` is marked. */
  const ask = async (question: string | HumanMessage, script: typeof calls, says: string) => {
    calls = [...script];
    answer = says;
    const result = await agent.invoke({ messages: [typeof question === "string" ? new HumanMessage(question) : question] }, { configurable: { thread_id: "t" }, context: { scope: LIBRARY } });
    const messages = result.messages as BaseMessage[];
    assert.ok(!messages.slice(0, -1).some((m) => AIMessage.isInstance(m) && m.tool_calls?.length && m.response_metadata.unchecked), "only a finished answer is marked");
    return toChatMessage(messages.at(-1)!).response_metadata!.unchecked === true;
  };
  return { ask, store };
}

const RETRIEVE = { name: "library_retrieve", args: { query: "diffusion" } };

test("an answer that read nothing is marked, one that read a passage, an item or a web page is not", async () => {
  const from = (calls: (typeof RETRIEVE | { name: string; args: Record<string, unknown> })[]) => agentThat().ask("How fast?", calls, "About 1 nm²/ns.");
  assert.equal(await from([]), true);
  assert.equal(await from([RETRIEVE]), false);
  assert.equal(await from([{ name: "library_survey", args: { query: "diffusion" } }]), false);
  assert.equal(await from([{ name: "paper_read", args: { item_key: "ITEM0001" } }]), false);
  assert.equal(await from([{ name: "library_search", args: { text: "Smith" } }]), false);
  assert.equal(await from([{ name: "library_read", args: { item_key: "ITEM0001" } }]), false);
  assert.equal(await from([{ name: "list_collections", args: {} }]), false);
  assert.equal(await from([{ name: "web_search", args: { query: "SLD" } }]), false);
});

test("a tool that found nothing, was refused or failed is no source", async () => {
  const { ask, store } = agentThat();
  assert.equal(await ask("q", [{ name: "library_read", args: { item_key: "NOPE0000" } }], "From memory."), true);
  assert.equal(await ask("q", [{ name: "library_retrieve", args: { query: "q", item_keys: ["ITEM0002"] } }], "From memory."), true); // not indexed
  assert.equal(await ask("q", [{ name: "web_read", args: { url: "https://example.org/gone" } }], `${READ_FAILED} From memory.`), true);
  (store as any).search = async () => { throw new Error("https://api.example.org did not answer"); };
  assert.equal(await ask("q", [RETRIEVE], "From memory."), true);
});

test("a follow-up that cites what the chat read before is checked; a new topic is not", async () => {
  const { ask } = agentThat();
  const cited = "At 300 K [(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=0&rev=r1).";
  assert.equal(await ask("How was it measured?", [RETRIEVE], cited), false);
  assert.equal(await ask("Put that in a table", [], `| T |\n|---|\n| ${cited} |`), false);
  assert.equal(await ask("Put that in a table", [], "| T |\n|---|\n| 300 K [(Smith 2020, p. 4)] |"), false); // its link is put back first
  assert.equal(await ask("And what is the SLD of D2O?", [], "6.37e-6 Å⁻²."), true);
  assert.equal(await ask("With a source", [], "6.37e-6 Å⁻² [NIST](https://nist.example/sld)."), true); // no tool gave this address
});

test("an answer about an attached image has the image as its source", async () => {
  const question = new HumanMessage({ content: "What does this show?", additional_kwargs: { [DISPLAY_ATTACHMENTS_KEY]: [{ upload_id: "x" }] } });
  assert.equal(await agentThat().ask(question, [], "A diffraction pattern."), false);
});
