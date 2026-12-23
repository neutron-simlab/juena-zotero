// Run with `npm test` (Node's built-in runner; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  answerQuestion,
  askedQuestion,
  canGoDeeper,
  fromHistory,
  messageText,
  parseCitation,
  pendingQuestion,
  prettyTool,
  withPendingQuestion,
  type UiMessage,
} from "./transcript.ts";

test("parseCitation reads the agent's links and Zotero's own", () => {
  assert.deepEqual(parseCitation("/api/zotero/open?item=ABCD1234&page=4"), { attachmentKey: "ABCD1234", page: 4, chunk: null, revision: null });
  assert.deepEqual(parseCitation("/zotero/open?item=ABCD1234"), { attachmentKey: "ABCD1234", page: null, chunk: null, revision: null });
  assert.deepEqual(parseCitation("http://127.0.0.1:8080/zotero/open?item=ABCD1234&page=2"), {
    attachmentKey: "ABCD1234",
    page: 2,
    chunk: null,
    revision: null,
  });
  assert.deepEqual(parseCitation("zotero://open-pdf/library/items/ABCD1234?page=7"), { attachmentKey: "ABCD1234", page: 7, chunk: null, revision: null });
});

test("parseCitation reads the revision a passage number belongs to", () => {
  assert.deepEqual(parseCitation("/api/zotero/open?item=ABCD1234&page=4&chunk=7&rev=0123456789abcdef"), {
    attachmentKey: "ABCD1234", page: 4, chunk: 7, revision: "0123456789abcdef",
  });
  assert.equal(parseCitation("/api/zotero/open?item=ABCD1234&page=4&chunk=7&rev=not!hex")!.revision, null);
});

test("parseCitation rejects other links and bad keys", () => {
  assert.equal(parseCitation(undefined), null);
  assert.equal(parseCitation("https://doi.org/10.1000/x"), null);
  assert.equal(parseCitation("/api/zotero/open?item=bad"), null);
  assert.equal(parseCitation("zotero://select/library/items/ABCD1234"), null);
  assert.deepEqual(parseCitation("/api/zotero/open?item=ABCD1234&page=0"), { attachmentKey: "ABCD1234", page: null, chunk: null, revision: null });
});

test("fromHistory folds tool calls into one assistant turn", () => {
  const ui = fromHistory([
    { type: "human", id: "h1", content: "What is QENS?" },
    { type: "ai", id: "a1", content: "", tool_calls: [{ name: "library_retrieve", args: {}, id: "c1" }] },
    { type: "tool", id: "t1", content: "{}", tool_call_id: "c1" },
    { type: "ai", id: "a2", content: "Quasi-elastic neutron scattering.", response_metadata: { unchecked: true } },
  ]);
  assert.equal(ui[1].unchecked, true);
  assert.equal(ui.length, 2);
  assert.deepEqual(ui[1].steps, [{ id: "c1", label: "library retrieve", done: true, tool: "library_retrieve" }]);
  assert.equal(messageText(ui[1]), "Quasi-elastic neutron scattering.");
});

// ---------------------------------------------------------------- questions the assistant asks

const asked = { type: "clarification_required" as const, interrupt_id: "i-1", asked_by: "zotero",
  question: "How should I continue?", options: ["Continue researching", "Answer now"] };
const answerMsg = (extra: Partial<UiMessage> = {}): UiMessage =>
  ({ id: "a1", role: "assistant", parts: ["### Found so far\n- x"], pending: "", steps: [], ...extra });

test("a question sits after the text written so far, and is pending until answered", () => {
  const question = askedQuestion(asked, answerMsg());
  assert.deepEqual(question, { interruptId: "i-1", text: "How should I continue?",
    options: ["Continue researching", "Answer now"], partIndex: 1 });
  const user: UiMessage = { id: "u1", role: "user", parts: ["compare"], pending: "", steps: [] };
  const waiting = answerMsg({ questions: [question] });
  assert.equal(pendingQuestion([user, waiting])?.id, "a1");
  const answered = answerQuestion(waiting, "i-1", "Answer now");
  assert.equal(answered.questions![0]!.answered, "Answer now");
  assert.equal(pendingQuestion([user, answered]), null);
  // The reply never reached the run: the question is open again.
  assert.equal(pendingQuestion([user, answerQuestion(answered, "i-1", undefined)])?.id, "a1");
  assert.equal(pendingQuestion([user, answerMsg()]), null);
});

test("a question still waiting after a reload goes back on the last answer", () => {
  const user: UiMessage = { id: "u1", role: "user", parts: ["compare"], pending: "", steps: [] };
  const restored = withPendingQuestion([user, answerMsg()], asked);
  assert.equal(restored[1].questions?.[0]?.interruptId, "i-1");
  assert.equal(restored[1].questions?.[0]?.partIndex, 1);
  // A chat that ends with the question itself gets an empty answer to hold it.
  const fresh = withPendingQuestion([user], asked);
  assert.equal(fresh.length, 2);
  assert.equal(fresh[1].role, "assistant");
  assert.equal(fresh[1].questions?.[0]?.partIndex, 0);
});

test("a reopened chat shows every answered question where it was asked, and the open one last", () => {
  const ask = (id: string, content: string, question: string, answer: string) => ({
    type: "ai" as const, id, content, tool_calls: [{ name: "ask_user", args: {}, id: `c-${id}` }],
    custom_data: { answered_questions: [{ question, answer }] },
  });
  const ui = fromHistory([
    { type: "human", id: "h1", content: "Compare" },
    ask("a1", "", "Which papers?", "Both"),
    ask("a2", "Round 1", "How should I continue?", "Continue researching"),
    { type: "ai", id: "a3", content: "Round 2" },
  ]);
  assert.equal(ui.length, 2);
  assert.deepEqual(ui[1].questions?.map((q) => [q.text, q.answered, q.partIndex]), [
    ["Which papers?", "Both", 0], ["How should I continue?", "Continue researching", 1],
  ]);
  assert.equal(pendingQuestion(ui), null);
  const waiting = withPendingQuestion(ui, asked)[1];
  assert.equal(waiting.questions?.length, 3);
  assert.equal(waiting.questions?.[2]?.partIndex, 2);
});

test("Go deeper is offered under a finished Balanced answer that used its whole budget", () => {
  const steps = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, label: "search", done: true }));
  const levels = [{ id: "balanced" as const, label: "Balanced", hint: "", tool_budget: 12, rounds: 1 }];
  assert.equal(canGoDeeper(answerMsg({ level: "balanced", steps }), levels), true);
  assert.equal(canGoDeeper(answerMsg({ level: "balanced", steps: steps.slice(3) }), levels), false);
  // A question to the user is a step but not a search.
  const withAsk = [...steps.slice(1), { id: "ask", label: "Asking you", done: true, tool: "ask_user" }];
  assert.equal(canGoDeeper(answerMsg({ level: "balanced", steps: withAsk }), levels), false);
  assert.equal(canGoDeeper(answerMsg({ level: "deep", steps }), levels), false);
  assert.equal(canGoDeeper(answerMsg({ level: "balanced", steps, streaming: true }), levels), false);
  assert.equal(prettyTool("ask_user"), "Asked you");
});
