// juena-core's build_ask_user_tool: the agent asks the user a short question (up to 4 answer
// options) as a LangGraph interrupt. The run stops; the question reaches the UI as a
// `clarification_required` event; the user's answer resumes the run with Command({ resume }).

import { ToolMessage } from "@langchain/core/messages";
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { interrupt } from "@langchain/langgraph";
import { tool } from "langchain";
import { z } from "zod";

export const ASK_USER = "ask_user";

/** What the interrupt carries; the UI shows it as a question card. */
export interface ClarificationValue {
  kind: "clarification";
  asked_by: string;
  question: string;
  options: string[];
}

/**
 * interrupt() finds its graph through AsyncLocalStorage. Zotero has none (the engine bundle gives
 * LangChain a synchronous stand-in), so when the context is gone by the time the tool runs, the
 * tool's own config is handed over for the synchronous call.
 */
export function interruptWith<T>(config: unknown, value: unknown): T {
  try {
    return interrupt(value) as T;
  } catch (error) {
    if (!String(error).includes("outside the context of a graph")) throw error;
    return AsyncLocalStorageProviderSingleton.runWithConfig(config as never, () => interrupt(value)) as T;
  }
}

/** A question the user has answered, as a reopened chat shows it. */
export interface AnsweredQuestion {
  question: string;
  answer: string;
}

/**
 * The result of a tool that asked the user. The question and the answer go along as the message's
 * artifact: saved with the chat for the transcript, never sent to a model.
 */
export function answeredResult(config: unknown, content: string, answered: AnsweredQuestion): ToolMessage {
  const call = (config as { toolCall: { id: string; name: string } }).toolCall;
  return new ToolMessage({ content, tool_call_id: call.id, name: call.name, artifact: { answered_question: answered } });
}

export const MAX_OPTIONS = 4;

/** juena-core's ASK_USER_DESCRIPTION. */
export const ASK_USER_DESCRIPTION = `Ask the user one question and wait for their answer.

The user is the domain expert; you are not. Use this whenever a choice would
change the result and you cannot resolve it from the objective, the staged
inputs, or a tool: an ambiguous request, a missing parameter, or a scientific
judgment call where guessing would produce a plausible but wrong answer. Ask
before spending execution budget on a guess.

Do not ask for anything already stated in the objective or retrievable with a
tool. Never ask again for something the user has already answered, and never
reword an answered question and ask it again -- rephrasing does not make it a
new question. Give 2-4 concrete \`options\` when you can name the likely choices;
the user can always answer freely instead. The options must cover the readings the
objective and the data make plausible, including the one the data itself suggests;
do not offer only the textbook alternatives.

Returns the user's answer as a string.`;

/** juena-core's _payload: what the interrupt carries. */
export function clarification(askedBy: string, question: string, options: string[] | null | undefined): ClarificationValue {
  // Some models serialize the complete tool arguments into `question`. Recover only that exact
  // envelope so ordinary JSON in a question is untouched.
  let nested: unknown = null;
  try {
    nested = JSON.parse(question);
  } catch {
    nested = null;
  }
  if (nested && typeof nested === "object" && !Array.isArray(nested)) {
    const n = nested as Record<string, unknown>;
    const opts = n.options ?? [];
    if (
      Object.keys(n).every((k) => k === "question" || k === "options") &&
      typeof n.question === "string" && n.question.trim() &&
      Array.isArray(opts) && opts.every((o) => typeof o === "string")
    ) {
      question = n.question;
      if (!options?.length) options = opts as string[];
    }
  }
  const cleaned = (options ?? []).filter((o) => o && o.trim()).map((o) => o.trim());
  return { kind: "clarification", asked_by: askedBy, question: question.trim(), options: cleaned.slice(0, MAX_OPTIONS) };
}

/**
 * juena-core's build_ask_user_tool. The answer becomes the tool result as the user gave it, so the
 * asking agent keeps everything it had already established.
 */
export function askUserTool(askedBy: string) {
  return tool(
    async ({ question, options }, config) => {
      const asked = clarification(askedBy, question, options);
      const answer = String(interruptWith<unknown>(config, asked) ?? "");
      return answeredResult(config, answer, { question: asked.question, answer });
    },
    {
      name: ASK_USER,
      description: ASK_USER_DESCRIPTION,
      schema: z.object({
        question: z.string().trim().min(1, "question must not be blank").describe("One specific question, self-contained enough to answer without scrollback."),
        options: z.array(z.string()).default([]).describe("Up to 4 concrete suggested answers. Omit when the answer is open-ended."),
      }),
    },
  );
}
