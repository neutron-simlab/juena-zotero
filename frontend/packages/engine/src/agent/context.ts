// Keeping long chats within reach of the model without losing the answer in progress
// (src/juena_for_zotero/agent/context.py). Two rules, both about the current answer: its own search
// results are never blanked, and the chat is only compacted when a new question starts. Older
// answers' search results are what goes first; the conversation itself stays. In a Deep answer,
// the user's reply to a research checkpoint counts like a new question: the previous rounds'
// passages are summed up in the progress report, which stays, so their raw text can go.

import { type BaseMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { createSummarizationMiddleware } from "deepagents";
import { countTokensApproximately, createMiddleware } from "langchain";
import { type HistoryFiles, historyBackend } from "./history.ts";

export const PLACEHOLDER = "[search result from an earlier answer removed to save space; search again if you need it]";

/** Index of the user's latest message or checkpoint answer (the start of the work in progress), or -1. */
export function lastQuestionIndex(messages: BaseMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (HumanMessage.isInstance(m) || (ToolMessage.isInstance(m) && m.name === "ask_user")) return i;
  }
  return -1;
}

/** Past `trigger` tokens, earlier answers' tool results blanked (in place, on a copy of the history). */
export function clearEarlierAnswers(messages: BaseMessage[], trigger: number, countTokens: (m: BaseMessage[]) => number): void {
  if (countTokens(messages) <= trigger) return;
  for (let i = 0; i < lastQuestionIndex(messages); i++) {
    const m = messages[i];
    if (ToolMessage.isInstance(m) && m.name !== "ask_user" && m.content !== PLACEHOLDER) {
      messages[i] = new ToolMessage({ content: PLACEHOLDER, tool_call_id: m.tool_call_id, name: m.name, id: m.id });
    }
  }
}

/** Applies clearEarlierAnswers to what is sent to the model; the stored chat is unchanged. */
export function clearEarlierAnswersMiddleware({ trigger = 100_000 }: { trigger?: number } = {}) {
  return createMiddleware({
    name: "ClearEarlierAnswers",
    wrapModelCall: async (request, handler) => {
      const messages = [...request.messages];
      clearEarlierAnswers(messages, trigger, (m) => countTokensApproximately(m) as number);
      return handler({ ...request, messages });
    },
  });
}

/** What deepagents uses of a model to write a summary. */
export type SummaryModel = { invoke(messages: BaseMessage[]): Promise<BaseMessage> };

type ContextSize = { type: "tokens" | "messages" | "fraction"; value: number };

/**
 * deepagents' summarizer, deciding only when a new question starts. Mid-answer it would summarize
 * away the passages the answer is being built from; there the same summarizer with a trigger that
 * never fires still applies the summary made earlier, and still compacts a request that no longer
 * fits the model (the summarizer's own overflow rule), since the alternative is an error.
 *
 * deepagents writes the summary with the request's model, which it calls itself: `summaryModel` takes
 * its place there, so that a backup can write the summary. `model` is only used for a request without one. The summarized messages go to the chat's folder in
 * `history` (see history.ts); the summarizer is made for each call so it writes to the folder of
 * the chat being answered. Without `history` or a thread, nothing is kept and the summary says so.
 */
export function turnStartSummarization({ model, summaryModel, trigger, keep, history }: { model?: BaseChatModel; summaryModel?: SummaryModel; trigger: ContextSize[]; keep: ContextSize; history?: HistoryFiles }) {
  const declining = {
    async write() {
      return { error: "conversation history is not kept for this run" };
    },
    async edit() {
      return { error: "conversation history is not kept for this run" };
    },
  };
  const never: ContextSize = { type: "messages", value: Number.MAX_SAFE_INTEGER };
  const summarizer = (backend: unknown, atQuestion: boolean) =>
    createSummarizationMiddleware({ model, backend: backend as never, trigger: atQuestion ? trigger : never, keep }) as any;
  return createMiddleware({
    name: "TurnStartSummarization",
    stateSchema: summarizer(declining, true).stateSchema,
    wrapModelCall: (request, handler) => {
      const last = request.messages.at(-1);
      const threadId = (request.runtime as { configurable?: { thread_id?: unknown } })?.configurable?.thread_id;
      const backend = history && typeof threadId === "string" && threadId ? historyBackend(history, threadId) : declining;
      const asked = { ...request, model: summaryModel ?? request.model };
      return summarizer(backend, Boolean(last && HumanMessage.isInstance(last))).wrapModelCall(asked, (r: typeof request) => handler({ ...r, model: request.model }));
    },
  });
}
