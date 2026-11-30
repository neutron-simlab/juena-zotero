import assert from "node:assert/strict";
import { test } from "node:test";
import { SqliteSaver } from "@juena-zotero/core";
import { openNodeDb } from "@juena-zotero/sqlite/node";
import { buildZoteroAgent, toolErrorText } from "./factory.ts";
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
    "ZoteroSystemPrompt", "ClearEarlierAnswers", "TurnStartSummarization", "ImageAttachment", "RuntimeModel", "modelRetryMiddleware", "ThinkingLevel", "CitationLinks", "toolErrorMiddleware",
  ]);
});

test("a tool error reads as a hint, without a stack trace", () => {
  assert.equal(toolErrorText(new Error("Zotero did not answer\n  at x.js:1"), "library_read"), "The tool library_read failed (Zotero did not answer). Try other arguments, another tool, or continue without it.");
  assert.equal(toolErrorText(Object.assign(new Error(""), { name: "TypeError" }), "t"), "The tool t failed (TypeError). Try other arguments, another tool, or continue without it.");
});
