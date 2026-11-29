// Run with `npm test` (Node's built-in runner; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeStreamEvent } from "./sse.ts";

test("decodeStreamEvent maps known and unknown types", () => {
  assert.deepEqual(decodeStreamEvent('{"type":"token","content":"a"}'), { type: "token", content: "a" });
  assert.deepEqual(decodeStreamEvent('{"type":"status","phase":"tool_call","label":"Searching","tool_call_id":"c1"}'), {
    type: "status",
    phase: "tool_call",
    label: "Searching",
    tool: undefined,
    tool_call_id: "c1",
    failed: false,
  });
  assert.deepEqual(decodeStreamEvent('{"type":"artifact","artifact_id":"a"}'), {
    type: "other",
    raw: { type: "artifact", artifact_id: "a" },
  });
  assert.equal(decodeStreamEvent("[DONE]"), null);
  assert.equal(decodeStreamEvent("not json"), null);
});

test("a clarification keeps its interrupt id, so the answer can resume it", () => {
  const event = decodeStreamEvent(JSON.stringify({ type: "clarification_required", interrupt_id: "i-9",
    asked_by: "zotero", question: "How should I continue?", options: ["Continue researching", 3, "Answer now"] }));
  assert.deepEqual(event, { type: "clarification_required", interrupt_id: "i-9", asked_by: "zotero",
    question: "How should I continue?", options: ["Continue researching", "Answer now"] });
});
